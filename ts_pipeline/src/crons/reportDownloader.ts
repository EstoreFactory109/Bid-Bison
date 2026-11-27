import mysql from 'mysql2/promise';
import { connectUserDb } from '../db/userDb';
import {
  getPhase2Events,
  setEventInProgress, setEventDone, setEventFailed, setEventPending, setEventNoData,
  getPendingCount,
  getSpCredentials, getAdvCredentials, logError, requeueLostReport,
  getEventsByReportId, requeueAsSingleDays, markReportRetry,
} from '../db/queries';
import { getSpReportStatus, downloadSpReport } from '../api/spApi';
import { getAdvReportStatus, downloadAdvReport, streamAdvReportRows } from '../api/advApi';
import { saveAdvData, saveAdvRowStream } from '../savers/advSaver';
import { saveSpApiReport, syncProductImagesAfterReport } from '../savers/spApiSaver';
import { SP_REPORT, ADVERTISING_REPORT, EventRow, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';
import { closeQuietly } from '../utils/sql';
import { regionLabel } from '../utils/marketplaceRegion';
import { multiDayLog } from '../utils/advMultiDay';
import { eventsForTick, advRecordType, deferSpThrottle, guardedWrite, runForPendingUsers } from './shared';

/** Work to run once this user's event loop is done, before the connection closes. */
export type AfterEvents = Array<{ label: string; run: () => Promise<void> }>;

// Per profile (ADV) / per seller (SP) per tick. Each one is a cheap status GET
// unless the report is ready. At 10 the nightly attribution re-sync alone (22
// reports × 15 dates per profile) needed ~3 hours of ticks to drain; 25 → ~1h.
const MAX_PER_USER  = Number(process.env.MAX_EVENTS_PER_USER_DOWNLOADER) || 25;
const WORKER_COUNT  = Number(process.env.DOWNLOADER_WORKERS)             || 10;

// ─── SP Report Download ───────────────────────────────────────────────────────

async function handleSpEvent(
  conn: mysql.Connection,
  userId: number,
  eventId: number,
  _eventName: string,
  marketplaceId: string,
  _marketplace: string,
  details: ParsedEventDetails,
  afterEvents: AfterEvents,
): Promise<DownloadResult> {
  const creds = await getSpCredentials(conn, marketplaceId);
  if (!creds) {
    await setEventFailed(conn, eventId, 'SP credentials not found');
    return 'failed';
  }

  const reportId = details.report_id!;
  const status   = await getSpReportStatus(creds, marketplaceId, reportId);

  if (status.processingStatus === 'IN_QUEUE' || status.processingStatus === 'IN_PROGRESS') {
    // Still processing — undo IN_PROGRESS, wait next cycle (no retry increment)
    await setEventPending(conn, eventId);
    logger.debug('SP report still processing', { userId, eventId, reportId });
    return 'not_ready';
  }

  if (status.processingStatus === 'DONE' && status.reportDocumentId) {
    const raw = await downloadSpReport(creds, marketplaceId, status.reportDocumentId);
    const region = regionLabel(marketplaceId);

    const hasData = await saveSpApiReport(
      conn,
      details.report_name!,
      raw,
      eventId,
      marketplaceId,
      region,
    );

    if (hasData) {
      await setEventDone(conn, eventId);
      logger.info('SP report downloaded and saved', { userId, eventId, action: 'sp_download' });
      // After merchant listings saves, fill in any missing product images via
      // Catalog API. Not fired and forgotten: it shares this connection, which
      // other savers' transactions use and the caller closes. It runs after the
      // user's events, before the connection is closed.
      if (details.report_name?.toLowerCase() === 'get_merchant_listings_all_data') {
        afterEvents.push({
          label: `Catalog image sync (event ${eventId})`,
          run:   () => syncProductImagesAfterReport(conn, creds, marketplaceId),
        });
      }
      return 'saved';
    }
    await setEventNoData(conn, eventId);
    logger.info('SP report returned NO_DATA', { userId, eventId });
    return 'no_data';
  }

  // FATAL or CANCELLED
  logger.warn('SP report FATAL/CANCELLED', {
    userId, eventId, reportId, status: status.processingStatus,
  });
  await setEventFailed(conn, eventId, `Amazon status: ${status.processingStatus}`);
  return 'failed';
}

// ─── ADV Report Download ──────────────────────────────────────────────────────

async function handleAdvEvent(
  conn: mysql.Connection,
  userId: number,
  eventId: number,
  eventName: string,
  marketplaceId: string,
  marketplace: string,
  details: ParsedEventDetails,
  profileId?: string | null,
): Promise<DownloadResult> {
  const creds = await getAdvCredentials(conn, marketplaceId, profileId);
  if (!creds) {
    logger.warn('ADV credentials not found', { userId, eventId, marketplaceId, profileId });
    // A multi-day report: every day it covers, not only this one.
    const ids = details.range_start && details.range_end && details.report_id
      ? (await reportMembers(conn, eventId, eventName, details, profileId ?? null)).map((m) => m.id)
      : eventId;
    if (Array.isArray(ids)) logger.warn('Multi-day report: no Ads credentials, its days are failed', { ...multiDayLog('no_creds'), userId, eventId, days: ids.length });
    await setEventFailed(conn, ids, 'ADV credentials not found');
    return 'failed';
  }

  // A report requested for several days (utils/advMultiDay.ts): handled once for all of them.
  if (details.range_start && details.range_end) {
    return handleAdvRangeReport(conn, userId, eventId, eventName, marketplaceId, marketplace, details, profileId ?? creds.profile_id, creds);
  }

  const reportId = details.report_id!;
  let status: Awaited<ReturnType<typeof getAdvReportStatus>>;
  try {
    status = await getAdvReportStatus(creds, reportId);
  } catch (err) {
    // 404: Amazon has no such report (seen Nov 2026 on reports requested minutes earlier). Waiting
    // can never make it appear: ask for a new one instead of failing the day or checking forever.
    if ((err as { response?: { status?: number } })?.response?.status !== 404) throw err;
    logger.warn('ADV report not found on Amazon, requested again', { userId, eventId, reportId, profileId });
    await requeueLostReport(conn, eventId, `Report ${reportId} not found on Amazon (404), requested again`);
    return 'failed';
  }

  if (status.status === 'PENDING' || status.status === 'PROCESSING') {
    // Still processing — undo IN_PROGRESS (no retry increment)
    await setEventPending(conn, eventId);
    logger.debug('ADV report still processing', { userId, eventId, reportId, profileId });
    return 'not_ready';
  }

  if (status.status === 'COMPLETED') {
    const downloadUrl = status.location ?? status.url;
    if (!downloadUrl) {
      await setEventFailed(conn, eventId, 'COMPLETED but no download URL');
      return 'failed';
    }

    const data = await downloadAdvReport(downloadUrl);

    const recordType = advRecordType(details);

    const hasData = data.length > 0 && await saveAdvData(
      conn,
      details.campaign_type!,
      recordType,
      data,
      eventId,
      marketplace,
      marketplaceId,
      profileId ?? creds.profile_id,
    );

    if (hasData) {
      await setEventDone(conn, eventId);
      logger.info('ADV report downloaded and saved', {
        userId, eventId, action: 'adv_download', profileId, rows: data.length,
      });
      return 'saved';
    }
    await setEventNoData(conn, eventId);
    logger.info('ADV report returned NO_DATA', { userId, eventId, profileId });
    return 'no_data';
  }

  // FAILED
  logger.warn('ADV report FAILED', { userId, eventId, reportId, profileId, status: status.status });
  await setEventFailed(conn, eventId, `Amazon ADV status: ${status.status}`);
  return 'failed';
}

/**
 * One report covering several day events (multi-day, utils/advMultiDay.ts; a one-day chunk from
 * the same planner goes through here too). Every open event with this report_id and event name
 * shares the outcome: still building = all back to PENDING; Amazon lost it (404) = all asked for
 * again; Amazon failed it, or it could not be downloaded or saved = each day asked for again on
 * its own. Finished: the rows are streamed into the tables day by day (saveAdvRowStream, any
 * size), then each day's event is DONE when its day had rows, NO_DATA when it had none (as a
 * one-day report with no rows always was). Other status-check errors are thrown, as before.
 */
/** The open day events of a multi-day report (this one included even if the lookup missed it). */
async function reportMembers(
  conn: mysql.Connection, eventId: number, eventName: string, details: ParsedEventDetails, profileId: string | null,
): Promise<Array<{ id: number; day: string; retry: number }>> {
  const members = await getEventsByReportId(conn, {
    reportId: details.report_id!, eventName, profileId, rangeStart: details.range_start!, rangeEnd: details.range_end!,
  });
  if (!members.some((m) => m.id === eventId)) members.push({ id: eventId, day: String(details.data_start_time ?? '').slice(0, 10), retry: 0 });
  return members;
}

async function handleAdvRangeReport(
  conn: mysql.Connection,
  userId: number,
  eventId: number,
  eventName: string,
  marketplaceId: string,
  marketplace: string,
  details: ParsedEventDetails,
  profileId: string,
  creds: NonNullable<Awaited<ReturnType<typeof getAdvCredentials>>>,
): Promise<DownloadResult> {
  const reportId = details.report_id!;
  const members = await reportMembers(conn, eventId, eventName, details, profileId);
  const ids = members.map((m) => m.id);
  const meta = { userId, eventId, reportId, profileId, days: ids.length, rangeStart: details.range_start, rangeEnd: details.range_end };
  const retryDays = async (note: string): Promise<void> => {
    if (ids.length > 1) await requeueAsSingleDays(conn, ids, note.substring(0, 500));
    else await setEventFailed(conn, ids, note.substring(0, 500));
  };
  // Not the report's fault (a status check, download or save that broke): the same report once
  // more (save_retry), then each day on its own. Every outcome goes to all the days.
  const tryAgain = async (what: string, err: unknown): Promise<DownloadResult> => {
    const msg = err instanceof Error ? err.message : String(err);
    try { await logError(conn, eventId, eventName, msg); } catch { /* ignore */ }
    if (!details.save_retry) {
      logger.warn(`Multi-day report: ${what} failed, the same report is tried again`, { ...multiDayLog('retry'), ...meta, error: msg });
      await markReportRetry(conn, ids, `${what} failed, trying the report again: ${msg}`.substring(0, 300));
      return 'failed';
    }
    logger.error(`Multi-day report: ${what} failed again, its days are asked for one by one`, { ...multiDayLog('split'), ...meta, error: msg });
    await retryDays(`${what} failed: ${msg}`);
    return 'failed';
  };

  let status: Awaited<ReturnType<typeof getAdvReportStatus>>;
  try {
    status = await getAdvReportStatus(creds, reportId);
  } catch (err) {
    if ((err as { response?: { status?: number } })?.response?.status !== 404) return tryAgain('status check', err);
    logger.warn('Multi-day report not found on Amazon (404), requested again', { ...multiDayLog('lost'), ...meta });
    await requeueLostReport(conn, ids, `Report ${reportId} not found on Amazon (404), requested again`);
    return 'failed';
  }

  if (status.status === 'PENDING' || status.status === 'PROCESSING') {
    await setEventPending(conn, ids);
    logger.debug('Multi-day report still being built', { ...multiDayLog('check'), ...meta, status: status.status });
    return 'not_ready';
  }

  if (status.status !== 'COMPLETED') {
    logger.warn('Multi-day report FAILED on Amazon, its days are asked for one by one', { ...multiDayLog('amazon_failed'), ...meta, status: status.status });
    await retryDays(`Amazon ADV status: ${status.status}`);
    return 'failed';
  }

  const downloadUrl = status.location ?? status.url;
  if (!downloadUrl) {
    await retryDays('COMPLETED but no download URL');
    return 'failed';
  }

  try {
    const eventByDay = new Map(members.map((m) => [m.day, m.id]));
    const saved = await saveAdvRowStream(conn, details.campaign_type!, advRecordType(details), streamAdvReportRows(downloadUrl), {
      eventIdForDay: (day) => eventByDay.get(day) ?? eventId,
      marketplaceName: marketplace,
      marketplaceId,
      profileId,
    });
    const done = saved ? members.filter((m) => saved.days.has(m.day)).map((m) => m.id) : [];
    const empty = ids.filter((id) => !done.includes(id));
    if (done.length) await setEventDone(conn, done);
    if (empty.length) await setEventNoData(conn, empty);
    logger.info('Multi-day report downloaded and saved', {
      ...multiDayLog('saved'), ...meta, action: 'adv_download', rows: saved?.rows ?? 0, daysWithRows: done.length, daysWithoutRows: empty.length,
      skippedNoDate: saved?.skippedNoDate ?? 0,
    });
    return done.length ? 'saved' : 'no_data';
  } catch (err) {
    // Days already replaced stay replaced (each in its own transaction, so a dropped connection
    // rolls back only the day it was on); saving again rewrites them with the same rows.
    return tryAgain('download/save', err);
  }
}

/** `next` = handled; `skip` = not touched (malformed, no report_id, claim failed); `stop` = this seller's SP quota is spent, the rest of its SP downloads wait. */
export type DownloadOutcome = 'next' | 'skip' | 'stop';

/** What one handled download ended as: saved rows, Amazon had no data, still being built, or failed. */
export type DownloadResult = 'saved' | 'no_data' | 'not_ready' | 'failed';

/**
 * Counts of DownloadResult, filled by downloadEvent when the caller passes one (the queue loop's
 * stats line). The loop used to count every attempt as "downloaded", reports still being built
 * and failures included, which read as several times the real rate (Nov 2026).
 */
export type DownloadTally = Record<DownloadResult, number>;
export const newDownloadTally = (): DownloadTally => ({ saved: 0, no_data: 0, not_ready: 0, failed: 0 });

/**
 * Checks ONE requested report on Amazon and, when it is ready, downloads it and saves it
 * (status still processing = back to PENDING, no retry spent; SP throttle deferral; any
 * other failure written to the event). Shared by the cron downloader and the queue loop.
 * Saves run inside the savers' transactions on `conn`, so a caller must not run two of
 * these for the same connection at the same time.
 */
export async function downloadEvent(
  conn: mysql.Connection, userId: number, eventType: string, event: EventRow, afterEvents: AfterEvents,
  tally?: DownloadTally,
): Promise<DownloadOutcome> {
  let details: ParsedEventDetails;
  try { details = JSON.parse(event.event_details || '{}'); }
  catch {
    logger.error('Malformed event_details — skipping', { userId, eventId: event.id });
    await setEventFailed(conn, event.id, 'Malformed event_details JSON').catch(() => {});
    return 'skip';
  }

  if (!details.report_id) {
    logger.warn('Phase 2 event has no report_id — skipping', { userId, eventId: event.id });
    return 'skip';
  }

  // A failed claim skips this event only; the rest still run.
  try {
    await setEventInProgress(conn, event.id);
  } catch (err) {
    logger.error('Could not mark event IN_PROGRESS, skipping it this cycle', {
      userId, eventId: event.id, error: err instanceof Error ? err.message : String(err),
    });
    return 'skip';
  }

  try {
    let result: DownloadResult | null = null;
    if (eventType === SP_REPORT) {
      result = await handleSpEvent(
        conn, userId, event.id, event.event_name,
        event.marketplace_id, event.marketplace, details, afterEvents,
      );
    } else if (eventType === ADVERTISING_REPORT) {
      result = await handleAdvEvent(
        conn, userId, event.id, event.event_name,
        event.marketplace_id, event.marketplace, details,
        event.profile_id,
      );
    }
    if (tally && result) tally[result]++;
  } catch (err) {
    // SP-API throttle on getReport / getReportDocument (Amazon's 429, or our
    // limiter holding the call back; see utils/spRateLimiter). This used to
    // fall into the FAILED branch below, so every morning the 30-day orders
    // refresh lost a handful of finished reports to getReportDocument's
    // 1-per-minute quota. The report is still on Amazon's side: put the
    // event back to PENDING with its report_id and no retry spent, and let
    // the rest of this seller's SP downloads wait for a later tick (the
    // quota is per seller). Only Amazon's 429s count towards the cap.
    const throttle = eventType === SP_REPORT
      ? await deferSpThrottle(conn, err, event.id, details, {
        userId, noteContext: ' while downloading', resetToPending: true,
      })
      : null;
    if (throttle?.deferred) {
      const { fromAmazon, rl, throttled } = throttle;
      const logMeta = { userId, eventId: event.id, fromAmazon, retryInMs: rl?.retryInMs, throttled };
      if (fromAmazon) logger.warn('SP-API quota spent, this seller\'s SP downloads wait for a later cycle', logMeta);
      else logger.info('SP-API quota spent, this seller\'s SP downloads wait for a later cycle', logMeta);
      if (tally) tally.not_ready++;
      return 'stop';
    }
    if (tally) tally.failed++;

    const msg = err instanceof Error ? err.message : String(err);
    logger.error('Download handler threw', { userId, eventId: event.id, error: msg });

    // savers roll back their own transactions on error and rethrow — no manual ROLLBACK needed
    await guardedWrite('mark the failed download', async () => {
      await setEventFailed(conn!, event.id, msg.substring(0, 500));
      await logError(conn!, event.id, event.event_name, msg);
    }, { userId, eventId: event.id });
  }

  return 'next';
}

/**
 * Deferred follow-ups of a user's downloads (catalog image sync), one at a time on the
 * user's connection while it is still open; a failure is logged and never thrown.
 */
export async function runAfterEvents(afterEvents: AfterEvents, userId: number): Promise<void> {
  for (const task of afterEvents) {
    try {
      await task.run();
    } catch (err) {
      logger.warn(`${task.label} failed`, { userId, error: err instanceof Error ? err.message : String(err) });
    }
  }
}

/**
 * Keeps the first event of each multi-day report (same report_id and event name): its handler
 * takes the whole report, so handling the others too would download and save it again.
 * One-day events pass through untouched.
 */
export function onePerReport(events: EventRow[]): EventRow[] {
  const seen = new Set<string>();
  return events.filter((e) => {
    let d: ParsedEventDetails;
    try { d = JSON.parse(e.event_details || '{}'); } catch { return true; }
    if (!d.range_start || !d.report_id) return true;
    const key = `${d.report_id}|${e.event_name}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ─── Per-user downloader ──────────────────────────────────────────────────────

async function processUserDownloader(
  userId: number,
  dbName: string,
  dbHost: string,
  dbUser: string,
  dbPass: string,
): Promise<number> {
  let conn: mysql.Connection | null = null;
  const afterEvents: AfterEvents = [];
  try {
    conn = await connectUserDb(dbHost, dbUser, dbPass, dbName);

    const eventTypes = [SP_REPORT, ADVERTISING_REPORT];

    for (const eventType of eventTypes) {
      const events = onePerReport(await eventsForTick(conn, eventType, MAX_PER_USER, getPhase2Events));
      if (!events.length) continue;

      for (const event of events) {
        const outcome = await downloadEvent(conn, userId, eventType, event, afterEvents);
        if (outcome === 'stop') break;
        if (outcome === 'next') await sleep(200);
      }
    }

    await runAfterEvents(afterEvents, userId);

    return await getPendingCount(conn);

  } finally {
    await closeQuietly(conn);
  }
}

// ─── Public runner ────────────────────────────────────────────────────────────

export async function runReportDownloader(): Promise<void> {
  await runForPendingUsers({
    name: 'Downloader', action: 'downloader', workers: WORKER_COUNT, processUser: processUserDownloader,
  });
}

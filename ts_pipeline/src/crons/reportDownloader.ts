import mysql from 'mysql2/promise';
import { connectUserDb } from '../db/userDb';
import {
  getPhase2Events,
  setEventInProgress, setEventDone, setEventFailed, setEventPending, setEventNoData,
  getPendingCount,
  getSpCredentials, getAdvCredentials, logError, requeueLostReport,
} from '../db/queries';
import { getSpReportStatus, downloadSpReport } from '../api/spApi';
import { getAdvReportStatus, downloadAdvReport } from '../api/advApi';
import { saveAdvData } from '../savers/advSaver';
import { saveSpApiReport, syncProductImagesAfterReport } from '../savers/spApiSaver';
import { SP_REPORT, ADVERTISING_REPORT, EventRow, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';
import { closeQuietly } from '../utils/sql';
import { regionLabel } from '../utils/marketplaceRegion';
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
  _eventName: string,
  marketplaceId: string,
  marketplace: string,
  details: ParsedEventDetails,
  profileId?: string | null,
): Promise<DownloadResult> {
  const creds = await getAdvCredentials(conn, marketplaceId, profileId);
  if (!creds) {
    logger.warn('ADV credentials not found', { userId, eventId, marketplaceId, profileId });
    await setEventFailed(conn, eventId, 'ADV credentials not found');
    return 'failed';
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
      const events = await eventsForTick(conn, eventType, MAX_PER_USER, getPhase2Events);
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

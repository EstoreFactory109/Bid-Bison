import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import {
  getUsersWithPendingReports, getPhase2Events, getDistinctPendingProfiles,
  setEventInProgress, setEventDone, setEventFailed, setEventPending, setEventNoData,
  updateMasterPendingReports, getPendingCount, deferThrottledEvent,
  getSpCredentials, getAdvCredentials, logError,
} from '../db/queries';
import { isRateLimited, SpRateLimitedError, MAX_THROTTLE_DEFERRALS } from '../utils/spRateLimiter';
import { getSpReportStatus, downloadSpReport } from '../api/spApi';
import { getAdvReportStatus, downloadAdvReport } from '../api/advApi';
import { saveAdvData } from '../savers/advSaver';
import { saveSpApiReport, syncProductImagesAfterReport } from '../savers/spApiSaver';
import { SP_REPORT, ADVERTISING_REPORT, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { sleep, withWorkers } from '../utils/retry';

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
): Promise<void> {
  const creds = await getSpCredentials(conn, marketplaceId);
  if (!creds) {
    await setEventFailed(conn, eventId, 'SP credentials not found');
    return;
  }

  const reportId = details.report_id!;
  const status   = await getSpReportStatus(creds, marketplaceId, reportId);

  if (status.processingStatus === 'IN_QUEUE' || status.processingStatus === 'IN_PROGRESS') {
    // Still processing — undo IN_PROGRESS, wait next cycle (no retry increment)
    await setEventPending(conn, eventId);
    logger.debug('SP report still processing', { userId, eventId, reportId });
    return;
  }

  if (status.processingStatus === 'DONE' && status.reportDocumentId) {
    const raw = await downloadSpReport(creds, marketplaceId, status.reportDocumentId);
    const FE_IDS = new Set(['A19VAU5U5O7RUS','A1VC38T7YXB528','A39IBJ37TRP1C6']);
    const NA_IDS = new Set(['ATVPDKIKX0DER','A2EUQ1WTGCTBG2','A1AM78C64UM0Y8','A2Q3Y263D00KWC']);
    const region = NA_IDS.has(marketplaceId) ? 'NA' : FE_IDS.has(marketplaceId) ? 'FE' : 'EU';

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
      // After merchant listings saves, fill in any missing product images via Catalog API
      if (details.report_name?.toLowerCase() === 'get_merchant_listings_all_data') {
        syncProductImagesAfterReport(conn, creds, marketplaceId).catch(err =>
          logger.warn('Catalog image sync failed', { eventId, err }),
        );
      }
    } else {
      await setEventNoData(conn, eventId);
      logger.info('SP report returned NO_DATA', { userId, eventId });
    }
    return;
  }

  // FATAL or CANCELLED
  logger.warn('SP report FATAL/CANCELLED', {
    userId, eventId, reportId, status: status.processingStatus,
  });
  await setEventFailed(conn, eventId, `Amazon status: ${status.processingStatus}`);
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
): Promise<void> {
  const creds = await getAdvCredentials(conn, marketplaceId, profileId);
  if (!creds) {
    logger.warn('ADV credentials not found', { userId, eventId, marketplaceId, profileId });
    await setEventFailed(conn, eventId, 'ADV credentials not found');
    return;
  }

  const reportId = details.report_id!;
  const status   = await getAdvReportStatus(creds, reportId);

  if (status.status === 'PENDING' || status.status === 'PROCESSING') {
    // Still processing — undo IN_PROGRESS (no retry increment)
    await setEventPending(conn, eventId);
    logger.debug('ADV report still processing', { userId, eventId, reportId, profileId });
    return;
  }

  if (status.status === 'COMPLETED') {
    const downloadUrl = status.location ?? status.url;
    if (!downloadUrl) {
      await setEventFailed(conn, eventId, 'COMPLETED but no download URL');
      return;
    }

    const data = await downloadAdvReport(downloadUrl);

    const isSearchTerm = details.is_search_term === true || details.is_search_term === 1
      || details.is_search_term === 'true' || details.is_search_term === '1';
    const recordType = isSearchTerm ? 'search_term' : details.record_type!;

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
    } else {
      await setEventNoData(conn, eventId);
      logger.info('ADV report returned NO_DATA', { userId, eventId, profileId });
    }
    return;
  }

  // FAILED
  logger.warn('ADV report FAILED', { userId, eventId, reportId, profileId, status: status.status });
  await setEventFailed(conn, eventId, `Amazon ADV status: ${status.status}`);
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
  try {
    conn = await connectUserDb(dbHost, dbUser, dbPass, dbName);

    const eventTypes = [SP_REPORT, ADVERTISING_REPORT];

    for (const eventType of eventTypes) {
      let events: Awaited<ReturnType<typeof getPhase2Events>>;
      if (eventType === ADVERTISING_REPORT) {
        const profiles = await getDistinctPendingProfiles(conn!, eventType);
        events = (await Promise.all(profiles.map(p => getPhase2Events(conn!, eventType, MAX_PER_USER, p)))).flat();
      } else {
        events = await getPhase2Events(conn, eventType, MAX_PER_USER);
      }
      if (!events.length) continue;

      for (const event of events) {
        let details: ParsedEventDetails;
        try { details = JSON.parse(event.event_details || '{}'); }
        catch {
          logger.error('Malformed event_details — skipping', { userId, eventId: event.id });
          await setEventFailed(conn, event.id, 'Malformed event_details JSON').catch(() => {});
          continue;
        }

        if (!details.report_id) {
          logger.warn('Phase 2 event has no report_id — skipping', { userId, eventId: event.id });
          continue;
        }

        await setEventInProgress(conn, event.id);

        try {
          if (eventType === SP_REPORT) {
            await handleSpEvent(
              conn, userId, event.id, event.event_name,
              event.marketplace_id, event.marketplace, details,
            );
          } else if (eventType === ADVERTISING_REPORT) {
            await handleAdvEvent(
              conn, userId, event.id, event.event_name,
              event.marketplace_id, event.marketplace, details,
              event.profile_id,
            );
          }
        } catch (err) {
          // SP-API throttle on getReport / getReportDocument (Amazon's 429, or our
          // limiter holding the call back; see utils/spRateLimiter). This used to
          // fall into the FAILED branch below, so every morning the 30-day orders
          // refresh lost a handful of finished reports to getReportDocument's
          // 1-per-minute quota. The report is still on Amazon's side: put the
          // event back to PENDING with its report_id and no retry spent, and let
          // the rest of this seller's SP downloads wait for a later tick (the
          // quota is per seller). Only Amazon's 429s count towards the cap.
          if (eventType === SP_REPORT && isRateLimited(err)) {
            const rl         = err instanceof SpRateLimitedError ? err : null;
            const fromAmazon = rl ? rl.fromAmazon : true;
            const throttled  = (Number(details.throttled) || 0) + (fromAmazon ? 1 : 0);
            if (throttled <= MAX_THROTTLE_DEFERRALS) {
              try {
                if (fromAmazon) {
                  details.throttled = throttled;
                  await deferThrottledEvent(conn, event.id, details,
                    `throttled by Amazon (429) ${throttled}x while downloading, waiting for quota`);
                } else {
                  await setEventPending(conn, event.id);
                }
              } catch (deferErr) {
                logger.error('Could not defer throttled event', { userId, eventId: event.id, error: String(deferErr) });
              }
              const logMeta = { userId, eventId: event.id, fromAmazon, retryInMs: rl?.retryInMs, throttled };
              if (fromAmazon) logger.warn('SP-API quota spent, this seller\'s SP downloads wait for a later cycle', logMeta);
              else logger.info('SP-API quota spent, this seller\'s SP downloads wait for a later cycle', logMeta);
              break;
            }
          }

          const msg = err instanceof Error ? err.message : String(err);
          logger.error('Download handler threw', { userId, eventId: event.id, error: msg });

          // savers roll back their own transactions on error and rethrow — no manual ROLLBACK needed
          try {
            await setEventFailed(conn, event.id, msg.substring(0, 500));
            await logError(conn, event.id, event.event_name, msg);
          } catch (cleanupErr) {
            logger.error('Cleanup after error also failed', {
              userId, eventId: event.id, error: String(cleanupErr),
            });
          }
        }

        await sleep(200);
      }
    }

    return await getPendingCount(conn);

  } finally {
    if (conn) await conn.end();
  }
}

// ─── Public runner ────────────────────────────────────────────────────────────

export async function runReportDownloader(): Promise<void> {
  logger.info('Downloader cycle started', { action: 'downloader_start' });

  const masterPool = getMasterPool();
  let users: Awaited<ReturnType<typeof getUsersWithPendingReports>>;

  try {
    users = await getUsersWithPendingReports(masterPool);
  } catch (err) {
    logger.error('Failed to fetch users from master DB', {
      action: 'downloader_start', error: String(err),
    });
    return;
  }

  if (!users.length) {
    logger.info('No users with pending reports', { action: 'downloader_start' });
    return;
  }

  const masterHost = process.env.DB_HOST     || '';
  const masterUser = process.env.DB_USER     || '';
  const masterPass = process.env.DB_PASSWORD || '';

  logger.info('Downloader dispatching workers', {
    users: users.length, workers: WORKER_COUNT,
  });

  await withWorkers(users, WORKER_COUNT, async (user) => {
    const dbHost = user.hostname || masterHost;
    const dbUser = user.username || masterUser;
    const dbPass = user.password || masterPass;

    try {
      const pendingCount = await processUserDownloader(
        user.id, user.db_name, dbHost, dbUser, dbPass,
      );
      await updateMasterPendingReports(masterPool, user.id, pendingCount);
    } catch (err) {
      logger.error('Downloader failed for user', {
        userId: user.id, db: user.db_name, error: String(err),
      });
    }
  });

  logger.info('Downloader cycle complete', { action: 'downloader_done', users: users.length });
}

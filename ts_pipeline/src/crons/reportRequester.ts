import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import {
  getUsersWithPendingReports, resetStuckEvents, hasInProgressEvent,
  getPhase1Events, getDistinctPendingProfiles, saveReportId, setEventFailed, setEventNoData,
  bumpRetryKeepPending,
  updateMasterPendingReports, getPendingCount, getSpCredentials, getAdvCredentials, logError,
} from '../db/queries';
import { createSpReport } from '../api/spApi';
import { createAdvReport, buildAdvReportBody } from '../api/advApi';
import { SP_REPORT, ADVERTISING_REPORT, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { sleep, withWorkers } from '../utils/retry';

const MAX_PER_USER     = Number(process.env.MAX_EVENTS_PER_USER_REQUESTER)     || 50;
const MAX_SP_PER_USER  = Number(process.env.MAX_SP_EVENTS_PER_USER_REQUESTER)  || 10; // SP API burst limit ~15
const WORKER_COUNT     = Number(process.env.REQUESTER_WORKERS)                 || 10;
// A transient failure (5xx / timeout / 425) must not retry forever. Once an event has
// been attempted this many times it is marked FAILED instead of left PENDING, so it
// stops looping and stops inflating users.pending_reports. Aligned with the
// retry_count < 3 gate in getPhase1/2Events.
const MAX_TRANSIENT_ATTEMPTS = Number(process.env.MAX_TRANSIENT_ATTEMPTS) || 3;

async function processUserRequester(
  userId: number,
  dbName: string,
  dbHost: string,
  dbUser: string,
  dbPass: string,
): Promise<number> {
  let conn: mysql.Connection | null = null;
  try {
    conn = await connectUserDb(dbHost, dbUser, dbPass, dbName);

    // Watchdog: reset stuck IN_PROGRESS events (>30 min)
    const stuckMinutes = Number(process.env.STUCK_THRESHOLD_MINUTES ?? 30);
    const reset = await resetStuckEvents(conn, undefined, stuckMinutes);
    if (reset > 0) {
      logger.warn('Reset stuck events', { userId, action: 'watchdog', count: reset });
    }

    // Collect all PENDING events with no report_id (status=0) across both event types
    const eventTypes = [SP_REPORT, ADVERTISING_REPORT];
    let totalRequested = 0;

    for (const eventType of eventTypes) {
      if (await hasInProgressEvent(conn, eventType)) {
        logger.debug('Skipping event type — already IN_PROGRESS', { userId, eventType });
        continue;
      }

      const limit = eventType === SP_REPORT ? MAX_SP_PER_USER : MAX_PER_USER;

      let events: Awaited<ReturnType<typeof getPhase1Events>>;
      if (eventType === ADVERTISING_REPORT) {
        const profiles = await getDistinctPendingProfiles(conn!, eventType);
        events = (await Promise.all(profiles.map(p => getPhase1Events(conn!, eventType, limit, p)))).flat();
      } else {
        events = await getPhase1Events(conn, eventType, limit);
      }
      if (!events.length) continue;

      for (const event of events) {
        let details: ParsedEventDetails;
        try { details = JSON.parse(event.event_details || '{}'); }
        catch { await setEventFailed(conn, event.id, 'Malformed event_details JSON'); continue; }

        try {
          if (eventType === SP_REPORT) {
            if (!details.report_name || !details.data_start_time || !details.data_end_time) {
              logger.warn('SP event missing required fields', { userId, eventId: event.id });
              await setEventFailed(conn, event.id, 'Missing required fields in event_details');
              continue;
            }

            const creds = await getSpCredentials(conn, event.marketplace_id);
            if (!creds) {
              logger.warn('SP credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id });
              await setEventFailed(conn, event.id, 'SP credentials not found');
              continue;
            }

            const reportId = await createSpReport(
              creds,
              event.marketplace_id,
              details.report_name.toUpperCase(),
              details.data_start_time,
              details.data_end_time,
            );

            details.report_id = reportId;
            await saveReportId(conn, event.id, details);
            totalRequested++;

            logger.info('SP report requested', {
              userId, eventId: event.id, action: 'sp_request',
              reportType: details.report_name, reportId,
            });

          } else if (eventType === ADVERTISING_REPORT) {
            if (!details.campaign_type || !details.record_type || !details.data_start_time || !details.data_end_time) {
              logger.warn('ADV event missing required fields', { userId, eventId: event.id });
              await setEventFailed(conn, event.id, 'Missing required fields in event_details');
              continue;
            }

            const creds = await getAdvCredentials(conn, event.marketplace_id, event.profile_id);
            if (!creds) {
              logger.warn('ADV credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id, profileId: event.profile_id });
              await setEventFailed(conn, event.id, 'ADV credentials not found');
              continue;
            }

            // Explicit coercion — Python seeder may store 1, '1', or true
            const isSearchTerm = details.is_search_term === true || details.is_search_term === 1
              || details.is_search_term === 'true' || details.is_search_term === '1';
            const recordType = isSearchTerm ? 'search_term' : details.record_type!;

            const body = buildAdvReportBody(
              details.campaign_type,
              recordType,
              details.data_start_time,
              details.data_end_time,
            );
            if (!body) {
              logger.warn('Could not build ADV report body', {
                userId, eventId: event.id,
                campaignType: details.campaign_type, recordType: details.record_type,
              });
              await setEventFailed(conn, event.id, 'Unknown campaign_type/record_type combination');
              continue;
            }

            const reportId = await createAdvReport(creds, body);
            details.report_id = reportId;
            await saveReportId(conn, event.id, details);
            totalRequested++;

            logger.info('ADV report requested', {
              userId, eventId: event.id, action: 'adv_request',
              profileId: event.profile_id,
              campaignType: details.campaign_type, recordType: details.record_type, reportId,
            });
          }

          // SP API: 0.0222 req/sec sustained → min 2s between requests to avoid quota
          // ADV API: more generous, 500ms is fine — but using 2s for all to be safe
          await sleep(eventType === SP_REPORT ? 2000 : 500);

        } catch (err) {
          const msg    = err instanceof Error ? err.message : String(err);
          const status = (err as { response?: { status?: number } })?.response?.status;
          const body   = (err as { response?: { data?: unknown } })?.response?.data;

          // 429 — rate limit exhausted: stop processing this event type entirely,
          // don't hammer Amazon with remaining events in the loop
          if (status === 429) {
            logger.warn('Rate limit hit — stopping this event type for this cycle', {
              userId, eventId: event.id, eventType,
            });
            break;
          }

          const bodyStr = JSON.stringify(body ?? '').toLowerCase();

          // "Ad type not supported on this profile" — Amazon returns 400/401 with
          // a body that references adProduct + not available/enabled/access.
          // These are NOT real errors: the account simply doesn't run that ad type.
          // Mark NO_DATA (not FAILED) so the UI shows nothing rather than a gap,
          // and the seeder doesn't re-queue them every day indefinitely.
          const isUnsupportedAdType =
            eventType === ADVERTISING_REPORT && (
              bodyStr.includes('does not have access to adproduct') ||
              bodyStr.includes('adproduct is not available')        ||
              bodyStr.includes('adproduct not available')           ||
              (bodyStr.includes('adproduct') && bodyStr.includes('not enabled')) ||
              bodyStr.includes('not enabled for this profile')
            );

          // A 4xx (except 429 handled above, and the unsupported-ad-type 400/401 handled
          // as NO_DATA below) means Amazon rejected the *request* — a malformed report
          // config, unknown reportTypeId, revoked token, etc. These never self-heal, so
          // they must be marked FAILED, not retried forever. Previously only a handful of
          // 400-body substrings were treated as permanent; a bare 400 (e.g. an SP snapshot
          // report sent a date range) fell through to the transient branch and looped
          // indefinitely, spamming user_system_event_log and pinning pending_reports.
          const isClientError = typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && status !== 425;
          const isPermanent =
            isClientError ||
            msg.includes('not authorized')        || msg.includes('invalid_client') ||
            msg.includes('invalid_grant')         || msg.includes('token has been revoked') ||
            msg.includes('Profile not found')     || msg.includes('reportTypeId is unknown') ||
            bodyStr.includes('reporttypeid is unknown') ||
            bodyStr.includes('invalid groupby')         ||
            bodyStr.includes('configuration invalid')   ||
            bodyStr.includes('includes invalid values'); // invalid column or groupby value

          const detail = `${status ?? ''}: ${JSON.stringify(body ?? msg).substring(0, 300)}`;

          if (isUnsupportedAdType) {
            // Expected — account doesn't use this ad type; not a pipeline failure
            logger.info('ADV ad type not supported on profile — marking NO_DATA', {
              userId, eventId: event.id,
              campaignType: details.campaign_type,
              amazonResponse: JSON.stringify(body).substring(0, 300),
            });
            await setEventNoData(conn, event.id);
          } else if (isPermanent) {
            // Log Amazon's actual response body to diagnose the real reason
            logger.error('Permanent error — marking FAILED', {
              userId, eventId: event.id, status, error: msg,
              amazonResponse: JSON.stringify(body).substring(0, 500),
            });
            await setEventFailed(conn, event.id, detail);
          } else {
            // Genuinely transient (5xx, timeout, 425 too-early) — retry, but BOUNDED so a
            // persistent failure can't loop forever. Bump attempt count; give up (FAILED)
            // once it reaches MAX_TRANSIENT_ATTEMPTS.
            const attempts = (event.retry_count ?? 0) + 1;
            if (attempts >= MAX_TRANSIENT_ATTEMPTS) {
              logger.error('Transient error — giving up after cap, marking FAILED', {
                userId, eventId: event.id, status, attempts, error: msg,
                amazonResponse: JSON.stringify(body ?? '').substring(0, 500),
              });
              await setEventFailed(conn, event.id, `transient, gave up after ${attempts}: ${detail}`);
            } else {
              logger.warn('Transient error — bumping retry, leaving PENDING', {
                userId, eventId: event.id, status, attempts, error: msg,
                amazonResponse: JSON.stringify(body ?? '').substring(0, 500),
              });
              await bumpRetryKeepPending(conn, event.id, `transient ${detail}`.substring(0, 300));
            }
          }

          try {
            await logError(conn, event.id, event.event_name, `${msg} | ${bodyStr.substring(0, 300)}`);
          } catch { /* ignore log failures */ }
        }
      }
    }

    return await getPendingCount(conn);

  } finally {
    if (conn) await conn.end();
  }
}

export async function runReportRequester(): Promise<void> {
  logger.info('Requester cycle started', { action: 'requester_start' });

  const masterPool = getMasterPool();
  let users: Awaited<ReturnType<typeof getUsersWithPendingReports>>;

  try {
    users = await getUsersWithPendingReports(masterPool);
  } catch (err) {
    logger.error('Failed to fetch users from master DB', {
      action: 'requester_start', error: String(err),
    });
    return;
  }

  if (!users.length) {
    logger.info('No users with pending reports', { action: 'requester_start' });
    return;
  }

  const masterHost = process.env.DB_HOST     || '';
  const masterUser = process.env.DB_USER     || '';
  const masterPass = process.env.DB_PASSWORD || '';

  logger.info('Requester dispatching workers', {
    users: users.length, workers: WORKER_COUNT,
  });

  await withWorkers(users, WORKER_COUNT, async (user) => {
    const dbHost = user.hostname || masterHost;
    const dbUser = user.username || masterUser;
    const dbPass = user.password || masterPass;

    try {
      const pendingCount = await processUserRequester(
        user.id, user.db_name, dbHost, dbUser, dbPass,
      );
      await updateMasterPendingReports(masterPool, user.id, pendingCount);
    } catch (err) {
      logger.error('Requester failed for user', {
        userId: user.id, db: user.db_name, error: String(err),
      });
    }
  });

  logger.info('Requester cycle complete', { action: 'requester_done', users: users.length });
}

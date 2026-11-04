import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import {
  getUsersWithPendingReports, resetStuckEvents,
  getPhase1Events, getDistinctPendingProfiles, saveReportId, setEventFailed, setEventNoData, flagAdvProfileAccessLost, clearAdvProfileAccessFlag,
  bumpRetryKeepPending, failPendingReportType, deferThrottledEvent,
  getSpReportAccess, saveSpReportAccess,
  updateMasterPendingReports, getPendingCount, getSpCredentials, getAdvCredentials, logError,
} from '../db/queries';
import { createSpReport } from '../api/spApi';
import { createAdvReport, buildAdvReportBody } from '../api/advApi';
import { evictLwaToken } from '../api/lwaAuth';
import { SP_REPORT, ADVERTISING_REPORT, ParsedEventDetails, SpCredentials } from '../types';
import { logger } from '../utils/logger';
import { sleep, withWorkers } from '../utils/retry';
import { extractDuplicateReportId, spReportForbiddenMessage } from '../utils/amazonErrors';
import { isRateLimited, SpRateLimitedError, MAX_THROTTLE_DEFERRALS } from '../utils/spRateLimiter';
import {
  ReportAccessMap, parseAccessMap, serializeAccessMap, tokenFingerprint,
  shouldAskAmazon, recordDenial, clearDenial, accessDeniedNote,
} from '../utils/spReportAccess';
import { isProfileAccessLost } from '../utils/advAccess';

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

    // user_credentials.report_access_denied per SP credential, read once per run.
    // null = the column is not on this tenant yet (backend not booted since it
    // was added): carry on exactly as before, just without remembering.
    const accessCache = new Map<number, ReportAccessMap | null>();
    const loadAccess = async (credentialId: number): Promise<ReportAccessMap | null> => {
      if (!accessCache.has(credentialId)) {
        const raw = await getSpReportAccess(conn!, credentialId).catch((err) => {
          logger.warn('Could not read report_access_denied', { userId, credentialId, error: String(err) });
          return undefined;
        });
        accessCache.set(credentialId, raw === undefined ? null : parseAccessMap(raw));
      }
      return accessCache.get(credentialId) ?? null;
    };
    const storeAccess = async (credentialId: number, map: ReportAccessMap): Promise<void> => {
      accessCache.set(credentialId, map);
      await saveSpReportAccess(conn!, credentialId, serializeAccessMap(map)).catch((err) => {
        logger.warn('Could not save report_access_denied', { userId, credentialId, error: String(err) });
      });
    };

    // Collect all PENDING events with no report_id (status=0) across both event types
    const eventTypes = [SP_REPORT, ADVERTISING_REPORT];
    let totalRequested = 0;

    for (const eventType of eventTypes) {
      // There used to be a hasInProgressEvent() gate here that skipped the whole
      // event type whenever ANY row of it was IN_PROGRESS. Only the downloader sets
      // IN_PROGRESS (for the seconds-to-minutes it spends on one report), it fires
      // on the same minute as this cron (*/5 vs */10) and walks users in the same
      // order — so for a busy account the requester found a row IN_PROGRESS on
      // almost every tick and requested nothing, and freshly seeded dates sat
      // PENDING for half a day. The two crons never touch the same rows (phase 1 =
      // no report_id, phase 2 = has one), so there is nothing to guard against.

      const limit = eventType === SP_REPORT ? MAX_SP_PER_USER : MAX_PER_USER;
      // Profiles Amazon throttled (429) this cycle — skipped for the rest of it
      // without stopping every OTHER profile's requests the way a `break` did.
      const throttledProfiles = new Set<string>();
      // SP report types Amazon refused (401/403) this cycle, as event_name|marketplace.
      // Their siblings are failed in one UPDATE, but are still in `events` below.
      const refusedSpReports = new Set<string>();
      // SP report types whose OWN request limit is spent this cycle (e.g. Sales
      // and Traffic: 3 per 5 minutes). Other report types can still go.
      const throttledSpReportTypes = new Set<string>();

      let events: Awaited<ReturnType<typeof getPhase1Events>>;
      if (eventType === ADVERTISING_REPORT) {
        const profiles = await getDistinctPendingProfiles(conn!, eventType);
        events = (await Promise.all(profiles.map(p => getPhase1Events(conn!, eventType, limit, p)))).flat();
      } else {
        events = await getPhase1Events(conn, eventType, limit);
      }
      if (!events.length) continue;

      for (const event of events) {
        let advCredId: number | null = null;
        const profileKey = event.profile_id ? String(event.profile_id) : '';
        if (profileKey && throttledProfiles.has(profileKey)) continue;
        if (refusedSpReports.has(`${event.event_name}|${event.marketplace_id}`)) continue;
        if (eventType === SP_REPORT && throttledSpReportTypes.has((event.event_name ?? '').toUpperCase())) continue;

        let details: ParsedEventDetails;
        try { details = JSON.parse(event.event_details || '{}'); }
        catch { await setEventFailed(conn, event.id, 'Malformed event_details JSON'); continue; }

        let spCreds: SpCredentials | null = null;

        try {
          if (eventType === SP_REPORT) {
            if (!details.report_name || !details.data_start_time || !details.data_end_time) {
              logger.warn('SP event missing required fields', { userId, eventId: event.id });
              await setEventFailed(conn, event.id, 'Missing required fields in event_details');
              continue;
            }

            const creds = await getSpCredentials(conn, event.marketplace_id);
            spCreds = creds;
            if (!creds) {
              logger.warn('SP credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id });
              await setEventFailed(conn, event.id, 'SP credentials not found');
              continue;
            }

            // A report type Amazon already refused for THIS connection is not
            // re-sent until its recheck time, or until the seller reconnects
            // (new refresh token). Its events fail with the same marker, so the
            // refusal stays visible every day without costing a request.
            const reportType = details.report_name.toUpperCase();
            const tokenFp    = tokenFingerprint(creds.refresh_token);
            const access     = await loadAccess(creds.id);
            const denied     = access?.[reportType];
            const nowSec     = Math.floor(Date.now() / 1000);
            if (denied && !shouldAskAmazon(denied, tokenFp, nowSec)) {
              refusedSpReports.add(`${event.event_name}|${event.marketplace_id}`);
              const note = accessDeniedNote(spReportForbiddenMessage(reportType, denied.status), denied.amazon, true);
              const failed = await failPendingReportType(conn, SP_REPORT, event.event_name, event.marketplace_id, note)
                .catch(async () => { await setEventFailed(conn!, event.id, note); return 1; });
              logger.info('SP report type refused earlier with this connection, not re-sent', {
                userId, eventId: event.id, reportType, marketplaceId: event.marketplace_id,
                eventsFailed: failed, deniedSince: denied.first_denied_at, nextCheckAt: denied.next_check_at,
              });
              continue;
            }

            const reportId = await createSpReport(
              creds,
              event.marketplace_id,
              reportType,
              details.data_start_time,
              details.data_end_time,
            );

            details.report_id = reportId;
            delete details.throttled;
            await saveReportId(conn, event.id, details);
            totalRequested++;

            // Amazon accepts it now (role granted and seller re-authorized).
            if (denied && access) {
              await storeAccess(creds.id, clearDenial(access, reportType));
              logger.info('SP report type accepted again, cleared report_access_denied', {
                userId, eventId: event.id, reportType, marketplaceId: event.marketplace_id,
              });
            }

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
            advCredId = creds ? Number(creds.id) : null;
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
            // Amazon took it, so the login has access (again): lift a profile-access flag.
            if (advCredId) await clearAdvProfileAccessFlag(conn, advCredId);
            details.report_id = reportId;
            await saveReportId(conn, event.id, details);
            totalRequested++;

            logger.info('ADV report requested', {
              userId, eventId: event.id, action: 'adv_request',
              profileId: event.profile_id,
              campaignType: details.campaign_type, recordType: details.record_type, reportId,
            });
          }

          // SP API: the real pacing is the per-seller createReport bucket in
          // utils/spRateLimiter (0.0167 req/s, burst 15); this gap only spreads
          // the burst out. ADV API: more generous, 500ms is fine.
          await sleep(eventType === SP_REPORT ? 2000 : 500);

        } catch (err) {
          const msg    = err instanceof Error ? err.message : String(err);
          const status = (err as { response?: { status?: number } })?.response?.status;
          const body   = (err as { response?: { data?: unknown } })?.response?.data;

          // 429 — rate limit exhausted. Ads quotas are per profile: stop only the
          // throttled profile.
          if (eventType === ADVERTISING_REPORT && status === 429) {
            if (profileKey) {
              throttledProfiles.add(profileKey);
              logger.warn('Rate limit hit — skipping this profile for the rest of this cycle', {
                userId, eventId: event.id, eventType, profileId: profileKey,
              });
              continue;
            }
            logger.warn('Rate limit hit — stopping this event type for this cycle', {
              userId, eventId: event.id, eventType,
            });
            break;
          }

          // SP-API throttle: Amazon's 429, or our own limiter holding the call
          // back (utils/spRateLimiter; nothing was sent). Not a failure: the
          // event stays PENDING with retry_count untouched. SP-API quotas are per
          // seller, so this seller's remaining SP events wait for a later tick,
          // unless only this report type's own limit is spent. Only Amazon's
          // 429s are counted on the event; past MAX_THROTTLE_DEFERRALS of them it
          // falls through to the bounded transient handling below, so nothing is
          // deferred forever.
          if (eventType === SP_REPORT && isRateLimited(err)) {
            const rl         = err instanceof SpRateLimitedError ? err : null;
            const fromAmazon = rl ? rl.fromAmazon : true;
            const throttled  = (Number(details.throttled) || 0) + (fromAmazon ? 1 : 0);
            if (throttled <= MAX_THROTTLE_DEFERRALS) {
              if (fromAmazon) {
                details.throttled = throttled;
                await deferThrottledEvent(conn, event.id, details,
                  `throttled by Amazon (429) ${throttled}x, waiting for quota`);
              }
              const logMeta = {
                userId, eventId: event.id, eventType, reportType: details.report_name,
                fromAmazon, retryInMs: rl?.retryInMs, throttled,
              };
              if (rl?.scope === 'reportType') {
                throttledSpReportTypes.add((event.event_name ?? '').toUpperCase());
                logger.info('SP report type at its own request limit, the rest of it waits for a later cycle', logMeta);
                continue;
              }
              if (fromAmazon) logger.warn('SP-API quota spent, this seller\'s SP requests wait for a later cycle', logMeta);
              else logger.info('SP-API quota spent, this seller\'s SP requests wait for a later cycle', logMeta);
              break;
            }
            logger.warn('SP-API throttled past the deferral cap, handling as a transient failure', {
              userId, eventId: event.id, throttled,
            });
          }

          // 425 — Amazon Ads v3 says an identical report (same configuration and
          // date range) is already being built, and names it. That report is the
          // one we asked for: adopt its id so the downloader collects it. Retrying
          // could never succeed until the original finished, and after three
          // retries the event was marked FAILED with the data never fetched.
          //
          // Where the twin comes from: 'SP Product Ads' and 'SP Advertised ASINs'
          // are two scheduler rows that build the SAME spAdvertisedProduct request
          // (same columns, same table) for every date; the second of each pair is
          // requested a few seconds after the first, while Amazon is still on it.
          // A retry after a request that timed out on our side but reached Amazon
          // lands here too.
          if (status === 425 && eventType === ADVERTISING_REPORT) {
            const existingId = extractDuplicateReportId(body);
            if (existingId) {
              details.report_id = existingId;
              await saveReportId(conn, event.id, details);
              totalRequested++;
              logger.info('ADV report request is a duplicate — adopting the in-flight report', {
                userId, eventId: event.id, action: 'adv_request_duplicate',
                profileId: event.profile_id,
                campaignType: details.campaign_type, recordType: details.record_type,
                reportId: existingId,
              });
              continue;
            }
            // No id in the body: fall through to the bounded, backed-off retry below.
          }

          // SP-API 401/403 — Amazon refuses this report TYPE for this seller (see
          // spReportForbiddenMessage). Every sibling event of the same report and
          // marketplace would get the same answer, so fail them together with an
          // actionable note instead of one by one.
          //
          // A 401 from the LWA token endpoint (invalid_client) is NOT this: it is
          // the connection itself, and is handled as permanent below.
          const fromLwa = String((err as { config?: { url?: string } })?.config?.url ?? '').includes('/auth/o2/token');
          if (eventType === SP_REPORT && (status === 401 || status === 403) && !fromLwa) {
            refusedSpReports.add(`${event.event_name}|${event.marketplace_id}`);
            // Drop the cached LWA token so the next attempt (tomorrow's re-seed)
            // cannot be refused over a stale token rather than the role.
            if (spCreds) evictLwaToken(spCreds.client_id, spCreds.refresh_token);
            const reportType = (details.report_name ?? event.event_name ?? '').toUpperCase();
            const advice  = spReportForbiddenMessage(reportType, status);
            const amazon  = JSON.stringify(body ?? msg).substring(0, 300);
            const note    = accessDeniedNote(advice, amazon, false);
            // Remember the refusal on the credential: the backend reads it to tell
            // the seller, and the requester stops re-sending until the recheck
            // time or a reconnect (see utils/spReportAccess.ts).
            if (spCreds) {
              const access = await loadAccess(spCreds.id);
              if (access) {
                await storeAccess(spCreds.id, recordDenial(access, reportType, {
                  status, tokenFp: tokenFingerprint(spCreds.refresh_token),
                  nowSec: Math.floor(Date.now() / 1000), amazon,
                }));
              }
            }
            const failed  = await failPendingReportType(conn, SP_REPORT, event.event_name, event.marketplace_id, note)
              .catch(async () => { await setEventFailed(conn!, event.id, note); return 1; });
            logger.error('SP-API refused report type — failing its pending events', {
              userId, eventId: event.id, status, reportType,
              marketplaceId: event.marketplace_id, eventsFailed: failed,
              advice, amazonResponse: amazon,
            });
            try { await logError(conn, event.id, event.event_name, note); } catch { /* ignore */ }
            continue;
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

          // The connected login lost access to the ad profile: every report fails until the
          // seller reconnects, so flag the credential (the app shows its reconnect prompt).
          if (eventType === ADVERTISING_REPORT && advCredId && isProfileAccessLost(status, body ?? msg)) {
            const flagged = await flagAdvProfileAccessLost(conn, advCredId).catch(() => false);
            if (flagged) {
              logger.warn('ADV profile access lost, seller must reconnect', {
                userId, eventId: event.id, profileId: event.profile_id, credentialId: advCredId,
              });
            }
          }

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

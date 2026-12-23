import mysql from 'mysql2/promise';
import { connectUserDb } from '../db/userDb';
import {
  resetStuckEvents,
  getPhase1Events, saveReportId, setEventFailed, setEventNoData, flagAdvProfileAccessLost, clearAdvProfileAccessFlag,
  bumpRetryKeepPending, failPendingReportType, saveChunkReportId, requeueAsSingleDays, bumpRetryOrFail, type EventIds,
  getSpReportAccess, saveSpReportAccess,
  getPendingCount, getSpCredentials, getAdvCredentials, logError,
} from '../db/queries';
import { createSpReport } from '../api/spApi';
import { createAdvReport, buildAdvReportBody } from '../api/advApi';
import { evictLwaToken } from '../api/lwaAuth';
import { SP_REPORT, ADVERTISING_REPORT, EventRow, ParsedEventDetails, SpCredentials } from '../types';
import { isEsfLinked } from '../utils/esfLinked';
import { advRetentionDays, beyondAdvRetention } from '../utils/advRetention';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';
import { closeQuietly } from '../utils/sql';
import { extractDuplicateReportId, spReportForbiddenMessage } from '../utils/amazonErrors';
import { eventsForTick, advRecordType, deferSpThrottle, guardedWrite, runForPendingUsers } from './shared';
import {
  ReportAccessMap, parseAccessMap, serializeAccessMap, tokenFingerprint,
  shouldAskAmazon, recordDenial, clearDenial, accessDeniedNote,
} from '../utils/spReportAccess';
import { isProfileAccessLost } from '../utils/advAccess';
import { multiDayLog } from '../utils/advMultiDay';

const MAX_PER_USER     = Number(process.env.MAX_EVENTS_PER_USER_REQUESTER)     || 50;
const MAX_SP_PER_USER  = Number(process.env.MAX_SP_EVENTS_PER_USER_REQUESTER)  || 10; // SP API burst limit ~15
const WORKER_COUNT     = Number(process.env.REQUESTER_WORKERS)                 || 10;
// A transient failure (5xx / timeout / 425) must not retry forever. Once an event has
// been attempted this many times it is marked FAILED instead of left PENDING, so it
// stops looping and stops inflating users.pending_reports. Aligned with the
// retry_count < 3 gate in getPhase1/2Events.
const MAX_TRANSIENT_ATTEMPTS = Number(process.env.MAX_TRANSIENT_ATTEMPTS) || 3;

/** Per-user state one requester pass shares across its events (one set per event type). */
export interface RequestCtx {
  conn: mysql.Connection;
  userId: number;
  loadAccess: (credentialId: number) => Promise<ReportAccessMap | null>;
  storeAccess: (credentialId: number, map: ReportAccessMap) => Promise<void>;
  /** Profiles Amazon throttled (429) in this pass: skipped for the rest of it. */
  throttledProfiles: Set<string>;
  /** SP report types Amazon refused (401/403) in this pass, as event_name|marketplace. */
  refusedSpReports: Set<string>;
  /** SP report types whose own request limit is spent in this pass. */
  throttledSpReportTypes: Set<string>;
  /** Reports requested (or adopted) in this pass. */
  requested: number;
}

/**
 * What requesting one event led to: `requested` (Amazon took it; the cron paces the next
 * one), `next` (handled or skipped, go on), `stop` (this event type is done for this pass:
 * the seller's SP quota is spent, or an Ads 429 with no profile).
 */
export type RequestOutcome = 'requested' | 'next' | 'stop';

/**
 * Requests ONE pending event's report from Amazon, with every error rule of the requester
 * (429 per profile, SP throttle deferral, 425 duplicate adoption, SP 401/403 refusal of a
 * report type, profile access lost, unsupported ad type, permanent and bounded transient
 * failures). Shared by the cron requester (one event at a time) and the queue loop (many
 * at once). Never throws for an event: every failure is written to the event.
 */
export async function requestEvent(
  ctx: RequestCtx, eventType: string, event: EventRow, chunk?: readonly EventRow[],
): Promise<RequestOutcome> {
  const { conn, userId, loadAccess, storeAccess, throttledProfiles, refusedSpReports, throttledSpReportTypes } = ctx;
  let advCredId: number | null = null;
  // A multi-day Ads report (utils/advMultiDay.ts): `chunk` holds every day event it covers, the
  // first being `event`. One request for all of them, and every outcome below is written to all
  // of them (`ids`). Without a chunk this is the one-day request it always was.
  const group = eventType === ADVERTISING_REPORT && chunk?.length ? [...chunk] : null;
  let ids: EventIds = group ? group.map((e) => e.id) : event.id;
  const profileKey = event.profile_id ? String(event.profile_id) : '';
  if (profileKey && throttledProfiles.has(profileKey)) return 'next';
  if (refusedSpReports.has(`${event.event_name}|${event.marketplace_id}`)) return 'next';
  if (eventType === SP_REPORT && throttledSpReportTypes.has((event.event_name ?? '').toUpperCase())) return 'next';

  const meta = { userId, eventId: event.id };
  let details: ParsedEventDetails;
  try { details = JSON.parse(event.event_details || '{}'); }
  catch {
    await guardedWrite('mark malformed event FAILED', () => setEventFailed(conn!, event.id, 'Malformed event_details JSON'), meta);
    return 'next';
  }

  let spCreds: SpCredentials | null = null;

  try {
    if (eventType === SP_REPORT) {
      if (!details.report_name || !details.data_start_time || !details.data_end_time) {
        logger.warn('SP event missing required fields', { userId, eventId: event.id });
        await setEventFailed(conn, event.id, 'Missing required fields in event_details');
        return 'next';
      }

      const creds = await getSpCredentials(conn, event.marketplace_id);
      spCreds = creds;
      if (!creds) {
        logger.warn('SP credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id });
        await setEventFailed(conn, event.id, 'SP credentials not found');
        return 'next';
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
          .catch(async () => { await guardedWrite('mark event FAILED', () => setEventFailed(conn!, event.id, note), meta); return 1; });
        logger.info('SP report type refused earlier with this connection, not re-sent', {
          userId, eventId: event.id, reportType, marketplaceId: event.marketplace_id,
          eventsFailed: failed, deniedSince: denied.first_denied_at, nextCheckAt: denied.next_check_at,
        });
        return 'next';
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
      ctx.requested++;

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
        await setEventFailed(conn, ids, 'Missing required fields in event_details');
        return 'next';
      }

      // A day Amazon no longer keeps (Sponsored Brands: 60 days) can only be refused: failed
      // here, no request spent on it. In a multi-day report only those days are left out.
      const today = new Date().toISOString().slice(0, 10);
      const retentionNote = `Older than Amazon keeps ${details.campaign_type} report data (${advRetentionDays(details.campaign_type)} days), not requested`;
      let range = { start: details.data_start_time, end: details.data_end_time };
      if (group) {
        const kept = group.filter((e) => !beyondAdvRetention(details.campaign_type, advDayOf(e), today));
        const gone = group.filter((e) => !kept.includes(e)).map((e) => e.id);
        if (gone.length) {
          await setEventFailed(conn, gone, retentionNote);
          logger.info('Multi-day report: days older than Amazon keeps left out', {
            ...multiDayLog('retention'), userId, eventId: event.id, profileId: event.profile_id, eventName: event.event_name, days: gone.length,
          });
        }
        if (!kept.length) return 'next';
        ids = kept.map((e) => e.id);
        const days = kept.map(advDayOf).sort();
        range = { start: days[0]!, end: days[days.length - 1]! };
      } else if (beyondAdvRetention(details.campaign_type, details.data_start_time, today)) {
        await setEventFailed(conn, event.id, retentionNote);
        return 'next';
      }

      const creds = await getAdvCredentials(conn, event.marketplace_id, event.profile_id);
      advCredId = creds ? Number(creds.id) : null;
      if (!creds) {
        logger.warn('ADV credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id, profileId: event.profile_id });
        await setEventFailed(conn, ids, 'ADV credentials not found');
        return 'next';
      }

      // Explicit coercion — Python seeder may store 1, '1', or true
      const recordType = advRecordType(details);

      const body = buildAdvReportBody(
        details.campaign_type,
        recordType,
        range.start,
        range.end,
      );
      if (!body) {
        logger.warn('Could not build ADV report body', {
          userId, eventId: event.id,
          campaignType: details.campaign_type, recordType: details.record_type,
        });
        await setEventFailed(conn, ids, 'Unknown campaign_type/record_type combination');
        return 'next';
      }

      const reportId = await createAdvReport(creds, body);
      // Amazon took it, so the login has access (again): lift a profile-access flag.
      if (advCredId) await clearAdvProfileAccessFlag(conn, advCredId);
      if (group) {
        await saveChunkReportId(conn, ids as number[], reportId, range.start, range.end);
      } else {
        details.report_id = reportId;
        await saveReportId(conn, event.id, details);
      }
      ctx.requested++;

      logger.info(group ? 'Multi-day report requested' : 'ADV report requested', {
        ...(group ? multiDayLog('request') : {}),
        userId, eventId: event.id, action: 'adv_request', eventName: event.event_name,
        profileId: event.profile_id,
        campaignType: details.campaign_type, recordType: details.record_type, reportId,
        ...(group ? { days: (ids as number[]).length, rangeStart: range.start, rangeEnd: range.end } : {}),
      });
    }

    // SP API: the real pacing is the per-seller createReport bucket in
    // utils/spRateLimiter (0.0167 req/s, burst 15); this gap only spreads
    // the burst out. ADV API: more generous, 500ms is fine.
    return 'requested';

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
        return 'next';
      }
      logger.warn('Rate limit hit — stopping this event type for this cycle', {
        userId, eventId: event.id, eventType,
      });
      return 'stop';
    }

    // SP-API throttle: Amazon's 429, or our own limiter holding the call
    // back (utils/spRateLimiter; nothing was sent). Not a failure: the
    // event stays PENDING with retry_count untouched. SP-API quotas are per
    // seller, so this seller's remaining SP events wait for a later tick,
    // unless only this report type's own limit is spent. Only Amazon's
    // 429s are counted on the event; past MAX_THROTTLE_DEFERRALS of them it
    // falls through to the bounded transient handling below, so nothing is
    // deferred forever.
    const throttle = eventType === SP_REPORT
      ? await deferSpThrottle(conn, err, event.id, details, {
        userId, noteContext: '', resetToPending: false,
      })
      : null;
    if (throttle) {
      const { rl, fromAmazon, throttled } = throttle;
      if (throttle.deferred) {
        const logMeta = {
          userId, eventId: event.id, eventType, reportType: details.report_name,
          fromAmazon, retryInMs: rl?.retryInMs, throttled,
        };
        if (rl?.scope === 'reportType') {
          throttledSpReportTypes.add((event.event_name ?? '').toUpperCase());
          logger.info('SP report type at its own request limit, the rest of it waits for a later cycle', logMeta);
          return 'next';
        }
        if (fromAmazon) logger.warn('SP-API quota spent, this seller\'s SP requests wait for a later cycle', logMeta);
        else logger.info('SP-API quota spent, this seller\'s SP requests wait for a later cycle', logMeta);
        return 'stop';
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
        if (group) {
          // Same body = same range: the range is the one this chunk asked for.
          const days = group.filter((e) => (ids as number[]).includes(e.id)).map(advDayOf).sort();
          await guardedWrite('save the adopted report_id', () => saveChunkReportId(conn!, ids as number[], existingId, days[0]!, days[days.length - 1]!), meta);
        } else {
          details.report_id = existingId;
          await guardedWrite('save the adopted report_id', () => saveReportId(conn!, event.id, details), meta);
        }
        ctx.requested++;
        logger.info('ADV report request is a duplicate — adopting the in-flight report', {
          ...(group ? multiDayLog('adopt') : {}),
          userId, eventId: event.id, action: 'adv_request_duplicate',
          profileId: event.profile_id,
          campaignType: details.campaign_type, recordType: details.record_type,
          reportId: existingId,
        });
        return 'next';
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
        .catch(async () => { await guardedWrite('mark event FAILED', () => setEventFailed(conn!, event.id, note), meta); return 1; });
      logger.error('SP-API refused report type — failing its pending events', {
        userId, eventId: event.id, status, reportType,
        marketplaceId: event.marketplace_id, eventsFailed: failed,
        advice, amazonResponse: amazon,
      });
      try { await logError(conn, event.id, event.event_name, note); } catch { /* ignore */ }
      return 'next';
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
      await guardedWrite('mark event NO_DATA', () => setEventNoData(conn!, ids), meta);
    } else if (isPermanent && Array.isArray(ids) && ids.length > 1) {
      // A multi-day request refused: the refusal may be about one of its days, so each day is
      // asked for again on its own (the usual retry cap still ends it).
      logger.error('Multi-day report request refused, its days are asked for one by one', {
        ...multiDayLog('refused'), userId, eventId: event.id, days: ids.length, status, error: msg,
        amazonResponse: JSON.stringify(body).substring(0, 500),
      });
      await guardedWrite('requeue the days one by one', () => requeueAsSingleDays(conn!, ids as number[], detail.substring(0, 300)), meta);
    } else if (isPermanent) {
      // Log Amazon's actual response body to diagnose the real reason
      logger.error('Permanent error — marking FAILED', {
        userId, eventId: event.id, status, error: msg,
        amazonResponse: JSON.stringify(body).substring(0, 500),
      });
      await guardedWrite('mark event FAILED', () => setEventFailed(conn!, ids, detail), meta);
    } else {
      // Genuinely transient (5xx, timeout, 425 too-early) — retry, but BOUNDED so a
      // persistent failure can't loop forever. Bump attempt count; give up (FAILED)
      // once it reaches MAX_TRANSIENT_ATTEMPTS. A multi-day request decides per day in SQL:
      // its days can carry different retry counts.
      const attempts = (event.retry_count ?? 0) + 1;
      if (Array.isArray(ids)) {
        logger.warn('Transient error on a multi-day request, each day spends a retry', {
          ...multiDayLog('transient'), userId, eventId: event.id, days: ids.length, status, error: msg,
          amazonResponse: JSON.stringify(body ?? '').substring(0, 500),
        });
        await guardedWrite('bump the retry counts', () => bumpRetryOrFail(conn!, ids as number[], `transient ${detail}`.substring(0, 300), MAX_TRANSIENT_ATTEMPTS), meta);
      } else if (attempts >= MAX_TRANSIENT_ATTEMPTS) {
        logger.error('Transient error — giving up after cap, marking FAILED', {
          userId, eventId: event.id, status, attempts, error: msg,
          amazonResponse: JSON.stringify(body ?? '').substring(0, 500),
        });
        await guardedWrite('mark event FAILED', () => setEventFailed(conn!, ids, `transient, gave up after ${attempts}: ${detail}`), meta);
      } else {
        logger.warn('Transient error — bumping retry, leaving PENDING', {
          userId, eventId: event.id, status, attempts, error: msg,
          amazonResponse: JSON.stringify(body ?? '').substring(0, 500),
        });
        await guardedWrite('bump the retry count', () => bumpRetryKeepPending(conn!, ids, `transient ${detail}`.substring(0, 300)), meta);
      }
    }

    try {
      await logError(conn, event.id, event.event_name, `${msg} | ${bodyStr.substring(0, 300)}`);
    } catch { /* ignore log failures */ }
  }
  return 'next';
}

/** The day (YYYY-MM-DD) an Ads day event covers, from its details ('' when unreadable). */
export function advDayOf(e: EventRow): string {
  try { return String((JSON.parse(e.event_details || '{}') as ParsedEventDetails).data_start_time ?? '').slice(0, 10); }
  catch { return ''; }
}

/**
 * user_credentials.report_access_denied per SP credential, read once per pass and kept in
 * step on write. null = the column is not on this tenant yet (backend not booted since it
 * was added): carry on exactly as before, just without remembering.
 */
export function spAccessStore(conn: mysql.Connection, userId: number): Pick<RequestCtx, 'loadAccess' | 'storeAccess'> {
  const accessCache = new Map<number, ReportAccessMap | null>();
  const loadAccess = async (credentialId: number): Promise<ReportAccessMap | null> => {
    if (!accessCache.has(credentialId)) {
      const raw = await getSpReportAccess(conn, credentialId).catch((err) => {
        logger.warn('Could not read report_access_denied', { userId, credentialId, error: String(err) });
        return undefined;
      });
      accessCache.set(credentialId, raw === undefined ? null : parseAccessMap(raw));
    }
    return accessCache.get(credentialId) ?? null;
  };
  const storeAccess = async (credentialId: number, map: ReportAccessMap): Promise<void> => {
    accessCache.set(credentialId, map);
    await saveSpReportAccess(conn, credentialId, serializeAccessMap(map)).catch((err) => {
      logger.warn('Could not save report_access_denied', { userId, credentialId, error: String(err) });
    });
  };
  return { loadAccess, storeAccess };
}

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

    const { loadAccess, storeAccess } = spAccessStore(conn, userId);

    // Collect all PENDING events with no report_id (status=0) across both event types
    const eventTypes = [SP_REPORT, ADVERTISING_REPORT];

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

      const holdShared = eventType === SP_REPORT && await isEsfLinked(userId);
      const events = await eventsForTick(conn, eventType, limit, (c, t, l, p) => getPhase1Events(c, t, l, p, holdShared));
      if (!events.length) continue;

      const ctx: RequestCtx = {
        conn, userId, loadAccess, storeAccess,
        throttledProfiles, refusedSpReports, throttledSpReportTypes, requested: 0,
      };
      for (const event of events) {
        const outcome = await requestEvent(ctx, eventType, event);
        if (outcome === 'stop') break;
        if (outcome === 'requested') await sleep(eventType === SP_REPORT ? 2000 : 500);
      }
    }

    return await getPendingCount(conn);

  } finally {
    await closeQuietly(conn);
  }
}

export async function runReportRequester(): Promise<void> {
  await runForPendingUsers({
    name: 'Requester', action: 'requester', workers: WORKER_COUNT, processUser: processUserRequester,
  });
}

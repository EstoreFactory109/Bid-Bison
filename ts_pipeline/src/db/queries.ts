import mysql from 'mysql2/promise';
import { RETENTION_EDGE_DAYS, RETENTION_LIMITED_TYPES } from '../utils/advRetention';
import { sharedHolds } from '../utils/sharedOrders';
import { UserRow, EventRow, ParsedEventDetails, SP_CREDENTIALS, ADV_CREDENTIALS, ADVERTISING_REPORT } from '../types';

// ─── Master DB ───────────────────────────────────────────────────────────────

/**
 * Users whose Amazon REPORTS may be fetched — the SQL twin of
 * isReportFetchAllowedRow in backend/src/services/data-fetch-gate.service.ts, which
 * this package cannot import. Keep the two in sync. (This package only downloads
 * reports; workers that act on Amazon use the narrower isFetchAllowedRow.)
 * An account eStore Factory serves (esf_served_at) is fetched whatever its Bid Bison
 * plan says, until deleted or closed: SellerQI reads its Ads from Bid Bison. Being
 * linked alone (sf_user_id) is not enough.
 *
 * A seller (3) or organization (4) with no live card-backed subscription gets 30
 * days of fetching from signup, then nothing until a card is added. Admins,
 * agencies and agency-managed clients are never gated. Events already queued for
 * a paused user simply wait; the backend back-fills the gap when they resume.
 * A cancelled subscription ('canceled' / 'inactive') gets no 30-day grace: it
 * stops at once.
 */
export const FETCH_ALLOWED_SQL = `(
      COALESCE(users.data_only, 0) = 1
      OR (users.billing_owner = 'esf' AND COALESCE(users.deleted_at, 0) = 0)
      OR (users.managed_plan_at IS NOT NULL AND COALESCE(users.deleted_at, 0) = 0)
      OR (COALESCE(users.esf_served_at, 0) > 0 AND COALESCE(users.deleted_at, 0) = 0)
      OR users.user_type NOT IN (3, 4)
      OR COALESCE(users.parent, 0) <> 0
      OR EXISTS (SELECT 1 FROM agency_seller_mapping m
                  WHERE m.seller_id = users.id AND m.agency_id <> 0)
      OR LOWER(COALESCE(users.stripe_status, '')) IN ('trialing', 'active', 'canceling')
      OR (COALESCE(users.created_at, 0) > UNIX_TIMESTAMP() - 30 * 86400
          AND LOWER(COALESCE(users.stripe_status, '')) NOT IN ('canceled', 'inactive'))
    )`;

export async function getUsersWithPendingReports(pool: mysql.Pool): Promise<UserRow[]> {
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(`
    SELECT id, db_name, pending_reports,
           '' AS hostname, '' AS username, '' AS password
    FROM users
    WHERE user_status = 0 AND pending_reports > 0
      AND ${FETCH_ALLOWED_SQL}
    ORDER BY updated_at ASC
  `);
  return rows as UserRow[];
}

export async function updateMasterPendingReports(
  pool: mysql.Pool,
  userId: number,
  count: number,
): Promise<void> {
  await pool.execute(
    'UPDATE users SET pending_reports = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?',
    [count, userId],
  );
}

// ─── User DB ─────────────────────────────────────────────────────────────────

export async function resetStuckEvents(
  conn: mysql.Connection,
  eventType?: string,
  stuckMinutes = 30,
): Promise<number> {
  const typeClause = eventType ? `AND event_type = ${conn.escape(eventType)}` : '';
  const threshold  = Math.floor(stuckMinutes * 60);

  // Do NOT increment retry_count here — that would eventually push events past the
  // retry_count < 3 gate in getPhase1/2Events, permanently blocking them.
  // retry_count is only incremented by setEventFailed (actual API errors).
  const [result] = await conn.execute<mysql.ResultSetHeader>(`
    UPDATE system_event_processes
    SET event_status  = 'PENDING',
        note          = CONCAT(COALESCE(note, ''), ' | auto-reset from IN_PROGRESS at ', NOW()),
        updated_at    = UNIX_TIMESTAMP()
    WHERE event_status = 'IN_PROGRESS'
      AND updated_at   < UNIX_TIMESTAMP() - ${threshold}
      ${typeClause}
  `);
  return result.affectedRows;
}

export async function hasInProgressEvent(
  conn: mysql.Connection,
  eventType: string,
): Promise<boolean> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT id FROM system_event_processes WHERE event_type = ? AND event_status = 'IN_PROGRESS' LIMIT 1",
    [eventType],
  );
  return rows.length > 0;
}

export async function getDistinctPendingProfiles(
  conn: mysql.Connection,
  eventType: string,
): Promise<string[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT DISTINCT profile_id
     FROM system_event_processes
     WHERE event_status = 'PENDING'
       AND event_type   = ?
       AND status       = 1
       AND retry_count  < 3
       AND profile_id IS NOT NULL
       AND profile_id <> ''`,
    [eventType],
  );
  // An empty profile_id used to come back here, and getPhase1Events('') then matched every
  // profile's events, so they were requested twice (review, Nov 2026). Events with no profile
  // stay unrequested, as they always were.
  return rows.map(r => String(r.profile_id));
}

/** An event that has no Amazon report_id yet (phase 1: still to be requested). */
const NO_REPORT_ID_SQL = `(
        event_details IS NULL
        OR event_details = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NULL
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = 'null'
      )`;

/** An event that carries an Amazon report_id (phase 2: to be downloaded); the counterpart of NO_REPORT_ID_SQL. */
const HAS_REPORT_ID_SQL = `event_details IS NOT NULL
      AND event_details != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != 'null'`;

/**
 * Seconds a transiently-failed event (5xx, timeout, unparseable 425) waits per
 * attempt before the requester picks it up again: attempt 1 waits 1×, attempt 2
 * waits 2×. Without it a failing event sat at the head of the queue and was
 * re-sent on the very next tick, three times in 20 minutes, against an API that
 * was telling us to wait.
 */
export const RETRY_BACKOFF_SECONDS = Math.max(0, Number(process.env.RETRY_BACKOFF_SECONDS ?? 900) || 0);

/**
 * Sponsored Brands days about to pass Amazon's 60-day retention go before newer days: the newest
 * first order let them wait out a backlog and be refused (Nov 2026). ONLY the retention-limited
 * types: Sponsored Products / Display keep longer, and ranking their edge days first put about
 * 150 old re-fetches per profile ahead of yesterday on the weekly 59-day day (26 Nov 2026).
 */
const RETENTION_EDGE_FIRST_SQL =
  `(JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.campaign_type')) IN (${RETENTION_LIMITED_TYPES.map((t) => `'${t}'`).join(', ')})`
  + ` AND event_date < CURDATE() - INTERVAL ${60 - RETENTION_EDGE_DAYS} DAY AND event_date >= CURDATE() - INTERVAL 60 DAY) DESC`;

/**
 * Per Ads report name, the newest day any event of this profile holds (pending, in flight,
 * done or failed) among the last few days. Multi-day planning gives only that day a report of
 * its own: the newest PENDING day alone was the wrong test, since once yesterday is done the day
 * before it became "newest" and went alone too (one extra report per type a day, 192, Nov 2026).
 * Recent days only (`event_date` is indexed). Empty map on no rows.
 */
export async function getNewestAdvDays(conn: mysql.Connection, profileId: string, lookbackDays = 5): Promise<Map<string, string>> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT event_name, DATE_FORMAT(MAX(event_date), '%Y-%m-%d') AS d
       FROM system_event_processes
      WHERE event_type = ? AND profile_id = ? AND event_date >= CURDATE() - INTERVAL ${Math.max(1, Math.floor(lookbackDays))} DAY
      GROUP BY event_name`,
    [ADVERTISING_REPORT, profileId],
  );
  return new Map((rows as mysql.RowDataPacket[]).filter((r) => r['d']).map((r) => [String(r['event_name']), String(r['d'])]));
}

/**
 * BIDBISON_SHARED_ORDERS=shared: a new orders event waits SHARED_ORDERS_WAIT_HOURS for eStore Factory's shared file
 * (crons/sharedDocuments.ts closes it when one covers its day); after that Amazon is asked as before. Empty otherwise,
 * and empty for an account not linked to eStore Factory (`holdShared` false): no file can ever come for it.
 */
function sharedOrdersHoldSql(holdShared: boolean): string {
  if (!holdShared) return '';
  return sharedHolds()
    .map((h) => ` AND NOT (LOWER(event_name) = '${h.event}' AND COALESCE(created_at, 0) > UNIX_TIMESTAMP() - ${h.seconds})`)
    .join('');
}

export async function getPhase1Events(
  conn: mysql.Connection,
  eventType: string,
  limit: number,
  profileId?: string,
  holdShared = false,
): Promise<EventRow[]> {
  // Phase 1: PENDING events with no report_id yet
  // LIMIT interpolated directly — mysql2 execute() can fail with LIMIT ? on some MySQL versions
  const safeLimit = Math.max(1, Math.floor(Number(limit)));
  const profCond = profileId ? ` AND profile_id = ${conn.escape(profileId)}` : '';
  // NEWEST DATE FIRST. This used to be `id ASC`, i.e. oldest-seeded first: every
  // nightly pass re-seeds the whole attribution window (22 reports × 15 dates per
  // profile) and a resume/onboarding backfill adds 30–60 dates on top, so
  // yesterday — the one date nobody has yet — queued behind hundreds of
  // re-fetches of days we already hold and sat PENDING for most of a day.
  // Retried events are held back by RETRY_BACKOFF_SECONDS × attempts.
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, profile_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 1
      AND retry_count  < 3
      AND (retry_count = 0 OR updated_at <= UNIX_TIMESTAMP() - retry_count * ${RETRY_BACKOFF_SECONDS})
      AND ${NO_REPORT_ID_SQL}${profCond}${sharedOrdersHoldSql(holdShared)}
    ORDER BY priority ASC, ${RETENTION_EDGE_FIRST_SQL}, event_date DESC, id ASC
    LIMIT ${safeLimit}
  `, [eventType]);
  return rows as EventRow[];
}

export async function getPhase2Events(
  conn: mysql.Connection,
  eventType: string,
  limit: number,
  profileId?: string,
): Promise<EventRow[]> {
  // Phase 2: PENDING events that already have a report_id saved
  const safeLimit = Math.max(1, Math.floor(Number(limit)));
  const profCond = profileId ? ` AND profile_id = ${conn.escape(profileId)}` : '';
  // LEAST-RECENTLY-CHECKED FIRST. Every status check that finds the report still
  // processing puts the row back to PENDING and bumps updated_at, so ordering on
  // it rotates through the backlog. Under `id ASC` the same LIMIT oldest reports
  // were polled every tick while Amazon was still building them, and every report
  // requested after them — however long since COMPLETED — was never looked at.
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, profile_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 1
      AND retry_count  < 3
      AND ${HAS_REPORT_ID_SQL}${profCond}
    ORDER BY priority ASC, updated_at ASC, id ASC
    LIMIT ${safeLimit}
  `, [eventType]);
  return rows as EventRow[];
}

export async function saveReportId(
  conn: mysql.Connection,
  eventId: number,
  details: ParsedEventDetails,
): Promise<void> {
  // status stays 1 (already set by seeder) — only update event_details with the new report_id.
  // requested_at times the status checks of the queue loop (getDueInFlightEvents).
  details.requested_at = Math.floor(Date.now() / 1000);
  await conn.execute(
    'UPDATE system_event_processes SET event_details = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?',
    [JSON.stringify(details), eventId],
  );
}

/** One event id, or every event of a multi-day Ads report (they share its report_id). */
export type EventIds = number | readonly number[];

/**
 * Runs `UPDATE ... WHERE <ids>` for one event (`id = ?`, as it always was) or for several
 * (`id IN (?)`). `sql` holds the placeholder `{ids}`. An empty list writes nothing.
 */
async function updateEvents(conn: mysql.Connection, sql: string, params: unknown[], ids: EventIds): Promise<void> {
  if (typeof ids === 'number') {
    await conn.execute(sql.replace('{ids}', 'id = ?'), [...params, ids] as never[]);
    return;
  }
  if (!ids.length) return;
  await conn.query(sql.replace('{ids}', 'id IN (?)'), [...params, [...ids]]);
}

export async function setEventInProgress(conn: mysql.Connection, eventId: EventIds): Promise<void> {
  await updateEvents(conn, "UPDATE system_event_processes SET event_status = 'IN_PROGRESS', updated_at = UNIX_TIMESTAMP() WHERE {ids}", [], eventId);
}

export async function setEventDone(conn: mysql.Connection, eventId: EventIds): Promise<void> {
  await updateEvents(conn, "UPDATE system_event_processes SET event_status = 'DONE', updated_at = UNIX_TIMESTAMP() WHERE {ids}", [], eventId);
}

export async function setEventNoData(conn: mysql.Connection, eventId: EventIds): Promise<void> {
  await updateEvents(conn, "UPDATE system_event_processes SET event_status = 'NO_DATA', updated_at = UNIX_TIMESTAMP() WHERE {ids}", [], eventId);
}

/**
 * The report this event waits for does not exist on Amazon (404 on its status): forget its id and
 * put the event back to request a fresh one. Spends a retry, so the usual backoff applies and an
 * event Amazon keeps losing ends FAILED after three tries instead of looping.
 */
export async function requeueLostReport(conn: mysql.Connection, eventId: EventIds, note: string): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_details = JSON_REMOVE(event_details, '$.report_id', '$.requested_at', '$.range_start', '$.range_end', '$.save_retry'),
         event_status  = IF(retry_count + 1 >= 3, 'FAILED', 'PENDING'),
         retry_count   = retry_count + 1,
         note          = ?,
         updated_at    = UNIX_TIMESTAMP()
     WHERE {ids} AND JSON_VALID(event_details)`,
    [note], eventId);
}

/**
 * A passing failure (5xx, timeout) on the request of a multi-day Ads report: each day spends a
 * retry and is FAILED once it reaches `cap`, decided per row (the days of one report can carry
 * different retry counts, e.g. from an earlier lost report). Leaving a day PENDING at the cap
 * would strand it: nothing selects retry_count >= 3.
 */
export async function bumpRetryOrFail(conn: mysql.Connection, eventIds: readonly number[], note: string, cap: number): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_status = IF(retry_count + 1 >= ?, 'FAILED', event_status),
         retry_count  = retry_count + 1,
         note         = ?,
         updated_at   = UNIX_TIMESTAMP()
     WHERE {ids}`,
    [cap, note], eventIds);
}

/**
 * A multi-day report that could not be checked, downloaded or saved (not the report's fault: a
 * dropped connection, a cut-off download): its days go back to PENDING with the same report_id
 * and `save_retry`, so the same report is tried once more before its days are split. No retry is
 * spent (the request-phase retry count is about the request).
 */
export async function markReportRetry(conn: mysql.Connection, eventIds: readonly number[], note: string): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_details = JSON_SET(event_details, '$.save_retry', true),
         event_status  = 'PENDING',
         note          = ?,
         updated_at    = UNIX_TIMESTAMP()
     WHERE {ids} AND JSON_VALID(event_details)`,
    [note], eventIds);
}

/**
 * A multi-day Ads report Amazon could not build or we could not save: each of its days is asked
 * for again on its own (`single_day`, read by planAdvChunks), so one bad day cannot hold back the
 * others. Spends a retry like requeueLostReport: FAILED after three.
 */
export async function requeueAsSingleDays(conn: mysql.Connection, eventIds: readonly number[], note: string): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_details = JSON_SET(JSON_REMOVE(event_details, '$.report_id', '$.requested_at', '$.range_start', '$.range_end', '$.save_retry'), '$.single_day', true),
         event_status  = IF(retry_count + 1 >= 3, 'FAILED', 'PENDING'),
         retry_count   = retry_count + 1,
         note          = ?,
         updated_at    = UNIX_TIMESTAMP()
     WHERE {ids} AND JSON_VALID(event_details)`,
    [note], eventIds);
}

/**
 * Stamps one multi-day Ads report on every day event it covers: the shared report_id, when it was
 * requested (times the status checks) and the requested range (tells the downloader it is a
 * multi-day report). Each event keeps its own day in data_start_time.
 */
export async function saveChunkReportId(
  conn: mysql.Connection, eventIds: readonly number[], reportId: string, rangeStart: string, rangeEnd: string,
): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_details = JSON_SET(event_details, '$.report_id', ?, '$.requested_at', UNIX_TIMESTAMP(), '$.range_start', ?, '$.range_end', ?),
         updated_at    = UNIX_TIMESTAMP()
     WHERE {ids} AND JSON_VALID(event_details)`,
    [reportId, rangeStart, rangeEnd], eventIds);
}

/**
 * Every open event (PENDING / IN_PROGRESS) of one multi-day report and event name, with its own
 * day. Narrowed by type, profile and the report's range (event_date) before the JSON match, so it
 * does not read every event of the tenant.
 */
export async function getEventsByReportId(
  conn: mysql.Connection,
  report: { reportId: string; eventName: string; profileId: string | null; rangeStart: string; rangeEnd: string },
): Promise<Array<{ id: number; day: string; retry: number }>> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT id, retry_count, JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.data_start_time')) AS day
       FROM system_event_processes
      WHERE event_type = 'Advertising Report'
        AND event_name = ?
        AND profile_id <=> ?
        AND event_date BETWEEN ? AND ?
        AND event_status IN ('PENDING', 'IN_PROGRESS')
        AND JSON_VALID(event_details)
        AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = ?`,
    [report.eventName, report.profileId, report.rangeStart, report.rangeEnd, report.reportId],
  );
  return rows.map((r) => ({ id: Number(r['id']), day: String(r['day'] ?? '').slice(0, 10), retry: Number(r['retry_count']) || 0 }));
}

export async function setEventPending(conn: mysql.Connection, eventId: EventIds): Promise<void> {
  await updateEvents(conn, "UPDATE system_event_processes SET event_status = 'PENDING', updated_at = UNIX_TIMESTAMP() WHERE {ids}", [], eventId);
}

export async function setEventFailed(
  conn: mysql.Connection,
  eventId: EventIds,
  note?: string,
): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET event_status = 'FAILED',
         retry_count  = retry_count + 1,
         note         = ?,
         updated_at   = UNIX_TIMESTAMP()
     WHERE {ids}`,
    [note ?? null], eventId);
}

/**
 * Bump retry_count but keep the event PENDING — used for genuinely transient
 * failures (5xx / timeout / 425). This lets the retry_count < 3 gate in
 * getPhase1/2Events eventually stop selecting an event that keeps failing,
 * instead of retrying it forever (the old transient branch left the row
 * untouched, so a permanent 400 misclassified as transient looped indefinitely).
 */
export async function bumpRetryKeepPending(
  conn: mysql.Connection,
  eventId: EventIds,
  note?: string,
): Promise<void> {
  await updateEvents(conn,
    `UPDATE system_event_processes
     SET retry_count = retry_count + 1,
         note        = ?,
         updated_at  = UNIX_TIMESTAMP()
     WHERE {ids}`,
    [note ?? null], eventId);
}

/**
 * Fail every not-yet-requested PENDING event of one report type in one
 * marketplace — used when Amazon refuses the report type itself (SP-API 403:
 * the app or the seller's authorization lacks the role). Every sibling would get
 * the same 403, so sending them one by one only burns quota (2s apart, 10 per
 * tick) and floods the log.
 *
 * retry_count is raised to 3 — "permanently failed" — on purpose: the seeder's
 * strict skip rule re-seeds exactly those rows at its next daily boundary, so
 * once the seller re-authorizes with the role the window back-fills by itself
 * at the cost of one refused request per day until then. The requester also
 * records the refusal on user_credentials.report_access_denied and, until its
 * recheck time or a reconnect, fails the re-seeded rows here without asking
 * Amazon at all (utils/spReportAccess.ts). Callers prefix `note` with
 * ACCESS_DENIED_NOTE_PREFIX so these rows are distinguishable.
 *
 * Returns the number of rows failed (including the one that hit the 403).
 */
export async function failPendingReportType(
  conn: mysql.Connection,
  eventType: string,
  eventName: string,
  marketplaceId: string,
  note: string,
): Promise<number> {
  const [result] = await conn.execute<mysql.ResultSetHeader>(
    `UPDATE system_event_processes
     SET event_status = 'FAILED',
         retry_count  = GREATEST(retry_count, 3),
         note         = ?,
         updated_at   = UNIX_TIMESTAMP()
     WHERE event_status = 'PENDING'
       AND event_type     = ?
       AND event_name     = ?
       AND marketplace_id = ?
       AND ${NO_REPORT_ID_SQL}`,
    [note.substring(0, 1000), eventType, eventName, marketplaceId],
  );
  return result.affectedRows;
}

/**
 * Put an event Amazon throttled (429) back to PENDING without spending a retry:
 * a throttle says "not now", not "this request is wrong". `details` must carry
 * the incremented `throttled` count (and keeps any report_id, so the downloader
 * resumes where it was). Callers cap the count; past it a 429 is handled as an
 * ordinary transient failure.
 */
export async function deferThrottledEvent(
  conn: mysql.Connection,
  eventId: number,
  details: ParsedEventDetails,
  note: string,
): Promise<void> {
  await conn.execute(
    `UPDATE system_event_processes
     SET event_status  = 'PENDING',
         event_details = ?,
         note          = ?,
         updated_at    = UNIX_TIMESTAMP()
     WHERE id = ?`,
    [JSON.stringify(details), note.substring(0, 1000), eventId],
  );
}

/** MySQL "Unknown column": the backend has not added the column to this tenant yet. */
function isUnknownColumn(err: unknown): boolean {
  const e = err as { code?: string; errno?: number };
  return e?.code === 'ER_BAD_FIELD_ERROR' || e?.errno === 1054;
}

/**
 * user_credentials.report_access_denied for one credential row (see
 * utils/spReportAccess.ts for the shape). Returns undefined when the column
 * does not exist on this tenant yet, so the caller carries on without it.
 */
export async function getSpReportAccess(
  conn: mysql.Connection,
  credentialId: number,
): Promise<string | null | undefined> {
  try {
    const [rows] = await conn.execute<mysql.RowDataPacket[]>(
      'SELECT report_access_denied FROM user_credentials WHERE id = ? LIMIT 1',
      [credentialId],
    );
    if (!rows.length) return null;
    return (rows[0].report_access_denied as string | null) ?? null;
  } catch (err) {
    if (isUnknownColumn(err)) return undefined;
    throw err;
  }
}

/**
 * Write user_credentials.report_access_denied (NULL clears it). updated_at is
 * left alone: this is the pipeline's observation, not a change to the
 * connection. Returns false when the column does not exist yet.
 */
export async function saveSpReportAccess(
  conn: mysql.Connection,
  credentialId: number,
  value: string | null,
): Promise<boolean> {
  try {
    await conn.execute(
      'UPDATE user_credentials SET report_access_denied = ? WHERE id = ?',
      [value, credentialId],
    );
    return true;
  } catch (err) {
    if (isUnknownColumn(err)) return false;
    throw err;
  }
}

// ─── Queue loop (PIPELINE_MODE=loop) ─────────────────────────────────────────

/**
 * Reports Amazon is building for this seller (requested, not downloaded yet), per Ads
 * profile: the queue loop keeps each profile's count under its window.
 */
export async function countInFlightByProfile(conn: mysql.Connection, eventType: string): Promise<Map<string, number>> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT profile_id, COUNT(DISTINCT JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id'))) AS n
      FROM system_event_processes
     WHERE event_status IN ('PENDING', 'IN_PROGRESS')
       AND event_type = ?
       AND status = 1
       AND retry_count < 3
       AND profile_id IS NOT NULL
       AND ${HAS_REPORT_ID_SQL}
     GROUP BY profile_id`, [eventType]);
  return new Map(rows.map((r) => [String(r['profile_id']), Number(r['n']) || 0]));
}

/**
 * Requested reports whose next status check is due: a report is checked again after half its
 * age since it was requested, between CHECK_MIN_SECONDS and CHECK_MAX_SECONDS (a report just
 * requested is looked at after a minute, one that has been building for an hour every ten).
 * `requested_at` (event_details) is set by the requester; a report from before it has none
 * and uses the time of its last check. Least recently checked first, like getPhase2Events.
 */
export const CHECK_MIN_SECONDS = 60;
export const CHECK_MAX_SECONDS = 600;

export async function getDueInFlightEvents(
  conn: mysql.Connection,
  eventType: string,
  limit: number,
  profileId?: string,
  opts: { onePerReport?: boolean } = {},
): Promise<EventRow[]> {
  const safeLimit = Math.max(1, Math.floor(Number(limit)));
  const profCond = profileId ? ` AND profile_id = ${conn.escape(profileId)}` : '';
  // SIGNED: requested_at is the pipeline's clock and UNIX_TIMESTAMP() the database's; with the
  // pipeline a few seconds ahead an UNSIGNED subtraction went out of range and failed the visit.
  const since = `COALESCE(CAST(JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.requested_at')) AS SIGNED), CAST(updated_at AS SIGNED))`;
  const where = `event_status = 'PENDING'
       AND event_type   = ?
       AND status       = 1
       AND retry_count  < 3
       AND ${HAS_REPORT_ID_SQL}${profCond}
       AND updated_at <= UNIX_TIMESTAMP() - LEAST(${CHECK_MAX_SECONDS}, GREATEST(${CHECK_MIN_SECONDS}, (CAST(UNIX_TIMESTAMP() AS SIGNED) - ${since}) DIV 2))`;
  // onePerReport: the day events of a multi-day report share its report_id; the limit counts
  // reports (the first event of each), not day events (30 of them filled a 100-row visit).
  const oneEach = opts.onePerReport
    ? ` AND id IN (SELECT MIN(id) FROM (SELECT id, event_name, JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) AS rid
                                          FROM system_event_processes WHERE ${where}) d GROUP BY rid, event_name)`
    : '';
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, profile_id, status
      FROM system_event_processes
     WHERE ${where}${oneEach}
     ORDER BY priority ASC, updated_at ASC, id ASC
     LIMIT ${safeLimit}`, opts.onePerReport ? [eventType, eventType] : [eventType]);
  return rows as EventRow[];
}

/**
 * Events the pipeline can still work on (pending or in progress, switched on, retries left).
 * The queue loop drops a user when this is 0; getPendingCount also counts events nothing will
 * ever pick up, which kept such a user being visited every minute.
 */
export async function getWorkableCount(conn: mysql.Connection): Promise<number> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT COUNT(*) AS cnt FROM system_event_processes WHERE event_status IN ('PENDING', 'IN_PROGRESS') AND status = 1 AND retry_count < 3",
  );
  return rows.length ? Number((rows[0] as { cnt: number }).cnt) : 0;
}

export async function getPendingCount(conn: mysql.Connection): Promise<number> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT COUNT(*) AS cnt FROM system_event_processes WHERE event_status IN ('PENDING', 'IN_PROGRESS')",
  );
  if (!rows.length) return 0;
  return Number((rows[0] as { cnt: number }).cnt);
}

export async function resetInProgressEvents(conn: mysql.Connection): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const [result] = await conn.execute<mysql.ResultSetHeader>(
    `UPDATE system_event_processes
     SET event_status = 'PENDING', updated_at = ?
     WHERE event_status = 'IN_PROGRESS'`,
    [now],
  );
  return (result as mysql.ResultSetHeader).affectedRows;
}

export async function logError(
  conn: mysql.Connection,
  eventId: number,
  eventName: string,
  error: string,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await conn.execute(
    `INSERT INTO user_system_event_log
       (system_event_process_id, event_name, event_type, error_message, created_at, updated_at)
     VALUES (?, ?, 'Pipeline', ?, ?, ?)`,
    [eventId, eventName, error.substring(0, 2000), now, now],
  );
}

/**
 * A connected credential, as the backend counts one (status = 1 AND deleted_at
 * IS NULL). Disconnecting soft-deletes the row and reconnecting inserts a new
 * one, so without this (and ORDER BY id DESC) a lookup could pick the dead row.
 */
export const ACTIVE_CREDENTIAL_SQL = 'status = 1 AND deleted_at IS NULL';

export async function getSpCredentials(
  conn: mysql.Connection,
  marketplaceId: string,
) {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT id, credential_details FROM user_credentials
      WHERE credential_type = ? AND marketplace_id = ? AND ${ACTIVE_CREDENTIAL_SQL}
      ORDER BY id DESC LIMIT 1`,
    [SP_CREDENTIALS, marketplaceId],
  );
  if (!rows.length) return null;
  try {
    const details = JSON.parse(rows[0].credential_details as string);
    if (!details.refresh_token || !details.client_id) return null;
    return { id: rows[0].id as number, ...details };
  } catch { return null; }
}

export async function getAdvCredentials(
  conn: mysql.Connection,
  marketplaceId: string,
  profileId?: string | null,
) {
  // The profile is matched the way the backend does (user-setting.repository
  // findCredentialByProfileId): the column, else the id inside credential_details
  // (older rows have only that). JSON_VALID keeps one malformed row from failing
  // the whole lookup.
  const profileCond = profileId
    ? ` AND COALESCE(profile_id, IF(JSON_VALID(credential_details),
          JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id')), NULL)) = ?`
    : '';
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT id, credential_details FROM user_credentials
      WHERE credential_type = ? AND marketplace_id = ? AND ${ACTIVE_CREDENTIAL_SQL}${profileCond}
      ORDER BY id DESC LIMIT 1`,
    profileId ? [ADV_CREDENTIALS, marketplaceId, String(profileId)] : [ADV_CREDENTIALS, marketplaceId],
  );
  if (!rows.length) return null;
  try {
    const details = JSON.parse(rows[0].credential_details as string);
    if (!details.refresh_token || !details.client_id || !details.profile_id) return null;
    return { id: rows[0].id as number, ...details };
  } catch { return null; }
}

export async function updateAdvAccessToken(
  conn: mysql.Connection,
  credId: number,
  details: Record<string, unknown>,
): Promise<void> {
  await conn.execute(
    "UPDATE user_credentials SET credential_details = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?",
    [JSON.stringify(details), credId],
  );
}

/**
 * Flags an Advertising-API credential whose login lost access to its ad profile
 * (utils/advAccess.ts), once: the app then asks the seller to reconnect. Returns true when it
 * set the flag now. A tenant without the reason column still gets the flag.
 */
export async function flagAdvProfileAccessLost(conn: mysql.Connection, credId: number): Promise<boolean> {
  try {
    const [res] = await conn.execute<mysql.ResultSetHeader>(
      `UPDATE user_credentials SET reconnect_required_at = UNIX_TIMESTAMP(), reconnect_reason = 'profile_access'
        WHERE id = ? AND reconnect_required_at IS NULL`,
      [credId],
    );
    return res.affectedRows > 0;
  } catch {
    const [res] = await conn.execute<mysql.ResultSetHeader>(
      'UPDATE user_credentials SET reconnect_required_at = UNIX_TIMESTAMP() WHERE id = ? AND reconnect_required_at IS NULL',
      [credId],
    );
    return res.affectedRows > 0;
  }
}

/** Amazon accepted a request again: lifts a profile-access flag (never a revoked-grant one). */
export async function clearAdvProfileAccessFlag(conn: mysql.Connection, credId: number): Promise<void> {
  await conn.execute(
    `UPDATE user_credentials SET reconnect_required_at = NULL, reconnect_reason = NULL
      WHERE id = ? AND reconnect_reason = 'profile_access'`,
    [credId],
  ).catch(() => undefined);
}

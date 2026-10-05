import mysql from 'mysql2/promise';
import { UserRow, EventRow, ParsedEventDetails, SP_CREDENTIALS, ADV_CREDENTIALS } from '../types';

// ─── Master DB ───────────────────────────────────────────────────────────────

/**
 * Users whose background Amazon fetching may run — the SQL twin of
 * isFetchAllowedRow in backend/src/services/data-fetch-gate.service.ts, which
 * this package cannot import. Keep the two in sync.
 *
 * A seller (3) or organization (4) with no live card-backed subscription gets 30
 * days of fetching from signup, then nothing until a card is added. Admins,
 * agencies and agency-managed clients are never gated. Events already queued for
 * a paused user simply wait; the backend back-fills the gap when they resume.
 * A cancelled subscription ('canceled' / 'inactive') gets no 30-day grace: it
 * stops at once.
 */
export const FETCH_ALLOWED_SQL = `(
      users.user_type NOT IN (3, 4)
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
       AND profile_id IS NOT NULL`,
    [eventType],
  );
  return rows.map(r => String(r.profile_id));
}

export async function getPhase1Events(
  conn: mysql.Connection,
  eventType: string,
  limit: number,
  profileId?: string,
): Promise<EventRow[]> {
  // Phase 1: PENDING events with no report_id yet
  // LIMIT interpolated directly — mysql2 execute() can fail with LIMIT ? on some MySQL versions
  const safeLimit = Math.max(1, Math.floor(Number(limit)));
  const profCond = profileId ? ` AND profile_id = ${conn.escape(profileId)}` : '';
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, profile_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 1
      AND retry_count  < 3
      AND (
        event_details IS NULL
        OR event_details = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NULL
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = 'null'
      )${profCond}
    ORDER BY priority ASC, id ASC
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
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, profile_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 1
      AND retry_count  < 3
      AND event_details IS NOT NULL
      AND event_details != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != 'null'${profCond}
    ORDER BY priority ASC, id ASC
    LIMIT ${safeLimit}
  `, [eventType]);
  return rows as EventRow[];
}

export async function saveReportId(
  conn: mysql.Connection,
  eventId: number,
  details: ParsedEventDetails,
): Promise<void> {
  // status stays 1 (already set by seeder) — only update event_details with the new report_id
  await conn.execute(
    'UPDATE system_event_processes SET event_details = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?',
    [JSON.stringify(details), eventId],
  );
}

export async function setEventInProgress(conn: mysql.Connection, eventId: number): Promise<void> {
  await conn.execute(
    "UPDATE system_event_processes SET event_status = 'IN_PROGRESS', updated_at = UNIX_TIMESTAMP() WHERE id = ?",
    [eventId],
  );
}

export async function setEventDone(conn: mysql.Connection, eventId: number): Promise<void> {
  await conn.execute(
    "UPDATE system_event_processes SET event_status = 'DONE', updated_at = UNIX_TIMESTAMP() WHERE id = ?",
    [eventId],
  );
}

export async function setEventNoData(conn: mysql.Connection, eventId: number): Promise<void> {
  await conn.execute(
    "UPDATE system_event_processes SET event_status = 'NO_DATA', updated_at = UNIX_TIMESTAMP() WHERE id = ?",
    [eventId],
  );
}

export async function setEventPending(conn: mysql.Connection, eventId: number): Promise<void> {
  await conn.execute(
    "UPDATE system_event_processes SET event_status = 'PENDING', updated_at = UNIX_TIMESTAMP() WHERE id = ?",
    [eventId],
  );
}

export async function setEventFailed(
  conn: mysql.Connection,
  eventId: number,
  note?: string,
): Promise<void> {
  await conn.execute(
    `UPDATE system_event_processes
     SET event_status = 'FAILED',
         retry_count  = retry_count + 1,
         note         = ?,
         updated_at   = UNIX_TIMESTAMP()
     WHERE id = ?`,
    [note ?? null, eventId],
  );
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
  eventId: number,
  note?: string,
): Promise<void> {
  await conn.execute(
    `UPDATE system_event_processes
     SET retry_count = retry_count + 1,
         note        = ?,
         updated_at  = UNIX_TIMESTAMP()
     WHERE id = ?`,
    [note ?? null, eventId],
  );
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

export async function getSpCredentials(
  conn: mysql.Connection,
  marketplaceId: string,
) {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    "SELECT id, credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1",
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
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    profileId
      ? "SELECT id, credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? AND profile_id = ? LIMIT 1"
      : "SELECT id, credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1",
    profileId ? [ADV_CREDENTIALS, marketplaceId, profileId] : [ADV_CREDENTIALS, marketplaceId],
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

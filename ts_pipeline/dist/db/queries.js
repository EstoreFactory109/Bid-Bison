"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getUsersWithPendingReports = getUsersWithPendingReports;
exports.updateMasterPendingReports = updateMasterPendingReports;
exports.resetStuckEvents = resetStuckEvents;
exports.hasInProgressEvent = hasInProgressEvent;
exports.getPhase1Events = getPhase1Events;
exports.getPhase2Events = getPhase2Events;
exports.saveReportId = saveReportId;
exports.setEventInProgress = setEventInProgress;
exports.setEventDone = setEventDone;
exports.setEventNoData = setEventNoData;
exports.setEventPending = setEventPending;
exports.setEventFailed = setEventFailed;
exports.getPendingCount = getPendingCount;
exports.logError = logError;
exports.getSpCredentials = getSpCredentials;
exports.getAdvCredentials = getAdvCredentials;
exports.updateAdvAccessToken = updateAdvAccessToken;
const types_1 = require("../types");
// ─── Master DB ───────────────────────────────────────────────────────────────
async function getUsersWithPendingReports(pool) {
    const [rows] = await pool.execute(`
    SELECT u.id, u.db_name, u.pending_reports,
           r.hostname, r.username, r.password
    FROM users u
    INNER JOIN rds_credentials r ON u.rds_credential_id = r.id
    WHERE u.user_status = 0 AND u.pending_reports > 0
    ORDER BY u.updated_at ASC
  `);
    return rows;
}
async function updateMasterPendingReports(pool, userId, count) {
    await pool.execute('UPDATE users SET pending_reports = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?', [count, userId]);
}
// ─── User DB ─────────────────────────────────────────────────────────────────
async function resetStuckEvents(conn, eventType, stuckMinutes = 30) {
    const typeClause = eventType ? 'AND event_type = ?' : '';
    const params = [stuckMinutes * 60];
    if (eventType)
        params.push(eventType);
    const [result] = await conn.execute(`
    UPDATE system_event_processes
    SET event_status  = 'PENDING',
        retry_count   = retry_count + 1,
        note          = CONCAT(COALESCE(note, ''), ' | auto-reset from IN_PROGRESS at ', NOW()),
        updated_at    = UNIX_TIMESTAMP()
    WHERE event_status = 'IN_PROGRESS'
      AND updated_at   < UNIX_TIMESTAMP() - ?
      AND retry_count  < 3
      ${typeClause}
  `, params);
    return result.affectedRows;
}
async function hasInProgressEvent(conn, eventType) {
    const [rows] = await conn.execute("SELECT id FROM system_event_processes WHERE event_type = ? AND event_status = 'IN_PROGRESS' LIMIT 1", [eventType]);
    return rows.length > 0;
}
async function getPhase1Events(conn, eventType, limit) {
    const [rows] = await conn.execute(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 0
      AND retry_count  < 3
    ORDER BY priority ASC, id ASC
    LIMIT ?
  `, [eventType, limit]);
    return rows;
}
async function getPhase2Events(conn, eventType, limit) {
    const [rows] = await conn.execute(`
    SELECT id, event_date, event_name, event_type, event_details,
           retry_count, marketplace, marketplace_id, status
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND event_type   = ?
      AND status       = 1
      AND retry_count  < 3
    ORDER BY priority ASC, id ASC
    LIMIT ?
  `, [eventType, limit]);
    return rows;
}
async function saveReportId(conn, eventId, details) {
    await conn.execute("UPDATE system_event_processes SET status = 1, event_details = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?", [JSON.stringify(details), eventId]);
}
async function setEventInProgress(conn, eventId) {
    await conn.execute("UPDATE system_event_processes SET event_status = 'IN_PROGRESS', updated_at = UNIX_TIMESTAMP() WHERE id = ?", [eventId]);
}
async function setEventDone(conn, eventId) {
    await conn.execute("UPDATE system_event_processes SET event_status = 'DONE', updated_at = UNIX_TIMESTAMP() WHERE id = ?", [eventId]);
}
async function setEventNoData(conn, eventId) {
    await conn.execute("UPDATE system_event_processes SET event_status = 'NO_DATA', updated_at = UNIX_TIMESTAMP() WHERE id = ?", [eventId]);
}
async function setEventPending(conn, eventId) {
    await conn.execute("UPDATE system_event_processes SET event_status = 'PENDING', updated_at = UNIX_TIMESTAMP() WHERE id = ?", [eventId]);
}
async function setEventFailed(conn, eventId, note) {
    await conn.execute(`UPDATE system_event_processes
     SET event_status = 'FAILED',
         retry_count  = retry_count + 1,
         note         = ?,
         updated_at   = UNIX_TIMESTAMP()
     WHERE id = ?`, [note ?? null, eventId]);
}
async function getPendingCount(conn) {
    const [rows] = await conn.execute("SELECT COUNT(id) AS cnt FROM system_event_processes WHERE event_status IN ('PENDING', 'IN_PROGRESS')");
    return Number(rows[0].cnt);
}
async function logError(conn, eventId, eventName, error) {
    const now = Math.floor(Date.now() / 1000);
    await conn.execute(`INSERT INTO user_system_event_log
       (system_event_process_id, event_name, event_type, error_message, created_at, updated_at)
     VALUES (?, ?, 'Pipeline', ?, ?, ?)`, [eventId, eventName, error.substring(0, 2000), now, now]);
}
async function getSpCredentials(conn, marketplaceId) {
    const [rows] = await conn.execute("SELECT id, credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1", [types_1.SP_CREDENTIALS, marketplaceId]);
    if (!rows.length)
        return null;
    const details = JSON.parse(rows[0].credential_details);
    return { id: rows[0].id, ...details };
}
async function getAdvCredentials(conn, marketplaceId) {
    const [rows] = await conn.execute("SELECT id, credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1", [types_1.ADV_CREDENTIALS, marketplaceId]);
    if (!rows.length)
        return null;
    const details = JSON.parse(rows[0].credential_details);
    return { id: rows[0].id, ...details };
}
async function updateAdvAccessToken(conn, credId, details) {
    await conn.execute("UPDATE user_credentials SET credential_details = ?, updated_at = UNIX_TIMESTAMP() WHERE id = ?", [JSON.stringify(details), credId]);
}

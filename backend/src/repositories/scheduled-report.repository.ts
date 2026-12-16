/** Main-DB `scheduled_reports` (see db/schema.ts). Raw SQL on the main pool, like account_notices. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { nowSec } from '../utils/time.util.js';
import { CLAIM_STALE_MS, MAX_ATTEMPTS, type ScheduleInput } from '../utils/scheduled-report.util.js';

export interface ScheduledReportRow extends ScheduleInput {
  id: number;
  user_id: number;
  created_by: number | null;
  created_at: number;
  last_sent_at: number | null;
  last_status: string | null;
  last_error: string | null;
}

const COLS = `id, user_id, marketplace_id, name, kind, cadence, weekday, day_of_month, send_hour, timezone,
  period_days, recipients, enabled, created_by, created_at, last_sent_at, last_status, last_error`;

const num = (v: unknown): number | null => (v == null ? null : Number(v));

function toRow(r: RowDataPacket): ScheduledReportRow {
  let recipients: string[] = [];
  try { const p = JSON.parse(String(r['recipients'])); if (Array.isArray(p)) recipients = p.map(String); } catch { /* none */ }
  return {
    id: Number(r['id']), user_id: Number(r['user_id']), marketplace_id: String(r['marketplace_id']), name: String(r['name'] ?? ''),
    kind: String(r['kind']) as ScheduledReportRow['kind'], cadence: String(r['cadence']) as ScheduledReportRow['cadence'],
    weekday: num(r['weekday']), day_of_month: num(r['day_of_month']), send_hour: Number(r['send_hour']), timezone: String(r['timezone']),
    period_days: Number(r['period_days']), recipients, enabled: Number(r['enabled']) === 1,
    created_by: num(r['created_by']), created_at: Number(r['created_at']),
    last_sent_at: num(r['last_sent_at']), last_status: r['last_status'] == null ? null : String(r['last_status']),
    last_error: r['last_error'] == null ? null : String(r['last_error']),
  };
}

export const scheduledReportRepository = {
  async listForUser(userId: number): Promise<ScheduledReportRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${COLS} FROM scheduled_reports WHERE user_id = ? AND deleted_at IS NULL ORDER BY id ASC`, [userId]);
    return rows.map(toRow);
  },

  async find(userId: number, id: number): Promise<ScheduledReportRow | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${COLS} FROM scheduled_reports WHERE id = ? AND user_id = ? AND deleted_at IS NULL`, [id, userId]);
    return rows[0] ? toRow(rows[0]) : null;
  },

  /** Every switched-on schedule (the sweep decides which are due). */
  async listEnabled(): Promise<ScheduledReportRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${COLS} FROM scheduled_reports WHERE enabled = 1 AND deleted_at IS NULL ORDER BY id ASC`);
    return rows.map(toRow);
  },

  async countForUser(userId: number): Promise<number> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM scheduled_reports WHERE user_id = ? AND deleted_at IS NULL', [userId]);
    return Number(rows[0]?.['n'] ?? 0);
  },

  async create(userId: number, createdBy: number | null, v: ScheduleInput): Promise<number> {
    const now = nowSec();
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO scheduled_reports (user_id, marketplace_id, name, kind, cadence, weekday, day_of_month, send_hour, timezone,
         period_days, recipients, enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, v.marketplace_id, v.name, v.kind, v.cadence, v.weekday, v.day_of_month, v.send_hour, v.timezone,
        v.period_days, JSON.stringify(v.recipients), v.enabled ? 1 : 0, createdBy, now, now]);
    return res.insertId;
  },

  async update(userId: number, id: number, v: ScheduleInput): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE scheduled_reports SET marketplace_id = ?, name = ?, kind = ?, cadence = ?, weekday = ?, day_of_month = ?,
         send_hour = ?, timezone = ?, period_days = ?, recipients = ?, enabled = ?, updated_at = ?
       WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
      [v.marketplace_id, v.name, v.kind, v.cadence, v.weekday, v.day_of_month, v.send_hour, v.timezone,
        v.period_days, JSON.stringify(v.recipients), v.enabled ? 1 : 0, nowSec(), id, userId]);
    return res.affectedRows > 0;
  },

  async remove(userId: number, id: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      'UPDATE scheduled_reports SET deleted_at = ?, enabled = 0 WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [nowSec(), id, userId]);
    return res.affectedRows > 0;
  },

  /**
   * Takes the right to send this slot. True for exactly one caller: not yet sent for the slot,
   * under MAX_ATTEMPTS tries, and no other claim younger than CLAIM_STALE_MS.
   */
  async claimSlot(id: number, slotMs: number, nowMs: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE scheduled_reports
          SET slot_attempts = IF(slot_at = ?, slot_attempts + 1, 1), slot_at = ?, claimed_at = ?
        WHERE id = ? AND deleted_at IS NULL AND enabled = 1
          AND (last_sent_at IS NULL OR last_sent_at * 1000 < ?)
          AND (slot_at IS NULL OR slot_at <> ? OR slot_attempts < ?)
          AND (claimed_at IS NULL OR claimed_at < ?)`,
      [slotMs, slotMs, nowMs, id, slotMs, slotMs, MAX_ATTEMPTS, nowMs - CLAIM_STALE_MS]);
    return res.affectedRows > 0;
  },

  async markSent(id: number): Promise<void> {
    await pool.query(
      `UPDATE scheduled_reports SET last_sent_at = ?, last_status = 'sent', last_error = NULL, claimed_at = NULL WHERE id = ?`, [nowSec(), id]);
  },

  async markFailed(id: number, error: string): Promise<void> {
    await pool.query(
      `UPDATE scheduled_reports SET last_status = 'failed', last_error = ?, claimed_at = NULL WHERE id = ?`, [error.slice(0, 300), id]);
  },

  /** "Send now" does not move the schedule: only the status line changes. */
  async markManual(id: number, ok: boolean, error: string | null): Promise<void> {
    await pool.query(
      `UPDATE scheduled_reports SET last_status = ?, last_error = ? WHERE id = ?`, [ok ? 'sent_now' : 'failed', error ? error.slice(0, 300) : null, id]);
  },
};

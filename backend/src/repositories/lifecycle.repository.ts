import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';

export interface FlowStateRow {
  user_id: number;
  flow: number;
  entry_event: string;
  entered_at: number;
  ended_at: number | null;
  end_reason: string | null;
  /** lifecycle_flow_state.data, parsed. */
  data: Record<string, unknown> | null;
}

export type EmailLogStatus = 'sending' | 'sent' | 'held' | 'skipped' | 'failed';

export interface EmailLogRow {
  id: number;
  email_key: string;
  status: EmailLogStatus;
  reason: string | null;
  attempts: number;
  last_attempt_at: number | null;
  sent_at: number | null;
}

/** Identifies one email in one flow run, plus what the log needs to know about it. */
export interface EmailLogEntry {
  userId: number;
  flow: number;
  flowEnteredAt: number;
  emailKey: string;
  category: string;
  countsTowardCap: boolean;
  dueAt: number;
}

function parseData(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === '') return null;
  try {
    const v = JSON.parse(String(raw)) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const STATE_COLUMNS = 'user_id, flow, entry_event, entered_at, ended_at, end_reason, data';

function toStateRow(r: RowDataPacket): FlowStateRow {
  return {
    user_id:     Number(r['user_id']),
    flow:        Number(r['flow']),
    entry_event: String(r['entry_event']),
    entered_at:  Number(r['entered_at']),
    ended_at:    r['ended_at'] == null ? null : Number(r['ended_at']),
    end_reason:  r['end_reason'] == null ? null : String(r['end_reason']),
    data:        parseData(r['data']),
  };
}

export const lifecycleRepository = {
  async recordEvent(userId: number, event: string, payload: unknown, at: number): Promise<void> {
    await pool.query(
      'INSERT INTO lifecycle_events (user_id, event, payload, occurred_at) VALUES (?, ?, ?, ?)',
      [userId, event, payload === undefined ? null : JSON.stringify(payload), at],
    );
  },

  /** When the user first emitted `event`, or null if never. */
  async eventTime(userId: number, event: string): Promise<number | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT MIN(occurred_at) AS at FROM lifecycle_events WHERE user_id = ? AND event = ?',
      [userId, event],
    );
    const at = rows[0]?.['at'];
    return at == null ? null : Number(at);
  },

  /**
   * Merges `patch` into one flow run's data (flow 4 records the confirm click
   * and the reason this way). Only that run, and only while it is running — a
   * link from a finished cancellation changes nothing. Returns whether it applied.
   */
  async mergeFlowData(userId: number, flow: number, enteredAt: number, patch: Record<string, unknown>, at: number): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT data FROM lifecycle_flow_state
        WHERE user_id = ? AND flow = ? AND entered_at = ? AND ended_at IS NULL LIMIT 1`,
      [userId, flow, enteredAt],
    );
    if (!rows[0]) return false;
    const merged = { ...(parseData(rows[0]['data']) ?? {}), ...patch };
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE lifecycle_flow_state SET data = ?, updated_at = ?
        WHERE user_id = ? AND flow = ? AND entered_at = ? AND ended_at IS NULL`,
      [JSON.stringify(merged), at, userId, flow, enteredAt],
    );
    return result.affectedRows === 1;
  },

  /** The audits recorded on the most recent audit_ready events, newest first. */
  async recentAudits(limit: number): Promise<Array<{ user_id: number; audit: Record<string, unknown> }>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT user_id, payload FROM lifecycle_events
        WHERE event = 'audit_ready' ORDER BY occurred_at DESC LIMIT ?`,
      [limit],
    );
    const out: Array<{ user_id: number; audit: Record<string, unknown> }> = [];
    for (const r of rows) {
      const audit = parseData(r['payload'])?.['audit'];
      if (audit && typeof audit === 'object') out.push({ user_id: Number(r['user_id']), audit: audit as Record<string, unknown> });
    }
    return out;
  },

  /** The payload of the user's most recent `event`, or null. */
  async lastEventPayload(userId: number, event: string): Promise<Record<string, unknown> | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT payload FROM lifecycle_events WHERE user_id = ? AND event = ? ORDER BY occurred_at DESC, id DESC LIMIT 1',
      [userId, event],
    );
    return rows[0] ? parseData(rows[0]['payload']) : null;
  },

  /** When the user last emitted `event`, or null if never. */
  async lastEventTime(userId: number, event: string): Promise<number | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT MAX(occurred_at) AS at FROM lifecycle_events WHERE user_id = ? AND event = ?',
      [userId, event],
    );
    const at = rows[0]?.['at'];
    return at == null ? null : Number(at);
  },

  /** Whether the user has ever emitted `event`. */
  async hasEvent(userId: number, event: string): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT 1 FROM lifecycle_events WHERE user_id = ? AND event = ? LIMIT 1',
      [userId, event],
    );
    return rows.length > 0;
  },

  /**
   * Starts `flow` for a user who has no flow row yet. Returns false when a row
   * already exists — signup is retried on a double-submitted OTP, and the first
   * one must keep its clock.
   */
  async enterFlowIfAbsent(userId: number, flow: number, entryEvent: string, at: number): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT IGNORE INTO lifecycle_flow_state
         (user_id, flow, entry_event, entered_at, ended_at, end_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [userId, flow, entryEvent, at, at, at],
    );
    return result.affectedRows === 1;
  },

  /**
   * Starts `flow` for a user, ending whatever flow they were in — but only when
   * that is allowed: the user has no flow row, their last flow has ended, or the
   * running flow is one of `replaces`. Spec global rule 1: entering a new flow
   * ends the previous one, so flow 2 replaces a running flow 1, never a flow 3.
   * Returns whether the user is now in `flow`.
   */
  async enterFlow(
    userId: number,
    flow: number,
    entryEvent: string,
    at: number,
    opts: { replaces: number[]; data?: Record<string, unknown> },
  ): Promise<boolean> {
    const data = opts.data ? JSON.stringify(opts.data) : null;
    const [inserted] = await pool.query<ResultSetHeader>(
      `INSERT IGNORE INTO lifecycle_flow_state
         (user_id, flow, entry_event, entered_at, ended_at, end_reason, data, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      [userId, flow, entryEvent, at, data, at, at],
    );
    if (inserted.affectedRows === 1) return true;

    const [updated] = await pool.query<ResultSetHeader>(
      `UPDATE lifecycle_flow_state
          SET flow = ?, entry_event = ?, entered_at = ?, ended_at = NULL, end_reason = NULL,
              data = ?, updated_at = ?
        WHERE user_id = ?
          AND (ended_at IS NOT NULL OR flow IN (?))
          AND NOT (flow = ? AND ended_at IS NULL)`,
      [flow, entryEvent, at, data, at, userId, opts.replaces.length ? opts.replaces : [0], flow],
    );
    return updated.affectedRows === 1;
  },

  /** Ends the user's run of `flow` if it is still running. Returns whether it was. */
  async endFlow(userId: number, flow: number, reason: string, at: number): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE lifecycle_flow_state SET ended_at = ?, end_reason = ?, updated_at = ?
        WHERE user_id = ? AND flow = ? AND ended_at IS NULL`,
      [at, reason, at, userId, flow],
    );
    return result.affectedRows === 1;
  },

  async listActiveStates(flows: number[]): Promise<FlowStateRow[]> {
    if (!flows.length) return [];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${STATE_COLUMNS} FROM lifecycle_flow_state WHERE ended_at IS NULL AND flow IN (?)`,
      [flows],
    );
    return rows.map(toStateRow);
  },

  async getActiveState(userId: number): Promise<FlowStateRow | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${STATE_COLUMNS} FROM lifecycle_flow_state WHERE user_id = ? AND ended_at IS NULL LIMIT 1`,
      [userId],
    );
    return rows[0] ? toStateRow(rows[0]) : null;
  },

  async listRunLog(userId: number, flowEnteredAt: number): Promise<EmailLogRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, email_key, status, reason, attempts, last_attempt_at, sent_at
         FROM lifecycle_email_log WHERE user_id = ? AND flow_entered_at = ?`,
      [userId, flowEnteredAt],
    );
    return rows.map((r) => ({
      id:              Number(r['id']),
      email_key:       String(r['email_key']),
      status:          String(r['status']) as EmailLogStatus,
      reason:          r['reason'] == null ? null : String(r['reason']),
      attempts:        Number(r['attempts'] ?? 0),
      last_attempt_at: r['last_attempt_at'] == null ? null : Number(r['last_attempt_at']),
      sent_at:         r['sent_at'] == null ? null : Number(r['sent_at']),
    }));
  },

  /**
   * Claims the first send of an email. The unique key on (user, email, run)
   * means exactly one caller wins, so two overlapping sweeps can never both
   * send. Returns the log row id for the winner, null otherwise.
   */
  async claimSend(e: EmailLogEntry, at: number): Promise<number | null> {
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT IGNORE INTO lifecycle_email_log
         (user_id, flow, flow_entered_at, email_key, status, category, counts_toward_cap,
          due_at, attempts, last_attempt_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'sending', ?, ?, ?, 1, ?, ?, ?)`,
      [e.userId, e.flow, e.flowEnteredAt, e.emailKey, e.category, e.countsTowardCap ? 1 : 0, e.dueAt, at, at, at],
    );
    return result.affectedRows === 1 ? result.insertId : null;
  },

  /** Re-claims a failed send for another attempt. */
  async claimRetry(logId: number, maxAttempts: number, at: number): Promise<boolean> {
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE lifecycle_email_log
          SET status = 'sending', attempts = attempts + 1, last_attempt_at = ?, updated_at = ?
        WHERE id = ? AND status = 'failed' AND attempts < ?`,
      [at, at, logId, maxAttempts],
    );
    return result.affectedRows === 1;
  },

  async markSent(logId: number, messageId: string, at: number): Promise<void> {
    await pool.query(
      `UPDATE lifecycle_email_log
          SET status = 'sent', sent_at = ?, message_id = ?, reason = NULL, updated_at = ?
        WHERE id = ?`,
      [at, messageId.slice(0, 255), at, logId],
    );
  },

  async markFailed(logId: number, reason: string, at: number): Promise<void> {
    await pool.query(
      `UPDATE lifecycle_email_log SET status = 'failed', reason = ?, updated_at = ? WHERE id = ?`,
      [reason.slice(0, 255), at, logId],
    );
  },

  /**
   * Records an email that will not be sent (held or skipped). Never overwrites
   * a sent or in-flight row; does replace a failed one, which is how a failed
   * send that has since become unsendable stops being retried.
   */
  async recordOutcome(e: EmailLogEntry, status: 'held' | 'skipped', reason: string, at: number): Promise<void> {
    await pool.query(
      `INSERT INTO lifecycle_email_log
         (user_id, flow, flow_entered_at, email_key, status, reason, category, counts_toward_cap,
          due_at, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE
         reason     = IF(status = 'failed', VALUES(reason), reason),
         updated_at = IF(status = 'failed', VALUES(updated_at), updated_at),
         status     = IF(status = 'failed', VALUES(status), status)`,
      [e.userId, e.flow, e.flowEnteredAt, e.emailKey, status, reason.slice(0, 255), e.category,
        e.countsTowardCap ? 1 : 0, e.dueAt, at, at],
    );
  },

  /** Every account that reached card_added, with when — the weekly report's audience. */
  async listActivatedUsers(): Promise<Array<{ user_id: number; activated_at: number }>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT user_id, MIN(occurred_at) AS activated_at FROM lifecycle_events
        WHERE event = 'card_added' GROUP BY user_id`,
    );
    return rows.map((r) => ({ user_id: Number(r['user_id']), activated_at: Number(r['activated_at']) }));
  },

  async getLogRow(userId: number, emailKey: string, flowEnteredAt: number): Promise<EmailLogRow | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, email_key, status, reason, attempts, last_attempt_at, sent_at
         FROM lifecycle_email_log WHERE user_id = ? AND email_key = ? AND flow_entered_at = ? LIMIT 1`,
      [userId, emailKey, flowEnteredAt],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id:              Number(r['id']),
      email_key:       String(r['email_key']),
      status:          String(r['status']) as EmailLogStatus,
      reason:          r['reason'] == null ? null : String(r['reason']),
      attempts:        Number(r['attempts'] ?? 0),
      last_attempt_at: r['last_attempt_at'] == null ? null : Number(r['last_attempt_at']),
      sent_at:         r['sent_at'] == null ? null : Number(r['sent_at']),
    };
  },

  /** When `emailKey` was last sent to the user, in any flow run. */
  async lastSentAt(userId: number, emailKey: string): Promise<number | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(sent_at) AS at FROM lifecycle_email_log
        WHERE user_id = ? AND email_key = ? AND status = 'sent'`,
      [userId, emailKey],
    );
    const at = rows[0]?.['at'];
    return at == null ? null : Number(at);
  },

  /** How many emails whose key starts with `prefix` the user has been sent. */
  async countSentWithPrefix(userId: number, prefix: string): Promise<number> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM lifecycle_email_log
        WHERE user_id = ? AND email_key LIKE ? AND status = 'sent'`,
      [userId, `${prefix}%`],
    );
    return Number(rows[0]?.['n'] ?? 0);
  },

  /** Lifecycle emails sent to a user in [from, to) that count toward the daily limit. */
  async countCappedSent(userId: number, from: number, to: number): Promise<number> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM lifecycle_email_log
        WHERE user_id = ? AND status = 'sent' AND counts_toward_cap = 1
          AND sent_at >= ? AND sent_at < ?`,
      [userId, from, to],
    );
    return Number(rows[0]?.['n'] ?? 0);
  },
};

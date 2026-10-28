import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';

/** Main-DB `email_logs` — see db/schema.ts. */

export type EmailLogStatus = 'sent' | 'failed';

export interface NewEmailLog {
  recipient: string;
  emailName: string;
  subject: string | null;
  status: EmailLogStatus;
  detail: string | null;
  sentAt: number;
  from?: string | null;
  bodyHtml?: string | null;
  attachmentNames?: string | null;
}

export interface EmailLogListFilters {
  search?: string;
  /** Inclusive unix-second bounds on sent_at. */
  from?: number;
  to?: number;
  status?: EmailLogStatus;
  page: number;
  pageSize: number;
}

export interface EmailLogListRow {
  id: number;
  user_id: number | null;
  user_name: string | null;
  recipient: string;
  email_name: string;
  subject: string | null;
  status: EmailLogStatus;
  detail: string | null;
  sent_at: number;
}

/** LIKE pattern for a user-typed search term, with its wildcards escaped. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export const emailLogRepository = {
  /** Writes one row; user_id is looked up from the recipient address. */
  async insert(log: NewEmailLog): Promise<void> {
    try {
      await pool.query<ResultSetHeader>(
        `INSERT INTO email_logs (user_id, recipient, email_name, subject, status, detail, from_address, body_html, attachment_names, sent_at)
         SELECT (SELECT u.id FROM users u WHERE u.email = ? ORDER BY u.deleted_at IS NULL DESC, u.id DESC LIMIT 1),
                ?, ?, ?, ?, ?, ?, ?, ?, ?`,
        [
          log.recipient,
          log.recipient,
          log.emailName.slice(0, 100),
          log.subject ? log.subject.slice(0, 255) : null,
          log.status,
          log.detail ? log.detail.slice(0, 255) : null,
          log.from ? log.from.slice(0, 255) : null,
          log.bodyHtml ?? null,
          log.attachmentNames ? log.attachmentNames.slice(0, 500) : null,
          log.sentAt,
        ],
      );
      return;
    } catch (err) {
      // Until the boot-time schema sync has added the body columns, log without them.
      if ((err as { code?: string }).code !== 'ER_BAD_FIELD_ERROR') throw err;
    }
    await pool.query<ResultSetHeader>(
      `INSERT INTO email_logs (user_id, recipient, email_name, subject, status, detail, sent_at)
       SELECT (SELECT u.id FROM users u WHERE u.email = ? ORDER BY u.deleted_at IS NULL DESC, u.id DESC LIMIT 1),
              ?, ?, ?, ?, ?, ?`,
      [
        log.recipient,
        log.recipient,
        log.emailName.slice(0, 100),
        log.subject ? log.subject.slice(0, 255) : null,
        log.status,
        log.detail ? log.detail.slice(0, 255) : null,
        log.sentAt,
      ],
    );
  },

  /** One page of logs, newest first, with the total for the pager. */
  async list(f: EmailLogListFilters): Promise<{ rows: EmailLogListRow[]; total: number }> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.search) {
      const p = likePattern(f.search);
      where.push('(l.email_name LIKE ? OR l.subject LIKE ? OR l.recipient LIKE ? OR u.name LIKE ?)');
      args.push(p, p, p, p);
    }
    if (f.from !== undefined) { where.push('l.sent_at >= ?'); args.push(f.from); }
    if (f.to !== undefined) { where.push('l.sent_at <= ?'); args.push(f.to); }
    if (f.status) { where.push('l.status = ?'); args.push(f.status); }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = 'FROM email_logs l LEFT JOIN users u ON u.id = l.user_id';

    const [countRows] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n ${from} ${whereSql}`, args);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT l.id, l.user_id, u.name AS user_name, l.recipient, l.email_name, l.subject, l.status, l.detail, l.sent_at
         ${from} ${whereSql}
        ORDER BY l.sent_at DESC, l.id DESC
        LIMIT ? OFFSET ?`,
      [...args, f.pageSize, (f.page - 1) * f.pageSize],
    );

    return {
      total: Number(countRows[0]?.['n'] ?? 0),
      rows: rows.map((r) => ({
        id:         Number(r['id']),
        user_id:    r['user_id'] == null ? null : Number(r['user_id']),
        user_name:  r['user_name'] == null ? null : String(r['user_name']),
        recipient:  String(r['recipient']),
        email_name: String(r['email_name']),
        subject:    r['subject'] == null ? null : String(r['subject']),
        status:     String(r['status']) as EmailLogStatus,
        detail:     r['detail'] == null ? null : String(r['detail']),
        sent_at:    Number(r['sent_at']),
      })),
    };
  },

  /** Deletes up to `limit` rows sent before `cutoff`; returns how many went. */
  async deleteOlderThan(cutoff: number, limit: number): Promise<number> {
    const [res] = await pool.query<ResultSetHeader>(
      'DELETE FROM email_logs WHERE sent_at < ? ORDER BY sent_at LIMIT ?',
      [cutoff, limit],
    );
    return res.affectedRows;
  },

  /** One log row with its stored body; null when there is no such row. */
  async getById(id: number): Promise<EmailLogDetail | null> {
    const cols = 'l.id, l.user_id, u.name AS user_name, l.recipient, l.email_name, l.subject, l.status, l.detail, l.sent_at';
    const sql = (extra: string) => `SELECT ${cols}${extra} FROM email_logs l LEFT JOIN users u ON u.id = l.user_id WHERE l.id = ?`;
    let rows: RowDataPacket[];
    try {
      [rows] = await pool.query<RowDataPacket[]>(sql(', l.from_address, l.body_html, l.attachment_names'), [id]);
    } catch (err) {
      if ((err as { code?: string }).code !== 'ER_BAD_FIELD_ERROR') throw err;
      [rows] = await pool.query<RowDataPacket[]>(sql(''), [id]);
    }
    const r = rows[0];
    if (!r) return null;
    return {
      ...(r as unknown as EmailLogListRow),
      from_address: r['from_address'] ?? null,
      body_html: r['body_html'] ?? null,
      attachment_names: r['attachment_names'] ?? null,
    };
  },
};

/** One log with what was sent, for the View button. */
export interface EmailLogDetail extends EmailLogListRow {
  from_address: string | null;
  body_html: string | null;
  attachment_names: string | null;
}

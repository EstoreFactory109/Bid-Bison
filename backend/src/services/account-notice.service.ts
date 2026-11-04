/**
 * One-off messages for one account (main-DB `account_notices`), shown once as a popup the
 * next time the seller opens Bid Bison. Only the seller's own session marks a notice seen:
 * an admin looking in through "Login as user" sees it without using it up.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { noEmDash } from '../utils/plain-text.util.js';

export interface AccountNotice {
  id: number;
  kind: string;
  title: string;
  body: string;
  cta_label: string | null;
  cta_path: string | null;
  created_at: number;
}

const nowSec = () => Math.floor(Date.now() / 1000);

export const accountNoticeService = {
  /** The oldest notice this account has not seen, or null. Never throws (no table yet = none). */
  async pending(userId: number): Promise<AccountNotice | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, kind, title, body, cta_label, cta_path, created_at FROM account_notices
        WHERE user_id = ? AND seen_at IS NULL ORDER BY id ASC LIMIT 1`,
      [userId],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const r = (rows as RowDataPacket[])[0];
    return r ? {
      id: Number(r['id']), kind: String(r['kind']), title: String(r['title']), body: String(r['body']),
      cta_label: r['cta_label'] == null ? null : String(r['cta_label']),
      cta_path: r['cta_path'] == null ? null : String(r['cta_path']),
      created_at: Number(r['created_at']),
    } : null;
  },

  /** Marks one of this account's notices seen. False when it is not theirs or already seen. */
  async markSeen(userId: number, id: number): Promise<boolean> {
    const [res] = await pool.query<ResultSetHeader>(
      'UPDATE account_notices SET seen_at = ? WHERE id = ? AND user_id = ? AND seen_at IS NULL',
      [nowSec(), id, userId],
    );
    return res.affectedRows > 0;
  },

  /** Adds a notice (no em dashes reach the seller). Returns its id. */
  async create(n: { userId: number; kind: string; title: string; body: string; ctaLabel?: string | null; ctaPath?: string | null }): Promise<number> {
    if (n.ctaPath && !/^\/[A-Za-z0-9/_?=&.-]*$/.test(n.ctaPath)) throw new Error('cta_path must be an app path like /automation/autopilot');
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO account_notices (user_id, kind, title, body, cta_label, cta_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [n.userId, n.kind.slice(0, 64), noEmDash(n.title).slice(0, 200), noEmDash(n.body), n.ctaLabel ? noEmDash(n.ctaLabel).slice(0, 80) : null, n.ctaPath ?? null, nowSec()],
    );
    return res.insertId;
  },
};

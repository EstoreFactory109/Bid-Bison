import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { likeContains } from '../utils/search-text.util.js';

/** Main-DB `user_page_views` and `user_activity_status` (activity monitoring) — see db/schema.ts. */

export type ActorKind = 'owner' | 'admin' | 'account_manager' | 'agency';

export interface PageViewRow {
  visit_id: string;
  activity_id: string;
  path: string;
  label: string | null;
  started_at: number;
  last_seen_at: number;
  actor_kind: ActorKind;
  actor_id: number | null;
}

export interface ActiveUserRow {
  user_id: number;
  last_seen_at: number;
  last_seen_path: string | null;
  name: string | null;
  email: string | null;
  seller_name: string | null;
  company_name: string | null;
  brand_names: string | null;
  user_type: number;
}

export interface CurrentVisitRow {
  user_id: number;
  path: string;
  label: string | null;
  started_at: number;
  last_seen_at: number;
}

/** Customers only: staff (admin, account manager) are never listed as active users. */
const CUSTOMER_TYPES_SQL = 'u.user_type IN (2, 3, 4)';

export const userActivityRepository = {
  /** Opens a visit, or moves its last_seen_at forward (never back). */
  async upsertVisit(v: {
    userId: number;
    visitId: string;
    activityId: string;
    path: string;
    label: string;
    now: number;
    actorKind: ActorKind;
    actorId: number | null;
  }): Promise<void> {
    await pool.query(
      `INSERT INTO user_page_views
         (user_id, visit_id, activity_id, path, label, started_at, last_seen_at, actor_kind, actor_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE last_seen_at = GREATEST(last_seen_at, VALUES(last_seen_at))`,
      [v.userId, v.visitId, v.activityId, v.path, v.label, v.now, v.now, v.actorKind, v.actorId],
    );
  },

  /**
   * The account's own latest activity. A page open always writes; a heartbeat writes only when
   * the stored time is at least `throttleSec` old, so an active account costs one write a minute.
   */
  async touchStatus(userId: number, path: string, now: number, opts: { force: boolean; throttleSec: number }): Promise<void> {
    const cutoff = opts.force ? now + 1 : now - opts.throttleSec;
    // The path is assigned first: MySQL applies the assignments left to right, so it must
    // read the OLD last_seen_at.
    await pool.query(
      `INSERT INTO user_activity_status (user_id, last_seen_at, last_seen_path)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE
         last_seen_path = IF(last_seen_at <= ?, VALUES(last_seen_path), last_seen_path),
         last_seen_at   = IF(last_seen_at <= ?, VALUES(last_seen_at), last_seen_at)`,
      [userId, now, path, cutoff, cutoff],
    );
  },

  /** Customers active since `since`, newest first. */
  async listActiveSince(since: number, opts: { search?: string; limit: number }): Promise<ActiveUserRow[]> {
    const params: unknown[] = [since];
    let searchSql = '';
    if (opts.search) {
      const p = likeContains(opts.search);
      searchSql = ` AND (u.name LIKE ? OR u.email LIKE ? OR u.seller_name LIKE ? OR u.company_name LIKE ? OR u.brand_names LIKE ?)`;
      params.push(p, p, p, p, p);
    }
    params.push(opts.limit);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT s.user_id, s.last_seen_at, s.last_seen_path,
              u.name, u.email, u.seller_name, u.company_name, u.brand_names, u.user_type
         FROM user_activity_status s
         JOIN users u ON u.id = s.user_id
        WHERE s.last_seen_at >= ? AND ${CUSTOMER_TYPES_SQL} AND u.deleted_at IS NULL${searchSql}
        ORDER BY s.last_seen_at DESC
        LIMIT ?`,
      params,
    );
    return rows as ActiveUserRow[];
  },

  /** The owner's visits still alive since `since`, for the "on <page>" line of active users. */
  async liveOwnerVisits(userIds: number[], since: number): Promise<CurrentVisitRow[]> {
    if (!userIds.length) return [];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT user_id, path, label, started_at, last_seen_at
         FROM user_page_views
        WHERE user_id IN (?) AND actor_kind = 'owner' AND last_seen_at >= ?`,
      [userIds, since],
    );
    return rows as CurrentVisitRow[];
  },

  async listVisits(userId: number, since: number, limit: number): Promise<PageViewRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT visit_id, activity_id, path, label, started_at, last_seen_at, actor_kind, actor_id
         FROM user_page_views
        WHERE user_id = ? AND started_at >= ?
        ORDER BY started_at DESC
        LIMIT ?`,
      [userId, since, limit],
    );
    return rows as PageViewRow[];
  },

  async findUser(userId: number): Promise<{ id: number; name: string | null; email: string | null; user_type: number; last_seen_at: number | null } | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT u.id, u.name, u.email, u.user_type, s.last_seen_at
         FROM users u
         LEFT JOIN user_activity_status s ON s.user_id = u.id
        WHERE u.id = ?
        LIMIT 1`,
      [userId],
    );
    return (rows[0] as any) ?? null;
  },

  async userType(userId: number): Promise<number | null> {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT user_type FROM users WHERE id = ? AND deleted_at IS NULL LIMIT 1',
      [userId],
    );
    return rows[0] ? Number(rows[0]['user_type']) : null;
  },

  async isAgencyOf(agencyId: number, sellerId: number): Promise<boolean> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM agency_seller_mapping
        WHERE agency_id = ? AND seller_id = ?
        LIMIT 1`,
      [agencyId, sellerId],
    );
    return rows.length > 0;
  },

  async namesOf(ids: number[]): Promise<Map<number, string>> {
    if (!ids.length) return new Map();
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT id, name, email FROM users WHERE id IN (?)',
      [ids],
    );
    return new Map(rows.map((r) => [Number(r['id']), String(r['name'] || r['email'] || `User ${r['id']}`)]));
  },

  /** Deletes visits started before `cutoff`, at most `limit` rows. */
  async deleteOlderThan(cutoff: number, limit: number): Promise<number> {
    const [res] = await pool.query<ResultSetHeader>(
      'DELETE FROM user_page_views WHERE started_at < ? LIMIT ?',
      [cutoff, limit],
    );
    return Number(res?.affectedRows ?? 0);
  },
};

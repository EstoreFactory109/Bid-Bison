import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { nowSec as now } from '../utils/time.util.js';

export interface AmsSubscriptionRow {
  id: number;
  user_id: number;
  db_name: string;
  marketplace_id: string;
  profile_id: string;
  advertiser_id: string | null;
  region: string;
  dataset_id: string;
  subscription_id: string | null;
  destination_arn: string | null;
  status: string;
  last_message_at: number | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

export const amsSubscriptionRepository = {
  async upsert(row: {
    user_id: number; db_name: string; marketplace_id: string; profile_id: string;
    region: string; dataset_id: string; subscription_id: string | null;
    destination_arn: string | null; status: string; last_error: string | null;
  }): Promise<void> {
    const ts = now();
    await pool.query(
      `INSERT INTO ams_subscriptions
         (user_id, db_name, marketplace_id, profile_id, region, dataset_id, subscription_id,
          destination_arn, status, last_error, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
       ON DUPLICATE KEY UPDATE
         db_name = VALUES(db_name), marketplace_id = VALUES(marketplace_id), region = VALUES(region),
         subscription_id = COALESCE(VALUES(subscription_id), subscription_id),
         destination_arn = VALUES(destination_arn), status = VALUES(status),
         last_error = VALUES(last_error), updated_at = VALUES(updated_at)`,
      [row.user_id, row.db_name, row.marketplace_id, row.profile_id, row.region, row.dataset_id,
       row.subscription_id, row.destination_arn, row.status, row.last_error, ts, ts],
    );
  },

  async findForProfile(userId: number, profileId: string): Promise<AmsSubscriptionRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM ams_subscriptions WHERE user_id = ? AND profile_id = ?`, [userId, profileId],
    );
    return rows as AmsSubscriptionRow[];
  },

  async list(filter: { userId?: number } = {}): Promise<AmsSubscriptionRow[]> {
    const [rows] = filter.userId
      ? await pool.query<RowDataPacket[]>(`SELECT * FROM ams_subscriptions WHERE user_id = ? ORDER BY id`, [filter.userId])
      : await pool.query<RowDataPacket[]>(`SELECT * FROM ams_subscriptions ORDER BY id`);
    return rows as AmsSubscriptionRow[];
  },

  async setStatus(id: number, status: string, lastError: string | null = null): Promise<void> {
    await pool.query(
      `UPDATE ams_subscriptions SET status = ?, last_error = ?, updated_at = ? WHERE id = ?`,
      [status, lastError, now(), id],
    );
  },

  /** Live subscriptions a message could belong to: same marketplace, not archived. */
  async findRoutable(marketplaceId: string): Promise<AmsSubscriptionRow[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM ams_subscriptions
       WHERE marketplace_id = ? AND status IN ('PENDING','ACTIVE')`,
      [marketplaceId],
    );
    return rows as AmsSubscriptionRow[];
  },

  async setAdvertiserId(userId: number, profileId: string, advertiserId: string): Promise<void> {
    await pool.query(
      `UPDATE ams_subscriptions SET advertiser_id = ?, updated_at = ? WHERE user_id = ? AND profile_id = ?`,
      [advertiserId, now(), userId, profileId],
    );
  },

  async touchLastMessage(userId: number, profileId: string, datasetId: string): Promise<void> {
    const ts = now();
    await pool.query(
      `UPDATE ams_subscriptions SET last_message_at = ?,
         status = IF(status = 'PENDING', 'ACTIVE', status)
       WHERE user_id = ? AND profile_id = ? AND dataset_id = ?`,
      [ts, userId, profileId, datasetId],
    );
  },
};

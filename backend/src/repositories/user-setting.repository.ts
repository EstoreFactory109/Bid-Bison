import type { RowDataPacket } from 'mysql2';
import type { Pool } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { pool } from '../config/db.js';
import { logger } from '../utils/logger.js';

export interface AppConfig {
  // ── Seller Central / LWA ────────────────────────────────────────────────
  lwa_application_id?:    string;
  lwa_client_id?:         string;
  lwa_client_secret?:     string;
  lwa_return_url?:        string;
  lwa_arn?:               string;

  // ── Amazon Advertising API ───────────────────────────────────────────────
  advertising_client_id?:     string;
  advertising_client_secret?: string;
  advertising_return_url?:    string;

  // ── AWS credentials (both naming conventions used in legacy rows) ────────
  aws_access_key?:     string;
  aws_secret_key?:     string;
  aws_iam_access_key?: string;
  aws_iam_secret_key?: string;
  aws_region?:         string;

  // ── Meta ─────────────────────────────────────────────────────────────────
  app_type?:         string;
  app_developer_id?: string;
}

export interface CredentialInsert {
  app_id?:             number | null;
  app_type:            string;
  credential_type:     string;
  credential_details:  string;
  marketplace_id:      string | null;
  marketplace:         string | null;
  region:              string | null;
  status?:             number;
  is_cogs_consider?:   number;
  profile_id?:         string | null;
}

export const userSettingRepository = {
  /**
   * The distinct Advertising-API profile ids active for a marketplace, read through the
   * caller's tenant pool. COALESCE handles legacy rows where profile_id column is NULL but
   * the value is stored inside credential_details JSON (saved before the column was populated).
   */
  async listAdvertisingProfileIds(pool: Pick<Pool, 'query'>, marketplaceId: string): Promise<string[]> {
    const [credRows] = await pool.query<RowDataPacket[]>(
      `SELECT COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
       FROM user_credentials
       WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`,
      [marketplaceId],
    );
    return [...new Set(credRows.map(r => String(r['profile_id'] ?? '')).filter(Boolean))];
  },

  /**
   * True when both Seller Central (SP-API) and Advertising API credentials are active.
   * Throws on a DB error: callers decide whether "unknown" means skip or retry, so an
   * outage is never read as "not connected" (which sent connect nudges to connected sellers).
   */
  async hasBothApisConnected(dbName: string): Promise<boolean> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      'SELECT DISTINCT credential_type FROM user_credentials WHERE status = 1',
    );
    const types = new Set((rows as RowDataPacket[]).map((r) => String(r['credential_type'])));
    return types.has('SP-API') && types.has('Advertising-API');
  },

  async getAppConfig(_dbName?: string): Promise<AppConfig> {
    // app_configuration lives in the master DB (esf), not in tenant DBs.
    // _dbName is kept for call-site compatibility but is intentionally unused.
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT
          lwa_application_id, lwa_client_id, lwa_client_secret,
          lwa_return_url, lwa_arn,
          advertising_client_id, advertising_client_secret, advertising_return_url,
          aws_access_key, aws_secret_key,
          aws_iam_access_key, aws_iam_secret_key, aws_region,
          app_type, app_developer_id
        FROM app_configuration
        LIMIT 1`,
      );
      return (rows[0] ?? {}) as AppConfig;
    } catch (err) {
      logger.error('[app_configuration] Failed to read from master DB', { error: err instanceof Error ? err.message : String(err) });
      return {};
    }
  },

  async listCredentials(dbName: string, credentialType?: string): Promise<RowDataPacket[]> {
    try {
      const pool = getTenantPool(dbName);
      const [rows] = credentialType
        ? await pool.query<RowDataPacket[]>(
            'SELECT * FROM user_credentials WHERE credential_type = ? AND deleted_at IS NULL ORDER BY id DESC',
            [credentialType],
          )
        : await pool.query<RowDataPacket[]>(
            'SELECT * FROM user_credentials WHERE deleted_at IS NULL ORDER BY id DESC',
          );
      return rows;
    } catch {
      return [];
    }
  },

  /**
   * Unix seconds a report of this connection last finished arriving (DONE or NO_DATA), for the
   * Settings page. Newest event by id, read backwards on the primary key: recent rows are almost
   * all finished, so this stops after a few rows (a GROUP BY over the table took 4 s on a large
   * tenant). Null when none arrived yet or the read failed.
   */
  async lastSyncAt(dbName: string, marketplaceId: string, kind: 'SP-API' | 'Advertising-API'): Promise<number | null> {
    try {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT updated_at FROM system_event_processes FORCE INDEX (PRIMARY)
         WHERE event_type = ? AND marketplace_id = ? AND event_status IN ('DONE', 'NO_DATA')
         ORDER BY id DESC LIMIT 1`,
        [kind === 'SP-API' ? 'SP API Report' : 'Advertising Report', marketplaceId],
      );
      const v = Number(rows[0]?.['updated_at']);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch {
      return null;
    }
  },

  async findCredentialByTypeAndMarketplace(
    dbName: string,
    credentialType: string,
    marketplaceId: string,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? AND deleted_at IS NULL LIMIT 1',
      [credentialType, marketplaceId],
    );
    return rows[0] ?? null;
  },

  /**
   * How many distinct marketplaces currently have a live advertising profile.
   * This is the quantity the subscription tiers are priced on.
   */
  async countActiveAdvertisingMarketplaces(dbName: string): Promise<number> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT marketplace_id) AS total
         FROM user_credentials
        WHERE credential_type = 'Advertising-API'
          AND status = 1
          AND deleted_at IS NULL
          AND marketplace_id IS NOT NULL
          AND marketplace_id <> ''`,
    );
    return Number(rows[0]?.['total'] ?? 0);
  },

  /**
   * Brand / account names of the live connections (Advertising profiles first, then SP-API),
   * read from credential_details.seller_name, where both connect paths store them (the plain
   * seller_name column is never written). Same source as the admin list's Brand column.
   */
  async listConnectedBrandNames(dbName: string): Promise<string[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.seller_name')) AS brand
         FROM user_credentials
        WHERE status = 1 AND deleted_at IS NULL AND JSON_VALID(credential_details)
        ORDER BY credential_type = 'Advertising-API' DESC, id`,
    );
    return rows.map((r) => r['brand'] as string | null).filter((b): b is string => !!b && b !== 'null');
  },

  /**
   * Whether this marketplace already occupies a slot in the plan's allowance.
   *
   * Must match `countActiveAdvertisingMarketplaces` exactly (`status = 1 AND
   * deleted_at IS NULL`) — a soft-deleted row counts as *not* occupying a slot,
   * because reactivating it increases the active total by one.
   */
  async hasActiveAdvertisingMarketplace(dbName: string, marketplaceId: string): Promise<boolean> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM user_credentials
        WHERE credential_type = 'Advertising-API'
          AND marketplace_id = ?
          AND status = 1
          AND deleted_at IS NULL
        LIMIT 1`,
      [marketplaceId],
    );
    return rows.length > 0;
  },

  async findSpCredentialBySellerAndMarketplace(
    dbName:           string,
    marketplaceId:    string,
    sellingPartnerId: string,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM user_credentials
       WHERE credential_type = 'SP-API'
         AND marketplace_id  = ?
         AND COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.selling_partner_id'))) = ?
         AND deleted_at IS NULL
       LIMIT 1`,
      [marketplaceId, sellingPartnerId],
    );
    return rows[0] ?? null;
  },

  async findCredentialByRegionAndType(
    dbName: string,
    region: string,
    credentialType: string,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM user_credentials WHERE region = ? AND credential_type = ? AND deleted_at IS NULL LIMIT 1',
      [region, credentialType],
    );
    return rows[0] ?? null;
  },

  async insertCredential(dbName: string, data: CredentialInsert): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    try {
      await pool.query(
        `INSERT INTO user_credentials
          (app_id, app_type, credential_type, credential_details, marketplace_id, marketplace, region, status, is_cogs_consider, profile_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.app_id ?? null,
          data.app_type,
          data.credential_type,
          data.credential_details,
          data.marketplace_id,
          data.marketplace,
          data.region,
          data.status ?? 1,
          data.is_cogs_consider ?? 0,
          data.profile_id ?? null,
          now,
          now,
        ],
      );
    } catch (err) {
      // Unique-index backstop tripped by a concurrent request (race condition).
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
        const kind = data.credential_type === 'SP-API' ? 'seller account' : 'advertising profile';
        throw new Error(`This marketplace already has a connected ${kind}`);
      }
      throw err;
    }
  },

  async findCredentialByProfileId(
    dbName: string,
    profileId: string | number,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM user_credentials
       WHERE app_type = 'Marketplace'
         AND credential_type = 'Advertising-API'
         AND deleted_at IS NULL
         AND COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) = ?
       LIMIT 1`,
      [String(profileId)],
    );
    return rows[0] ?? null;
  },

  async findCredentialByProfileIdAny(
    dbName: string,
    profileId: string | number,
  ): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM user_credentials
       WHERE app_type = 'Marketplace'
         AND credential_type = 'Advertising-API'
         AND COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) = ?
       ORDER BY deleted_at IS NULL DESC, id DESC
       LIMIT 1`,
      [String(profileId)],
    );
    return rows[0] ?? null;
  },

  async updateCredentialById(dbName: string, id: number, data: CredentialInsert): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    try {
      await pool.query(
        `UPDATE user_credentials
         SET credential_details = ?, marketplace_id = ?, marketplace = ?, region = ?, status = ?, profile_id = ?,
             deleted_at = NULL, deleted_by = NULL, reconnect_required_at = NULL, updated_at = ?
         WHERE id = ?`,
        [data.credential_details, data.marketplace_id, data.marketplace, data.region, data.status ?? 1, data.profile_id ?? null, now, id],
      );
      // Reconnected: whatever the flag was for is answered.
      await pool.query(`UPDATE user_credentials SET reconnect_reason = NULL WHERE id = ?`, [id]).catch(() => undefined);
    } catch (err) {
      // Reactivating a soft-deleted row (deleted_at = NULL) can collide with the
      // unique active-marketplace index. Surface a friendly message instead of a 500.
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') {
        const kind = data.credential_type === 'SP-API' ? 'seller account' : 'advertising profile';
        throw new Error(`This marketplace already has a connected ${kind}`);
      }
      throw err;
    }
  },

  async findTimezone(
    dbName: string,
    userId: string,
    marketplaceId: string,
  ): Promise<RowDataPacket | null> {
    try {
      const pool = getTenantPool(dbName);
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT id FROM user_timezone WHERE user_id = ? AND marketplace_id = ? LIMIT 1',
        [userId, marketplaceId],
      );
      return rows[0] ?? null;
    } catch {
      return null;
    }
  },

  async insertTimezone(dbName: string, data: {
    userId:        string;
    timezone:      string;
    marketplaceId: string;
    marketplace:   string | null;
    region:        string | null;
  }): Promise<void> {
    try {
      const pool = getTenantPool(dbName);
      const now = Math.floor(Date.now() / 1000);
      await pool.query(
        `INSERT IGNORE INTO user_timezone
          (user_id, time_zone, marketplace_id, marketplace, region, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [data.userId, data.timezone, data.marketplaceId, data.marketplace, data.region, now, now],
      );
    } catch {
      // Non-critical — timezone record not essential for credential flow
    }
  },

  async findCredentialById(dbName: string, id: number): Promise<RowDataPacket | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT * FROM user_credentials WHERE id = ? AND deleted_at IS NULL LIMIT 1',
      [id],
    );
    return rows[0] ?? null;
  },

  async deleteCredentialById(dbName: string, id: number, deletedBy: number): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      'UPDATE user_credentials SET deleted_at = ?, deleted_by = ?, status = 0, updated_at = ? WHERE id = ?',
      [now, deletedBy, now, id],
    );
  },

  async deactivateSchedulerByProfileId(dbName: string, profileId: string): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      'UPDATE user_data_scheduler SET status = 0, updated_at = ? WHERE profile_id = ?',
      [now, profileId],
    );
  },

  async deactivateSchedulerByMarketplace(dbName: string, marketplaceId: string): Promise<void> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      'UPDATE user_data_scheduler SET status = 0, updated_at = ? WHERE marketplace_id = ? AND (profile_id IS NULL OR profile_id = "")',
      [now, marketplaceId],
    );
  },
};

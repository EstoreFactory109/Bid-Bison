import type { RowDataPacket } from 'mysql2';
import { pool } from '../config/db.js';
import { logger } from '../utils/logger.js';

/**
 * Global, system-wide settings stored in the master DB (esf), keyed by string.
 *
 * Unlike `app_configuration` (a single wide row of API credentials), this is a
 * simple key/value store for operational feature flags. The table is
 * self-provisioned (CREATE TABLE IF NOT EXISTS) the same way the env-plan
 * mirror is, so it works on databases that predate any migration that adds it.
 */

/** Toggle: when 'true' Stripe checkout collects a card; when 'false' it does not. */
export const STRIPE_COLLECT_CARD_KEY = 'stripe_collect_card';
export const AUTOPILOT_ENABLED_KEY = 'autopilot_enabled';

let tableEnsured = false;

async function ensureTable(): Promise<void> {
  if (tableEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key   VARCHAR(100) NOT NULL PRIMARY KEY,
      setting_value TEXT NULL,
      updated_at    INT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  tableEnsured = true;
}

export const appSettingsRepository = {
  async getValue(key: string): Promise<string | null> {
    try {
      await ensureTable();
      const [rows] = await pool.query<RowDataPacket[]>(
        'SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1',
        [key],
      );
      return (rows[0]?.['setting_value'] as string | null) ?? null;
    } catch (err) {
      logger.error('[app_settings] read failed', { key, error: err instanceof Error ? err.message : String(err) });
      return null;
    }
  },

  async setValue(key: string, value: string): Promise<void> {
    await ensureTable();
    const now = Math.floor(Date.now() / 1000);
    await pool.query(
      `INSERT INTO app_settings (setting_key, setting_value, updated_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_at = VALUES(updated_at)`,
      [key, value, now],
    );
  },

  /**
   * Whether Stripe checkout should collect a payment method.
   * Defaults to TRUE (collect card) when the flag has never been set, preserving
   * the historical "always collect a card" behaviour.
   */
  async getStripeCollectCard(): Promise<boolean> {
    const raw = await appSettingsRepository.getValue(STRIPE_COLLECT_CARD_KEY);
    if (raw === null) return true;
    return raw === 'true' || raw === '1';
  },

  async setStripeCollectCard(collect: boolean): Promise<void> {
    await appSettingsRepository.setValue(STRIPE_COLLECT_CARD_KEY, collect ? 'true' : 'false');
  },

  /**
   * Platform-wide Autopilot switch.
   *
   * Defaults to FALSE — the opposite of the flag above, and deliberately so. Autopilot
   * spends a seller's advertising budget without asking, so during beta an unset flag must
   * mean "off everywhere", not "on for everyone who upgrades". Turning it on is a decision
   * someone makes; it must never be the consequence of a deploy.
   *
   * Read at the point of decision with no caching, so flipping it off takes effect on the
   * next planner tick rather than the next restart.
   */
  async getAutopilotEnabled(): Promise<boolean> {
    const raw = await appSettingsRepository.getValue(AUTOPILOT_ENABLED_KEY);
    if (raw === null) return false;
    return raw === 'true' || raw === '1';
  },

  async setAutopilotEnabled(enabled: boolean): Promise<void> {
    await appSettingsRepository.setValue(AUTOPILOT_ENABLED_KEY, enabled ? 'true' : 'false');
  },
};

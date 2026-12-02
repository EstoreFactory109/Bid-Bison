import type { Pool, RowDataPacket } from 'mysql2/promise';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { autopilotAdminStatus } from '../utils/autopilot-guard.util.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { getExchangeRates } from '../lib/exchange-rate.client.js';
import { USD_EXCHANGE_RATES } from './agency-broadcast.service.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { userSettingRepository } from '../repositories/user-setting.repository.js';
import { joinBrandNames } from '../utils/search-text.util.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { invalidateAdminUsersList } from '../utils/cache.util.js';
import { logger } from '../utils/logger.js';

/** Trailing window, today included — the same "last 30 days" the dashboard shows. */
export const SALES_SNAPSHOT_DAYS = 30;

/** Tenants swept at once. Low on purpose: the order query scans a month of order lines. */
const CONCURRENCY = 3;

/** Per query. A tenant that hits it keeps its previous figures until the next sweep. */
const QUERY_TIMEOUT_MS = 60_000;

/** Listings runs tried, newest first, before a marketplace is counted as having none. */
const RUNS_TRIED_PER_MARKETPLACE = 3;

export interface MarketplaceSales {
  marketplace_id: string;
  sales: number;
  currency: string | null;
  products: number;
}

export interface SalesSnapshot {
  sales_30d: number;
  sales_30d_usd: number;
  sales_30d_marketplace_id: string;
  products_count: number;
}

function toUsd(amount: number, currency: string | null, rates: Record<string, number>): number {
  const rate = currency ? rates[currency.toUpperCase()] : undefined;
  // Unknown currency: compare at face value rather than drop the marketplace.
  return rate && rate > 0 ? amount / rate : amount;
}

/**
 * Picks the one marketplace the admin list shows: highest 30-day sales, compared in USD
 * so a JPY or INR figure does not outrank a USD one by sheer digit count. Ties (most often
 * "no sales anywhere yet") go to the marketplace with more products. Null when the tenant
 * has neither orders nor products.
 */
export function pickTopMarketplace(
  rows: MarketplaceSales[],
  rates: Record<string, number>,
): SalesSnapshot | null {
  let best: SalesSnapshot | null = null;
  for (const r of rows) {
    const usd = toUsd(r.sales, r.currency, rates);
    if (
      !best ||
      usd > best.sales_30d_usd ||
      (usd === best.sales_30d_usd && r.products > best.products_count)
    ) {
      best = {
        sales_30d:                Math.round(r.sales * 100) / 100,
        sales_30d_usd:            Math.round(usd * 100) / 100,
        sales_30d_marketplace_id: r.marketplace_id,
        products_count:           r.products,
      };
    }
  }
  return best;
}

/**
 * Live listings in each marketplace, read from its latest listings report only.
 *
 * product_report_data has no date column, so the saver never deletes from it: every
 * merchant-listings run appends a complete copy of the catalog under its own
 * system_event_process_id. Counting across the whole table therefore means grouping
 * every copy ever stored — minutes on a large account (one tenant holds 7M rows for a
 * 69k-SKU catalog) — and it also counts listings removed long ago. The newest run that
 * stored rows IS the current catalog, and system_event_process_id is indexed.
 */
async function readProductCounts(pool: Pool): Promise<Map<string, number>> {
  const [runs] = await pool.query<RowDataPacket[]>({
    sql: `SELECT id, marketplace_id FROM system_event_processes
          WHERE event_name = 'get_merchant_listings_all_data' AND event_status = 'DONE'
            AND marketplace_id IS NOT NULL AND marketplace_id <> ''
          ORDER BY id DESC LIMIT 50`,
    timeout: QUERY_TIMEOUT_MS,
  });

  const runsByMp = new Map<string, number[]>();
  for (const r of runs) {
    const mp = String(r['marketplace_id']);
    const ids = runsByMp.get(mp) ?? [];
    if (ids.length < RUNS_TRIED_PER_MARKETPLACE) ids.push(Number(r['id']));
    runsByMp.set(mp, ids);
  }

  const counts = new Map<string, number>();
  for (const [mp, ids] of runsByMp) {
    // A DONE run can still have stored nothing (an empty report); fall back to the one before.
    for (const id of ids) {
      // One row per SKU + ASIN, as on the Product List page.
      const [rows] = await pool.query<RowDataPacket[]>({
        sql: `SELECT COUNT(*) AS products FROM (
                SELECT 1 FROM product_report_data
                WHERE system_event_process_id = ?
                GROUP BY seller_sku, asin1
              ) _p`,
        timeout: QUERY_TIMEOUT_MS,
      }, [id]);
      const n = Number(rows[0]?.['products']) || 0;
      if (n > 0) { counts.set(mp, n); break; }
    }
  }
  return counts;
}

/** Per-marketplace 30-day order sales and product counts for one tenant. */
export async function readTenant(dbName: string): Promise<MarketplaceSales[]> {
  const pool = getTenantPool(dbName);

  // The live SP-API connections decide which marketplaces count at all. Disconnecting
  // soft-deletes the credential but leaves its orders and listings behind, so reading the
  // data tables alone would keep showing figures for an account that is no longer
  // connected. Connected but nothing sold this month reads 0, not "not computed".
  const connectedQ = pool.query<RowDataPacket[]>({
    sql: `SELECT DISTINCT marketplace_id FROM user_credentials
          WHERE credential_type = 'SP-API' AND status = 1 AND deleted_at IS NULL
            AND marketplace_id IS NOT NULL AND marketplace_id <> ''`,
    timeout: QUERY_TIMEOUT_MS,
  });

  // Sales: the dashboard's Total Sales definition (advertisingRepository.getOrderSales) —
  // cancellations dropped, duplicate order lines collapsed — grouped by marketplace.
  const salesQ = pool.query<RowDataPacket[]>({
    sql: `SELECT marketplace_id, ROUND(IFNULL(SUM(item_price), 0), 2) AS sales, MAX(currency) AS currency
          FROM (
            SELECT marketplace_id, amazon_order_id, sku,
                   MAX(item_price) AS item_price, MAX(currency) AS currency
            FROM order_report_data
            WHERE purchase_date_n >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
              AND marketplace_id IS NOT NULL AND marketplace_id <> ''
              AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
              AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
            GROUP BY marketplace_id, amazon_order_id, sku
          ) _lines
          GROUP BY marketplace_id`,
    timeout: QUERY_TIMEOUT_MS,
  }, [SALES_SNAPSHOT_DAYS - 1]);

  const [[connectedRows], [salesRows], productCounts] = await Promise.all([
    connectedQ, salesQ, readProductCounts(pool),
  ]);

  const byMp = new Map<string, MarketplaceSales>();
  const entry = (id: string): MarketplaceSales => {
    let e = byMp.get(id);
    if (!e) {
      e = {
        marketplace_id: id,
        sales:          0,
        currency:       getMarketplaceById(id)?.currency_code ?? null,
        products:       0,
      };
      byMp.set(id, e);
    }
    return e;
  };
  for (const r of connectedRows) entry(String(r['marketplace_id']));
  // Data for a marketplace that is not (or no longer) connected is ignored.
  for (const r of salesRows) {
    const e = byMp.get(String(r['marketplace_id']));
    if (!e) continue;
    e.sales = Number(r['sales']) || 0;
    e.currency ??= (r['currency'] as string | null) || null;
  }
  for (const [mp, n] of productCounts) {
    const e = byMp.get(mp);
    if (e) e.products = n;
  }
  return [...byMp.values()];
}

export const salesSnapshotService = {
  /**
   * Recomputes the admin list's Sales (30d) / Products figures for every tenant and
   * stores them on the users row. A tenant that cannot be read keeps its previous
   * figures — a stale number beats a blank one for a list that is only a guide.
   */
  async run(): Promise<{ updated: number; failed: number }> {
    const tenants = await userManagementRepository.findForSalesSnapshot();
    if (!tenants.length) return { updated: 0, failed: 0 };

    // Fetched once per sweep, never per tenant.
    const rates = await getExchangeRates(USD_EXCHANGE_RATES);
    const now = Math.floor(Date.now() / 1000);
    let updated = 0;
    let failed = 0;
    let next = 0;

    const worker = async (): Promise<void> => {
      while (next < tenants.length) {
        const tenant = tenants[next++]!;
        try {
          // Brand names for the Manage Users search first: a slow sales read must not hold them up.
          await salesSnapshotService.syncBrandNames(tenant.id, tenant.db_name).catch((err: unknown) =>
            logger.debug(`brand-names: skipped userId=${tenant.id} - ${(err as Error).message}`));
          const snapshot = pickTopMarketplace(await readTenant(tenant.db_name), rates);
          await userManagementRepository.saveSalesSnapshot(tenant.id, snapshot, now);
          // Same pass keeps the list's Autopilot flag right (a missed live update, or a
          // tenant that set Autopilot up before the flag existed).
          await autopilotRepository.listSettingsStrict(tenant.db_name)
            .then((s) => userManagementRepository.setAutopilotStatus(tenant.id, autopilotAdminStatus(s), now))
            .catch(() => null);
          updated += 1;
        } catch (err) {
          failed += 1;
          logger.warn(`sales-snapshot: skipped userId=${tenant.id} - ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tenants.length) }, worker));

    await invalidateAdminUsersList();
    logger.info(`sales-snapshot: updated ${updated}/${tenants.length} tenants (${failed} failed)`);
    return { updated, failed };
  },

  /**
   * Fills the Manage Users Autopilot flag for every account from its autopilot_settings, and
   * the searchable brand names, in one pass. Run at every boot: the flag is otherwise only
   * written when a seller changes Autopilot or by the 6-hour sweep, so after the column first
   * shipped every account that had Autopilot on long before (That Mouse) showed nothing.
   * Two small queries per tenant.
   */
  async syncAutopilotFlags(): Promise<{ on: number; checked: number }> {
    const tenants = await userManagementRepository.findForSalesSnapshot();
    const now = Math.floor(Date.now() / 1000);
    let on = 0;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < tenants.length) {
        const t = tenants[next++]!;
        try {
          // Brand names for the Manage Users search, at boot too: the 6-hour sweep is slow
          // and the column starts empty. One small query; a failure leaves the old copy.
          await salesSnapshotService.syncBrandNames(t.id, t.db_name).catch((err: unknown) =>
            logger.debug(`brand-names: skipped userId=${t.id} - ${(err as Error).message}`));
          const status = autopilotAdminStatus(await autopilotRepository.listSettingsStrict(t.db_name));
          await userManagementRepository.setAutopilotStatus(t.id, status, now);
          if (status === 'auto' || status === 'suggest') on += 1;
        } catch (err) {
          logger.debug(`autopilot-flags: skipped userId=${t.id} - ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tenants.length) }, worker));
    await invalidateAdminUsersList();
    logger.info(`autopilot-flags: ${on} of ${tenants.length} accounts have Autopilot on`);
    return { on, checked: tenants.length };
  },

  /**
   * Copies the account's connected brand names (tenant credentials) onto users.brand_names,
   * the column the Manage Users search reads. Throws when the tenant cannot be read, so the
   * previous copy stays.
   */
  async syncBrandNames(userId: number, dbName: string): Promise<void> {
    const names = await userSettingRepository.listConnectedBrandNames(dbName);
    await userManagementRepository.setBrandNames(userId, joinBrandNames(names));
  },

  /** True once any account has a snapshot — used to decide whether to sweep at boot. */
  async hasAnySnapshot(): Promise<boolean> {
    return userManagementRepository.hasAnySalesSnapshot();
  },
};

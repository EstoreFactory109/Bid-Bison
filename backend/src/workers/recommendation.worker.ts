import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { generateRecommendations, prioritizeRecommendations } from '../utils/recommendation.util.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import { sendRecommendationAlertEmail, type AlertChange, ALERT_LABELS } from '../services/mail.service.js';
import { userRepository } from '../repositories/user.repository.js';
import { unadvertisedProductsService, type UnadvertisedResult } from '../services/unadvertised-products.service.js';
import { nonAdvertisedRecords } from '../utils/product-alert.util.js';
import { chunk } from '../utils/number.util.js';
import { LATEST_LISTING_SNAPSHOT_JOIN, OUT_OF_STOCK_STATUS_SQL } from '../utils/product-alert.util.js';
import { buyBoxService } from '../services/buy-box.service.js';
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { RecommendationJobData, KpiSnapshot } from '../types/advertising.types.js';

// ── helpers ──────────────────────────────────────────────────────────────────

function mergeMetrics(rows: RowDataPacket[]): Map<string, KpiSnapshot & { campaign_name: string }> {
  const map = new Map<string, KpiSnapshot & { campaign_name: string }>();
  for (const r of rows) {
    const id = String(r['campaign_id'] ?? '');
    if (!id) continue;
    const existing = map.get(id);
    if (!existing) {
      map.set(id, {
        campaign_name: String(r['campaign_name'] ?? ''),
        impressions:   Number(r['impressions'] ?? 0),
        clicks:        Number(r['clicks'] ?? 0),
        spend:         Number(r['spend'] ?? 0),
        sales:         Number(r['sales'] ?? 0),
        orders:        Number(r['orders'] ?? 0),
        acos:          Number(r['acos'] ?? 0),
        roas:          Number(r['roas'] ?? 0),
        cpc:           Number(r['cpc'] ?? 0),
        ctr:           Number(r['ctr'] ?? 0),
        cvr:           Number(r['cvr'] ?? 0),
      });
    } else {
      existing.impressions += Number(r['impressions'] ?? 0);
      existing.clicks      += Number(r['clicks'] ?? 0);
      existing.spend       += Number(r['spend'] ?? 0);
      existing.sales       += Number(r['sales'] ?? 0);
      existing.orders      += Number(r['orders'] ?? 0);
    }
  }
  return map;
}

// Delete all existing rows for a type before reinserting (keeps data fresh, avoids duplicates)
async function clearAlerts(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
  alertType: string,
): Promise<void> {
  await pool.query(
    `DELETE FROM recommendation_alerts_history WHERE marketplace_id = ? AND alert_type = ?`,
    [marketplaceId, alertType],
  ).catch(() => null);
}

/** Alert rows per INSERT statement. */
const INSERT_BATCH = 500;

/**
 * Writes the alert rows, INSERT_BATCH a statement. They were written one statement per row:
 * a large catalogue (account 326: 98,344 Non-Advertised rows) held a worker slot for over an
 * hour, and with 4 slots the day's later accounts waited for hours (Dec 2026). A batch that
 * fails is logged and the rest are still written (as before, one bad row never stops the list).
 */
async function insertAlerts(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
  alertType: string,
  records: Record<string, unknown>[],
): Promise<void> {
  for (const batch of chunk(records, INSERT_BATCH)) {
    await pool.query(
      `INSERT INTO recommendation_alerts_history
         (alert_type, marketplace_id, history_date, json_data, is_read, created_at, updated_at)
       VALUES ${batch.map(() => '(?, ?, CURDATE(), ?, 0, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())').join(', ')}`,
      batch.flatMap((record) => [alertType, marketplaceId, JSON.stringify(record)]),
    ).catch((err: Error) => logger.warn(`recommendation: ${alertType} insert of ${batch.length} rows failed marketplace=${marketplaceId}: ${err.message}`));
  }
}

// ── KPI campaign-level alerts ─────────────────────────────────────────────────

async function runKpiAlerts(data: RecommendationJobData): Promise<void> {
  const defaults = getDefaultDateRange();
  const startDate = data.dateRange?.start ?? defaults.start_date;
  const endDate   = data.dateRange?.end   ?? defaults.end_date;

  const snapshot = await advertisingRepository.getCampaignMetricsSnapshot(
    data.dbName,
    data.marketplaceId,
    startDate,
    endDate,
  );

  const all = [...snapshot.sp, ...snapshot.sb, ...snapshot.sd];
  const campaignMap = mergeMetrics(all);
  if (campaignMap.size === 0) return;

  const pool = getTenantPool(data.dbName);
  let generated = 0;

  for (const [campaignId, metrics] of campaignMap) {
    const recs = prioritizeRecommendations(
      generateRecommendations(metrics, campaignId, metrics.campaign_name),
    );
    for (const rec of recs) {
      await pool.query(
        `INSERT INTO recommendation_alerts_history
           (alert_type, marketplace_id, history_date, message, meta_data, is_read, created_at, updated_at)
         VALUES (?, ?, CURDATE(), ?, ?, 0, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())
         ON DUPLICATE KEY UPDATE updated_at = UNIX_TIMESTAMP()`,
        [
          rec.type,
          data.marketplaceId,
          rec.description,
          JSON.stringify({
            campaign_id:      campaignId,
            campaign_name:    metrics.campaign_name,
            severity:         rec.severity,
            priority:         rec.priority,
            suggested_action: rec.suggested_action,
            metrics_snapshot: rec.metrics_snapshot,
          }),
        ],
      ).catch(() => null);
      generated++;
    }
  }

  logger.info(`recommendation-kpi: generated ${generated} alerts userId=${data.userId} marketplace=${data.marketplaceId}`);
}

/**
 * A read that failed (timed out under the 10-minute statement cap, lost its connection...) keeps
 * the previous alerts: clearing them and writing nothing would read as "no problems". Shared
 * sentinel, compared by identity.
 */
const READ_FAILED: RowDataPacket[] = [];
function keepPrevious(marketplaceId: string, alertType: string): void {
  logger.warn(`recommendation-product: ${alertType} kept the previous alerts, the read failed marketplace=${marketplaceId}`);
}

// ── Product-level alerts ──────────────────────────────────────────────────────

// Latest row per ASIN from product_report_data
const LATEST_PRODUCT_JOIN = `
  INNER JOIN (
    SELECT asin1, MAX(id) AS max_id
    FROM product_report_data
    WHERE marketplace_id = ?
    GROUP BY asin1
  ) _latest ON p.id = _latest.max_id
`;

/**
 * The latest row per ASIN, worked out ONCE per job into a temporary table on one connection, and
 * the join that reads it (same one `?` marketplace parameter as LATEST_PRODUCT_JOIN, so callers'
 * parameters do not change). Four alerts used to recompute it from the whole listings history:
 * 86 s each on Trueline Automotive (9.6M rows, 98k ASINs), past the 10-minute statement cap with
 * the other reads, holding the tenant's connections (4 Dec 2026). If the temporary table cannot be
 * made, the plain pool and LATEST_PRODUCT_JOIN are used, as before.
 */
async function openLatestRows(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
): Promise<{ db: Pick<ReturnType<typeof getTenantPool>, 'query'>; join: string; release: () => Promise<void> }> {
  let conn: PoolConnection | null = null;
  try {
    conn = await pool.getConnection();
    await conn.query('DROP TEMPORARY TABLE IF EXISTS _rec_latest');
    await conn.query(
      `CREATE TEMPORARY TABLE _rec_latest (PRIMARY KEY (max_id))
       SELECT CAST(? AS CHAR(64)) AS marketplace_id, MAX(id) AS max_id
         FROM product_report_data WHERE marketplace_id = ? GROUP BY asin1`,
      [marketplaceId, marketplaceId],
    );
    const held = conn;
    return {
      db: held,
      join: `INNER JOIN (SELECT max_id FROM _rec_latest WHERE marketplace_id = ?) _latest ON p.id = _latest.max_id`,
      release: async () => {
        await held.query('DROP TEMPORARY TABLE IF EXISTS _rec_latest').catch(() => undefined);
        held.release();
      },
    };
  } catch (err) {
    logger.warn(`recommendation-product: latest-row table failed marketplace=${marketplaceId}, reading per alert: ${(err as Error).message}`);
    conn?.release();
    return { db: pool, join: LATEST_PRODUCT_JOIN, release: async () => undefined };
  }
}

const PRODUCT_COLS = `
  p.asin1, p.parent_asin, p.seller_sku, p.item_name,
  COALESCE(NULLIF(p.image_url, ''), (
    SELECT p2.image_url FROM product_report_data p2
    WHERE p2.asin1 = p.asin1 AND p2.marketplace_id = p.marketplace_id
      AND p2.image_url IS NOT NULL AND p2.image_url <> ''
    ORDER BY p2.id DESC LIMIT 1
  )) AS image_url,
  p.brand_name, p.status, p.listing_id, p.price, p.new_price, p.stock_quantity,
  p.ineligible_status, p.fulfillment_channel, p.source, p.product_id
`;


// Out of Stock: listings with zero stock that are Active, or Inactive and fulfilled by Amazon
// (Amazon marks an FBA listing "Inactive (Out of Stock)" when its stock reaches 0; the listings
// report has no reason column to tell that from "closed by seller", so FBA + stock 0 is the rule).
// Parent listings and Incomplete listings are left out: they are never sold themselves or are a
// setup problem, not a stock-out (Ineligible Ads lists them). Inactive merchant-fulfilled listings
// are left out too. Alfresco (Nov 2026): "Out of Stock 2" used to open on two Incomplete parents.
// A parent is an ASIN some other row names as its parent_asin (the listings report leaves
// parent_asin empty on the parent itself).
async function runOutOfStockAlert(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
): Promise<void> {
  let rows: RowDataPacket[];
  try {
    [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_LISTING_SNAPSHOT_JOIN}
       WHERE p.marketplace_id = ? AND p.stock_quantity = 0
         AND ${OUT_OF_STOCK_STATUS_SQL}
         AND NOT EXISTS (
           SELECT 1 FROM product_report_data c
           WHERE c.marketplace_id = p.marketplace_id AND c.parent_asin = p.asin1 AND c.asin1 <> p.asin1
         )`,
      [marketplaceId, marketplaceId, marketplaceId],
    );
  } catch (err) {
    // A failed read must not wipe the existing alerts: clearAlerts below would
    // otherwise replace a good list with an empty one.
    logger.warn(`recommendation-product: out_of_stock query failed marketplace=${marketplaceId}: ${(err as Error).message}`);
    return;
  }
  await clearAlerts(pool, marketplaceId, 'out_of_stock');
  await insertAlerts(pool, marketplaceId, 'out_of_stock', rows as Record<string, unknown>[]);
  logger.info(`recommendation-product: out_of_stock=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
}

/** How long the alert job waits for the pop-up's list (a large account's ad listing takes ~1 min). */
const NON_ADVERTISED_WAIT_MS = 5 * 60 * 1000;

// Non-Advertised: the Dashboard pop-up's list (unadvertisedProductsService, scope `any`: an active
// listing with stock and no product ad at all in SP, SD or SB), so the two never disagree. It used to
// be every catalogue ASIN without an SP impression in 30 days, Incomplete parents and Inactive
// listings with no stock included (That Mouse: 207). When Amazon's ad list cannot be read the
// previous alerts are kept: an empty list would read as "everything is advertised".
async function runNonAdvertisedAlert(
  pool: ReturnType<typeof getTenantPool>,
  data: RecommendationJobData,
): Promise<void> {
  const marketplaceId = data.marketplaceId;
  let result: UnadvertisedResult;
  try {
    result = await unadvertisedProductsService.list(String(data.userId), marketplaceId, {
      scope: 'any', waitMs: NON_ADVERTISED_WAIT_MS, all: true,
    });
  } catch (err) {
    logger.warn(`recommendation-product: non_advertised list failed marketplace=${marketplaceId}: ${(err as Error).message}`);
    return;
  }
  if (result.pending || result.unavailable) {
    logger.warn(`recommendation-product: non_advertised kept the previous list marketplace=${marketplaceId}: ${result.unavailable ?? 'still being worked out'}`);
    return;
  }
  const listingByAsin = new Map<string, Record<string, unknown>>();
  try {
    for (const asins of chunk(result.products.map((p) => p.asin), 500)) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT ${PRODUCT_COLS}
         FROM product_report_data p
         INNER JOIN (
           SELECT MAX(id) AS max_id FROM product_report_data
           WHERE marketplace_id = ? AND UPPER(COALESCE(status, '')) = 'ACTIVE' AND asin1 IN (?)
           GROUP BY UPPER(asin1)
         ) _active ON p.id = _active.max_id`,
        [marketplaceId, asins],
      );
      for (const r of rows as RowDataPacket[]) listingByAsin.set(String(r['asin1']).toUpperCase(), r as Record<string, unknown>);
    }
  } catch (err) {
    logger.warn(`recommendation-product: non_advertised listing details failed marketplace=${marketplaceId}: ${(err as Error).message}`);
    return;
  }
  const records = nonAdvertisedRecords(result.products, listingByAsin);
  await clearAlerts(pool, marketplaceId, 'non_advertised');
  await insertAlerts(pool, marketplaceId, 'non_advertised', records);
  logger.info(`recommendation-product: non_advertised=${records.length} marketplace=${marketplaceId}`);
}

// ── buyBox_affected_products ─────────────────────────────────────────────────
// Who holds the Buy Box now, from the Product Pricing API (services/buy-box.service.ts): the Sales
// and Traffic report it used to read is no longer fetched (constants/sp-reports.ts). Rows keep the
// shape the page reads. When the check cannot be made the previous alerts are kept.
async function runBuyBoxAlert(
  pool: ReturnType<typeof getTenantPool>,
  data: RecommendationJobData,
): Promise<void> {
  const marketplaceId = data.marketplaceId;
  const rows = await buyBoxService.alertRows(data.dbName, marketplaceId).catch((err: Error) => {
    logger.warn(`recommendation-product: buyBox_affected_products failed marketplace=${marketplaceId}: ${err.message}`);
    return null;
  });
  if (!rows) {
    logger.warn(`recommendation-product: buyBox_affected_products kept the previous list marketplace=${marketplaceId}`);
    return;
  }
  await clearAlerts(pool, marketplaceId, 'buyBox_affected_products');
  await insertAlerts(pool, marketplaceId, 'buyBox_affected_products', rows);
  logger.info(`recommendation-product: buyBox_affected_products=${rows.length} marketplace=${marketplaceId}`);
}

async function runProductAlerts(
  pool: ReturnType<typeof getTenantPool>,
  data: RecommendationJobData,
): Promise<void> {
  const marketplaceId = data.marketplaceId;

  // ── out_of_stock ─────────────────────────────────────────────────────────
  await runOutOfStockAlert(pool, marketplaceId);
  // The Incomplete / Inactive sub-lists of Out of Stock are gone (see runOutOfStockAlert):
  // remove their old rows so the bell and the emails stop counting them.
  await clearAlerts(pool, marketplaceId, 'incomplete_products');
  await clearAlerts(pool, marketplaceId, 'inactive_products');

  // ── non_advertised ───────────────────────────────────────────────────────
  await runNonAdvertisedAlert(pool, data);

  const latest = await openLatestRows(pool, marketplaceId);
  try {
  // ── sales_price_changes ──────────────────────────────────────────────────
  // new_price is never written by the pipeline. Instead compare the current price
  // (latest row per ASIN) with the price from the oldest row created > 7 days ago.
  // If prices differ, a price change occurred in the last 7 days.
  {
    const [rows] = await latest.db.query<RowDataPacket[]>(
      `SELECT
         p.asin1, p.parent_asin, p.seller_sku, p.item_name,
         (
           SELECT p2.image_url FROM product_report_data p2
           WHERE p2.asin1 = p.asin1 AND p2.marketplace_id = p.marketplace_id
             AND p2.image_url IS NOT NULL AND p2.image_url != ''
           ORDER BY p2.id DESC LIMIT 1
         ) AS image_url,
         p.brand_name, p.status, p.listing_id,
         p.price AS current_price, p_hist.price AS previous_price,
         p.stock_quantity, p.ineligible_status, p.fulfillment_channel, p.source, p.product_id
       FROM product_report_data p
       ${latest.join}
       INNER JOIN (
         SELECT asin1, MAX(id) AS hist_id
         FROM product_report_data
         WHERE marketplace_id = ? AND created_at < UNIX_TIMESTAMP() - 604800
         GROUP BY asin1
       ) _hist ON p.asin1 = _hist.asin1
       INNER JOIN product_report_data p_hist ON p_hist.id = _hist.hist_id
       WHERE p.marketplace_id = ?
         AND p.price > 0 AND p_hist.price > 0
         AND ABS(p.price - p_hist.price) > 0.01`,
      [marketplaceId, marketplaceId, marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`recommendation-product: sales_price_changes query failed marketplace=${marketplaceId}: ${err.message}`);
      return [READ_FAILED, null] as [RowDataPacket[], null];
    });
    if (rows === READ_FAILED) {
      keepPrevious(marketplaceId, 'sales_price_changes');
    } else {
      await clearAlerts(pool, marketplaceId, 'sales_price_changes');
      await insertAlerts(pool, marketplaceId, 'sales_price_changes', rows as Record<string, unknown>[]);
      logger.info(`recommendation-product: sales_price_changes=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
    }
  }

  // ── diff_sku_of_same_asin ────────────────────────────────────────────────
  // ASINs that have more than one distinct seller_sku in the product catalog.
  // Returns one row per ASIN (latest product data) plus sku_count and all_skus.
  {
    const [rows] = await latest.db.query<RowDataPacket[]>(
      `SELECT
         p.asin1, p.parent_asin, p.seller_sku, p.item_name,
         (
           SELECT p2.image_url FROM product_report_data p2
           WHERE p2.asin1 = p.asin1 AND p2.marketplace_id = p.marketplace_id
             AND p2.image_url IS NOT NULL AND p2.image_url != ''
           ORDER BY p2.id DESC LIMIT 1
         ) AS image_url,
         p.brand_name, p.status, p.listing_id, p.price, p.new_price, p.stock_quantity,
         p.ineligible_status, p.fulfillment_channel, p.source, p.product_id,
         _multi.sku_count,
         _multi.all_skus
       FROM product_report_data p
       ${latest.join}
       INNER JOIN (
         SELECT asin1,
                COUNT(DISTINCT seller_sku)            AS sku_count,
                GROUP_CONCAT(DISTINCT seller_sku)     AS all_skus
         FROM product_report_data
         WHERE marketplace_id = ?
         GROUP BY asin1
         HAVING COUNT(DISTINCT seller_sku) > 1
       ) _multi ON p.asin1 = _multi.asin1
       WHERE p.marketplace_id = ?`,
      [marketplaceId, marketplaceId, marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`recommendation-product: diff_sku_of_same_asin query failed marketplace=${marketplaceId}: ${err.message}`);
      return [READ_FAILED, null] as [RowDataPacket[], null];
    });
    if (rows === READ_FAILED) {
      keepPrevious(marketplaceId, 'diff_sku_of_same_asin');
    } else {
      await clearAlerts(pool, marketplaceId, 'diff_sku_of_same_asin');
      await insertAlerts(pool, marketplaceId, 'diff_sku_of_same_asin', rows as Record<string, unknown>[]);
      logger.info(`recommendation-product: diff_sku_of_same_asin=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
    }
  }

  // ── product_issue_duration ───────────────────────────────────────────────
  // Products currently OOS that also had a stock_quantity = 0 row created > 3 days ago.
  // updated_at is refreshed on every sync so it cannot detect duration — we use
  // the presence of an older historical row with stock=0 instead.
  {
    const [rows] = await latest.db.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}, _oos.first_oos_at
       FROM product_report_data p
       ${latest.join}
       INNER JOIN (
         SELECT asin1, MIN(created_at) AS first_oos_at
         FROM product_report_data
         WHERE marketplace_id = ? AND stock_quantity = 0
         GROUP BY asin1
         HAVING MIN(created_at) < UNIX_TIMESTAMP() - 259200
       ) _oos ON p.asin1 = _oos.asin1
       WHERE p.marketplace_id = ? AND p.stock_quantity = 0`,
      [marketplaceId, marketplaceId, marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`recommendation-product: product_issue_duration query failed marketplace=${marketplaceId}: ${err.message}`);
      return [READ_FAILED, null] as [RowDataPacket[], null];
    });
    if (rows === READ_FAILED) {
      keepPrevious(marketplaceId, 'product_issue_duration');
    } else {
      await clearAlerts(pool, marketplaceId, 'product_issue_duration');
      await insertAlerts(pool, marketplaceId, 'product_issue_duration', rows as Record<string, unknown>[]);
      logger.info(`recommendation-product: product_issue_duration=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
    }
  }

  // ── campaigns_rejected ───────────────────────────────────────────────────
  // Campaigns whose latest campaign_status is not ENABLED across SP / SB / SD.
  // campaign_getting_rejected is never populated by the pipeline, so we derive
  // this from the campaign report tables which advSaver.ts does write to.
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT t.campaign_id, t.campaign_name, t.campaign_status, 'SP' AS advertising_type
       FROM sp_campaigns_report t
       INNER JOIN (
         SELECT campaign_id, MAX(report_date) AS max_date
         FROM sp_campaigns_report WHERE marketplace_id = ? GROUP BY campaign_id
       ) _l ON t.campaign_id = _l.campaign_id AND t.report_date = _l.max_date
       WHERE t.marketplace_id = ?
         AND t.campaign_status IS NOT NULL AND t.campaign_status != ''
         AND UPPER(t.campaign_status) != 'ENABLED'

       UNION ALL

       SELECT t.campaign_id, t.campaign_name, t.campaign_status, 'SB' AS advertising_type
       FROM sb_campaigns_report t
       INNER JOIN (
         SELECT campaign_id, MAX(report_date) AS max_date
         FROM sb_campaigns_report WHERE marketplace_id = ? GROUP BY campaign_id
       ) _l ON t.campaign_id = _l.campaign_id AND t.report_date = _l.max_date
       WHERE t.marketplace_id = ?
         AND t.campaign_status IS NOT NULL AND t.campaign_status != ''
         AND UPPER(t.campaign_status) != 'ENABLED'

       UNION ALL

       SELECT t.campaign_id, t.campaign_name, t.campaign_status, 'SD' AS advertising_type
       FROM sd_campaigns_report t
       INNER JOIN (
         SELECT campaign_id, MAX(report_date) AS max_date
         FROM sd_campaigns_report WHERE marketplace_id = ? GROUP BY campaign_id
       ) _l ON t.campaign_id = _l.campaign_id AND t.report_date = _l.max_date
       WHERE t.marketplace_id = ?
         AND t.campaign_status IS NOT NULL AND t.campaign_status != ''
         AND UPPER(t.campaign_status) != 'ENABLED'`,
      [marketplaceId, marketplaceId, marketplaceId, marketplaceId, marketplaceId, marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`recommendation-product: campaigns_rejected query failed marketplace=${marketplaceId}: ${err.message}`);
      return [READ_FAILED, null] as [RowDataPacket[], null];
    });
    if (rows === READ_FAILED) {
      keepPrevious(marketplaceId, 'campaigns_rejected');
    } else {
      await clearAlerts(pool, marketplaceId, 'campaigns_rejected');
      await insertAlerts(pool, marketplaceId, 'campaigns_rejected', rows as Record<string, unknown>[]);
      logger.info(`recommendation-product: campaigns_rejected=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
    }
  }

  // ── acos_increasing_by_higher_margin ─────────────────────────────────────
  // Compare last 14 days ACoS vs prior 14 days per ad type
  {
    const alerts: Record<string, unknown>[] = [];
    const types = [
      { label: 'SP', table: 'sp_targeting_report' },
      { label: 'SB', table: 'sb_targeting_report' },
      { label: 'SD', table: 'sd_targeting_report' },
    ];

    for (const adType of types) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT
           SUM(CASE WHEN report_date >= DATE_SUB(CURDATE(), INTERVAL 14 DAY) THEN spend ELSE 0 END)  AS cur_cost,
           SUM(CASE WHEN report_date >= DATE_SUB(CURDATE(), INTERVAL 14 DAY) THEN sales ELSE 0 END)  AS cur_sales,
           SUM(CASE WHEN report_date  < DATE_SUB(CURDATE(), INTERVAL 14 DAY)
                    AND report_date  >= DATE_SUB(CURDATE(), INTERVAL 28 DAY) THEN spend ELSE 0 END)  AS prev_cost,
           SUM(CASE WHEN report_date  < DATE_SUB(CURDATE(), INTERVAL 14 DAY)
                    AND report_date  >= DATE_SUB(CURDATE(), INTERVAL 28 DAY) THEN sales ELSE 0 END)  AS prev_sales,
           DATE_SUB(CURDATE(), INTERVAL 14 DAY) AS prev_start,
           DATE_SUB(CURDATE(), INTERVAL 1  DAY) AS cur_end,
           DATE_SUB(CURDATE(), INTERVAL 28 DAY) AS prev_start_date,
           DATE_SUB(CURDATE(), INTERVAL 15 DAY) AS prev_end_date
         FROM \`${adType.table}\`
         WHERE marketplace_id = ?
           AND report_date >= DATE_SUB(CURDATE(), INTERVAL 28 DAY)`,
        [marketplaceId],
      ).catch(() => [[] as RowDataPacket[], null]);

      const row = (rows as RowDataPacket[])[0];
      if (!row) continue;

      const curCost  = Number(row['cur_cost']  ?? 0);
      const curSales = Number(row['cur_sales'] ?? 0);
      const prevCost = Number(row['prev_cost']  ?? 0);
      const prevSales= Number(row['prev_sales'] ?? 0);

      if (prevSales === 0 && curSales === 0) continue;

      const prevAcos = prevSales > 0 ? (prevCost / prevSales) * 100 : 0;
      const curAcos  = curSales  > 0 ? (curCost  / curSales)  * 100 : 0;

      if (curAcos - prevAcos < 5) continue; // only alert if ACoS rose by 5+ pp

      alerts.push({
        advertising_type:    adType.label,
        previous_start_date: String(row['prev_start_date'] ?? ''),
        previous_end_date:   String(row['prev_end_date'] ?? ''),
        previous_cost:       prevCost,
        previous_sales:      prevSales,
        previous_acos:       prevAcos,
        current_start_date:  String(row['prev_start'] ?? ''),
        current_end_date:    String(row['cur_end'] ?? ''),
        current_cost:        curCost,
        current_sales:       curSales,
        current_acos:        curAcos,
      });
    }

    await clearAlerts(pool, marketplaceId, 'acos_increasing_by_higher_margin');
    await insertAlerts(pool, marketplaceId, 'acos_increasing_by_higher_margin', alerts);
    logger.info(`recommendation-product: acos_increasing=${alerts.length} marketplace=${marketplaceId}`);
  }

  // ── adv_performance_reduced ──────────────────────────────────────────────
  // Compare last 14 days sales vs prior 14 days per ad type
  {
    const alerts: Record<string, unknown>[] = [];
    const types = [
      { label: 'SP', table: 'sp_targeting_report' },
      { label: 'SB', table: 'sb_targeting_report' },
      { label: 'SD', table: 'sd_targeting_report' },
    ];

    for (const adType of types) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT
           SUM(CASE WHEN report_date >= DATE_SUB(CURDATE(), INTERVAL 14 DAY) THEN sales       ELSE 0 END) AS cur_sales,
           SUM(CASE WHEN report_date >= DATE_SUB(CURDATE(), INTERVAL 14 DAY) THEN impressions ELSE 0 END) AS cur_impressions,
           SUM(CASE WHEN report_date  < DATE_SUB(CURDATE(), INTERVAL 14 DAY)
                    AND report_date  >= DATE_SUB(CURDATE(), INTERVAL 28 DAY) THEN sales       ELSE 0 END) AS prev_sales,
           SUM(CASE WHEN report_date  < DATE_SUB(CURDATE(), INTERVAL 14 DAY)
                    AND report_date  >= DATE_SUB(CURDATE(), INTERVAL 28 DAY) THEN impressions ELSE 0 END) AS prev_impressions
         FROM \`${adType.table}\`
         WHERE marketplace_id = ?
           AND report_date >= DATE_SUB(CURDATE(), INTERVAL 28 DAY)`,
        [marketplaceId],
      ).catch(() => [[] as RowDataPacket[], null]);

      const row = (rows as RowDataPacket[])[0];
      if (!row) continue;

      const curSales       = Number(row['cur_sales']        ?? 0);
      const prevSales      = Number(row['prev_sales']       ?? 0);
      const curImpressions = Number(row['cur_impressions']  ?? 0);
      const prevImpressions= Number(row['prev_impressions'] ?? 0);

      if (prevSales === 0) continue; // no baseline to compare

      const salesDropPct = ((prevSales - curSales) / prevSales) * 100;
      if (salesDropPct < 20) continue; // only alert if sales dropped >20%

      alerts.push({
        advertising_type:    adType.label,
        previous_sales:      prevSales,
        current_sales:       curSales,
        sales_drop_pct:      Math.round(salesDropPct * 10) / 10,
        previous_impressions: prevImpressions,
        current_impressions:  curImpressions,
      });
    }

    await clearAlerts(pool, marketplaceId, 'adv_performance_reduced');
    await insertAlerts(pool, marketplaceId, 'adv_performance_reduced', alerts);
    logger.info(`recommendation-product: adv_performance_reduced=${alerts.length} marketplace=${marketplaceId}`);
  }

  // ── ineligible_ads ───────────────────────────────────────────────────────
  // Products whose listing status is NOT Active (Inactive, Suppressed, Incomplete, etc).
  // ineligible_status column is never written by the pipeline, so we use status instead.
  {
    const [rows] = await latest.db.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${latest.join}
       WHERE p.marketplace_id = ?
         AND p.status IS NOT NULL AND p.status != ''
         AND LOWER(p.status) != 'active'`,
      [marketplaceId, marketplaceId],
    ).catch((err: Error) => {
      logger.warn(`recommendation-product: ineligible_ads query failed marketplace=${marketplaceId}: ${err.message}`);
      return [READ_FAILED, null] as [RowDataPacket[], null];
    });
    if (rows === READ_FAILED) {
      keepPrevious(marketplaceId, 'ineligible_ads');
    } else {
      await clearAlerts(pool, marketplaceId, 'ineligible_ads');
      await insertAlerts(pool, marketplaceId, 'ineligible_ads', rows as Record<string, unknown>[]);
      logger.info(`recommendation-product: ineligible_ads=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
    }
  }

  // ── payment_billing_notifications ────────────────────────────────────────
  // Active billing/payment alerts from Amazon Advertising
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT severity, payment_due_date, suspension_date, description, priority,
              title, notification_name, marketplace_id, advertiser_type,
              advertiser_id, billing_status_code
       FROM payment_billing_notifications
       WHERE marketplace_id = ?
       ORDER BY id DESC`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'payment_billing_notifications');
    await insertAlerts(pool, marketplaceId, 'payment_billing_notifications', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: payment_billing_notifications=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  } finally {
    await latest.release();
  }

  // ── negative_seller_feedbacks ────────────────────────────────────────────
  // Seller feedback with rating <= 3 (no marketplace_id on this table — tenant-scoped)
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT feedback_date, date, rating, comments, response, order_id, rater_email
       FROM negative_seller_feedbacks
       WHERE rating <= 3
       ORDER BY id DESC`,
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'negative_seller_feedbacks');
    await insertAlerts(pool, marketplaceId, 'negative_seller_feedbacks', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: negative_seller_feedbacks=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── negative_product_review ──────────────────────────────────────────────
  // No dedicated table exists in the DB for product reviews — the pipeline does
  // not fetch this data yet. Clear any stale rows so the count shows 0.
  {
    await clearAlerts(pool, marketplaceId, 'negative_product_review');
    logger.warn(`recommendation-product: negative_product_review skipped, no data source table marketplace=${marketplaceId}`);
  }

  // Last: it waits on Amazon's Pricing API (about 30 s a request), so the other lists come first.
  await runBuyBoxAlert(pool, data);
}

// ── Alert notification: email user when counts increase ───────────────────────

async function checkAndNotify(
  pool: ReturnType<typeof getTenantPool>,
  data: RecommendationJobData,
): Promise<void> {
  if (!data.userEmail) return;

  // Only send recommendation emails on Monday (1) and Thursday (4) — avoids daily noise.
  // The job still runs daily so in-app alert counts stay fresh.
  // Checked first: on the other five days nothing below can have an effect, so there is no reason
  // to pay for the count/state queries.
  const dayOfWeek = new Date().getDay(); // 0=Sun 1=Mon … 4=Thu … 6=Sat
  if (dayOfWeek !== 1 && dayOfWeek !== 4) {
    logger.info(`recommendation-alert: skipping email for userId=${data.userId} (not Mon/Thu, day=${dayOfWeek})`);
    return;
  }

  // Current counts for today from recommendation_alerts_history
  const [countRows] = await pool.query<RowDataPacket[]>(
    `SELECT alert_type, COUNT(*) AS cnt
     FROM recommendation_alerts_history
     WHERE marketplace_id = ? AND history_date = CURDATE()
     GROUP BY alert_type`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);

  if (!(countRows as RowDataPacket[]).length) return;

  // Last notified counts from recommendation_alert_state
  const [stateRows] = await pool.query<RowDataPacket[]>(
    `SELECT alert_type, last_notified_count
     FROM recommendation_alert_state
     WHERE marketplace_id = ?`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);

  const lastState = new Map<string, number>();
  for (const row of stateRows as RowDataPacket[]) {
    lastState.set(String(row['alert_type']), Number(row['last_notified_count'] ?? 0));
  }

  // Find alert types where count increased
  const changes: AlertChange[] = [];
  for (const row of countRows as RowDataPacket[]) {
    const alertType    = String(row['alert_type']);
    const currentCount = Number(row['cnt'] ?? 0);
    const lastCount    = lastState.get(alertType) ?? 0;

    if (currentCount > lastCount) {
      changes.push({
        alertType,
        label: ALERT_LABELS[alertType] ?? alertType,
        previousCount: lastCount,
        currentCount,
      });
    }
  }

  if (!changes.length) return;

  // Check subscription before claiming anything, so an unsubscribed user's counts are not consumed.
  const user = await userRepository.findById(data.userId).catch(() => null);
  if (user?.email_subscribed === 0) {
    logger.info(`recommendation-alert: skipping email for userId=${data.userId} (unsubscribed)`);
    return;
  }

  // Claim each increase BEFORE sending, atomically.
  //
  // The state write used to happen *after* the email, which made the whole read-compare-send-write
  // sequence non-atomic: any two runs overlapping for the same marketplace both read the same
  // last_notified_count, both concluded the count had risen, and both sent — so N concurrent runs
  // produced N identical digests. Duplicate schedulers made that routine; a retry or the immediate
  // `_onboard_` one-shot landing alongside the daily job can still do it with a single scheduler.
  //
  // The claim is a two-step compare-and-swap. An INSERT .. ON DUPLICATE KEY UPDATE guarded with
  // IF(new > old, ...) would be tidier, but affectedRows cannot carry the signal: measured against
  // this stack (MySQL 8.0.45), a no-op upsert reports affectedRows = 1, not the documented 0, so
  // "I claimed it" and "someone already had it" are indistinguishable. A plain UPDATE's
  // affectedRows is trustworthy, and its WHERE clause is what actually enforces single ownership.
  const claimed: AlertChange[] = [];
  for (const change of changes) {
    // Step 1: guarantee the row exists. INSERT IGNORE never overwrites a live count.
    await pool.query(
      `INSERT IGNORE INTO recommendation_alert_state (alert_type, marketplace_id, last_notified_count, updated_at)
       VALUES (?, ?, 0, UNIX_TIMESTAMP())`,
      [change.alertType, data.marketplaceId],
    ).catch(() => null);

    // Step 2: only the run that actually raises the stored count owns this increase. A racing run
    // arriving with the same or a lower count matches no rows, gets 0, and stays silent.
    const affected = await pool
      .query<ResultSetHeader>(
        `UPDATE recommendation_alert_state
         SET last_notified_count = ?, updated_at = UNIX_TIMESTAMP()
         WHERE alert_type = ? AND marketplace_id = ? AND last_notified_count < ?`,
        [change.currentCount, change.alertType, data.marketplaceId, change.currentCount],
      )
      .then(([res]) => res.affectedRows)
      .catch(() => 0);

    if (affected > 0) claimed.push(change);
  }

  if (!claimed.length) {
    logger.info(
      `recommendation-alert: another run already notified these changes for userId=${data.userId} ` +
      `marketplace=${data.marketplaceId}, skipping duplicate email`,
    );
    return;
  }

  try {
    // Send one email listing every change this run owns.
    await sendRecommendationAlertEmail(data.userEmail ?? '', data.userName ?? '', claimed, data.userId);
  } catch (err) {
    // Release the claims so the next scheduled run can retry instead of losing the alert. The
    // compare-and-swap guard means a rollback only touches rows still holding our value — if
    // another run has since claimed a higher count, its state is left alone.
    for (const change of claimed) {
      await pool.query(
        `UPDATE recommendation_alert_state
         SET last_notified_count = ?, updated_at = UNIX_TIMESTAMP()
         WHERE alert_type = ? AND marketplace_id = ? AND last_notified_count = ?`,
        [change.previousCount, change.alertType, data.marketplaceId, change.currentCount],
      ).catch(() => null);
    }
    throw err;
  }

  logger.info(`recommendation-alert: email sent to ${data.userEmail} changes=${claimed.length} marketplace=${data.marketplaceId}`);
}

// ── Main job handler ──────────────────────────────────────────────────────────

async function runRecommendations(data: RecommendationJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  await Promise.allSettled([
    runKpiAlerts(data),
    runProductAlerts(pool, data),
  ]);

  // After all alerts are written, compare counts with last-notified state
  // and send one email if anything increased.
  await checkAndNotify(pool, data).catch((err: Error) =>
    logger.warn(`recommendation-alert: checkAndNotify failed marketplace=${data.marketplaceId}: ${err.message}`),
  );
}

// ── Worker ────────────────────────────────────────────────────────────────────

let lastError = '';

const recommendationWorker = registerWorker(new Worker<RecommendationJobData>(
  QUEUE_NAMES.RECOMMENDATION,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'recommendation')) return;
    await runRecommendations(job.data);
  },
  {
    connection: redisConnection,
    // 6, was 4: a job now waits on Amazon (the Non-Advertised list, the Pricing API for the Buy Box
    // alert, about 30 s a request per seller), and those limits are per seller, not shared.
    concurrency: 6,
    autorun: false,
  },
));

recommendationWorker.on('completed', (job) => {
  logger.info(`recommendation completed jobId=${job.id} userId=${job.data.userId}`);
});

recommendationWorker.on('failed', (job, err) => {
  logger.error(`recommendation failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

recommendationWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`recommendation worker error: ${text}`);
});

void recommendationWorker.run().catch((err) => {
  logger.error(`recommendation worker failed to start: ${String(err)}`);
});

export { recommendationWorker };

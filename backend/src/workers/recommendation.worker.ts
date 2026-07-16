import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { generateRecommendations, prioritizeRecommendations } from '../utils/recommendation.util.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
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

async function insertAlerts(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
  alertType: string,
  records: Record<string, unknown>[],
): Promise<void> {
  if (!records.length) return;
  for (const record of records) {
    await pool.query(
      `INSERT INTO recommendation_alerts_history
         (alert_type, marketplace_id, history_date, json_data, is_read, created_at, updated_at)
       VALUES (?, ?, CURDATE(), ?, 0, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())`,
      [alertType, marketplaceId, JSON.stringify(record)],
    ).catch(() => null);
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

const PRODUCT_COLS = `
  p.asin1, p.seller_sku, p.item_name,
  COALESCE(NULLIF(p.image_url, ''), (
    SELECT p2.image_url FROM product_report_data p2
    WHERE p2.asin1 = p.asin1 AND p2.marketplace_id = p.marketplace_id
      AND p2.image_url IS NOT NULL AND p2.image_url <> ''
    ORDER BY p2.id DESC LIMIT 1
  )) AS image_url,
  p.brand_name, p.status, p.listing_id, p.price, p.new_price, p.stock_quantity,
  p.ineligible_status, p.fulfillment_channel, p.source, p.product_id
`;

async function runProductAlerts(
  pool: ReturnType<typeof getTenantPool>,
  marketplaceId: string,
): Promise<void> {

  // ── out_of_stock ─────────────────────────────────────────────────────────
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.stock_quantity = 0`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'out_of_stock');
    await insertAlerts(pool, marketplaceId, 'out_of_stock', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: out_of_stock=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── non_advertised ───────────────────────────────────────────────────────
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.is_non_advertised = 1`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'non_advertised');
    await insertAlerts(pool, marketplaceId, 'non_advertised', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: non_advertised=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── sales_price_changes ──────────────────────────────────────────────────
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.new_price > 0 AND ABS(p.new_price - p.price) > 0.01`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'sales_price_changes');
    await insertAlerts(pool, marketplaceId, 'sales_price_changes', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: sales_price_changes=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── diff_sku_of_same_asin ────────────────────────────────────────────────
  // ASINs with multiple SKUs where at least one SKU is non-advertised
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.asin1 IN (
         SELECT asin1 FROM product_report_data
         WHERE marketplace_id = ?
         GROUP BY asin1
         HAVING COUNT(DISTINCT seller_sku) > 1 AND MAX(is_non_advertised) = 1
       )`,
      [marketplaceId, marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'diff_sku_of_same_asin');
    await insertAlerts(pool, marketplaceId, 'diff_sku_of_same_asin', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: diff_sku_of_same_asin=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── product_issue_duration (OOS > 3 days based on repeated stock_quantity = 0) ──
  {
    // Products that are OOS AND have been so since at least 3 days ago
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.stock_quantity = 0
         AND p.updated_at < UNIX_TIMESTAMP() - 259200`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'product_issue_duration');
    await insertAlerts(pool, marketplaceId, 'product_issue_duration', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: product_issue_duration=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── campaigns_rejected ───────────────────────────────────────────────────
  // Read from the campaign_getting_rejected table (populated by the ADV pipeline)
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, advertising_type, serving_status, state
       FROM campaign_getting_rejected
       WHERE marketplace_id = ?
       GROUP BY campaign_id
       ORDER BY MAX(id) DESC
       LIMIT 500`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'campaigns_rejected');
    await insertAlerts(pool, marketplaceId, 'campaigns_rejected', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: campaigns_rejected=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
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

  // ── buyBox_affected_products ─────────────────────────────────────────────
  // Products where we don't own the buy box (latest row per ASIN/SKU)
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT sku, asin, seller_id, buy_box_price, buy_box_status, reflected_date, marketplace_id
       FROM product_offer_data
       WHERE marketplace_id = ? AND (buy_box_status IS NULL OR buy_box_status != 'True')
       ORDER BY reflected_date DESC, id DESC`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'buyBox_affected_products');
    await insertAlerts(pool, marketplaceId, 'buyBox_affected_products', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: buyBox_affected_products=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
  }

  // ── ineligible_ads ───────────────────────────────────────────────────────
  // Products with a non-empty ineligible_status (cannot be advertised)
  {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ${PRODUCT_COLS}
       FROM product_report_data p
       ${LATEST_PRODUCT_JOIN}
       WHERE p.marketplace_id = ? AND p.ineligible_status IS NOT NULL AND p.ineligible_status != ''`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    await clearAlerts(pool, marketplaceId, 'ineligible_ads');
    await insertAlerts(pool, marketplaceId, 'ineligible_ads', rows as Record<string, unknown>[]);
    logger.info(`recommendation-product: ineligible_ads=${(rows as RowDataPacket[]).length} marketplace=${marketplaceId}`);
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
}

// ── Main job handler ──────────────────────────────────────────────────────────

async function runRecommendations(data: RecommendationJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  await Promise.allSettled([
    runKpiAlerts(data),
    runProductAlerts(pool, data.marketplaceId),
  ]);
}

// ── Worker ────────────────────────────────────────────────────────────────────

let lastError = '';

const recommendationWorker = new Worker<RecommendationJobData>(
  QUEUE_NAMES.RECOMMENDATION,
  async (job) => {
    await runRecommendations(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 4,
    autorun: false,
  },
);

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

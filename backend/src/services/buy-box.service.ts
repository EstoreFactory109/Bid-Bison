/**
 * Recommendation & Alerts "BuyBox Affected Products", from the Product Pricing API (Dec 2026).
 *
 * The list used to come from the Sales and Traffic report's buy_box_percentage; that report
 * needs the Brand Analytics role our SP-API app does not have, so it is no longer fetched
 * (constants/sp-reports.ts). The Pricing role works (probed on account 192). This reads, for the
 * seller's active listings with the most ad spend, who holds the Buy Box now
 * (getCompetitiveSummary, utils/buy-box.util.ts) and returns the alert rows in the SAME shape the
 * page's columns read (asin, parent_asin, sku, item_name, image_url, buy_box_percentage,
 * report_date), plus the winning seller and price.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { openSpApiSession, spApiCall, type SpApiSession } from '../lib/sp-api.client.js';
import { buyBoxReading, type BuyBoxReading, type CompetitiveSummaryBody } from '../utils/buy-box.util.js';
import { todayYmd } from '../utils/time.util.js';
import { chunk } from '../utils/number.util.js';
import { logger } from '../utils/logger.js';
import { LATEST_LISTING_SNAPSHOT_JOIN } from '../utils/product-alert.util.js';

/** ASINs checked per account and run: the active listings with the most 30-day ad spend. */
export const BUY_BOX_MAX_ASINS = 100;
/** getCompetitiveSummary takes up to 20 ASINs a request. */
const BATCH = 20;
/** The whole account's check stops after this; the ASINs read so far are used. */
const RUN_BUDGET_MS = 6 * 60 * 1000;
/** Pause between requests when Amazon sends no rate limit header. */
const DEFAULT_GAP_MS = 2000;
const MAX_429_TRIES = 3;

interface SummaryBatchAnswer { responses?: Array<{ status?: { statusCode?: number }; body?: CompetitiveSummaryBody }> }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The listings to check: Active in the LATEST listings snapshot (an ASIN Active in an older report
 * and Inactive now has no offer, so no Buy Box to lose: found on 192, Dec 2026), not a parent, not at
 * 0 stock, most 30-day SP ad spend first.
 */
async function candidates(dbName: string, marketplaceId: string): Promise<RowDataPacket[]> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT p.asin1 AS asin, p.parent_asin, p.seller_sku AS sku, p.item_name,
            COALESCE(NULLIF(p.image_url, ''), (
              SELECT p2.image_url FROM product_report_data p2
               WHERE p2.asin1 = p.asin1 AND p2.marketplace_id = p.marketplace_id
                 AND p2.image_url IS NOT NULL AND p2.image_url <> ''
               ORDER BY p2.id DESC LIMIT 1
            )) AS image_url,
            COALESCE(s.spend, 0) AS spend
       FROM product_report_data p
       ${LATEST_LISTING_SNAPSHOT_JOIN}
       LEFT JOIN (
         SELECT advertised_asin, SUM(cost) AS spend FROM sp_advertised_product_report
          WHERE marketplace_id = ? AND report_date >= CURDATE() - INTERVAL 30 DAY
          GROUP BY advertised_asin
       ) s ON s.advertised_asin = p.asin1
      WHERE p.marketplace_id = ? AND UPPER(TRIM(COALESCE(p.status, ''))) = 'ACTIVE'
        AND COALESCE(p.stock_quantity, 1) <> 0
        AND NOT EXISTS (
          SELECT 1 FROM product_report_data c
           WHERE c.marketplace_id = p.marketplace_id AND c.parent_asin = p.asin1 AND c.asin1 <> p.asin1
        )
      ORDER BY spend DESC, p.asin1
      LIMIT ${BUY_BOX_MAX_ASINS}`,
    [marketplaceId, marketplaceId, marketplaceId, marketplaceId],
  );
  return rows;
}

/** One batch, with Amazon's 429s waited out. Null = the batch could not be read. */
async function readBatch(s: SpApiSession, marketplaceId: string, asins: string[]): Promise<{ readings: BuyBoxReading[]; gapMs: number; denied?: boolean } | null> {
  const body = {
    requests: asins.map((asin) => ({
      asin, marketplaceId, includedData: ['featuredBuyingOptions'], method: 'GET',
      uri: '/products/pricing/2022-05-01/items/competitiveSummary',
    })),
  };
  for (let attempt = 1; attempt <= MAX_429_TRIES; attempt++) {
    const a = await spApiCall<SummaryBatchAnswer>(s, 'POST', '/batches/products/pricing/2022-05-01/items/competitiveSummary', body);
    const gapMs = a.rateLimit ? Math.ceil(1000 / a.rateLimit) : DEFAULT_GAP_MS;
    if (a.status === 429) { await sleep((a.retryAfter ?? 2 ** attempt) * 1000); continue; }
    if (a.status === 401 || a.status === 403) return { readings: [], gapMs, denied: true };
    if (a.status < 200 || a.status >= 300) return null;
    const readings = (a.data?.responses ?? [])
      .filter((r) => r.status?.statusCode === 200)
      .map((r) => buyBoxReading(r.body, s.sellerId!))
      .filter((r): r is BuyBoxReading => !!r);
    return { readings, gapMs };
  }
  return null;
}

export const buyBoxService = {
  /**
   * The alert rows (Buy Box held under 100% of page views), or null when the check could not
   * be made (no SP-API connection, no seller id, Amazon refused or failed): the caller then keeps
   * the previous alerts rather than reading "no Buy Box problems".
   */
  async alertRows(dbName: string, marketplaceId: string): Promise<Record<string, unknown>[] | null> {
    let session: SpApiSession | null;
    try {
      session = await openSpApiSession(dbName, marketplaceId);
    } catch (err) {
      logger.warn(`buy-box: SP-API session failed marketplace=${marketplaceId}: ${(err as Error).message}`);
      return null;
    }
    if (!session) return null;
    if (!session.sellerId) {
      logger.warn(`buy-box: no selling_partner_id stored marketplace=${marketplaceId}, the seller's own offer cannot be told apart`);
      return null;
    }
    const rows = await candidates(dbName, marketplaceId);
    if (!rows.length) return [];
    const byAsin = new Map(rows.map((r) => [String(r['asin']).toUpperCase(), r]));

    const started = Date.now();
    const readings: BuyBoxReading[] = [];
    for (const batch of chunk([...byAsin.keys()], BATCH)) {
      if (Date.now() - started > RUN_BUDGET_MS) {
        logger.warn(`buy-box: time budget reached marketplace=${marketplaceId}, ${readings.length} of ${byAsin.size} ASINs checked`);
        break;
      }
      const got = await readBatch(session, marketplaceId, batch).catch((err: Error) => {
        logger.warn(`buy-box: request failed marketplace=${marketplaceId}: ${err.message}`);
        return null;
      });
      if (got?.denied) {
        logger.warn(`buy-box: Amazon refused the Pricing API marketplace=${marketplaceId} (role or authorization)`);
        return null;
      }
      if (got) readings.push(...got.readings);
      await sleep(got?.gapMs ?? DEFAULT_GAP_MS);
    }
    // Nothing read at all (every batch failed): keep the previous alerts.
    if (!readings.length) return null;

    const today = todayYmd();
    return readings
      .filter((r) => r.pct < 100)
      .sort((a, b) => a.pct - b.pct)
      .map((r) => {
        const p: Record<string, unknown> = byAsin.get(r.asin) ?? {};
        return {
          asin: r.asin,
          parent_asin: p['parent_asin'] ?? null,
          sku: p['sku'] ?? null,
          item_name: p['item_name'] ?? null,
          image_url: p['image_url'] ?? null,
          buy_box_percentage: r.pct,
          report_date: today,
          winner_seller_id: r.winner_seller_id,
          winner_price: r.winner_price,
          buy_box_suppressed: r.suppressed,
          source: 'pricing_api',
        };
      });
  },
};

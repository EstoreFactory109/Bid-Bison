/**
 * Products that have stock but no campaign running: the "you have not advertised these"
 * popup (client component/unadvertised-products). Sellers forget them; the popup offers to
 * build a campaign (the campaign page for the seller, B Mate for an admin).
 *
 * "Running" is read from Amazon, not from our tables: advertising_product_ads is only a lazy
 * cache of ads someone has looked at, and the ad reports leave out a live ad with no
 * impressions. A product is advertised when an ENABLED SP or SD product ad for it sits in a
 * campaign and ad group that are not paused or archived (from the daily sync; an unknown
 * campaign or ad group counts as running, so a brand-new campaign never triggers the popup).
 *
 * One Amazon listing per account, cached for 6 hours and dropped when a campaign is created.
 */

import { productLaunchRepository, type LaunchInfo } from '../repositories/product-launch.repository.js';
import type { RowDataPacket } from 'mysql2/promise';
import { userRepository } from '../repositories/user.repository.js';
import { loadStockByAsin } from '../repositories/inventory.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { logger } from '../utils/logger.js';

const CACHE_MS = 6 * 60 * 60 * 1000;
/** Products sent to the popup (and on to Add campaign); the count covers all of them. */
const MAX_LISTED = 200;
/** After a failed Amazon listing, how long before trying again (not on every popup check). */
const FAILURE_RETRY_MS = 30 * 60 * 1000;

export interface UnadvertisedProduct {
  asin: string;
  sku: string | null;
  title: string | null;
  image: string | null;
  stock: number;
  /** Launched in the last 30 days (utils/product-launch.util.ts): listed first. */
  is_new?: boolean;
  launched_at?: string | null;
}

export interface UnadvertisedResult {
  count: number;
  products: UnadvertisedProduct[];
  /** Still being worked out (a large account's ad list); ask again in a minute. */
  pending?: boolean;
}

/** How long a request waits for a fresh computation before answering "pending". */
const WAIT_MS = 8_000;
const inFlight = new Map<string, Promise<UnadvertisedResult>>();

const cache = new Map<string, { at: number; value: UnadvertisedResult }>();
const key = (dbName: string, marketplaceId: string): string => `${dbName}|${marketplaceId}`;

const OFF = new Set(['PAUSED', 'ARCHIVED', 'DISABLED']);

/**
 * The ASINs with a running ad. `skuToAsin` resolves ads Amazon returned with a SKU only.
 * Pure, for the tests.
 */
export function advertisedAsins(
  ads: Array<{ asin?: string; sku?: string; state: string; campaignId: string; adGroupId: string }>,
  campaignState: Map<string, string>,
  adGroupState: Map<string, string>,
  skuToAsin: Map<string, string>,
): Set<string> {
  const out = new Set<string>();
  for (const ad of ads) {
    if (ad.state.toUpperCase() !== 'ENABLED') continue;
    if (OFF.has((campaignState.get(ad.campaignId) ?? '').toUpperCase())) continue;
    if (OFF.has((adGroupState.get(ad.adGroupId) ?? '').toUpperCase())) continue;
    const asin = (ad.asin || (ad.sku ? skuToAsin.get(ad.sku) : '') || '').toUpperCase();
    if (asin) out.add(asin);
  }
  return out;
}

/** In-stock active listings minus the advertised ones, most stock first. Pure, for the tests. */
export function unadvertised(
  listings: Array<{ asin: string; sku: string | null; title: string | null; image: string | null }>,
  stock: Map<string, number>,
  advertised: Set<string>,
): UnadvertisedProduct[] {
  const seen = new Set<string>();
  const out: UnadvertisedProduct[] = [];
  for (const l of listings) {
    const asin = l.asin.toUpperCase();
    if (seen.has(asin) || advertised.has(asin)) continue;
    seen.add(asin);
    const qty = stock.get(asin) ?? 0;
    if (qty > 0) out.push({ ...l, asin, stock: qty });
  }
  return out.sort((a, b) => b.stock - a.stock);
}

/** New launches first (newest first), then the rest in their order. Pure, for the tests. */
export function newFirst(products: UnadvertisedProduct[], launch: Map<string, LaunchInfo>): UnadvertisedProduct[] {
  const tagged = products.map((p, i) => ({ p: { ...p, is_new: launch.get(p.asin)?.is_new ?? false, launched_at: launch.get(p.asin)?.launched_at ?? null }, i }));
  return tagged
    .sort((a, b) => Number(b.p.is_new) - Number(a.p.is_new) || (a.p.is_new && b.p.is_new ? String(b.p.launched_at).localeCompare(String(a.p.launched_at)) : 0) || a.i - b.i)
    .map((x) => x.p);
}

export const unadvertisedProductsService = {
  /**
   * The cached answer, or a fresh one if it is ready within WAIT_MS. Listing every ad of a
   * large account takes close to a minute, so past that the work carries on in the
   * background and the caller hears `pending` (the popup asks again later).
   */
  async list(userId: string, marketplaceId: string): Promise<UnadvertisedResult> {
    const user = await userRepository.findById(Number(userId));
    if (!user?.db_name) return { count: 0, products: [] };
    const dbName = user.db_name;
    const k = key(dbName, marketplaceId);
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    let run = inFlight.get(k);
    if (!run) {
      run = this.compute(dbName, marketplaceId).finally(() => inFlight.delete(k));
      inFlight.set(k, run);
    }
    const timeout = new Promise<UnadvertisedResult>((r) => setTimeout(() => r({ count: 0, products: [], pending: true }), WAIT_MS));
    return Promise.race([run, timeout]);
  },

  async compute(dbName: string, marketplaceId: string): Promise<UnadvertisedResult> {
    const pool = getTenantPool(dbName);
    const [listingRows] = await pool.query<RowDataPacket[]>(
      `SELECT UPPER(asin1) AS asin, MAX(seller_sku) AS sku, MAX(item_name) AS title, MAX(NULLIF(image_url, '')) AS image
         FROM product_report_data
        WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> '' AND UPPER(COALESCE(status, '')) = 'ACTIVE'
        GROUP BY UPPER(asin1)`,
      [marketplaceId],
    );
    const listings = (listingRows as RowDataPacket[]).map((r) => ({
      asin: String(r['asin']), sku: r['sku'] ? String(r['sku']) : null,
      title: r['title'] ? String(r['title']) : null, image: r['image'] ? String(r['image']) : null,
    }));
    if (!listings.length) return this.remember(dbName, marketplaceId, { count: 0, products: [] });

    // Without the live ad list nothing can be said: report nothing rather than every product.
    let ads: Array<{ asin?: string; sku?: string; state: string; campaignId: string; adGroupId: string }>;
    try {
      const client = new AmazonAdvertisingClient(dbName, marketplaceId);
      const [sp, sd] = await Promise.all([
        client.listAllSpProductAds(),
        client.listSdProductAds({ states: ['enabled'] }).catch(() => []),
      ]);
      ads = [...sp, ...sd];
    } catch (err) {
      logger.warn(`unadvertised-products: ad listing failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      const value = { count: 0, products: [] };
      cache.set(key(dbName, marketplaceId), { at: Date.now() - CACHE_MS + FAILURE_RETRY_MS, value });
      return value;
    }

    const [[campaignRows], [adGroupRows], [skuRows], stock] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT campaign_id, MAX(state) AS state FROM all_campaign_list WHERE marketplace_id = ? GROUP BY campaign_id`, [marketplaceId]),
      pool.query<RowDataPacket[]>(`SELECT ad_group_id, MAX(ad_group_state) AS state FROM advertising_campaign_ad_groups WHERE marketplace_id = ? GROUP BY ad_group_id`, [marketplaceId])
        .catch(() => [[] as RowDataPacket[], null] as const),
      pool.query<RowDataPacket[]>(`SELECT seller_sku, MAX(UPPER(asin1)) AS asin FROM product_report_data WHERE marketplace_id = ? AND seller_sku <> '' GROUP BY seller_sku`, [marketplaceId]),
      loadStockByAsin(pool, marketplaceId, listings.map((l) => l.asin)),
    ]);
    const toMap = (rows: RowDataPacket[], k: string, v: string) => new Map(rows.map((r) => [String(r[k]), String(r[v] ?? '')]));
    const advertised = advertisedAsins(
      ads,
      toMap(campaignRows as RowDataPacket[], 'campaign_id', 'state'),
      toMap(adGroupRows as RowDataPacket[], 'ad_group_id', 'state'),
      toMap(skuRows as RowDataPacket[], 'seller_sku', 'asin'),
    );
    const qty = new Map([...stock.stock].map(([asin, r]) => [asin, r.qty]));
    const launch = await productLaunchRepository.launchInfo(dbName, marketplaceId).catch(() => new Map<string, LaunchInfo>());
    const all = newFirst(unadvertised(listings, qty, advertised), launch);
    return this.remember(dbName, marketplaceId, { count: all.length, products: all.slice(0, MAX_LISTED) });
  },

  remember(dbName: string, marketplaceId: string, value: UnadvertisedResult): UnadvertisedResult {
    cache.set(key(dbName, marketplaceId), { at: Date.now(), value });
    return value;
  },

  /** A campaign was created: recompute on the next ask. */
  forget(dbName: string, marketplaceId: string): void {
    cache.delete(key(dbName, marketplaceId));
  },
};

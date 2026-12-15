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
 * The popup asks the stricter question, scope `any`: no product ad at all, not even a paused or
 * archived one, in SP, SD or SB (Nov 2026: a product the seller or a stock rule paused is not a
 * forgotten product). Scope `running` (above) stays for B Mate's "no running campaign".
 *
 * One Amazon listing per account, cached for 6 hours and dropped when a campaign is created.
 *
 * B Mate asks through this service (never a copy of it), so the chat and the popup always give
 * the same list, and reads every live product ad (`liveAds`) to answer "which campaigns
 * advertise this ASIN".
 */

import { productLaunchRepository, type LaunchInfo } from '../repositories/product-launch.repository.js';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { userRepository } from '../repositories/user.repository.js';
import { loadStockByAsin, loadStockDaysByAsin, type StockReading } from '../repositories/inventory.repository.js';
import { stockRuleProducts } from '../repositories/stock-rule-products.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { DEFAULT_STOCK_PAUSE_DAYS, summarizeStockRule, type StockProducts } from '../utils/stock-rule.util.js';
import { addDays, todayYmd } from '../utils/time.util.js';
import { round1 } from '../utils/number.util.js';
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
  /** No running SP or SD ad, but an enabled Sponsored Brands ad in a running campaign shows it. */
  sb_running?: boolean;
  /**
   * Days the stock lasts at the last 30 days' sales rate, read the way the stock rule reads it
   * (loadStockDaysByAsin). null = not known, or no sales to measure (`no_recent_sales`).
   */
  days_of_cover?: number | null;
  no_recent_sales?: boolean;
  /** Under DEFAULT_STOCK_PAUSE_DAYS of cover: a new campaign would soon be paused by a stock rule. */
  low_stock?: boolean;
  /** Which report the stock figure comes from, and when it was saved (ISO; null = not known). */
  stock_source?: string;
  stock_as_of?: string | null;
}

export interface UnadvertisedResult {
  count: number;
  products: UnadvertisedProduct[];
  /** Still being worked out (a large account's ad list); ask again in a minute. */
  pending?: boolean;
  /**
   * Set when Amazon's ad list could not be read: the empty list then means "unknown", never
   * "every product is advertised". The popup shows nothing; B Mate says so.
   */
  unavailable?: string;
  /** Ad types whose list could not be read (the answer may then include products they advertise). */
  skipped?: string[];
  /** The oldest stock reading among the products listed (ISO), for "Stock as of". */
  stock_as_of?: string | null;
  /**
   * Products left out because a switched-on stock rule would pause their ads straight away
   * (days of cover under its pause level): a campaign for them would only be switched off.
   */
  left_out_low_stock?: number;
}

/** A switched-on stock rule's pause level and the products it watches. */
export interface StockRuleLevel { products: StockProducts; pauseBelow: number }

/** The strictest (highest) pause level of the switched-on stock rules watching this ASIN. Pure. */
export function pauseLevelOf(asin: string, rules: StockRuleLevel[]): number | null {
  let level: number | null = null;
  for (const r of rules) {
    if (r.products !== 'all' && !r.products.has(asin)) continue;
    if (level === null || r.pauseBelow > level) level = r.pauseBelow;
  }
  return level;
}

/**
 * Adds days of cover, the stock reading's source and time, and the low-stock mark; leaves out
 * the products a switched-on stock rule would pause at once (cover under its pause level).
 * `cover`: loadStockDaysByAsin's answer (Infinity = no sales to measure, null = unknown). Pure.
 */
export function withCover(
  products: UnadvertisedProduct[],
  cover: Map<string, number | null>,
  readings: Map<string, StockReading>,
  rules: StockRuleLevel[],
): { products: UnadvertisedProduct[]; leftOut: number } {
  const out: UnadvertisedProduct[] = [];
  let leftOut = 0;
  for (const p of products) {
    const days = cover.get(p.asin) ?? null;
    const finite = days !== null && Number.isFinite(days) ? days : null;
    const level = pauseLevelOf(p.asin, rules);
    if (finite !== null && level !== null && finite < level) { leftOut++; continue; }
    const reading = readings.get(p.asin);
    out.push({
      ...p,
      days_of_cover: finite === null ? null : round1(finite),
      ...(days === Infinity ? { no_recent_sales: true } : {}),
      ...(finite !== null && finite < DEFAULT_STOCK_PAUSE_DAYS ? { low_stock: true } : {}),
      ...(reading ? { stock_source: reading.source, stock_as_of: isoOf(reading.asOfAt) } : {}),
    });
  }
  return { products: out, leftOut };
}

const isoOf = (seconds: number | null | undefined): string | null => (seconds ? new Date(seconds * 1000).toISOString() : null);

/** The oldest stock reading time among the products (ISO), or null. Pure. */
export function oldestStockAsOf(products: UnadvertisedProduct[]): string | null {
  const times = products.map((p) => p.stock_as_of).filter((t): t is string => !!t).sort();
  return times[0] ?? null;
}

/**
 * The switched-on stock rules with a pause level, and their products. Empty when they cannot be
 * read: the list then leaves nothing out (it only marks low stock).
 */
async function stockRuleLevels(dbName: string, pool: Pool, marketplaceId: string): Promise<StockRuleLevel[]> {
  try {
    const rules = (await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId)).filter((r) => r.rule_status === 'ACTIVE');
    const out: StockRuleLevel[] = [];
    for (const r of rules) {
      const pauseBelow = summarizeStockRule(r.subs).pause_below_days;
      if (pauseBelow === null) continue; // "bids only": pauses nothing
      out.push({ pauseBelow, products: await stockRuleProducts(pool, marketplaceId, r.subs) });
    }
    return out;
  } catch (err) {
    logger.warn(`unadvertised-products: stock rules could not be read mkt=${marketplaceId}: ${(err as Error).message}`);
    return [];
  }
}

/**
 * Which ads count as "advertising" a product:
 *   running: an ENABLED ad in a campaign and ad group that are not paused or archived (the popup);
 *   any:     any product ad at all, enabled, paused or archived, in SP, SD or SB.
 */
export type AdScope = 'running' | 'any';

/** One live product ad from Amazon. SB ads carry the ASINs of their creative. */
export interface LiveProductAd {
  adId: string;
  adType: 'SP' | 'SD' | 'SB';
  state: string;
  campaignId: string;
  adGroupId: string;
  asin?: string;
  sku?: string;
}

export interface LiveAdList {
  ads: LiveProductAd[];
  /** When Amazon was read (ms). */
  readAt: number;
  /** Ad types whose list could not be read (SD, SB); SP failing fails the whole read. */
  skipped: string[];
}

/** How long a request waits for a fresh computation before answering "pending". */
const WAIT_MS = 8_000;
const inFlight = new Map<string, Promise<UnadvertisedResult>>();

const cache = new Map<string, { at: number; value: UnadvertisedResult }>();
const key = (dbName: string, marketplaceId: string, scope: AdScope = 'running'): string => `${dbName}|${marketplaceId}|${scope}`;
const adsCache = new Map<string, { at: number; value: LiveAdList }>();
const adsInFlight = new Map<string, Promise<LiveAdList>>();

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

/**
 * The ASINs with any product ad at all (enabled, paused or archived, any campaign state).
 * Pure, for the tests.
 */
export function anyAdAsins(ads: Array<{ asin?: string; sku?: string }>, skuToAsin: Map<string, string>): Set<string> {
  const out = new Set<string>();
  for (const ad of ads) {
    const asin = (ad.asin || (ad.sku ? skuToAsin.get(ad.sku) : '') || '').toUpperCase();
    if (asin) out.add(asin);
  }
  return out;
}

/** One row per ASIN of an SB ad's creative (an SB ad advertises several products). Pure, for the tests. */
export function sbAdRows(raw: Array<Record<string, unknown>>): LiveProductAd[] {
  const out: LiveProductAd[] = [];
  for (const ad of raw) {
    const creative = (ad['creative'] ?? {}) as Record<string, unknown>;
    const asins = Array.isArray(creative['asins']) ? (creative['asins'] as unknown[]) : [];
    for (const a of asins) {
      const asin = String(a ?? '').trim().toUpperCase();
      if (!asin) continue;
      out.push({
        adId: String(ad['adId'] ?? ''), adType: 'SB', state: String(ad['state'] ?? '').toUpperCase(),
        campaignId: String(ad['campaignId'] ?? ''), adGroupId: String(ad['adGroupId'] ?? ''), asin,
      });
    }
  }
  return out;
}

/**
 * In-stock active listings minus the advertised ones, most stock first. `sbRunning` marks those a
 * Sponsored Brands campaign still shows. Pure, for the tests.
 */
export function unadvertised(
  listings: Array<{ asin: string; sku: string | null; title: string | null; image: string | null }>,
  stock: Map<string, number>,
  advertised: Set<string>,
  sbRunning: Set<string> = new Set(),
): UnadvertisedProduct[] {
  const seen = new Set<string>();
  const out: UnadvertisedProduct[] = [];
  for (const l of listings) {
    const asin = l.asin.toUpperCase();
    if (seen.has(asin) || advertised.has(asin)) continue;
    seen.add(asin);
    const qty = stock.get(asin) ?? 0;
    if (qty > 0) out.push({ ...l, asin, stock: qty, ...(sbRunning.has(asin) && { sb_running: true }) });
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

/**
 * ASINs whose ads a stock rule has paused right now (adv_inventory_guard_state). Empty when the
 * table cannot be read (a tenant without stock rules): the popup then lists them as before.
 */
async function stockRulePausedAsins(pool: Pool, marketplaceId: string): Promise<Set<string>> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT UPPER(asin) AS asin FROM adv_inventory_guard_state WHERE marketplace_id = ? AND is_paused = 1`,
      [marketplaceId],
    );
    return new Set((rows as RowDataPacket[]).map((r) => String(r['asin'])));
  } catch (err) {
    logger.warn(`unadvertised-products: stock rule pauses could not be read mkt=${marketplaceId}: ${(err as Error).message}`);
    return new Set();
  }
}

/** Reads the product ads from Amazon (see liveAds). Reads only, never a change. */
async function readLiveAds(dbName: string, marketplaceId: string, scope: AdScope): Promise<LiveAdList> {
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const skipped: string[] = [];
  const any = scope === 'any';
  const failed = (type: string) => (err: Error) => {
    logger.warn(`unadvertised-products: ${type} ad listing failed db=${dbName} mkt=${marketplaceId}: ${err.message}`);
    skipped.push(type);
  };
  const [sp, sd, sb] = await Promise.all([
    client.listAllSpProductAds(any ? ['ENABLED', 'PAUSED', 'ARCHIVED'] : ['ENABLED']),
    client.listSdProductAds({ states: any ? ['enabled', 'paused', 'archived'] : ['enabled'] })
      .catch((err: Error) => { failed('SD')(err); return []; }),
    // `running` reads SB too: the popup marks a product a Sponsored Brands campaign still shows.
    client.listSbAds().catch((err: Error) => { failed('SB')(err); return [] as Array<Record<string, unknown>>; }),
  ]);
  return {
    ads: [
      ...sp.map((a) => ({ ...a, adType: 'SP' as const })),
      ...sd.map((a) => ({ ...a, adType: 'SD' as const })),
      ...sbAdRows(sb),
    ],
    readAt: Date.now(),
    skipped,
  };
}

export const unadvertisedProductsService = {
  /**
   * The cached answer, or a fresh one if it is ready within WAIT_MS. Listing every ad of a
   * large account takes close to a minute, so past that the work carries on in the
   * background and the caller hears `pending` (the popup asks again later).
   */
  async list(userId: string, marketplaceId: string, opts: { scope?: AdScope; waitMs?: number; all?: boolean } = {}): Promise<UnadvertisedResult> {
    const user = await userRepository.findById(Number(userId));
    if (!user?.db_name) return { count: 0, products: [] };
    const dbName = user.db_name;
    const scope = opts.scope ?? 'running';
    const k = key(dbName, marketplaceId, scope);
    // The popup gets the first MAX_LISTED; B Mate (`all`) gets every product, to filter on stock.
    const shape = (v: UnadvertisedResult): UnadvertisedResult => (opts.all ? v : { ...v, products: v.products.slice(0, MAX_LISTED) });
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < CACHE_MS) return shape(hit.value);

    let run = inFlight.get(k);
    if (!run) {
      run = this.compute(dbName, marketplaceId, scope).finally(() => inFlight.delete(k));
      inFlight.set(k, run);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<UnadvertisedResult>((r) => { timer = setTimeout(() => r({ count: 0, products: [], pending: true }), opts.waitMs ?? WAIT_MS); });
    try {
      return shape(await Promise.race([run, timeout]));
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Every product ad on Amazon for this account, cached like the popup. `running` reads only
   * enabled SP/SD ads (what the popup needs, the cheapest read); `any` reads every state, SB
   * included. A fresh `any` read also answers `running`. Throws when the SP list cannot be read;
   * an SD or SB failure is named in `skipped`.
   */
  async liveAds(dbName: string, marketplaceId: string, scope: AdScope, opts: { fresh?: boolean } = {}): Promise<LiveAdList> {
    const k = key(dbName, marketplaceId, scope);
    if (!opts.fresh) {
      const hit = adsCache.get(k);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
      const wide = scope === 'running' ? adsCache.get(key(dbName, marketplaceId, 'any')) : undefined;
      if (wide && Date.now() - wide.at < CACHE_MS) return wide.value;
    }
    let run = adsInFlight.get(k);
    if (!run) {
      run = readLiveAds(dbName, marketplaceId, scope)
        .then((value) => { adsCache.set(k, { at: Date.now(), value }); return value; })
        .finally(() => adsInFlight.delete(k));
      adsInFlight.set(k, run);
    }
    return run;
  },

  async compute(dbName: string, marketplaceId: string, scope: AdScope = 'running'): Promise<UnadvertisedResult> {
    const pool = getTenantPool(dbName);
    // Active listings only, but the picture (and a missing title) from ANY row of the ASIN: each
    // listings report adds new rows, and the catalog sync only fills the picture on rows that
    // existed then, so the newest (active) rows usually have none (Jack, Nov 2026: 13 blank).
    const [listingRows] = await pool.query<RowDataPacket[]>(
      `SELECT UPPER(asin1) AS asin,
              MAX(CASE WHEN UPPER(COALESCE(status, '')) = 'ACTIVE' THEN seller_sku END) AS sku,
              COALESCE(MAX(CASE WHEN UPPER(COALESCE(status, '')) = 'ACTIVE' THEN item_name END), MAX(item_name)) AS title,
              MAX(NULLIF(image_url, '')) AS image
         FROM product_report_data
        WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> ''
        GROUP BY UPPER(asin1)
       HAVING SUM(UPPER(COALESCE(status, '')) = 'ACTIVE') > 0`,
      [marketplaceId],
    );
    const listings = (listingRows as RowDataPacket[]).map((r) => ({
      asin: String(r['asin']), sku: r['sku'] ? String(r['sku']) : null,
      title: r['title'] ? String(r['title']) : null, image: r['image'] ? String(r['image']) : null,
    }));
    if (!listings.length) return this.remember(dbName, marketplaceId, { count: 0, products: [] }, scope);

    // Without the live ad list nothing can be said: report nothing rather than every product.
    let live: LiveAdList;
    try {
      live = await this.liveAds(dbName, marketplaceId, scope);
    } catch (err) {
      logger.warn(`unadvertised-products: ad listing failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      const value: UnadvertisedResult = { count: 0, products: [], unavailable: "Amazon's list of product ads could not be read just now." };
      cache.set(key(dbName, marketplaceId, scope), { at: Date.now() - CACHE_MS + FAILURE_RETRY_MS, value });
      return value;
    }
    const ads = live.ads;

    const [[campaignRows], [adGroupRows], [skuRows], stock, stockPaused] = await Promise.all([
      pool.query<RowDataPacket[]>(`SELECT campaign_id, MAX(state) AS state FROM all_campaign_list WHERE marketplace_id = ? GROUP BY campaign_id`, [marketplaceId]),
      pool.query<RowDataPacket[]>(`SELECT ad_group_id, MAX(ad_group_state) AS state FROM advertising_campaign_ad_groups WHERE marketplace_id = ? GROUP BY ad_group_id`, [marketplaceId])
        .catch(() => [[] as RowDataPacket[], null] as const),
      pool.query<RowDataPacket[]>(`SELECT seller_sku, MAX(UPPER(asin1)) AS asin FROM product_report_data WHERE marketplace_id = ? AND seller_sku <> '' GROUP BY seller_sku`, [marketplaceId]),
      loadStockByAsin(pool, marketplaceId, listings.map((l) => l.asin)),
      scope === 'running' ? stockRulePausedAsins(pool, marketplaceId) : Promise.resolve(new Set<string>()),
    ]);
    const toMap = (rows: RowDataPacket[], k: string, v: string) => new Map(rows.map((r) => [String(r[k]), String(r[v] ?? '')]));
    const skuToAsin = toMap(skuRows as RowDataPacket[], 'seller_sku', 'asin');
    const campaignState = toMap(campaignRows as RowDataPacket[], 'campaign_id', 'state');
    const adGroupState = toMap(adGroupRows as RowDataPacket[], 'ad_group_id', 'state');
    let sbRunning = new Set<string>();
    let advertised: Set<string>;
    if (scope === 'any') {
      advertised = anyAdAsins(ads, skuToAsin);
    } else {
      // SP and SD decide "advertised"; a running SB ad only marks the product in the list.
      advertised = advertisedAsins(ads.filter((a) => a.adType !== 'SB'), campaignState, adGroupState, skuToAsin);
      sbRunning = advertisedAsins(ads.filter((a) => a.adType === 'SB'), campaignState, adGroupState, skuToAsin);
      // Ads a stock rule took down for low stock: the rule switches them back on, so they are
      // not "forgotten" products and the popup must not ask for a new campaign.
      for (const asin of stockPaused) advertised.add(asin);
    }
    const qty = new Map([...stock.stock].map(([asin, r]) => [asin, r.qty]));
    const candidates = unadvertised(listings, qty, advertised, sbRunning);
    // Days of cover as the stock rule reads them (30 days ending yesterday); a failed read leaves
    // the cover unknown, never the list empty.
    const end = addDays(todayYmd(), -1);
    const [launch, cover, rules] = await Promise.all([
      productLaunchRepository.launchInfo(dbName, marketplaceId).catch(() => new Map<string, LaunchInfo>()),
      candidates.length
        ? loadStockDaysByAsin(pool, marketplaceId, candidates.map((p) => p.asin), addDays(end, -29), end, stock.stock).catch((err: Error) => {
          logger.warn(`unadvertised-products: days of cover could not be read mkt=${marketplaceId}: ${err.message}`);
          return new Map<string, number | null>();
        })
        : Promise.resolve(new Map<string, number | null>()),
      candidates.length ? stockRuleLevels(dbName, pool, marketplaceId) : Promise.resolve([] as StockRuleLevel[]),
    ]);
    const covered = withCover(candidates, cover, stock.stock, rules);
    const all = newFirst(covered.products, launch);
    // The whole list is kept; `list` hands the popup its first MAX_LISTED.
    return this.remember(dbName, marketplaceId, {
      count: all.length, products: all, stock_as_of: oldestStockAsOf(all),
      ...(covered.leftOut ? { left_out_low_stock: covered.leftOut } : {}),
      ...(live.skipped.length ? { skipped: live.skipped } : {}),
    }, scope);
  },

  remember(dbName: string, marketplaceId: string, value: UnadvertisedResult, scope: AdScope = 'running'): UnadvertisedResult {
    cache.set(key(dbName, marketplaceId, scope), { at: Date.now(), value });
    return value;
  },

  /** A campaign was created: recompute (and re-read the ads) on the next ask. */
  forget(dbName: string, marketplaceId: string): void {
    for (const scope of ['running', 'any'] as const) {
      cache.delete(key(dbName, marketplaceId, scope));
      adsCache.delete(key(dbName, marketplaceId, scope));
    }
  },
};

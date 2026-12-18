/**
 * Central fetch, step 3: eStore Factory (SellerQI) reads its per-product Ads numbers (spend and sales per ASIN, ad type,
 * campaign and ad group) from Bid Bison instead of keeping its own copy. POST /internal/v1/data/ads-product-groups answers
 * them already summed by the keys SellerQI asks for, so a 30-day answer is small even for a large account (the raw grain is
 * about 7,800 rows a day there). Pure rules, no I/O.
 *
 * Rows, as SellerQI saves them (GetPPCProductWise REPORT_CONFIGS, ProductWiseSponsoredAdsService): SP from
 * sp_advertised_product_report (sales / purchases / units = the 7-day columns), SD from sd_asins_report (its only, 14-day,
 * columns); a row without an ASIN or campaign id is left out, an empty campaign name is 'Unknown', an empty ad group / SKU ''.
 *
 * Which rows: Bid Bison saves a day whole (delete by day, then insert), from either SP record type (asins / product_ads), so
 * the rows a table holds for a day are those of the report saved last. That report must be settled (asked after the day
 * settled), else the day is missing and SellerQI keeps its own. When a newer report of that day came back empty, the day has
 * no data (the saver keeps the old rows on an empty report). A day counts only when SP and SD both have it.
 */
import { SHAREABLE_ADS_REPORTS, daysBetween, dayOf, isSearchTerm, settledAt } from './esf-shared-ads.util.js';

export const PRODUCT_GROUP_KEYS = ['date', 'adType', 'asin', 'sku', 'campaignId', 'campaignName', 'adGroupId'] as const;
export type ProductGroupKey = (typeof PRODUCT_GROUP_KEYS)[number];
export const PRODUCT_GROUPS_MAX = 50000;

type Source = { adType: 'SP' | 'SD'; key: string; table: string; asin: string; sku: string; sales: string; purchases: string; units: string };
export const PRODUCT_SOURCES: Source[] = [
  { adType: 'SP', key: 'SPONSORED_PRODUCTS/spAdvertisedProduct', table: 'sp_advertised_product_report', asin: 'advertised_asin', sku: 'advertised_sku', sales: 'sales7d', purchases: 'purchases7d', units: 'units_sold_clicks7d' },
  { adType: 'SD', key: 'SPONSORED_DISPLAY/sdAdvertisedProduct', table: 'sd_asins_report', asin: 'promoted_asin', sku: 'promoted_sku', sales: 'sales', purchases: 'purchases', units: 'units_sold_clicks' },
];

export type ProductEvent = { id: number; event_date: string | Date; event_status: string; event_details: string | null };
/** The event whose rows a table holds for a day (one per day: Bid Bison saves a day whole). */
export type PresentRow = { day: string; eventId: number };
export type DayPick = { done: Record<string, number>; noData: string[]; missing: string[]; fetchedAt: number };

/** One table's days: the report whose rows it holds must be of this kind and settled; a newer empty report = no data. */
export function pickProductDays(events: ProductEvent[], present: PresentRow[], key: string, days: string[]): DayPick {
  const kind = SHAREABLE_ADS_REPORTS[key];
  const byId = new Map<number, { day: string; status: string; requestedAt: number }>();
  const newest = new Map<string, { status: string; requestedAt: number; id: number }>();
  if (kind) {
    for (const e of events) {
      if (e.event_status !== 'DONE' && e.event_status !== 'NO_DATA') continue;
      let d: Record<string, unknown>;
      try { d = JSON.parse(e.event_details ?? '{}') as Record<string, unknown>; } catch { continue; }
      if (!d || typeof d !== 'object') continue;
      if (!kind.campaignTypes.includes(String(d['campaign_type'] ?? ''))) continue;
      const recordType = isSearchTerm(d) ? 'search_term' : String(d['record_type'] ?? '');
      if (!kind.recordTypes.includes(recordType)) continue;
      const requestedAt = Number(d['requested_at']) || 0;
      const day = dayOf(e.event_date);
      byId.set(e.id, { day, status: e.event_status, requestedAt });
      const seen = newest.get(day);
      if (!seen || requestedAt > seen.requestedAt || (requestedAt === seen.requestedAt && e.id > seen.id)) {
        newest.set(day, { status: e.event_status, requestedAt, id: e.id });
      }
    }
  }
  const held = new Map<string, number[]>();
  for (const p of present) held.set(p.day, [...(held.get(p.day) ?? []), Number(p.eventId)]);
  const out: DayPick = { done: {}, noData: [], missing: [], fetchedAt: 0 };
  for (const day of days) {
    const top = newest.get(day);
    const ids = held.get(day) ?? [];
    if (!ids.length) {
      // Nothing stored: settled newest report = Amazon had nothing that day.
      if (top && top.requestedAt >= settledAt(day)) { out.noData.push(day); out.fetchedAt = Math.max(out.fetchedAt, top.requestedAt); }
      else out.missing.push(day);
      continue;
    }
    const own = ids.length === 1 ? byId.get(ids[0]!) : undefined;
    if (!own || own.day !== day || own.status !== 'DONE' || own.requestedAt < settledAt(day)) { out.missing.push(day); continue; }
    if (top && top.status === 'NO_DATA' && top.requestedAt > own.requestedAt) { out.noData.push(day); out.fetchedAt = Math.max(out.fetchedAt, top.requestedAt); continue; }
    out.done[day] = ids[0]!;
    out.fetchedAt = Math.max(out.fetchedAt, own.requestedAt);
  }
  return out;
}

/** SP and SD together: a day is measured only when both have it. `ids` per ad type: the events to read rows of. */
export function combineProductDays(sp: DayPick, sd: DayPick, days: string[]) {
  const done: string[] = []; const noData: string[] = []; const missing: string[] = [];
  const ids: Record<'SP' | 'SD', number[]> = { SP: [], SD: [] };
  const has = (p: DayPick, d: string) => p.done[d] !== undefined || p.noData.includes(d);
  for (const day of days) {
    if (!has(sp, day) || !has(sd, day)) { missing.push(day); continue; }
    if (sp.done[day] === undefined && sd.done[day] === undefined) { noData.push(day); continue; }
    done.push(day);
    if (sp.done[day] !== undefined) ids.SP.push(sp.done[day]!);
    if (sd.done[day] !== undefined) ids.SD.push(sd.done[day]!);
  }
  return { done, noData, missing, ids, fetchedAt: Math.max(sp.fetchedAt, sd.fetchedAt) };
}

export type ProductGroupSpec = {
  groupBy: ProductGroupKey[];
  asins?: string[];
  campaignIds?: string[];
  adTypes?: ('SP' | 'SD')[];
  /** Only rows with an ad group id (adGroupsByAsinSince). */
  withAdGroup?: boolean;
};

/** Checks a request's grouping; throws a message for the 400. */
export function parseGroupSpec(b: Record<string, unknown>): ProductGroupSpec {
  const raw = Array.isArray(b['groupBy']) ? b['groupBy'] : [];
  const groupBy: ProductGroupKey[] = [];
  for (const k of raw) {
    if (!PRODUCT_GROUP_KEYS.includes(k as ProductGroupKey) || groupBy.includes(k as ProductGroupKey)) throw new Error('groupBy holds an unknown or repeated key');
    groupBy.push(k as ProductGroupKey);
  }
  const list = (v: unknown, re: RegExp, max: number) => {
    if (v === undefined || v === null) return undefined;
    if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !re.test(x))) throw new Error('a filter is not a list of ids');
    return v as string[];
  };
  const adTypes = list(b['adTypes'], /^(SP|SD)$/, 2) as ('SP' | 'SD')[] | undefined;
  return {
    groupBy,
    asins: list(b['asins'], /^[A-Za-z0-9]{1,20}$/, 1000),
    campaignIds: list(b['campaignIds'], /^[A-Za-z0-9_-]{1,40}$/, 5000),
    adTypes,
    withAdGroup: b['withAdGroup'] === true,
  };
}

/** The inner SELECT of one source, in SellerQI's field names (its mapping rules applied). */
function sourceSelect(s: Source): string {
  return `SELECT '${s.adType}' AS adType, DATE_FORMAT(report_date, '%Y-%m-%d') AS date, \`${s.asin}\` AS asin,
      COALESCE(\`${s.sku}\`, '') AS sku, campaign_id AS campaignId, COALESCE(NULLIF(campaign_name, ''), 'Unknown') AS campaignName,
      COALESCE(ad_group_id, '') AS adGroupId, COALESCE(ad_group_name, '') AS adGroupName,
      ROUND(COALESCE(cost, 0) * 100) AS spendC, ROUND(COALESCE(\`${s.sales}\`, 0) * 100) AS salesC,
      ROUND(COALESCE(\`${s.purchases}\`, 0) + 0e0, 2) AS purchases, ROUND(COALESCE(\`${s.units}\`, 0) + 0e0, 2) AS units,
      ROUND(COALESCE(clicks, 0) + 0e0, 2) AS clicks, ROUND(COALESCE(impressions, 0) + 0e0, 2) AS impressions
    FROM \`${s.table}\`
    WHERE profile_id = ? AND report_date IN (?) AND system_event_process_id IN (?)
      AND \`${s.asin}\` IS NOT NULL AND \`${s.asin}\` <> '' AND campaign_id IS NOT NULL AND campaign_id <> ''`;
}

/**
 * The grouped query over the sources that have rows. Text keys are grouped and matched byte for byte (BINARY), as
 * Mongo does; MySQL's default collation would merge 'abc' and 'ABC'. Money is summed in whole cents (exact).
 * Names / ad type not grouped by: MIN, one of the values (Mongo's $first is any of them too).
 */
export function productGroupsSql(spec: ProductGroupSpec, parts: { adType: 'SP' | 'SD'; days: string[]; ids: number[] }[], profileId: string, limit: number) {
  const params: unknown[] = [];
  const inner = parts.map((p) => {
    const s = PRODUCT_SOURCES.find((x) => x.adType === p.adType)!;
    params.push(profileId, p.days, p.ids);
    return sourceSelect(s);
  }).join('\nUNION ALL\n');
  const where: string[] = [];
  if (spec.asins?.length) { where.push('BINARY asin IN (?)'); params.push(spec.asins); }
  if (spec.campaignIds?.length) { where.push('BINARY campaignId IN (?)'); params.push(spec.campaignIds); }
  if (spec.adTypes?.length) { where.push('adType IN (?)'); params.push(spec.adTypes); }
  if (spec.withAdGroup) where.push(`adGroupId <> ''`);
  const keys = spec.groupBy.map((k) => `BINARY \`${k}\``);
  const select = [
    ...spec.groupBy.map((k) => `MIN(\`${k}\`) AS \`${k}\``),
    spec.groupBy.includes('campaignId') && !spec.groupBy.includes('campaignName') ? 'MIN(campaignName) AS campaignName' : null,
    spec.groupBy.includes('adGroupId') ? 'MIN(adGroupName) AS adGroupName' : null,
    spec.groupBy.includes('adType') ? null : 'MIN(adType) AS firstAdType',
    'SUM(spendC) AS spendC', 'SUM(salesC) AS salesC', 'SUM(purchases) AS purchases', 'SUM(units) AS unitsSoldClicks',
    'SUM(clicks) AS clicks', 'SUM(impressions) AS impressions', 'COUNT(*) AS rowCount',
  ].filter(Boolean).join(', ');
  const sql = `SELECT ${select} FROM (\n${inner}\n) t${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`
    + `${keys.length ? ` GROUP BY ${keys.join(', ')} ORDER BY ${keys.join(', ')}` : ''} LIMIT ?`;
  params.push(limit + 1);
  return { sql, params };
}

export function daysOfRequest(from: string, to: string, onlyDays: unknown): string[] {
  const all = daysBetween(from, to);
  if (onlyDays === undefined || onlyDays === null) return all;
  if (!Array.isArray(onlyDays)) return [];
  const want = new Set(onlyDays.map(String));
  return all.filter((d) => want.has(d));
}

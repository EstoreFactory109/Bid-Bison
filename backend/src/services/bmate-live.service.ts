/**
 * Keywords and targets read LIVE from Amazon, for B Mate.
 *
 * B Mate's other keyword reads come from the ad reports and our synced copy. Three That Mouse /
 * Vitalura chats (28 Oct) showed why that is not enough for questions about the bids and
 * on/off state right now: a close-match group with no clicks in the period was missing from
 * the report, paused keywords read as enabled at bids changed weeks earlier, and "above 25p"
 * was counted by the model from a 50-row page. Everything here is a read; nothing is written.
 */

import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { logger } from '../utils/logger.js';
import { finiteOrNull as num } from '../utils/number.util.js';

export type LiveAdType = 'SP' | 'SB' | 'SD';

export interface LiveTarget {
  id: string;
  ad_type: LiveAdType;
  kind: 'keyword' | 'target';
  text: string;
  match_type: string | null;
  state: string;
  /** The bid Amazon uses: the target's own, or its ad group's default when it has none. */
  bid: number | null;
  bid_from_ad_group: boolean;
  campaign_id: string;
  ad_group_id: string;
}

const SP_KW = 'application/vnd.spKeyword.v3+json';
const SP_TG = 'application/vnd.spTargetingClause.v3+json';
const SP_AG = 'application/vnd.spAdGroup.v3+json';
const SB_KW = 'application/vnd.sbkeyword.v3+json';
const MAX_PAGES = 200;

/** Auto targeting groups and expressions, named as the Amazon console names them. Pure, for the tests. */
export function targetText(expr: unknown): string {
  // Every clause: a category target carries its refinements (rating, price, brand) as more clauses.
  if (Array.isArray(expr) && expr.length > 1) return expr.map((c) => targetText([c])).filter(Boolean).join(' ');
  const e = Array.isArray(expr) ? (expr[0] as Record<string, unknown> | undefined) : undefined;
  if (!e) return '';
  const type = String(e['type'] ?? '');
  const value = e['value'];
  const auto: Record<string, string> = {
    QUERY_HIGH_REL_MATCHES: 'close-match', QUERY_BROAD_REL_MATCHES: 'loose-match',
    ASIN_SUBSTITUTE_RELATED: 'substitutes', ASIN_ACCESSORY_RELATED: 'complements',
  };
  if (auto[type.toUpperCase()]) return auto[type.toUpperCase()]!;
  const t = type.toUpperCase();
  if (t === 'ASIN_SAME_AS' || t === 'ASINSAMEAS') return `asin="${String(value)}"`;
  if (t === 'ASIN_CATEGORY_SAME_AS' || t === 'ASINCATEGORYSAMEAS') return `category="${String(value)}"`;
  // Refinements and other single clauses, in the report's own words (targetLabel reads both).
  const named: Record<string, string> = {
    ASIN_BRAND_SAME_AS: 'brand=', ASIN_EXPANDED_FROM: 'asin-expanded=', ASIN_PRICE_BETWEEN: 'price=', ASIN_PRICE_GREATER_THAN: 'price>',
    ASIN_PRICE_LESS_THAN: 'price<', ASIN_REVIEW_RATING_BETWEEN: 'rating=', ASIN_REVIEW_RATING_GREATER_THAN: 'rating>',
    ASIN_REVIEW_RATING_LESS_THAN: 'rating<', ASIN_IS_PRIME_SHIPPING_ELIGIBLE: 'prime-shipping-eligible=',
  };
  if (named[t] && value != null && !Array.isArray(value)) return `${named[t]}"${String(value)}"`;
  if (Array.isArray(value)) return `${type}=(${value.map((v) => targetText([v])).join(' ')})`;
  return value == null || value === '' ? type : `${type}="${String(value)}"`;
}

/** "Above" means strictly greater, as in the Amazon console's "bid greater than" filter. Pure, for the tests. */
export function filterLive(
  rows: LiveTarget[],
  f: { state?: string; bid_above?: number | null; bid_below?: number | null; campaigns?: Set<string> | null },
): LiveTarget[] {
  return rows.filter((r) =>
    (!f.state || f.state === 'ALL' || r.state === f.state)
    && (f.bid_above == null || (r.bid != null && r.bid > f.bid_above + 1e-9))
    && (f.bid_below == null || (r.bid != null && r.bid < f.bid_below - 1e-9))
    && (!f.campaigns || f.campaigns.has(r.campaign_id)));
}

const str = (v: unknown): string => (v == null ? '' : String(v));

async function pagedPost(c: AmazonAdvertisingClient, path: string, body: Record<string, unknown>, media: string, key: string): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let nextToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await c.post<Record<string, unknown>>(path, { ...body, maxResults: 1000, ...(nextToken ? { nextToken } : {}) }, media);
    const items = (r?.[key] as Array<Record<string, unknown>>) ?? [];
    out.push(...items);
    nextToken = typeof r?.['nextToken'] === 'string' && r['nextToken'] ? String(r['nextToken']) : undefined;
    if (!nextToken || !items.length) break;
  }
  return out;
}

/** Default bids of SP ad groups, for targets without a bid of their own. */
async function spAdGroupDefaults(c: AmazonAdvertisingClient, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await pagedPost(c, '/sp/adGroups/list', { adGroupIdFilter: { include: ids.slice(i, i + 500) } }, SP_AG, 'adGroups').catch(() => []);
    for (const g of rows) if (num(g['defaultBid']) != null) out.set(str(g['adGroupId']), Number(g['defaultBid']));
  }
  return out;
}

async function readSp(c: AmazonAdvertisingClient, filter: { campaignIds?: string[]; ids?: string[] }): Promise<LiveTarget[]> {
  const states = { stateFilter: { include: ['ENABLED', 'PAUSED'] } };
  const kwBody = filter.ids ? { keywordIdFilter: { include: filter.ids }, ...states } : filter.campaignIds ? { campaignIdFilter: { include: filter.campaignIds }, ...states } : states;
  const tgBody = filter.ids ? { targetIdFilter: { include: filter.ids }, ...states } : filter.campaignIds ? { campaignIdFilter: { include: filter.campaignIds }, ...states } : states;
  const [kws, tgs] = await Promise.all([
    pagedPost(c, '/sp/keywords/list', kwBody, SP_KW, 'keywords'),
    pagedPost(c, '/sp/targets/list', tgBody, SP_TG, 'targetingClauses'),
  ]);
  const rows: LiveTarget[] = [
    ...kws.map((k): LiveTarget => ({
      id: str(k['keywordId']), ad_type: 'SP', kind: 'keyword', text: str(k['keywordText']), match_type: str(k['matchType']) || null,
      state: str(k['state']).toUpperCase(), bid: num(k['bid']), bid_from_ad_group: false,
      campaign_id: str(k['campaignId']), ad_group_id: str(k['adGroupId']),
    })),
    ...tgs.map((t): LiveTarget => ({
      id: str(t['targetId']), ad_type: 'SP', kind: 'target', text: targetText(t['expression']), match_type: str(t['expressionType']).toUpperCase() || null,
      state: str(t['state']).toUpperCase(), bid: num(t['bid']), bid_from_ad_group: false,
      campaign_id: str(t['campaignId']), ad_group_id: str(t['adGroupId']),
    })),
  ];
  return withAdGroupDefaults(rows, (ids) => spAdGroupDefaults(c, ids));
}

async function withAdGroupDefaults(rows: LiveTarget[], load: (ids: string[]) => Promise<Map<string, number>>): Promise<LiveTarget[]> {
  const need = [...new Set(rows.filter((r) => r.bid == null && r.ad_group_id).map((r) => r.ad_group_id))];
  if (!need.length) return rows;
  const defaults = await load(need).catch(() => new Map<string, number>());
  return rows.map((r) => (r.bid == null && defaults.has(r.ad_group_id) ? { ...r, bid: defaults.get(r.ad_group_id)!, bid_from_ad_group: true } : r));
}

async function readSb(c: AmazonAdvertisingClient, filter: { campaignIds?: string[]; ids?: string[] }): Promise<LiveTarget[]> {
  const kws: Array<Record<string, unknown>> = [];
  if (filter.ids) {
    for (const id of filter.ids) {
      const k = await c.get<Record<string, unknown>>(`/sb/keywords/${id}`, undefined, SB_KW).catch(() => null);
      if (k?.['keywordId'] != null) kws.push(k);
    }
  } else {
    const camp = filter.campaignIds?.length ? `&campaignIdFilter=${filter.campaignIds.join(',')}` : '';
    for (let page = 0, start = 0; page < MAX_PAGES; page++, start += 100) {
      const r = await c.get<Array<Record<string, unknown>>>(`/sb/keywords?startIndex=${start}&count=100&stateFilter=enabled,paused${camp}`, undefined, SB_KW);
      const list = Array.isArray(r) ? r : [];
      kws.push(...list);
      if (list.length < 100) break;
    }
  }
  const out: LiveTarget[] = kws.map((k) => ({
    id: str(k['keywordId']), ad_type: 'SB', kind: 'keyword', text: str(k['keywordText']), match_type: str(k['matchType']).toUpperCase() || null,
    state: str(k['state']).toUpperCase(), bid: num(k['bid']), bid_from_ad_group: false,
    campaign_id: str(k['campaignId']), ad_group_id: str(k['adGroupId']),
  }));
  // SB product/category targets: the list is small, read it all and keep what was asked.
  const targets: Array<Record<string, unknown>> = [];
  let nextToken: string | undefined;
  for (let page = 0; page < 50; page++) {
    const r = await c.post<Record<string, unknown>>('/sb/targets/list', { maxResults: 1000, ...(nextToken ? { nextToken } : {}) }, 'application/json', 'application/vnd.sblisttargetsresponse.v3+json').catch(() => null);
    targets.push(...(((r?.['targets']) as Array<Record<string, unknown>>) ?? []));
    nextToken = typeof r?.['nextToken'] === 'string' && r['nextToken'] ? String(r['nextToken']) : undefined;
    if (!nextToken) break;
  }
  for (const t of targets) {
    const row: LiveTarget = {
      id: str(t['targetId']), ad_type: 'SB', kind: 'target', text: targetText(t['expressions']), match_type: 'TARGETING_EXPRESSION',
      state: str(t['state']).toUpperCase(), bid: num(t['bid']), bid_from_ad_group: false,
      campaign_id: str(t['campaignId']), ad_group_id: str(t['adGroupId']),
    };
    if (filter.ids && !filter.ids.includes(row.id)) continue;
    if (filter.campaignIds && !filter.campaignIds.includes(row.campaign_id)) continue;
    if (row.state === 'ARCHIVED') continue;
    out.push(row);
  }
  return out;
}

async function readSd(c: AmazonAdvertisingClient, filter: { campaignIds?: string[]; ids?: string[] }): Promise<LiveTarget[]> {
  let raw: Array<Record<string, unknown>> = [];
  if (filter.ids) {
    for (const id of filter.ids) {
      const t = await c.get<Record<string, unknown>>(`/sd/targets/${id}`).catch(() => null);
      if (t?.['targetId'] != null) raw.push(t);
    }
  } else {
    const camp = filter.campaignIds?.length ? `&campaignIdFilter=${filter.campaignIds.join(',')}` : '';
    for (let page = 0, start = 0; page < MAX_PAGES; page++, start += 100) {
      const r = await c.get<Array<Record<string, unknown>>>(`/sd/targets?startIndex=${start}&count=100&stateFilter=enabled,paused${camp}`);
      const list = Array.isArray(r) ? r : [];
      raw.push(...list);
      if (list.length < 100) break;
    }
  }
  raw = raw.filter((t) => str(t['state']).toLowerCase() !== 'archived');
  const rows: LiveTarget[] = raw.map((t) => ({
    id: str(t['targetId']), ad_type: 'SD', kind: 'target', text: targetText(t['expression']), match_type: str(t['expressionType']) || null,
    state: str(t['state']).toUpperCase(), bid: num(t['bid']), bid_from_ad_group: false,
    campaign_id: str(t['campaignId']), ad_group_id: str(t['adGroupId']),
  }));
  return withAdGroupDefaults(rows, async (ids) => {
    const out = new Map<string, number>();
    for (const id of ids) {
      const g = await c.get<Record<string, unknown>>(`/sd/adGroups/${id}`).catch(() => null);
      if (num(g?.['defaultBid']) != null) out.set(id, Number(g!['defaultBid']));
    }
    return out;
  });
}

/** Ids of the campaigns Amazon has enabled right now, for one ad type. */
export async function liveEnabledCampaigns(dbName: string, marketplaceId: string, adType: LiveAdType): Promise<Set<string>> {
  const c = new AmazonAdvertisingClient(dbName, marketplaceId);
  if (adType === 'SP') {
    const rows = await pagedPost(c, '/sp/campaigns/list', { stateFilter: { include: ['ENABLED'] } }, 'application/vnd.spCampaign.v3+json', 'campaigns');
    return new Set(rows.map((r) => str(r['campaignId'])));
  }
  if (adType === 'SB') {
    const rows = await pagedPost(c, '/sb/v4/campaigns/list', { stateFilter: { include: ['ENABLED'] } }, 'application/vnd.sbcampaignresource.v4+json', 'campaigns');
    return new Set(rows.map((r) => str(r['campaignId'])));
  }
  const rows = await c.get<Array<Record<string, unknown>>>('/sd/campaigns?stateFilter=enabled');
  return new Set((Array.isArray(rows) ? rows : []).map((r) => str(r['campaignId'])));
}

/** Every keyword and target of one ad type, for some campaigns or the whole account. */
export async function liveTargets(dbName: string, marketplaceId: string, adType: LiveAdType, campaignIds?: string[]): Promise<LiveTarget[]> {
  const c = new AmazonAdvertisingClient(dbName, marketplaceId);
  const f = campaignIds?.length ? { campaignIds } : {};
  return adType === 'SB' ? readSb(c, f) : adType === 'SD' ? readSd(c, f) : readSp(c, f);
}

/**
 * The live bid and state of the given keywords/targets, keyed by id. Best-effort: a failed
 * read leaves those ids out, and the caller falls back to the synced copy.
 */
export async function liveTargetsByIds(dbName: string, marketplaceId: string, items: Array<{ id: string; adType: LiveAdType }>): Promise<Map<string, LiveTarget>> {
  const out = new Map<string, LiveTarget>();
  const c = new AmazonAdvertisingClient(dbName, marketplaceId);
  for (const t of ['SP', 'SB', 'SD'] as const) {
    const ids = [...new Set(items.filter((i) => i.adType === t).map((i) => i.id))];
    if (!ids.length) continue;
    try {
      const rows = t === 'SB' ? await readSb(c, { ids }) : t === 'SD' ? await readSd(c, { ids }) : await readSp(c, { ids });
      for (const r of rows) out.set(r.id, r);
    } catch (err) {
      logger.warn(`bmate-live: ${t} read failed db=${dbName}: ${(err as Error).message}`);
    }
  }
  return out;
}

/** A campaign's on/off state and daily budget as Amazon has them now. */
export interface LiveCampaign { id: string; state: string; budget: number | null; /** SP: dynamicBidding.strategy (LEGACY_FOR_SALES, AUTO_FOR_SALES, MANUAL), when Amazon gave one. */ bidStrategy?: string }

/** Amazon puts the budget as a number (SB v4, SD) or as `{ budget, budgetType }` (SP v3). Pure, for the tests. */
export function budgetOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (v && typeof v === 'object') return num((v as Record<string, unknown>)['budget']);
  return null;
}

/**
 * Campaigns read back from Amazon by id, for checking a budget or on/off change. Best-effort:
 * an id that could not be read is left out (and then reported as "could not be read").
 */
export async function liveCampaignsByIds(dbName: string, marketplaceId: string, items: Array<{ id: string; adType: LiveAdType }>): Promise<Map<string, LiveCampaign>> {
  const out = new Map<string, LiveCampaign>();
  const c = new AmazonAdvertisingClient(dbName, marketplaceId);
  const keep = (r: Record<string, unknown>): void => {
    const id = str(r['campaignId']);
    const strategy = str((r['dynamicBidding'] as Record<string, unknown> | undefined)?.['strategy']);
    if (id) out.set(id, { id, state: str(r['state']).toUpperCase(), budget: budgetOf(r['budget']), ...(strategy ? { bidStrategy: strategy } : {}) });
  };
  for (const t of ['SP', 'SB', 'SD'] as const) {
    const ids = [...new Set(items.filter((i) => i.adType === t).map((i) => i.id))];
    if (!ids.length) continue;
    try {
      if (t === 'SP') (await pagedPost(c, '/sp/campaigns/list', { campaignIdFilter: { include: ids } }, 'application/vnd.spCampaign.v3+json', 'campaigns')).forEach(keep);
      else if (t === 'SB') (await pagedPost(c, '/sb/v4/campaigns/list', { campaignIdFilter: { include: ids } }, 'application/vnd.sbcampaignresource.v4+json', 'campaigns')).forEach(keep);
      else for (const id of ids) { const r = await c.get<Record<string, unknown>>(`/sd/campaigns/${id}`).catch(() => null); if (r) keep(r); }
    } catch (err) {
      logger.warn(`bmate-live: ${t} campaign read failed db=${dbName}: ${(err as Error).message}`);
    }
  }
  return out;
}

/**
 * campaign-create.util.ts — request bodies for creating Sponsored Display (SD) and Sponsored
 * TV (ST) campaigns, and the SP v3 targeting-clause type, shaped to Amazon's own OpenAPI
 * specs (sponsored-display 3.0, SponsoredTV_prod_3p, SponsoredProducts_prod_3p).
 *
 * The SD and ST shapes differ from SP v3 in ways that each made a create fail outright:
 *   - SD: state/budgetType lower case, dates YYYYMMDD, `tactic` + `costType` on the campaign,
 *     `bidOptimization` on the ad group, product ads and targets on their own /sd routes.
 *   - ST: /st/* routes with vnd.st*.v1 media types, budget nested in budgetSettings, costType
 *     CPM, the ad group bid nested in defaultBid.
 * Pure, for the tests.
 */

const today = (): string => new Date().toISOString().slice(0, 10);

/** YYYY-MM-DD or YYYYMMDD -> YYYYMMDD (what SD wants). */
export function toCompactDate(value: unknown): string | undefined {
  const v = String(value ?? '').trim();
  if (/^\d{8}$/.test(v)) return v;
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10).replace(/-/g, '');
  return undefined;
}

/** YYYY-MM-DD or YYYYMMDD -> YYYY-MM-DD. */
export function toDashedDate(value: unknown): string | undefined {
  const v = String(value ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  if (/^\d{8}$/.test(v)) return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}`;
  return undefined;
}

/** SP v3 targeting types are UPPER_SNAKE ("asinSameAs" was the v2 spelling). */
export function toSpTargetType(type: string): string {
  const t = String(type ?? '').trim();
  if (/^[A-Z0-9_]+$/.test(t)) return t;
  return t.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/** SD targeting types are lowerCamel ("ASIN_CATEGORY_SAME_AS" -> "asinCategorySameAs"). */
export function toSdTargetType(type: string): string {
  const t = String(type ?? '').trim();
  if (!/_/.test(t) && !/^[A-Z0-9]+$/.test(t)) return t;
  return t.toLowerCase().replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

// ── Sponsored Display ────────────────────────────────────────────────────────

export type SdStrategy = 'REACH' | 'PAGE_VISITS' | 'CONVERSIONS';

export function sdStrategy(raw: unknown): SdStrategy {
  const v = String(raw ?? '').trim().toUpperCase();
  return v === 'REACH' || v === 'CONVERSIONS' ? v : 'PAGE_VISITS';
}

/** Reach bids per 1,000 viewable impressions (vcpm); page visits and conversions per click. */
export const sdCostType = (s: SdStrategy): 'cpc' | 'vcpm' => (s === 'REACH' ? 'vcpm' : 'cpc');

export function sdBidOptimization(s: SdStrategy): 'reach' | 'clicks' | 'conversions' {
  return s === 'REACH' ? 'reach' : s === 'CONVERSIONS' ? 'conversions' : 'clicks';
}

export function toSdCampaign(i: {
  name: string; budget: number; state?: unknown; startDate?: unknown; endDate?: unknown;
  portfolioId?: unknown; strategy: SdStrategy; tactic?: unknown;
}): Record<string, unknown> {
  const state = String(i.state ?? 'enabled').toLowerCase();
  const tactic = String(i.tactic ?? '').toUpperCase() === 'T00030' ? 'T00030' : 'T00020';
  const end = toCompactDate(i.endDate);
  return {
    name: i.name,
    state: ['enabled', 'paused'].includes(state) ? state : 'enabled',
    budgetType: 'daily',
    budget: i.budget,
    startDate: toCompactDate(i.startDate) ?? toCompactDate(today())!,
    ...(end && { endDate: end }),
    costType: sdCostType(i.strategy),
    tactic,
    ...(i.portfolioId && Number(i.portfolioId) ? { portfolioId: Number(i.portfolioId) } : {}),
  };
}

export function toSdAdGroup(i: { campaignId: string; name: string; state?: unknown; defaultBid: number; strategy: SdStrategy }): Record<string, unknown> {
  const state = String(i.state ?? 'enabled').toLowerCase();
  return {
    campaignId: Number(i.campaignId),
    name: i.name,
    state: ['enabled', 'paused'].includes(state) ? state : 'enabled',
    defaultBid: i.defaultBid,
    bidOptimization: sdBidOptimization(i.strategy),
  };
}

/**
 * The ad group's default bid. The SD page sends a target cost (`cost_per_click`: 3 for reach,
 * 1 for page visits, 15 for conversions) and a placeholder 0.02 ad-group bid. A conversions
 * target is a cost per ORDER, not a bid, so it is not used as one.
 */
export function sdDefaultBid(s: SdStrategy, agBid: unknown, costPerClick: unknown): number {
  const ag = Number(agBid);
  if (Number.isFinite(ag) && ag > 0.02) return ag;
  const cpc = Number(costPerClick);
  if (s !== 'CONVERSIONS' && Number.isFinite(cpc) && cpc > 0) return cpc;
  return 1;
}

/**
 * Audience targets for an SD audience campaign (T00030), in Amazon's clause grammar
 * (sponsored-display spec, /sd/targets): remarketing to people who viewed or bought,
 * people who viewed a recommended category, and Amazon's own audiences. Pure, for the tests.
 */
export function sdAudienceItems(recs: {
  categories?: Array<{ category?: number | string; name?: string }>;
  audiences?: Array<{ category?: string; audiences?: Array<{ audience?: string; name?: string }> }>;
}): Array<Record<string, unknown>> {
  const look = (n: number) => ({ type: 'lookback', value: String(n) });
  const remarketing = [
    ['views-exact-30', 'Viewed your advertised products', 'Shoppers who looked at your products in the last 30 days', 'views', [{ type: 'exactProduct' }, look(30)]],
    ['views-exact-90', 'Viewed your advertised products (90 days)', 'Same, over the last 90 days: a bigger, cooler audience', 'views', [{ type: 'exactProduct' }, look(90)]],
    ['views-similar-30', 'Viewed products like yours', 'Shoppers who looked at similar products in the last 30 days', 'views', [{ type: 'similarProduct' }, look(30)]],
    ['purchases-exact-365', 'Bought your advertised products', 'Past buyers of your products in the last year, for repeat sales', 'purchases', [{ type: 'exactProduct' }, look(365)]],
    ['purchases-related-180', 'Bought related products', 'Shoppers who bought related products in the last 180 days', 'purchases', [{ type: 'relatedProduct' }, look(180)]],
  ] as const;
  return [
    ...remarketing.map(([id, name, desc, kind, value]) => ({
      id, item_name: name, description: desc, kind: 'remarketing', expression_type: kind, expression_value: id,
      expression: [{ type: kind, value }],
    })),
    ...(recs.categories ?? []).filter((c) => c.category).slice(0, 20).map((c) => ({
      id: `views-cat-${c.category}`, item_name: `Viewed ${c.name ?? c.category}`, description: 'Shoppers who looked at this category in the last 30 days',
      kind: 'audience_category', expression_type: 'views', expression_value: String(c.category),
      expression: [{ type: 'views', value: [{ type: 'asinCategorySameAs', value: String(c.category) }, look(30)] }],
    })),
    ...(recs.audiences ?? []).flatMap((g) => (g.audiences ?? []).filter((a) => a.audience).map((a) => ({
      id: `aud-${a.audience}`, item_name: String(a.name ?? a.audience).replace(/^(LS|IM|Life) - /, ''), description: `Amazon audience (${g.category ?? 'other'})`,
      kind: 'audience', expression_type: 'audience', expression_value: String(a.audience),
      expression: [{ type: 'audience', value: [{ type: 'audienceSameAs', value: String(a.audience) }] }],
    }))).slice(0, 60),
  ];
}

/** One SD product ad. Sellers advertise by SKU, vendors by ASIN. */
export function toSdProductAd(campaignId: string, adGroupId: string, p: { sku?: unknown; asin?: unknown }): Record<string, unknown> | null {
  const sku = String(p.sku ?? '').trim();
  const asin = String(p.asin ?? '').trim();
  if (!sku && !asin) return null;
  return { campaignId: Number(campaignId), adGroupId: Number(adGroupId), state: 'enabled', ...(sku ? { sku } : { asin }) };
}

/**
 * SD targeting clauses. Contextual (T00020) ad groups take manual clauses only; with nothing
 * chosen, the ad group gets "similar products" (Amazon's contextual default), so the campaign
 * can serve at all.
 */
export function toSdTargets(adGroupId: string, picked: Array<{ expression_type?: unknown; expression_value?: unknown; expression?: unknown; bid?: unknown }>): Array<Record<string, unknown>> {
  const out = picked
    // An audience clause (views / purchases / audience) arrives as a whole `expression`.
    .filter((t) => Array.isArray(t.expression) || (t.expression_type && (t.expression_value || toSdTargetType(String(t.expression_type)) === 'similarProduct')))
    .map((t) => {
      const type = toSdTargetType(String(t.expression_type ?? ''));
      const bid = Number(t.bid);
      return {
        adGroupId: Number(adGroupId),
        state: 'enabled',
        expressionType: 'manual',
        expression: Array.isArray(t.expression)
          ? t.expression
          : [type === 'similarProduct' ? { type } : { type, value: String(t.expression_value) }],
        ...(Number.isFinite(bid) && bid >= 0.02 ? { bid } : {}),
      };
    });
  return out.length ? out : [{ adGroupId: Number(adGroupId), state: 'enabled', expressionType: 'manual', expression: [{ type: 'similarProduct' }] }];
}

// ── Sponsored TV ─────────────────────────────────────────────────────────────

const ST_CURRENCIES = new Set(['AED', 'AUD', 'BRL', 'CAD', 'EGP', 'EUR', 'GBP', 'INR', 'JPY', 'MXN', 'PLN', 'SAR', 'SEK', 'SGD', 'TRY', 'USD']);

export function toStCampaign(i: {
  name: string; budget: number; currency: string | null; state?: unknown; startDate?: unknown; endDate?: unknown; hasTargets: boolean;
}): Record<string, unknown> {
  const start = toDashedDate(i.startDate);
  const end = toDashedDate(i.endDate);
  const currency = String(i.currency ?? '').toUpperCase();
  return {
    name: i.name,
    state: String(i.state ?? 'ENABLED').toUpperCase() === 'PAUSED' ? 'PAUSED' : 'ENABLED',
    // Without targets of its own a MANUAL campaign has nothing to serve against.
    targetingType: i.hasTargets ? 'MANUAL' : 'AUTO_RELEVANT_TO_MY_BUSINESS',
    costType: 'CPM',
    budgetSettings: {
      budget: {
        budgetValue: { amount: i.budget, ...(ST_CURRENCIES.has(currency) ? { budgetCurrencyCode: currency } : {}) },
        recurrenceType: 'DAILY',
      },
    },
    // date-time in the spec. An end date needs a start date; a start date alone is optional
    // (Amazon uses today), so today is never sent, which avoids a time-zone "past date".
    ...(end && start ? { startDate: `${start}T00:00:00Z`, endDate: `${end}T23:59:59Z` } : {}),
    ...(!end && start && start > today() ? { startDate: `${start}T00:00:00Z` } : {}),
  };
}

export function toStAdGroup(i: { campaignId: string; name: string; state?: unknown; defaultBid?: number }): Record<string, unknown> {
  return {
    campaignId: String(i.campaignId),
    name: i.name,
    state: String(i.state ?? 'ENABLED').toUpperCase() === 'PAUSED' ? 'PAUSED' : 'ENABLED',
    ...(i.defaultBid && i.defaultBid > 0 ? { defaultBid: { bid: i.defaultBid } } : {}),
  };
}

/**
 * ST targets: content genres (CONTENT_CATEGORY_SIMILAR_TO, e.g. "amzn1.iab-content.483").
 * The spec also lists ASIN_CATEGORY_SIMILAR_TO, but Amazon answers "The input expression type
 * ASIN_CATEGORY_SIMILAR_TO is not currently supported" (probed live, Oct 2026), and ST has no
 * product targeting, so anything else is left out rather than sent to fail.
 */
export function toStTargets(adGroupId: string, picked: Array<{ expression_type?: unknown; expression_value?: unknown }>): Array<Record<string, unknown>> {
  return picked
    .map((t) => ({ type: String(t.expression_type ?? '').toUpperCase(), value: String(t.expression_value ?? '').trim() }))
    .filter((t) => t.value && (t.type === 'CONTENT_CATEGORY_SIMILAR_TO' || t.value.startsWith('amzn1.iab-content.')))
    .map((t) => ({ adGroupId: String(adGroupId), state: 'ENABLED', expression: [{ type: 'CONTENT_CATEGORY_SIMILAR_TO', value: t.value }] }));
}

// ── Updates ──────────────────────────────────────────────────────────────────

interface CampaignUpdateIn {
  campaignId: string; name?: string; state?: string; budget?: { budgetType: string; budget: number };
  endDate?: string; portfolioId?: string | null;
}

/** An app-side campaign update in the SD shape (PUT /sd/campaigns). ARCHIVED stays possible. */
export function toSdCampaignUpdate(p: CampaignUpdateIn): Record<string, unknown> {
  const end = toCompactDate(p.endDate);
  return {
    campaignId: Number(p.campaignId),
    ...(p.name ? { name: p.name } : {}),
    ...(p.state ? { state: String(p.state).toLowerCase() } : {}),
    ...(p.budget ? { budget: Number(p.budget.budget) } : {}),
    ...(end ? { endDate: end } : {}),
    ...(p.portfolioId && Number(p.portfolioId) ? { portfolioId: Number(p.portfolioId) } : {}),
    // null takes the campaign out of its portfolio (the SD field is nullable).
    ...(p.portfolioId === null ? { portfolioId: null } : {}),
  };
}

/** An app-side campaign update in the ST shape (PUT /st/campaigns). ST has no ARCHIVED state. */
export function toStCampaignUpdate(p: CampaignUpdateIn, liveStartDate?: string): Record<string, unknown> {
  const state = String(p.state ?? '').toUpperCase();
  const end = toDashedDate(p.endDate);
  return {
    campaignId: String(p.campaignId),
    ...(p.name ? { name: p.name } : {}),
    ...(state === 'ENABLED' || state === 'PAUSED' ? { state } : {}),
    ...(p.budget ? { budgetSettings: { budget: { budgetValue: { amount: Number(p.budget.budget) }, recurrenceType: 'DAILY' } } } : {}),
    ...(end && liveStartDate ? { startDate: liveStartDate, endDate: `${end}T23:59:59Z` } : {}),
  };
}

/** The wizard's auto targeting group names, as Amazon's expression types (SP v3 spec). */
export const SP_AUTO_GROUP_EXPRESSION: Record<string, string> = {
  CLOSE_MATCH: 'QUERY_HIGH_REL_MATCHES',
  LOOSE_MATCH: 'QUERY_BROAD_REL_MATCHES',
  SUBSTITUTES: 'ASIN_SUBSTITUTE_RELATED',
  COMPLEMENTS: 'ASIN_ACCESSORY_RELATED',
};

export interface AutoGroupChoice { group: string; bid: number | null; state: 'ENABLED' | 'PAUSED' }

/** The wizard's "set bids by targeting group" rows, cleaned. Pure, for the tests. */
export function autoGroupChoices(productTargeting: unknown): AutoGroupChoice[] {
  const rows = Array.isArray(productTargeting) ? productTargeting as Array<Record<string, unknown>> : [];
  return rows
    .map((r) => {
      const group = String(r['match_type'] ?? r['targeting_expression_type'] ?? '').toUpperCase().replace(/\s+/g, '_');
      const bid = Number(r['bid']);
      return {
        group,
        bid: Number.isFinite(bid) && bid > 0 ? bid : null,
        state: String(r['state'] ?? 'ENABLED').toUpperCase() === 'PAUSED' ? 'PAUSED' as const : 'ENABLED' as const,
      };
    })
    .filter((g) => SP_AUTO_GROUP_EXPRESSION[g.group]);
}

/**
 * An auto ad group's default bid. The wizard sent 0 when bids were set per group, which the
 * create turned into 0.02: every group Amazon had not been told about bid 2p. With group bids,
 * the default is the highest switched-on group bid. Pure, for the tests.
 */
export function autoDefaultBid(defaultBid: unknown, groups: AutoGroupChoice[], fallback = 0.02): number {
  const own = Number(defaultBid);
  if (Number.isFinite(own) && own > 0) return own;
  const bids = groups.filter((g) => g.state === 'ENABLED' && g.bid).map((g) => g.bid as number);
  return bids.length ? Math.max(...bids) : fallback;
}

/** The bid and on/off updates that apply the wizard's choices to Amazon's auto clauses. */
export function autoGroupUpdates(
  groups: AutoGroupChoice[],
  listed: Array<{ targetId: string; type: string; bid: number | null; state: string }>,
): { bids: Array<{ targetId: string; bid: number }>; states: Array<{ targetId: string; state: string }>; missing: string[] } {
  const bids: Array<{ targetId: string; bid: number }> = [];
  const states: Array<{ targetId: string; state: string }> = [];
  const missing: string[] = [];
  for (const g of groups) {
    const clause = listed.find((t) => t.type === SP_AUTO_GROUP_EXPRESSION[g.group]);
    if (!clause) { missing.push(g.group); continue; }
    if (g.bid != null && g.bid !== clause.bid) bids.push({ targetId: clause.targetId, bid: g.bid });
    if (g.state !== clause.state) states.push({ targetId: clause.targetId, state: g.state });
  }
  return { bids, states, missing };
}

/**
 * ASINs from a typed or pasted list: split on commas, spaces and new lines, upper-cased, de-duplicated.
 * An ASIN is 10 letters and digits. Pure, for the tests.
 */
export function parseAsinList(input: unknown): { valid: string[]; invalid: string[] } {
  const parts = (Array.isArray(input) ? input : [input])
    .flatMap((v) => String(v ?? '').split(/[\s,;]+/))
    .map((v) => v.trim().toUpperCase())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const p of [...new Set(parts)]) (/^[A-Z0-9]{10}$/.test(p) ? valid : invalid).push(p);
  return { valid, invalid };
}

/**
 * Amazon's keyword recommendations (SP v3: a list, or `{ keywordTargetList }` in later
 * versions) as one row per keyword, with each match type's suggested bid under
 * `bid_info.BROAD | PHRASE | EXACT`, ranked as Amazon ranked them. Pure, for the tests.
 */
export function groupKeywordRecommendations(raw: unknown, fallbackBid: number | null, minorPerMajor = 1): Array<Record<string, unknown>> {
  // v4 states bids in MINOR units (94 = 0.94 in a currency with cents); minorPerMajor = 10^decimals.
  const major = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round((n / minorPerMajor) * 100) / 100 : null;
  };
  const r = raw as Record<string, unknown> | unknown[] | null;
  const list = (Array.isArray(r) ? r : (r?.['keywordTargetList'] ?? r?.['recommendations'] ?? [])) as Array<Record<string, unknown>>;
  const rows = new Map<string, { keyword: string; rank: number; bid_info: Record<string, Record<string, number | null>> }>();
  for (const k of Array.isArray(list) ? list : []) {
    const keyword = String(k['keyword'] ?? '').trim();
    if (!keyword) continue;
    const key = keyword.toLowerCase();
    const row = rows.get(key) ?? { keyword, rank: Number(k['rank'] ?? Number.MAX_SAFE_INTEGER), bid_info: {} };
    const bidInfos = Array.isArray(k['bidInfo']) ? k['bidInfo'] as Array<Record<string, unknown>> : [k];
    for (const b of bidInfos) {
      const match = String(b['matchType'] ?? k['matchType'] ?? 'BROAD').toUpperCase();
      const sb = (b['suggestedBid'] ?? {}) as Record<string, unknown>;
      row.bid_info[match] = {
        suggested_bid: major(sb['suggested'] ?? sb['rangeMedian'] ?? b['bid']) ?? fallbackBid,
        range_start: major(sb['rangeStart']),
        range_end: major(sb['rangeEnd']),
      };
    }
    row.rank = Math.min(row.rank, Number(k['rank'] ?? row.rank));
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.rank - b.rank).map(({ rank: _rank, ...rest }) => rest);
}


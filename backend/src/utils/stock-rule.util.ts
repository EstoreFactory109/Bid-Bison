/**
 * Stock rules (master rule_type 'inventory', one 'products' sub-rule), read the way the
 * inventory guard reads them, for the Stock Rules list and the duplicate check.
 *
 * "The way the guard reads them" is the point: the list used to fetch each rule's detail
 * separately and, when it could not read a level, show "-" while the edit form quietly
 * prefilled its default of 14. A seller then saw 14 days for a rule the engine could not
 * act on. These helpers parse exactly as rule-evaluation does (criteria JSON parsed once,
 * `attribute === 'days_of_stock'`, value as a number), so null here means "the guard has
 * no level for this rule".
 */

type Row = Record<string, unknown>;

function parseOnce<T>(raw: unknown, fallback: T): T {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw as T;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

/** The days_of_stock level in a criteria column, or null when the guard cannot read one. */
export function stockDaysLevel(raw: unknown): number | null {
  const list = parseOnce<unknown>(raw, []);
  if (!Array.isArray(list)) return null;
  const hit = list.find((c) => (c as Row)?.['attribute'] === 'days_of_stock') as Row | undefined;
  if (!hit || hit['value'] === '' || hit['value'] == null) return null;
  const n = Number(hit['value']);
  return Number.isFinite(n) ? n : null;
}

/**
 * Which products a stock rule watches, as a comparable key. Empty campaigns and ASINs is the
 * whole marketplace ("all"). Campaigns may be stored as a {id: name} map or, from the Rule
 * Book form, inside filtered_by.campaign_list.
 */
export function stockScopeKey(sub: Row): string {
  const asins = parseOnce<unknown[]>(sub['asin_included'], []);
  const asinList = Array.isArray(asins) ? asins.map((a) => String(a).trim().toUpperCase()).filter(Boolean) : [];
  let campaigns: string[] = [];
  const cl = parseOnce<unknown>(sub['campaign_list'], {});
  if (cl && typeof cl === 'object' && !Array.isArray(cl)) campaigns = Object.keys(cl as Row);
  const fb = parseOnce<unknown>(sub['filtered_by'], null);
  if (!campaigns.length && fb && typeof fb === 'object' && !Array.isArray(fb)) {
    const list = (fb as Row)['campaign_list'];
    if (Array.isArray(list)) campaigns = list.map((c) => String((c as Row)?.['campaign_id'] ?? '')).filter(Boolean);
  }
  if (!asinList.length && !campaigns.length) return 'all';
  return `c:${[...new Set(campaigns)].sort().join(',')}|a:${[...new Set(asinList)].sort().join(',')}`;
}

export interface StockRuleSummary {
  pause_below_days: number | null;
  resume_at_days: number | null;
  scope: string;
}

/** A rule's summary from its sub-rules: the 'products' one, as the guard picks it. */
export function summarizeStockRule(subs: Row[]): StockRuleSummary {
  const sub = subs.find((s) => String(s['rule_type'] ?? '') === 'products') ?? subs[0];
  if (!sub) return { pause_below_days: null, resume_at_days: null, scope: 'all' };
  return {
    pause_below_days: stockDaysLevel(sub['criteria']),
    resume_at_days: stockDaysLevel(sub['negative_criteria']),
    scope: stockScopeKey(sub),
  };
}

/** For each rule id, the other rules watching exactly the same products. */
export function sameScopeRules<T extends { id: number; scope: string }>(rules: T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of rules) out.set(r.id, rules.filter((o) => o.id !== r.id && o.scope === r.scope));
  return out;
}

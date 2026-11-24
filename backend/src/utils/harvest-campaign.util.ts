/**
 * harvest-campaign.util.ts — Autopilot's dedicated exact-match HARVEST campaign per parent ASIN
 * (ad expert, Nov 2026).
 *
 * A search term that sold in an AUTOMATIC campaign cannot become a keyword there (Amazon takes
 * no keyword or manual product target in an auto ad group). Autopilot's harvest rule adds it to
 * one Bid Bison campaign per PARENT product, "BB Harvest | <parent ASIN> | Exact", that
 * advertises the child ASINs which actually sold:
 *   - keywords go in its "Exact keywords" ad group, as EXACT;
 *   - ASIN terms go in its "Product targets" ad group (Amazon refuses keywords and product
 *     targets in one SP ad group).
 * The campaign is found again through the tenant table `autopilot_harvest_campaigns`
 * (parent ASIN -> campaign and ad group ids), and by its name when that row was never written.
 *
 * Creating one spends real money, so it happens only with AUTOPILOT_HARVEST_CAMPAIGNS=true and
 * Autopilot on "Do it for me". On "Ask me first" the campaign is suggested in the diary and the
 * winner goes where it went before (an enabled manual campaign of the product, else nowhere).
 *
 * Pure, for the tests. Data: autopilotRepository (loadHarvestCampaigns, loadParentAsins,
 * soldAsinsByAdGroup); the run: workers/keyword-harvesting.worker.ts.
 */

/** Every Bid Bison harvest campaign's name starts with this. */
export const HARVEST_CAMPAIGN_PREFIX = 'BB Harvest';
export const HARVEST_KEYWORD_AD_GROUP = 'Exact keywords';
export const HARVEST_TARGET_AD_GROUP = 'Product targets';

/** Daily budget = the harvested terms' last 30 days of spend / 30 x this. */
export const HARVEST_BUDGET_MULTIPLIER = 1.5;
/** A new harvest campaign never starts under this daily budget (marketplace currency). */
export const HARVEST_MIN_DAILY_BUDGET = 10;

/** Autopilot diary kinds (autopilot_events.kind is 32 characters at most). */
export const HARVEST_CAMPAIGN_CREATED_KIND = 'harvest_campaign_created';
export const HARVEST_CAMPAIGN_SUGGESTED_KIND = 'harvest_campaign_suggested';

/** The env switch. Unset or anything but "true" = off: today's behaviour, nothing created. */
export function harvestCampaignsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env['AUTOPILOT_HARVEST_CAMPAIGNS'] ?? '').trim().toLowerCase() === 'true';
}

/**
 * What this run may do about harvest campaigns:
 *   - `off`: the switch is off, or not Autopilot's rule: exactly today's behaviour;
 *   - `create`: "Do it for me" and a live run: create a missing campaign without asking;
 *   - `suggest`: "Ask me first" (or a dry run): use an existing one, suggest a missing one.
 */
export type HarvestCampaignMode = 'off' | 'create' | 'suggest';

export function harvestCampaignMode(i: {
  enabled: boolean; autopilotRule: boolean; autopilotMode: string | null | undefined; live: boolean;
}): HarvestCampaignMode {
  if (!i.enabled || !i.autopilotRule) return 'off';
  return i.autopilotMode === 'auto' && i.live ? 'create' : 'suggest';
}

export function harvestCampaignName(parentAsin: string): string {
  return `${HARVEST_CAMPAIGN_PREFIX} | ${parentAsin.toUpperCase()} | Exact`;
}

/**
 * A new harvest campaign's daily budget: the harvested terms' last 30 days of spend / 30 x 1.5,
 * at least HARVEST_MIN_DAILY_BUDGET, then held at the account's max daily budget (SP) when one
 * is set (the seller's limit wins over the minimum). Rounded to the currency's decimals.
 */
export function harvestCampaignBudget(spend30: number, opts: { maxDailyBudget?: number | null; decimals?: number } = {}): number {
  const f = 10 ** (opts.decimals ?? 2);
  const raw = Math.max((Number(spend30) > 0 ? Number(spend30) : 0) / 30 * HARVEST_BUDGET_MULTIPLIER, HARVEST_MIN_DAILY_BUDGET);
  const held = opts.maxDailyBudget != null && opts.maxDailyBudget > 0 ? Math.min(raw, opts.maxDailyBudget) : raw;
  return Math.round(held * f) / f;
}

/** A child ASIN's parent, or the child itself when no parent is known. */
export function parentOf(asin: string, parents: Map<string, string>): string {
  const a = asin.toUpperCase();
  const p = parents.get(a);
  return p && p.trim() ? p.trim().toUpperCase() : a;
}

/**
 * The parent product a winning term belongs to, and the child ASINs of that parent that sold.
 * `sold` = the source ad group's ASINs with their 30-day ad sales (from the advertised-product
 * report; the search-term report does not say which product sold); when none sold, every
 * advertised ASIN of the ad group with 0. The parent with the most sales wins (ties: the
 * lowest parent ASIN), so a mixed ad group still gives one answer. Null when nothing is known.
 */
export function parentForWinner(
  sold: Array<{ asin: string; sales: number }>,
  parents: Map<string, string>,
): { parent: string; children: string[] } | null {
  const byParent = new Map<string, { sales: number; children: Map<string, number> }>();
  for (const s of sold) {
    const child = String(s.asin ?? '').trim().toUpperCase();
    if (!child) continue;
    const p = parentOf(child, parents);
    const g = byParent.get(p) ?? { sales: 0, children: new Map<string, number>() };
    const sales = Number(s.sales) > 0 ? Number(s.sales) : 0;
    g.sales += sales;
    g.children.set(child, (g.children.get(child) ?? 0) + sales);
    byParent.set(p, g);
  }
  if (!byParent.size) return null;
  const [parent, g] = [...byParent.entries()].sort(([pa, a], [pb, b]) => b.sales - a.sales || pa.localeCompare(pb))[0]!;
  // Only the children that sold, when any did.
  const all = [...g.children.entries()];
  const sellers = all.filter(([, v]) => v > 0);
  const children = (sellers.length ? sellers : all)
    .sort(([ca, a], [cb, b]) => b - a || ca.localeCompare(cb))
    .map(([c]) => c);
  return { parent, children };
}

/** A saved harvest campaign, as the run sees it. */
export interface HarvestCampaignRef {
  parentAsin: string;
  campaignId: string;
  campaignName: string;
  keywordAdGroupId: string | null;
  targetAdGroupId: string | null;
  /** Child ASINs it already advertises (upper case). */
  asins: string[];
  /** all_campaign_list state (upper case), null when the sync has not seen it yet. */
  state: string | null;
}

/** Where one winner goes. */
export type AutoWinnerRoute =
  | { to: 'harvest'; adGroupId: string }
  | { to: 'create' }
  | { to: 'fallback'; suggest: boolean };

/**
 * The destination choice for one winner from an automatic campaign.
 *   - A usable harvest campaign for its parent (not archived or paused, with an ad group of the
 *     right kind) always wins: winners go there in every mode but `off`.
 *   - A paused harvest campaign is the seller's decision: nothing is added and nothing is
 *     recreated; the winner falls back (no suggestion).
 *   - None (or an archived one): `create` creates it; `suggest` falls back and suggests it.
 *   - `off`: today's behaviour (fallback = an enabled manual campaign of the product, else none).
 */
export function routeAutoWinner(
  mode: HarvestCampaignMode,
  campaign: HarvestCampaignRef | null | undefined,
  kind: 'keyword' | 'asin',
): AutoWinnerRoute {
  if (mode === 'off') return { to: 'fallback', suggest: false };
  const state = campaign?.state ?? null;
  const usable = campaign && state !== 'ARCHIVED';
  if (usable) {
    if (state === 'PAUSED') return { to: 'fallback', suggest: false };
    const adGroupId = kind === 'keyword' ? campaign.keywordAdGroupId : campaign.targetAdGroupId;
    return adGroupId ? { to: 'harvest', adGroupId } : { to: 'fallback', suggest: false };
  }
  return mode === 'create' ? { to: 'create' } : { to: 'fallback', suggest: true };
}

/** Diary line for a created campaign. No em dash: the seller reads it. */
export function harvestCampaignCreatedMessage(i: {
  campaignName: string; parentAsin: string; keywords: number; budget: number; currency: string;
}): string {
  return `Created harvest campaign "${i.campaignName}" for parent ASIN ${i.parentAsin} with ` +
    `${i.keywords} keyword${i.keywords === 1 ? '' : 's'}, budget ${i.currency}${i.budget}/day.`;
}

/** Diary line for "Ask me first": what Autopilot would create. No em dash. */
export function harvestCampaignSuggestedMessage(i: { parents: string[]; terms: number }): string {
  const n = i.parents.length;
  const names = i.parents.slice(0, 3).join(', ') + (n > 3 ? ` and ${n - 3} more` : '');
  return `${i.terms} search term${i.terms === 1 ? '' : 's'} sold well in automatic campaigns. ` +
    `Autopilot suggests a harvest campaign (exact match) for ${n === 1 ? 'parent ASIN' : 'parent ASINs'} ${names}. ` +
    'Switch Autopilot to "Do it for me" to let it create them.';
}

/**
 * Autopilot's own rule: a wasteful search term (0 orders) is blocked after
 * max(base, ceil(2 / account conversion rate)) clicks (ad expert, Nov 2026), so an account
 * that converts 1 click in 20 waits for 40 clicks, not 15. `base` is the current minimum;
 * an unknown or zero conversion rate keeps it.
 */
export function wasteNegativeMinClicks(base: number, cvr: number | null | undefined): number {
  const b = Math.max(1, Math.round(Number(base) || 0));
  if (cvr == null || !(cvr > 0) || cvr > 1) return b;
  return Math.max(b, Math.ceil(2 / cvr));
}

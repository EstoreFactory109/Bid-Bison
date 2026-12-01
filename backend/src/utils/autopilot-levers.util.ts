/**
 * Prompt v2 Phase 2: checks on the planner's budget moves, placement changes and new
 * campaigns before anything is applied (the v2 spec, section 6). The model can be wrong; this
 * is what it cannot get past. Pure, for the tests.
 *
 *   - nothing on a locked row, nothing on a lever the seller has not switched on
 *   - one change per campaign: a strategy change, else a budget change, else one placement
 *   - no single budget step above maxBudgetStepPct, no placement step above maxPlacementStepPct
 *   - no budget raise or new campaign in PROTECT mode, no raise while the safety check stops raises
 *   - HOLD may move budget between campaigns but not raise the total; GROW may raise it by at
 *     most growthStepPct of the month's spend; never past the monthly budget
 *   - a new campaign only for a product with stock (30+ days for AUTO, 14+ otherwise), never for
 *     one the seller does not want advertised, seeds only from the winners code found
 */
import type {
  AccountMode, PlacementName, PlanBudgetChange, PlanNewCampaign, PlanPlacementChange, Rejection,
} from '../types/autopilot.types.js';

/** A placement needs this many clicks in 30 days before its modifier is changed. */
export const PLACEMENT_MIN_CLICKS = 20;
/** Amazon's highest placement modifier, %. */
export const PLACEMENT_MAX_PCT = 900;
/** New campaigns per plan at most. */
export const MAX_NEW_CAMPAIGNS = 10;
/** Stock days a product needs before a campaign is proposed for it. */
export const NEW_CAMPAIGN_MIN_STOCK_DAYS = 14;
export const NEW_AUTO_CAMPAIGN_MIN_STOCK_DAYS = 30;
/** Winners a product needs before an EXACT / PRODUCT_TARGET campaign is proposed. */
export const MIN_WINNERS_FOR_CAMPAIGN = 2;
const MAX_SEEDS = 50;

export interface LeverRow {
  campaignId: string;
  adType: string;
  state: string;
  dailyBudget: number;
  locked: string | null;
  /** The plan assigns this campaign a strategy different from the one it runs. */
  strategyChanged: boolean;
  placements: Partial<Record<PlacementName, { clicks: number; modifier: number | null }>>;
}

export interface LeverContext {
  mode: AccountMode;
  allowBudget: boolean;
  allowPlacement: boolean;
  allowNew: boolean;
  maxBudgetStepPct: number;
  maxPlacementStepPct: number;
  growthStepPct: number;
  monthlyBudget: number | null;
  projectedMonthSpend: number | null;
  daysLeft: number;
  /** Ad spend of the last 30 days: the base of the growth step. */
  spend30: number;
  /** The safety check (or 90% of the monthly cap) stopped AI raises. */
  raisesStopped: boolean;
  /** Amazon's smallest daily budget in this marketplace. */
  minDailyBudget: number;
  newCampaignDailyBudget: number;
  doNotAdvertise: Set<string>;
  stockDays: Map<string, number | null>;
  /** ASINs in stock with no campaign at all. */
  uncovered: Set<string>;
  /** Per product: the winning search terms and ASINs found in automatic campaigns. */
  orphans: Map<string, { terms: Set<string>; asins: Set<string> }>;
}

export interface LeverResult {
  budget_changes: PlanBudgetChange[];
  placement_changes: PlanPlacementChange[];
  new_campaigns: PlanNewCampaign[];
  rejections: Rejection[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const isAsin = (s: string) => /^[A-Z0-9]{10}$/.test(s);

export function validateLevers(
  input: { budget_changes?: PlanBudgetChange[]; placement_changes?: PlanPlacementChange[]; new_campaigns?: PlanNewCampaign[] },
  rows: Map<string, LeverRow>,
  ctx: LeverContext,
): LeverResult {
  const rejections: Rejection[] = [];
  const reject = (code: Rejection['code'], detail: string, campaignId?: string) => rejections.push({ code, detail, ...(campaignId ? { campaignId } : {}) });
  const changed = new Set<string>();
  for (const r of rows.values()) if (r.strategyChanged) changed.add(r.campaignId);

  /** A row the levers may act on, or why not. */
  const usable = (id: string): LeverRow | string => {
    const r = rows.get(id);
    if (!r) return 'not a campaign in this plan';
    if (r.state !== 'ENABLED') return 'not enabled';
    if (r.locked) return `locked (${r.locked})`;
    if (changed.has(id)) return 'already gets a new strategy in this plan (one change per campaign)';
    return r;
  };

  // ── budgets ──
  const budgets: PlanBudgetChange[] = [];
  const budgetIn = input.budget_changes ?? [];
  if (budgetIn.length && !ctx.allowBudget) reject('LEVER_OFF', `${budgetIn.length} budget change(s) dropped: budget changes are not switched on.`);
  else {
    for (const b of budgetIn) {
      const r = usable(b.campaignId);
      if (typeof r === 'string') { reject('LEVER_INVALID', `Budget change dropped: ${r}.`, b.campaignId); continue; }
      const next = r2(Number(b.newDailyBudget));
      if (!Number.isFinite(next) || next < ctx.minDailyBudget) { reject('LEVER_INVALID', `Budget ${b.newDailyBudget} is below the smallest daily budget (${ctx.minDailyBudget}).`, b.campaignId); continue; }
      if (!(r.dailyBudget > 0)) { reject('LEVER_INVALID', 'The current budget is not known.', b.campaignId); continue; }
      if (next === r2(r.dailyBudget)) continue;
      const step = (Math.abs(next - r.dailyBudget) / r.dailyBudget) * 100;
      if (step > ctx.maxBudgetStepPct + 1e-9) { reject('LEVER_LIMIT', `A ${Math.round(step)}% budget step is above the ${ctx.maxBudgetStepPct}% limit.`, b.campaignId); continue; }
      const raise = next > r.dailyBudget;
      if (raise && ctx.mode === 'PROTECT') { reject('LEVER_LIMIT', 'No budget raises in PROTECT mode.', b.campaignId); continue; }
      if (raise && ctx.raisesStopped) { reject('LEVER_LIMIT', 'Raises are stopped by the safety check.', b.campaignId); continue; }
      if (budgets.some((x) => x.campaignId === b.campaignId)) continue;
      budgets.push({ campaignId: b.campaignId, newDailyBudget: next, reason: String(b.reason ?? '').slice(0, 300) });
    }
    // The total: HOLD may only move money, GROW may add at most the growth step, never past the cap.
    const delta = (x: PlanBudgetChange) => x.newDailyBudget - rows.get(x.campaignId)!.dailyBudget;
    const total = () => budgets.reduce((t, x) => t + delta(x), 0);
    const growthRoom = ctx.mode === 'GROW' ? (ctx.spend30 * ctx.growthStepPct) / 100 / 30 : 0;
    const capRoom = ctx.monthlyBudget != null && ctx.projectedMonthSpend != null && ctx.daysLeft > 0
      ? (ctx.monthlyBudget - ctx.projectedMonthSpend) / ctx.daysLeft : Infinity;
    const room = Math.min(growthRoom, capRoom);
    // Drop raises, the last proposed first, until the total fits.
    while (total() > room + 1e-9) {
      const i = budgets.map(delta).map((d, k) => (d > 0 ? k : -1)).filter((k) => k >= 0).pop();
      if (i == null) break;
      const [dropped] = budgets.splice(i, 1);
      reject('LEVER_LIMIT', `Budget raise dropped: the plan would add ${r2(total() + delta(dropped!))} a day, more than the ${ctx.mode === 'GROW' ? `${ctx.growthStepPct}% growth step` : 'nothing HOLD allows'}${capRoom < growthRoom ? ' and the monthly budget' : ''}.`, dropped!.campaignId);
    }
  }
  const budgetIds = new Set(budgets.map((b) => b.campaignId));

  // ── placements ──
  const placements: PlanPlacementChange[] = [];
  const placementIn = input.placement_changes ?? [];
  if (placementIn.length && !ctx.allowPlacement) reject('LEVER_OFF', `${placementIn.length} placement change(s) dropped: placement changes are not switched on.`);
  else {
    for (const p of placementIn) {
      const r = usable(p.campaignId);
      if (typeof r === 'string') { reject('LEVER_INVALID', `Placement change dropped: ${r}.`, p.campaignId); continue; }
      if (r.adType !== 'SPONSORED_PRODUCTS') { reject('LEVER_INVALID', 'Placement modifiers are Sponsored Products only.', p.campaignId); continue; }
      if (budgetIds.has(p.campaignId) || placements.some((x) => x.campaignId === p.campaignId)) { reject('LEVER_INVALID', 'Already changed in this plan (one change per campaign).', p.campaignId); continue; }
      const cur = r.placements[p.placement];
      if (!cur || cur.modifier == null) { reject('LEVER_INVALID', `The ${p.placement} modifier has not been read yet.`, p.campaignId); continue; }
      if (cur.clicks < PLACEMENT_MIN_CLICKS) { reject('LEVER_INVALID', `${p.placement} has ${cur.clicks} clicks, under ${PLACEMENT_MIN_CLICKS}.`, p.campaignId); continue; }
      const next = Math.round(Math.min(PLACEMENT_MAX_PCT, Math.max(0, Number(p.newModifier))));
      if (!Number.isFinite(next) || next === cur.modifier) continue;
      if (Math.abs(next - cur.modifier) > ctx.maxPlacementStepPct) { reject('LEVER_LIMIT', `A ${Math.abs(next - cur.modifier)}-point step is above the ${ctx.maxPlacementStepPct}-point limit.`, p.campaignId); continue; }
      if (next > cur.modifier && (ctx.mode === 'PROTECT' || ctx.raisesStopped)) { reject('LEVER_LIMIT', 'No placement raises now (PROTECT mode or the safety check).', p.campaignId); continue; }
      placements.push({ campaignId: p.campaignId, placement: p.placement, newModifier: next, reason: String(p.reason ?? '').slice(0, 300) });
    }
  }

  // ── new campaigns ──
  const created: PlanNewCampaign[] = [];
  const newIn = input.new_campaigns ?? [];
  if (newIn.length && !ctx.allowNew) reject('LEVER_OFF', `${newIn.length} new campaign(s) dropped: new campaigns are not switched on.`);
  else if (newIn.length && ctx.mode === 'PROTECT') reject('LEVER_LIMIT', `${newIn.length} new campaign(s) dropped: no new campaigns in PROTECT mode.`);
  else {
    for (const n of newIn) {
      const asin = String(n.asin ?? '').trim().toUpperCase();
      if (created.length >= MAX_NEW_CAMPAIGNS) { reject('LEVER_LIMIT', `At most ${MAX_NEW_CAMPAIGNS} new campaigns a plan.`); break; }
      if (!isAsin(asin)) { reject('LEVER_INVALID', `"${n.asin}" is not an ASIN.`); continue; }
      if (ctx.doNotAdvertise.has(asin)) { reject('LEVER_INVALID', `${asin} is on the do-not-advertise list.`); continue; }
      const stock = ctx.stockDays.get(asin);
      const need = n.type === 'AUTO' ? NEW_AUTO_CAMPAIGN_MIN_STOCK_DAYS : NEW_CAMPAIGN_MIN_STOCK_DAYS;
      if (stock == null || stock < need) { reject('LEVER_INVALID', `${asin} has ${stock == null ? 'unknown' : stock} days of stock, under ${need}.`); continue; }
      if (created.some((x) => x.asin === asin && x.type === n.type)) continue;
      let seeds: string[] = [];
      if (n.type === 'AUTO') {
        if (!ctx.uncovered.has(asin)) { reject('LEVER_INVALID', `${asin} is not an in-stock product without a campaign.`); continue; }
      } else if (n.type === 'EXACT' || n.type === 'PRODUCT_TARGET') {
        const o = ctx.orphans.get(asin);
        const pool = n.type === 'EXACT' ? o?.terms : o?.asins;
        if (!o || o.terms.size + o.asins.size < MIN_WINNERS_FOR_CAMPAIGN) { reject('LEVER_INVALID', `${asin} has fewer than ${MIN_WINNERS_FOR_CAMPAIGN} winners in automatic campaigns.`); continue; }
        seeds = [...new Set((n.seeds ?? []).map((x) => (n.type === 'EXACT' ? String(x).trim().toLowerCase() : String(x).trim().toUpperCase())))]
          .filter((x) => pool?.has(x)).slice(0, MAX_SEEDS);
        if (!seeds.length) { reject('LEVER_INVALID', `None of the ${n.type === 'EXACT' ? 'search terms' : 'ASINs'} given for ${asin} are winners code found.`); continue; }
      } else { reject('LEVER_INVALID', `Unknown campaign type "${n.type}".`); continue; }
      const budget = r2(Math.min(ctx.newCampaignDailyBudget, Math.max(ctx.minDailyBudget, Number(n.dailyBudget) || ctx.newCampaignDailyBudget)));
      created.push({ asin, type: n.type, seeds, dailyBudget: budget, reason: String(n.reason ?? '').slice(0, 300) });
    }
  }

  return { budget_changes: budgets, placement_changes: placements, new_campaigns: created, rejections };
}

/**
 * Prompt v2 (1 Dec 2026): everything code knows about the account and each campaign beyond
 * the 30-day numbers, for the Autopilot planner. The goal block (effective target, goal and
 * budget status, mode), and per campaign its own target and bid cap from the seller's product
 * rules, the products it advertises with their stock days / price / TACoS, conversion and
 * click cost, days it ran out of budget, placements, the result of the AI's last bid changes,
 * and why it is locked.
 *
 * Every read is on its own and best-effort: a part that cannot be read is left empty (null),
 * and a note says so; it never stops a plan. The rules live in utils/autopilot-goal.util.ts.
 */
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { placementRepository } from '../repositories/placement.repository.js';
import {
  loadAveragePriceByAsin, loadDailyUnitsByAsin, loadOutOfStockDates, loadStockByAsin,
} from '../repositories/inventory.repository.js';
import { computeDaysOfStock } from '../utils/inventory-guard.util.js';
import { budgetLimitedDays } from '../utils/low-impression.util.js';
import {
  budgetStatusOf, campaignTargets, changeResultOf, effectiveTargetAcos, goalActual, goalInputsOf, goalStatusOf,
  lockReasonOf, modeOf, DEFAULT_GROWTH_STEP_PCT, DEFAULT_LOCK_DAYS,
} from '../utils/autopilot-goal.util.js';
import { addDays, ymd } from '../utils/time.util.js';
import { round2 } from '../utils/number.util.js';
import { logger } from '../utils/logger.js';
import type {
  AutopilotCampaignSnapshot, AutopilotSettings, CampaignV2, PlanGoalBlock, ProductOverride,
} from '../types/autopilot.types.js';
import type { KpiSnapshot } from '../types/advertising.types.js';

/** A campaign whose Autopilot strategy was set this recently is still being measured. */
export const MEASURING_LOCK_DAYS = 6;
/**
 * Products listed per campaign, the ones with the most Sponsored Products spend first. A
 * catch-all campaign can advertise hundreds; the long tail (no spend, often out of stock)
 * says nothing about the campaign and would read as a stock problem.
 */
export const MAX_ASINS_PER_CAMPAIGN = 10;
/** How far back the AI's last bid changes and their verdicts are read. */
const LAST_CHANGE_LOOKBACK_DAYS = 28;
const DAY = 86_400;

/** Runs one read; a failure is logged, noted and answered with `fallback`. */
async function part<T>(name: string, notes: string[], fallback: T, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    logger.warn(`autopilot-context: ${name} not read: ${(err as Error).message}`);
    notes.push(`${name} could not be read`);
    return fallback;
  }
}

const sumSales = (rows: unknown): number | null =>
  Array.isArray(rows) ? round2((rows as Array<Record<string, unknown>>).reduce((t, r) => t + Number(r['sales'] ?? 0), 0)) : null;
const pct = (n: number, d: number | null): number | null => (d != null && d > 0 ? round2((n / d) * 100) : null);

export interface V2ContextInput {
  campaigns: AutopilotCampaignSnapshot[];
  /** Last 7 days per campaign. */
  recent: Map<string, KpiSnapshot>;
  account30: KpiSnapshot;
  account7: KpiSnapshot;
  /** Ad spend of every campaign, 1st of the month through `end`. */
  spendMtd: number;
  /** all_campaign_list.targeting_settings per campaign (AUTO / MANUAL). */
  targeting: Map<string, string>;
  /** Last day of the 30-day window (YYYY-MM-DD). */
  end: string;
  now: number;
}

export async function buildV2Context(
  dbName: string, marketplaceId: string, settings: AutopilotSettings, input: V2ContextInput,
): Promise<{ goal: PlanGoalBlock; perCampaign: Map<string, CampaignV2>; notes: string[] }> {
  const notes: string[] = [];
  const { end, now } = input;
  const start30 = addDays(end, -29);
  const ids = input.campaigns.map((c) => c.campaignId);
  const lockDays = settings.lock_days ?? DEFAULT_LOCK_DAYS;

  const [store30, store7, storePrior30, asinsBy, outside, lastChanges, budgetDays, statsByPlacement, modifiers, spSpend] = await Promise.all([
    part('store sales', notes, null, () => advertisingRepository.getOrderSales(dbName, marketplaceId, start30, end, false).then(sumSales)),
    part('store sales (7 days)', notes, null, () => advertisingRepository.getOrderSales(dbName, marketplaceId, addDays(end, -6), end, false).then(sumSales)),
    part('store sales (30 days before)', notes, null, () => advertisingRepository.getOrderSales(dbName, marketplaceId, addDays(start30, -30), addDays(start30, -1), false).then(sumSales)),
    part('advertised products', notes, new Map<string, string[]>(), () => autopilotRepository.asinsByCampaign(dbName, marketplaceId, ids)),
    lockDays > 0
      ? part('outside changes', notes, new Set<string>(), () => autopilotRepository.campaignsChangedOutside(dbName, marketplaceId, now - lockDays * DAY))
      : Promise.resolve(new Set<string>()),
    part('last AI changes', notes, new Map(), () => autopilotRepository.lastAiChanges(dbName, marketplaceId, now - LAST_CHANGE_LOOKBACK_DAYS * DAY)),
    part('budget days', notes, new Map<string, Array<{ cost: number; budget: number | null }>>(), () => autopilotRepository.spBudgetDays(dbName, marketplaceId, addDays(end, -6), end)),
    part('placements', notes, new Map(), () => placementRepository.statsByPlacement(dbName, marketplaceId, start30, end)),
    part('placement modifiers', notes, new Map(), () => placementRepository.placementsOf(dbName, marketplaceId)),
    part('product ad spend', notes, new Map<string, number>(), () => autopilotRepository.spSpendByAsin(dbName, marketplaceId, start30, end)),
  ]);

  // Products: stock days, price, product TACoS (SP spend / store sales of the product).
  const allAsins = [...new Set([...asinsBy.values()].flat())];
  const pool = getTenantPool(dbName);
  const [stock, units, oos, prices] = allAsins.length
    ? await Promise.all([
      part('stock', notes, null, () => loadStockByAsin(pool, marketplaceId, allAsins)),
      part('units sold', notes, null, () => loadDailyUnitsByAsin(pool, marketplaceId, allAsins, start30, end)),
      part('out-of-stock days', notes, null, () => loadOutOfStockDates(pool, marketplaceId, allAsins, start30, end)),
      part('prices', notes, new Map<string, number>(), () => loadAveragePriceByAsin(pool, marketplaceId, allAsins, start30, end)),
    ])
    : [null, null, null, new Map<string, number>()];
  const productView = new Map<string, { stock_days: number | null; price: number | null; product_tacos: number | null }>();
  for (const asin of allAsins) {
    const s = stock?.stock.get(asin);
    const daily = units?.units.get(asin) ?? [];
    const d = s ? computeDaysOfStock({ stockQty: s.qty, stockSource: s.source, dailyUnits: daily, salesSource: units?.sources.get(asin), outOfStockDates: oos?.get(asin), windowDays: 30 }) : null;
    const price = prices.get(asin) ?? null;
    const unitsSold = daily.reduce((t, r) => t + (Number(r.units) || 0), 0);
    const productSales = price != null ? unitsSold * price : null;
    productView.set(asin, {
      stock_days: d && d.ok ? (d.infinite ? null : Math.round(d.daysRemaining)) : null,
      price: price != null ? round2(price) : null,
      product_tacos: productSales ? pct(spSpend.get(asin) ?? 0, productSales) : null,
    });
  }

  // The goal block.
  const g = goalInputsOf(settings);
  const acos30 = input.account30.sales > 0 ? input.account30.acos : null;
  const acos7 = input.account7.sales > 0 ? input.account7.acos : null;
  const tacos30 = pct(input.account30.spend, store30);
  const tacos7 = pct(input.account7.spend, store7);
  const growth = store30 != null && storePrior30 != null && storePrior30 > 0 ? round2(((store30 - storePrior30) / storePrior30) * 100) : null;
  const effective = effectiveTargetAcos(g, acos30, tacos30);
  const actual = goalActual(g, { acos30d: acos30, acos7d: acos7, tacos30d: tacos30, tacos7d: tacos7, salesGrowthPct: growth });
  const goalStatus = goalStatusOf(g, actual.d30, effective.value);
  // The budget month is today's; the days of it already in the reports run to `end`.
  const today = ymd(new Date(now * 1000));
  const [y, m] = today.split('-').map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const d = end >= `${today.slice(0, 8)}01` ? Number(end.slice(8, 10)) : 0;
  const budget = budgetStatusOf(settings.monthly_budget_cap ?? null, input.spendMtd, d, daysInMonth);
  if (store30 == null) notes.push('Total sales are not available, so TACoS cannot be judged');

  const goal: PlanGoalBlock = {
    goalType: g.goal_type, goalValue: g.goal_value, effectiveTargetAcos: effective.value, targetNote: effective.note,
    goalActual30d: actual.d30, goalActual7d: actual.d7, goalStatus,
    monthlyBudget: settings.monthly_budget_cap ?? null, spendMtd: round2(input.spendMtd), daysLeft: daysInMonth - d,
    projectedMonthSpend: budget.projected, budgetStatus: budget.status, mode: modeOf(goalStatus, budget.status),
    totalSales30d: store30, adSales30d: round2(input.account30.sales), tacos30d: tacos30,
    growthStepPct: settings.growth_step_pct ?? DEFAULT_GROWTH_STEP_PCT, lockDays,
    clientNotes: settings.client_notes ?? null, upcomingEvents: settings.upcoming_events ?? [], doNotAdvertise: settings.do_not_advertise ?? [],
    allowBudgetChanges: false, allowPlacementChanges: false, allowNewCampaigns: false,
  };

  // Per campaign.
  const overrides = new Map<string, ProductOverride>((settings.product_overrides ?? []).map((o) => [o.asin, o]));
  const lockCtx = {
    protectedIds: new Set(settings.protected_campaigns ?? []),
    doNotAdvertise: new Set(settings.do_not_advertise ?? []),
    outsideChanged: outside,
    measuring: new Set(input.campaigns.filter((c) => c.currentStrategy && now - c.currentStrategy.appliedAt < MEASURING_LOCK_DAYS * DAY).map((c) => c.campaignId)),
  };
  const perCampaign = new Map<string, CampaignV2>();
  for (const c of input.campaigns) {
    const asins = asinsBy.get(c.campaignId) ?? [];
    // Targets and locks read every product; the row lists the busiest few.
    const t = campaignTargets(asins, overrides, effective.value, g);
    const listed = [...asins].sort((a, b) => (spSpend.get(b) ?? 0) - (spSpend.get(a) ?? 0) || a.localeCompare(b)).slice(0, MAX_ASINS_PER_CAMPAIGN);
    const recent = input.recent.get(c.campaignId);
    const placements = statsByPlacement.get(c.campaignId) ?? {};
    const mod = modifiers.get(c.campaignId) ?? null;
    const lc = lastChanges.get(c.campaignId);
    const days = budgetDays.get(c.campaignId);
    perCampaign.set(c.campaignId, {
      target_acos: t.target_acos, bid_ceiling: t.bid_ceiling, priority: t.priority,
      match_type: String(input.targeting.get(c.campaignId) ?? '').toUpperCase() === 'AUTO' ? 'AUTO' : null,
      asins: listed.map((a) => ({ asin: a, ...(productView.get(a) ?? { stock_days: null, price: null, product_tacos: null }), priority: overrides.get(a)?.priority ?? null })),
      cvr_30d: c.metrics.clicks > 0 ? round2((c.metrics.orders / c.metrics.clicks) * 100) : null,
      cvr_7d: recent && recent.clicks > 0 ? round2((recent.orders / recent.clicks) * 100) : null,
      cpc_30d: c.metrics.clicks > 0 ? round2(c.metrics.spend / c.metrics.clicks) : null,
      out_of_budget_days_7d: c.adType === 'SPONSORED_PRODUCTS' && days ? budgetLimitedDays(days) : null,
      placements: (['top', 'rest', 'product'] as const).filter((k) => placements[k]).map((k) => {
        const p = placements[k]!;
        return {
          placement: k === 'top' ? 'TOP' : k === 'rest' ? 'REST' : 'PRODUCT_PAGE', clicks: p.clicks, spend: round2(p.spend), sales: round2(p.sales),
          acos: pct(p.spend, p.sales), modifier: mod ? mod[k] : null,
        } as CampaignV2['placements'][number];
      }),
      last_ai_change: lc ? {
        at: new Date(lc.at * 1000).toISOString().slice(0, 10), raised: lc.raised, lowered: lc.lowered,
        result: changeResultOf({ worked: lc.worked, flat: lc.flat, worse: lc.worse }),
      } : null,
      locked: lockReasonOf(c.campaignId, asins, lockCtx),
    });
  }
  return { goal, perCampaign, notes };
}

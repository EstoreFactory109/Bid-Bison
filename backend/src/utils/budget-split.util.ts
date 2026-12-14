/**
 * How the monthly budget pacer shares one day's money, and the afternoon top-up for campaigns
 * that sell well and are running out of budget (senior's brief, Dec 2026: "distribute the budget
 * by ASINs and their selling; give a campaign that works well more before it runs out for the
 * day"). Pure, for the tests. Units: the marketplace's own currency.
 *
 * The morning split (planDay):
 *   1. Money first goes where it will be spent: up to about each campaign's usual daily spend
 *      (30-day spend / 30, with DEMAND_HEADROOM). Never more than its own budget.
 *   2. Weight = 30-day spend x how well it turns spend into sales against the group (ROAS relative
 *      to the average, x0.5 to x2) x how much of what it sells is in stock (stockFactor).
 *   3. A campaign whose selling products are all out of stock gets the minimum budget: the money
 *      goes to products that can still sell.
 *   4. While money allows, each campaign keeps a floor: its usual daily spend, at most half its
 *      own budget. When the floors alone are more than the day's money they are dropped and the
 *      money follows the weights only (simulated on three cap accounts, Dec 2026: floors in a
 *      short month left money on campaigns that do not spend it).
 *   5. The rest is shared by weight, first up to each campaign's usable amount (what one cannot
 *      use goes round again to the others), then, if money is still left, up to each campaign's
 *      own budget: with money to spare nobody is squeezed below its own budget for a good day.
 *
 * The top-up (planTopUps): a few times in the marketplace's day, campaigns that are working well
 * and have used most of today's budget get more, from the money of the day not yet handed out
 * (TOPUP_RESERVE_PCT is kept back in the morning for this). Never past the day's money.
 */
import type { PaceLevel } from './budget-pace.util.js';

/** A campaign's usable budget = its usual daily spend x this (room for a better day). */
export const DEMAND_HEADROOM = 1.3;
/** Floor while pacing: the usual daily spend, at most this share of the campaign's own budget. */
export const CAMPAIGN_FLOOR_SHARE = 0.5;
/** Share of the day's money kept back in the morning for the afternoon top-ups. */
export const TOPUP_RESERVE_PCT = 15;
/** A product with fewer days of stock than this counts half (it may run out today or tomorrow). */
export const LOW_STOCK_DAYS = 7;
/** From this % of today's budget used, a campaign may be topped up. */
export const TOPUP_AT_USED_PCT = 80;
/** One top-up adds at most this % of the current budget. */
export const TOPUP_STEP_PCT = 50;
/** A topped-up budget never goes above this many times the campaign's own budget. */
export const TOPUP_MAX_OF_OWN = 1.5;
/** A top-up smaller than this % of the budget is not worth an Amazon call. */
export const TOPUP_MIN_PCT = 10;
/** Only campaigns this share in stock (by their sales) are topped up. */
export const TOPUP_MIN_STOCK = 0.75;
/** Local hours of the marketplace's day at which the top-up looks at today's budget usage. */
export const TOPUP_LOCAL_HOURS = [10, 13, 16, 19] as const;

export interface DayCampaign {
  id: string;
  spend30: number;
  sales30: number;
  /** The campaign's own daily budget (before the pacer touched it); null = unknown. */
  ownBudget: number | null;
  /** 0..1: share of its sales from products in stock (1 = unknown or all in stock). */
  stockFactor?: number;
}

const clamp01 = (n: number | undefined): number => (n == null || !Number.isFinite(n) ? 1 : Math.min(1, Math.max(0, n)));

/**
 * How much of a campaign's selling is in stock, weighted by each product's 30-day ad sales in
 * that campaign: in stock (LOW_STOCK_DAYS or more) = 1, low = 0.5, out (0 days) = 0, unknown = 1
 * (no reading is never read as out of stock). No sales = 1.
 */
export function stockFactorOf(
  asinSales: ReadonlyArray<{ asin: string; sales: number }>,
  stockDays: ReadonlyMap<string, number | null>,
): number {
  let total = 0;
  let weighted = 0;
  for (const { asin, sales } of asinSales) {
    const s = Math.max(0, Number(sales) || 0);
    if (s <= 0) continue;
    const d = stockDays.get(asin);
    const f = d == null || !Number.isFinite(d) ? 1 : d <= 0 ? 0 : d < LOW_STOCK_DAYS ? 0.5 : 1;
    total += s;
    weighted += s * f;
  }
  return total > 0 ? weighted / total : 1;
}

/** The group's ROAS weight per campaign: 30-day spend (or a starter share) x relative ROAS x stock. */
function weightsOf(campaigns: readonly DayCampaign[]): number[] {
  const totalSpend = campaigns.reduce((a, c) => a + Math.max(0, c.spend30), 0);
  const totalSales = campaigns.reduce((a, c) => a + Math.max(0, c.sales30), 0);
  const avgRoas = totalSpend > 0 ? totalSales / totalSpend : 0;
  const starter = totalSpend > 0 ? totalSpend * 0.02 : 1;
  return campaigns.map((c) => {
    const base = c.spend30 > 0 ? c.spend30 : starter;
    const roas = c.spend30 > 0 ? c.sales30 / c.spend30 : avgRoas;
    const factor = avgRoas > 0 ? Math.min(2, Math.max(0.5, roas / avgRoas)) : 1;
    return base * factor * clamp01(c.stockFactor);
  });
}

/**
 * Hands `money` out by weight up to each campaign's cap; what a capped campaign cannot take goes
 * round again to the others. Adds to `alloc` in place and returns what could not be handed out.
 */
function fill(money: number, alloc: number[], caps: readonly number[], weights: readonly number[]): number {
  let remaining = money;
  for (let round = 0; round < alloc.length + 1 && remaining > 1e-9; round++) {
    const open = alloc.map((_, i) => i).filter((i) => alloc[i]! < caps[i]! - 1e-9 && weights[i]! > 0);
    if (!open.length) break;
    const w = open.reduce((a, i) => a + weights[i]!, 0);
    let handed = 0;
    for (const i of open) {
      const give = Math.min((remaining * weights[i]!) / w, caps[i]! - alloc[i]!);
      alloc[i] = alloc[i]! + give;
      handed += give;
    }
    remaining -= handed;
    if (handed <= 1e-9) break;
  }
  return remaining;
}

/**
 * One day's budgets. `money` is what may be handed out today (the top-up reserve already taken
 * off by the caller); `floors` false = no floors (from 90% of the cap the money follows the
 * weights only). Every budget is at least `minBudget` and rounded down to `decimals`.
 */
export function planDay(
  money: number,
  campaigns: readonly DayCampaign[],
  minBudget: number,
  decimals = 2,
  opts: { floors?: boolean } = {},
): Map<string, number> {
  const out = new Map<string, number>();
  if (!campaigns.length) return out;
  const n = campaigns.length;
  const weights = weightsOf(campaigns);
  const own = campaigns.map((c) => (c.ownBudget != null && c.ownBudget > 0 ? c.ownBudget : null));
  const out0 = campaigns.map((c) => clamp01(c.stockFactor) === 0);

  // What each can use today.
  const caps = campaigns.map((c, i) => {
    if (out0[i]) return minBudget;
    const usual = Math.max(0, c.spend30) / 30;
    // No spend and no known budget: an even share of the day at most, never all of what is left.
    let cap = usual > 0 ? usual * DEMAND_HEADROOM : (own[i] ?? money / n);
    if (own[i] != null) cap = Math.min(cap, own[i]!);
    return Math.max(cap, minBudget);
  });

  // Every campaign takes Amazon's minimum first (an out-of-stock one stays there), so rounding up
  // to the minimum never puts the day over its money; then the floors, while they fit.
  const alloc = new Array<number>(n).fill(minBudget);
  let remaining = Math.max(0, money - n * minBudget);
  if (opts.floors !== false) {
    const floors = campaigns.map((c, i) => {
      if (out0[i]) return minBudget;
      const usual = Math.max(0, c.spend30) / 30;
      const half = own[i] != null ? own[i]! * CAMPAIGN_FLOOR_SHARE : null;
      const f = usual > 0 ? (half != null ? Math.min(half, usual) : usual) : (half ?? 0);
      return Math.max(minBudget, Math.min(f, caps[i]!));
    });
    const extra = floors.reduce((a, v) => a + (v - minBudget), 0);
    if (extra > 0 && extra <= remaining) {
      floors.forEach((f, i) => { alloc[i] = f; });
      remaining -= extra;
    }
  }

  // Share the rest by weight: first up to what each usually spends (so money reaches every
  // campaign that will really spend it), then what is left up to each campaign's own budget, so
  // a month with money to spare never squeezes a campaign below its own budget for a good day.
  remaining = fill(remaining, alloc, caps, weights);
  const ownCaps = caps.map((cap, i) => (out0[i] ? minBudget : Math.max(cap, own[i] ?? cap)));
  fill(remaining, alloc, ownCaps, weights);

  const f = 10 ** decimals;
  campaigns.forEach((c, i) => {
    out.set(c.id, out0[i] ? minBudget : Math.max(minBudget, Math.floor(alloc[i]! * f) / f));
  });
  return out;
}

export interface TopUpCandidate {
  id: string;
  /** Today's budget on Amazon right now. */
  budget: number;
  usedPct: number;
  level: PaceLevel;
  spend30: number;
  sales30: number;
  ownBudget: number | null;
  stockFactor?: number;
  /** The seller's account limit for this ad type's daily budget (Account limits), if any. */
  maxBudget?: number | null;
}

/**
 * Who gets more budget now and how much. A campaign qualifies when it has used TOPUP_AT_USED_PCT
 * of today's budget or is on pace to run out before the day ends, sold in the last 30 days at a
 * ROAS at least the group's (`avgRoas`) or an ACoS at or under `targetAcos`, and is mostly in
 * stock. Best ROAS first, each at most TOPUP_STEP_PCT more, at most TOPUP_MAX_OF_OWN x its own
 * budget and never past the seller's max daily budget limit, all within `room` (the day's money not handed out yet).
 */
export function planTopUps(
  room: number,
  candidates: readonly TopUpCandidate[],
  avgRoas: number,
  targetAcos: number | null,
  decimals = 2,
): Array<{ id: string; budget: number; extra: number }> {
  const f = 10 ** decimals;
  const roasOf = (c: TopUpCandidate): number => (c.spend30 > 0 ? c.sales30 / c.spend30 : 0);
  const working = (c: TopUpCandidate): boolean => {
    const roas = roasOf(c);
    if (roas <= 0) return false;
    const acos = (c.spend30 / c.sales30) * 100;
    return roas >= avgRoas || (targetAcos != null && targetAcos > 0 && acos <= targetAcos);
  };
  const runningOut = (c: TopUpCandidate): boolean =>
    c.level === 'out' || c.level === 'will_run_out' || c.usedPct >= TOPUP_AT_USED_PCT;

  const out: Array<{ id: string; budget: number; extra: number }> = [];
  let left = Math.max(0, room);
  const eligible = candidates
    .filter((c) => c.budget > 0 && runningOut(c) && working(c) && clamp01(c.stockFactor) >= TOPUP_MIN_STOCK)
    .sort((a, b) => roasOf(b) - roasOf(a));
  for (const c of eligible) {
    if (left <= 0) break;
    const fromOwn = (c.ownBudget != null && c.ownBudget > 0 ? c.ownBudget : c.budget) * TOPUP_MAX_OF_OWN;
    const max = c.maxBudget != null && c.maxBudget > 0 ? Math.min(fromOwn, c.maxBudget) : fromOwn;
    const extra = Math.floor(Math.min(c.budget * (TOPUP_STEP_PCT / 100), max - c.budget, left) * f) / f;
    if (extra < c.budget * (TOPUP_MIN_PCT / 100)) continue;
    out.push({ id: c.id, budget: Math.round((c.budget + extra) * f) / f, extra });
    left -= extra;
  }
  return out;
}

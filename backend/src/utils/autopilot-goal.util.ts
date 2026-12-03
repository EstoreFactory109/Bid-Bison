/**
 * The seller's goal for Autopilot (prompt v2, 1 Dec 2026): what the account is steered to,
 * how far it is from it, and the account mode that follows. Code does this arithmetic; the
 * planner only reads the results. Pure, for the tests.
 *
 *   effectiveTargetAcos  the ACoS the engine works to, from the goal (ROAS 3 -> 33.3%)
 *   goalStatus           MET / CLOSE / MISSED, the goal metric against the goal
 *   budgetStatus         UNDER / ON_PACE / OVER / NO_LIMIT, the month's spend against the cap
 *   mode                 PROTECT (goal missed or over budget), GROW (goal met, budget room),
 *                        HOLD (everything else)
 *
 * UNITS: ACoS and TACoS are PERCENT, ROAS is a multiple, growth is % a month.
 */
import {
  GOAL_TYPES,
  type AccountMode, type AutopilotSettings, type BudgetStatus, type ChangeResult, type GoalStatus, type GoalType,
  type LockReason, type ProductOverride, type ProductPriority, type UpcomingEvent,
} from '../types/autopilot.types.js';

export type { AccountMode, BudgetStatus, GoalStatus, LockReason };

/** Within this share of the goal (on the wrong side) counts as CLOSE, %. */
export const CLOSE_BAND_PCT = 10;
/** TACOS: one review moves the ACoS target at most to these multiples of the last 30 days' ACoS. */
export const TACOS_STEP_MIN = 0.7;
export const TACOS_STEP_MAX = 1.3;
/** SALES_GROWTH with no ceiling given: break-even ACoS x this. */
export const GROWTH_ACOS_OF_BREAK_EVEN = 0.9;
/** Projected month spend under this share of the cap = UNDER, %. */
export const UNDER_PACE_PCT = 90;
export const DEFAULT_LOCK_DAYS = 3;
export const DEFAULT_GROWTH_STEP_PCT = 10;
/** Largest single budget change (% of the budget) and placement change (points), by default. */
export const DEFAULT_MAX_STEP_PCT = 20;

const MAX_OVERRIDES = 500;
const MAX_EVENTS = 20;
const MAX_NOTES = 1000;
const MAX_IDS = 2000;
const ASIN_RE = /^[A-Z0-9]{10}$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRIORITIES: readonly ProductPriority[] = ['HIGH', 'NORMAL', 'LOW'];

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Cleans a pasted ASIN list: upper-cased, de-duplicated, only real ASIN shapes kept. */
export function normalizeAsins(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const a of raw) {
    const s = String(a ?? '').trim().toUpperCase();
    if (ASIN_RE.test(s)) out.add(s);
  }
  return [...out].slice(0, 500);
}

export type GoalFields = Pick<AutopilotSettings,
  'goal_type' | 'goal_value' | 'growth_max_acos' | 'client_notes' | 'upcoming_events' | 'do_not_advertise'
  | 'protected_campaigns' | 'product_overrides' | 'lock_days' | 'growth_step_pct'
  | 'allow_budget_changes' | 'allow_placement_changes' | 'allow_new_campaigns' | 'max_budget_step_pct'
  | 'max_placement_step_pct' | 'new_campaign_daily_budget'>;

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));

/** Every settings field only Bid Bison staff inside the account may set while the goal options are in testing. */
export const V2_INPUT_KEYS: ReadonlyArray<keyof GoalFields> = [
  'goal_type', 'goal_value', 'growth_max_acos', 'client_notes', 'upcoming_events', 'do_not_advertise',
  'protected_campaigns', 'product_overrides', 'lock_days', 'growth_step_pct',
  'allow_budget_changes', 'allow_placement_changes', 'allow_new_campaigns', 'max_budget_step_pct',
  'max_placement_step_pct', 'new_campaign_daily_budget',
];

/**
 * The request without the prompt v2 fields, for an account it is not opened for: what the seller
 * saved before stays as it is, and the ACoS-only setup works exactly as it did.
 */
export function withoutV2Input<T extends object>(input: T): T {
  const out = { ...input } as Record<string, unknown>;
  for (const k of V2_INPUT_KEYS) delete out[k];
  return out as T;
}

/**
 * The goal fields present in a settings save, cleaned and checked. Only fields given are
 * returned (a partial save never blanks the others); every problem is named in `errors`.
 */
export function normalizeGoalInput(input: Partial<AutopilotSettings>): { patch: Partial<GoalFields>; errors: string[] } {
  const patch: Partial<GoalFields> = {};
  const errors: string[] = [];

  if (input.goal_type !== undefined) {
    const t = String(input.goal_type ?? 'ACOS').toUpperCase() as GoalType;
    if (GOAL_TYPES.includes(t)) patch.goal_type = t; else errors.push('The goal must be ACoS, ROAS, TACoS, sales growth or stock clearing.');
  }
  if (input.goal_value !== undefined) {
    const v = num(input.goal_value);
    if (v == null) patch.goal_value = null;
    else if (!Number.isFinite(v) || v <= 0 || v > 1000) errors.push('The goal value must be a number above 0.');
    else patch.goal_value = v;
  }
  if (input.growth_max_acos !== undefined) {
    const v = num(input.growth_max_acos);
    if (v == null) patch.growth_max_acos = null;
    else if (!Number.isFinite(v) || v <= 0 || v > 1000) errors.push('The highest ACoS for growth must be a percentage above 0.');
    else patch.growth_max_acos = v;
  }
  if (input.client_notes !== undefined) {
    const t = String(input.client_notes ?? '').trim();
    if (t.length > MAX_NOTES) errors.push(`Notes can be at most ${MAX_NOTES} characters.`);
    else patch.client_notes = t || null;
  }
  if (input.upcoming_events !== undefined) {
    const list = Array.isArray(input.upcoming_events) ? input.upcoming_events : [];
    const events: UpcomingEvent[] = [];
    for (const e of list.slice(0, MAX_EVENTS)) {
      const name = String((e as UpcomingEvent)?.name ?? '').trim().slice(0, 80);
      const start = String((e as UpcomingEvent)?.start ?? ''), end = String((e as UpcomingEvent)?.end ?? '');
      if (!name || !DAY_RE.test(start) || !DAY_RE.test(end) || end < start) { errors.push(`The event "${name || '?'}" needs a name and a start date on or before its end date.`); continue; }
      events.push({ name, start, end });
    }
    patch.upcoming_events = events;
  }
  if (input.do_not_advertise !== undefined) patch.do_not_advertise = normalizeAsins(input.do_not_advertise);
  if (input.protected_campaigns !== undefined) {
    const ids = Array.isArray(input.protected_campaigns) ? input.protected_campaigns.map((x) => String(x).trim()).filter((x) => /^\d{1,20}$/.test(x)) : [];
    patch.protected_campaigns = [...new Set(ids)].slice(0, MAX_IDS);
  }
  if (input.product_overrides !== undefined) {
    const out = new Map<string, ProductOverride>();
    for (const o of (Array.isArray(input.product_overrides) ? input.product_overrides : []).slice(0, MAX_OVERRIDES)) {
      const asin = String(o?.asin ?? '').trim().toUpperCase();
      if (!ASIN_RE.test(asin)) { errors.push(`"${o?.asin ?? ''}" is not an ASIN.`); continue; }
      const t = num(o.target_acos), c = num(o.bid_ceiling);
      if (t != null && (!Number.isFinite(t) || t <= 0 || t > 1000)) { errors.push(`${asin}: the target ACoS must be a percentage above 0.`); continue; }
      if (c != null && (!Number.isFinite(c) || c <= 0)) { errors.push(`${asin}: the bid cap must be above 0.`); continue; }
      const p = o.priority ? String(o.priority).toUpperCase() as ProductPriority : null;
      if (p && !PRIORITIES.includes(p)) { errors.push(`${asin}: priority must be high, normal or low.`); continue; }
      const row: ProductOverride = { asin, target_acos: t, bid_ceiling: c, priority: p, clear_stock: o.clear_stock === true };
      // A row that says nothing is not kept.
      if (t != null || c != null || (p && p !== 'NORMAL') || row.clear_stock) out.set(asin, row);
    }
    patch.product_overrides = [...out.values()];
  }
  if (input.lock_days !== undefined) {
    const v = num(input.lock_days);
    if (v == null || !Number.isInteger(v) || v < 0 || v > 14) errors.push('Lock days must be a whole number from 0 to 14.');
    else patch.lock_days = v;
  }
  for (const k of ['allow_budget_changes', 'allow_placement_changes', 'allow_new_campaigns'] as const) {
    if (input[k] !== undefined) patch[k] = input[k] === true;
  }
  for (const k of ['max_budget_step_pct', 'max_placement_step_pct'] as const) {
    if (input[k] === undefined) continue;
    const v = num(input[k]);
    if (v == null || !Number.isFinite(v) || v < 1 || v > 100) errors.push('The largest single step must be from 1 to 100.');
    else patch[k] = v;
  }
  if (input.new_campaign_daily_budget !== undefined) {
    const v = num(input.new_campaign_daily_budget);
    if (v == null) patch.new_campaign_daily_budget = null;
    else if (!Number.isFinite(v) || v <= 0) errors.push('The daily budget for a new campaign must be above 0.');
    else patch.new_campaign_daily_budget = v;
  }
  if (input.growth_step_pct !== undefined) {
    const v = num(input.growth_step_pct);
    if (v == null || !Number.isFinite(v) || v < 0 || v > 50) errors.push('The monthly growth step must be from 0 to 50%.');
    else patch.growth_step_pct = v;
  }
  return { patch, errors };
}

/** What the goal still needs before Autopilot can run on it (checked when switching on or saving a goal). */
export function goalProblems(s: Pick<AutopilotSettings, 'goal_type' | 'goal_value' | 'growth_max_acos' | 'break_even_acos'>): string[] {
  const t = s.goal_type ?? 'ACOS';
  const out: string[] = [];
  if ((t === 'ROAS' || t === 'TACOS' || t === 'SALES_GROWTH') && !(Number(s.goal_value) > 0)) {
    out.push(t === 'ROAS' ? 'Enter the ROAS goal (for example 3).' : t === 'TACOS' ? 'Enter the TACoS goal (a percentage, for example 12).' : 'Enter the sales growth goal (% a month, for example 10).');
  }
  if (t === 'ROAS' && Number(s.goal_value) > 100) out.push('The ROAS goal looks wrong: it is a multiple (3 means 3x), not a percentage.');
  if (t === 'SALES_GROWTH' && s.growth_max_acos == null && s.break_even_acos == null) {
    out.push('For sales growth, enter the highest ACoS you accept, or your break-even ACoS.');
  }
  if (t === 'CLEAR_STOCK' && s.break_even_acos == null) out.push('Clearing stock needs your break-even ACoS.');
  return out;
}

export interface GoalInputs {
  goal_type: GoalType;
  goal_value: number | null;
  target_acos: number;
  break_even_acos: number | null;
  growth_max_acos: number | null;
}

/** Goal settings with the defaults applied (old rows have no goal: ACOS on target_acos). */
export function goalInputsOf(s: Pick<AutopilotSettings, 'goal_type' | 'goal_value' | 'target_acos' | 'break_even_acos' | 'growth_max_acos'>): GoalInputs {
  return {
    goal_type: s.goal_type ?? 'ACOS', goal_value: s.goal_value ?? null, target_acos: s.target_acos ?? 0,
    break_even_acos: s.break_even_acos ?? null, growth_max_acos: s.growth_max_acos ?? null,
  };
}

/**
 * The account ACoS target the engine works to (see the v2 spec, 3.4). `acos30d` / `tacos30d`
 * are the last 30 days, null when unknown; TACOS falls back to target_acos without them.
 */
export function effectiveTargetAcos(g: GoalInputs, acos30d: number | null, tacos30d: number | null): { value: number; note: string | null } {
  switch (g.goal_type) {
    case 'ROAS':
      return g.goal_value && g.goal_value > 0 ? { value: r1(100 / g.goal_value), note: null } : { value: g.target_acos, note: 'No ROAS goal set: using the target ACoS.' };
    case 'TACOS': {
      if (!(g.goal_value && g.goal_value > 0) || !(acos30d && acos30d > 0) || !(tacos30d && tacos30d > 0)) {
        return { value: g.target_acos, note: 'TACoS cannot be measured yet: using the target ACoS.' };
      }
      let v = acos30d * (g.goal_value / tacos30d);
      v = Math.min(acos30d * TACOS_STEP_MAX, Math.max(acos30d * TACOS_STEP_MIN, v));
      if (g.break_even_acos != null) v = Math.min(v, g.break_even_acos);
      return { value: r1(v), note: null };
    }
    case 'SALES_GROWTH': {
      const v = g.growth_max_acos ?? (g.break_even_acos != null ? g.break_even_acos * GROWTH_ACOS_OF_BREAK_EVEN : null);
      return v != null && v > 0 ? { value: r1(v), note: null } : { value: g.target_acos, note: 'No ACoS ceiling for growth: using the target ACoS.' };
    }
    case 'CLEAR_STOCK':
    case 'ACOS':
    default:
      return { value: r1(g.goal_value ?? g.target_acos), note: null };
  }
}

export interface GoalMetrics {
  acos30d: number | null; acos7d: number | null;
  tacos30d: number | null; tacos7d: number | null;
  /** Ad sales growth, last 30 days against the 30 before, %. */
  salesGrowthPct: number | null;
}

/** The goal metric now (30 and 7 days), in the goal's own unit. */
export function goalActual(g: GoalInputs, m: GoalMetrics): { d30: number | null; d7: number | null } {
  const roas = (acos: number | null) => (acos && acos > 0 ? Math.round((100 / acos) * 100) / 100 : null);
  switch (g.goal_type) {
    case 'ROAS': return { d30: roas(m.acos30d), d7: roas(m.acos7d) };
    case 'TACOS': return { d30: m.tacos30d, d7: m.tacos7d };
    case 'SALES_GROWTH': return { d30: m.salesGrowthPct, d7: null };
    default: return { d30: m.acos30d, d7: m.acos7d };
  }
}

/**
 * MET / CLOSE / MISSED. Lower is better for ACoS and TACoS, higher for ROAS and growth.
 * An unknown figure is CLOSE: nothing is known to be wrong, nothing to scale on either.
 */
export function goalStatusOf(g: GoalInputs, actual30: number | null, effectiveTarget: number): GoalStatus {
  if (actual30 == null || !Number.isFinite(actual30)) return 'CLOSE';
  const band = 1 + CLOSE_BAND_PCT / 100;
  switch (g.goal_type) {
    case 'ROAS': {
      const goal = g.goal_value ?? 0;
      return actual30 >= goal ? 'MET' : actual30 >= goal / band ? 'CLOSE' : 'MISSED';
    }
    case 'SALES_GROWTH': {
      const goal = g.goal_value ?? 0;
      return actual30 >= goal ? 'MET' : actual30 >= goal - CLOSE_BAND_PCT ? 'CLOSE' : 'MISSED';
    }
    case 'TACOS': {
      const goal = g.goal_value ?? 0;
      return actual30 <= goal ? 'MET' : actual30 <= goal * band ? 'CLOSE' : 'MISSED';
    }
    case 'CLEAR_STOCK':
    case 'ACOS':
    default:
      return actual30 <= effectiveTarget ? 'MET' : actual30 <= effectiveTarget * band ? 'CLOSE' : 'MISSED';
  }
}

/** Month-to-date spend against the monthly cap; `dayOfMonth` counts today as elapsed only when its spend is in. */
export function budgetStatusOf(cap: number | null, spentMtd: number, daysElapsed: number, daysInMonth: number): { status: BudgetStatus; projected: number | null } {
  if (cap == null || !(cap > 0)) return { status: 'NO_LIMIT', projected: daysElapsed > 0 ? Math.round((spentMtd / daysElapsed) * daysInMonth * 100) / 100 : null };
  const projected = daysElapsed > 0 ? (spentMtd / daysElapsed) * daysInMonth : spentMtd;
  const p = Math.round(projected * 100) / 100;
  if (spentMtd >= cap || projected > cap) return { status: 'OVER', projected: p };
  if (projected >= cap * (UNDER_PACE_PCT / 100)) return { status: 'ON_PACE', projected: p };
  return { status: 'UNDER', projected: p };
}

/** PROTECT when the goal is missed or the budget runs over; GROW when the goal is met with budget room; else HOLD. */
export function modeOf(goal: GoalStatus, budget: BudgetStatus): AccountMode {
  if (goal === 'MISSED' || budget === 'OVER') return 'PROTECT';
  if (goal === 'MET' && (budget === 'UNDER' || budget === 'NO_LIMIT')) return 'GROW';
  return 'HOLD';
}

/**
 * One campaign's own target, bid cap and priority from the products it advertises. Several
 * products with their own figures: the strictest (lowest target, lowest cap). A campaign
 * whose every product is marked for clearing works to break-even under CLEAR_STOCK.
 */
export function campaignTargets(
  asins: string[], overrides: Map<string, ProductOverride>, base: number, g: GoalInputs,
): { target_acos: number; bid_ceiling: number | null; priority: ProductPriority | null; clearing: boolean } {
  const own = asins.map((a) => overrides.get(a)).filter((o): o is ProductOverride => !!o);
  const targets = own.map((o) => o.target_acos).filter((t): t is number => t != null && t > 0);
  const caps = own.map((o) => o.bid_ceiling).filter((c): c is number => c != null && c > 0);
  const clearing = g.goal_type === 'CLEAR_STOCK' && asins.length > 0 && g.break_even_acos != null
    && asins.every((a) => overrides.get(a)?.clear_stock);
  const target = clearing ? g.break_even_acos! : targets.length ? Math.min(...targets) : base;
  const pr = own.map((o) => o.priority).filter(Boolean) as ProductPriority[];
  const priority = pr.includes('HIGH') ? 'HIGH' : pr.length && pr.length === asins.length && pr.every((p) => p === 'LOW') ? 'LOW' : pr.length ? 'NORMAL' : null;
  return { target_acos: r1(target), bid_ceiling: caps.length ? Math.min(...caps) : null, priority, clearing };
}

/** Why a campaign must be left out of the plan, or null. The first reason that applies wins. */
export function lockReasonOf(
  campaignId: string, asins: string[],
  ctx: { protectedIds: Set<string>; doNotAdvertise: Set<string>; outsideChanged: Set<string>; measuring: Set<string> },
): LockReason | null {
  if (ctx.protectedIds.has(campaignId)) return 'PROTECTED';
  if (asins.length > 0 && asins.every((a) => ctx.doNotAdvertise.has(a))) return 'DO_NOT_ADVERTISE';
  if (ctx.outsideChanged.has(campaignId)) return 'OUTSIDE_CHANGE';
  if (ctx.measuring.has(campaignId)) return 'MEASURING';
  return null;
}

/**
 * The result of the AI's last bid changes on a campaign, from the verdicts recorded so far:
 * none yet = MEASURING; more judged worse than worked = WORSE; more worked than worse and at
 * least as many as "no real change" = WORKED; else NO_DIFFERENCE.
 */
export function changeResultOf(v: { worked: number; flat: number; worse: number }): ChangeResult {
  if (v.worked + v.flat + v.worse === 0) return 'MEASURING';
  if (v.worse > v.worked) return 'WORSE';
  if (v.worked > v.worse && v.worked >= v.flat) return 'WORKED';
  return 'NO_DIFFERENCE';
}

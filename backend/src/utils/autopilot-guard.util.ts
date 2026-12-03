/**
 * autopilot-guard.util.ts — everything the model returns passes through here before a
 * single row is written.
 *
 * This file is the reason Autopilot is safe to run unattended, so it has one hard rule:
 * it imports ONLY zod and the preset catalog. No repository, no logger, no queue, and no
 * `Date.now()` — the current time arrives in `GuardContext.now`. That constraint is what
 * lets the whole thing be tested with zero mocks, and it is worth defending against the
 * first "just log it here" that comes along.
 *
 * UNITS: every ACoS value is PERCENT (30 = 30%). Bid floor/ceiling are currency.
 *
 * Two design choices that are not obvious:
 *
 *  1. `PRESET_KEYS` is DERIVED from RULE_PRESETS, never written out as a literal. A 12th
 *     preset added to the catalog would otherwise be accepted by the config and silently
 *     rejected here, and nothing would surface the mismatch until production.
 *
 *  2. A clamp records a Rejection. It would be easy to quietly fix an out-of-range number
 *     and move on, but rejection-code frequency is the primary signal that the prompt is
 *     drifting. A silent clamp destroys exactly the evidence that would catch it.
 */

import { z } from 'zod';
import { RULE_PRESETS, getPresetByKey } from '../config/rule-presets.js';
// Type-only: the bid-limit TABLE is passed in, never imported here, so this file keeps its
// no-dependency property and its tests keep needing no mocks.
import type { BidLimits } from './bid-limits.util.js';
import { validateLevers } from './autopilot-levers.util.js';
import type {
  AutopilotPlan,
  AutopilotSettings,
  GuardContext,
  GuardResult,
  Rejection,
  AdType,
} from '../types/autopilot.types.js';

/**
 * Spend circuit breaker (strategy planner and day-parting autopilot). Campaigns younger than
 * this are left out of its two weeks: a launch is planned growth with a high ACoS by nature.
 * 29 new auto campaigns on That Mouse read as "spend +79.6%, ACoS 16.4% -> 24.5%" and paused
 * all optimisation, twice, right after a resume.
 */
export const BREAKER_MIN_CAMPAIGN_AGE_DAYS = 14;
/** After the seller resumes Autopilot, the breaker still checks but does not pause, this long. */
export const BREAKER_GRACE_AFTER_RESUME_DAYS = 7;
/**
 * Spend safety check (ad expert review, Nov 2026). Last 7 days against the 7 before, over
 * established campaigns only (breakerKpis):
 *  - spend up more than BREAKER_SPEND_PCT, ACoS worse AND above the target: AI bid raises stop
 *    for the account and marketplace (cuts, negatives and everything else carry on);
 *  - spend up BREAKER_SEVERE_SPEND_PCT or more with the same ACoS conditions: Autopilot pauses.
 * The target condition keeps a seasonal spike (Prime Day) that still meets the goal from tripping it.
 */
export const BREAKER_SPEND_PCT = 50;
export const BREAKER_SEVERE_SPEND_PCT = 100;
/** A raises stop or a breaker pause lasts at least this long from the moment it started... */
export const SAFETY_MIN_DAYS = 7;
/** ...and until the numbers have been back within limits this long (checked once a day). */
export const SAFETY_CLEAR_DAYS = 3;
/** The daily tick wanders by its jitter: a check this much early still counts as a full day. */
const SAFETY_SLACK_SECONDS = 6 * 3600;

export type SafetyLevel = 'none' | 'raises' | 'pause';
export type SafetyState = 'raises_stopped' | 'paused';

export interface BreakerVerdict {
  level: SafetyLevel;
  /** Kept for the callers that only ask "did it trip": level !== 'none'. */
  trip: boolean;
  reason: string;
  spendChangePct: number | null;
}

/**
 * The breaker's verdict on two 7-day windows. Pure, for the tests. ACoS values are percent.
 * `targetAcos` null/0 = not known: the target condition is then left out (the old rule).
 */
export function breakerLevel(
  recent: { spend: number; acos: number },
  prior: { spend: number; acos: number },
  targetAcos?: number | null,
): BreakerVerdict {
  if (!(prior.spend > 0)) return { level: 'none', trip: false, reason: 'no prior spend to compare', spendChangePct: null };
  const spendChangePct = ((recent.spend - prior.spend) / prior.spend) * 100;
  const acosWorsened = recent.acos > prior.acos;
  const aboveTarget = !(targetAcos != null && targetAcos > 0) || recent.acos > targetAcos;
  if (spendChangePct > BREAKER_SPEND_PCT && acosWorsened && aboveTarget) {
    const target = targetAcos != null && targetAcos > 0 ? `, above the ${targetAcos}% target` : '';
    const level: SafetyLevel = spendChangePct >= BREAKER_SEVERE_SPEND_PCT ? 'pause' : 'raises';
    return {
      level, trip: true, spendChangePct,
      reason: `Spend rose ${spendChangePct.toFixed(1)}% (${prior.spend.toFixed(2)} → ${recent.spend.toFixed(2)}) ` +
              `while ACoS worsened ${prior.acos.toFixed(1)}% → ${recent.acos.toFixed(1)}%${target}.`,
    };
  }
  return { level: 'none', trip: false, reason: 'within tolerance', spendChangePct };
}

/** Where the safety check stands for one marketplace. `clearSince` = first check that found it clear. */
export interface SafetyMark {
  state: SafetyState | null;
  since: number | null;
  clearSince: number | null;
}

export type SafetyStep =
  | 'none'         // nothing on, nothing to start
  | 'stop_raises'  // starts the raises stop
  | 'pause'        // starts a breaker pause
  | 'escalate'     // raises stop becomes a pause
  | 'hold'         // still tripping, stays on
  | 'clearing'     // clear, but not long enough yet
  | 'clear';       // ends (raises back on, or Autopilot resumes)

/**
 * The safety check's state machine, run once a day (and on plan days). Pure, for the tests.
 * `inGrace`: the seller resumed Autopilot in the last BREAKER_GRACE_AFTER_RESUME_DAYS, so
 * nothing new starts (an existing state still runs its course).
 */
export function nextSafety(cur: SafetyMark, level: SafetyLevel, now: number, inGrace = false): { mark: SafetyMark; step: SafetyStep } {
  if (!cur.state) {
    if (level === 'none' || inGrace) return { mark: { state: null, since: null, clearSince: null }, step: 'none' };
    return level === 'pause'
      ? { mark: { state: 'paused', since: now, clearSince: null }, step: 'pause' }
      : { mark: { state: 'raises_stopped', since: now, clearSince: null }, step: 'stop_raises' };
  }
  const since = cur.since ?? now;
  if (cur.state === 'raises_stopped' && level === 'pause' && !inGrace) {
    return { mark: { state: 'paused', since: now, clearSince: null }, step: 'escalate' };
  }
  if (level !== 'none') return { mark: { state: cur.state, since, clearSince: null }, step: 'hold' };
  const clearSince = cur.clearSince ?? now;
  const mark = { state: cur.state, since, clearSince };
  if (now >= safetyClearsAt(mark, now)) return { mark: { state: null, since: null, clearSince: null }, step: 'clear' };
  return { mark, step: 'clearing' };
}

/**
 * The earliest the state can end: SAFETY_MIN_DAYS after it started, and SAFETY_CLEAR_DAYS after
 * the numbers came back within limits (from `now` when they still trip). Pure.
 */
export function safetyClearsAt(mark: SafetyMark, now: number): number {
  const day = 86_400;
  const since = mark.since ?? now;
  const clear = mark.clearSince ?? now;
  return Math.max(since + SAFETY_MIN_DAYS * day, clear + SAFETY_CLEAR_DAYS * day) - SAFETY_SLACK_SECONDS;
}

/**
 * The safety mark stored for a marketplace. A breaker pause from before the mark existed (or
 * from the day-parting breaker) counts as a pause since `paused_at`. Pure.
 */
export function safetyMarkOf(s: {
  safety_state?: string | null; safety_since?: number | null; safety_clear_since?: number | null;
  paused_at?: number | null; paused_reason?: string | null;
}): SafetyMark {
  const state = s.safety_state === 'raises_stopped' || s.safety_state === 'paused' ? s.safety_state : null;
  if (state) return { state, since: s.safety_since ?? null, clearSince: s.safety_clear_since ?? null };
  if (s.paused_at != null && isBreakerPause(s.paused_reason)) return { state: 'paused', since: s.paused_at, clearSince: null };
  return { state: null, since: null, clearSince: null };
}

/** YYYY-MM in UTC (the pacer's calendar). Pure. */
export function monthKeyOf(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 7);
}

/**
 * Whether AI bid raises are stopped for a marketplace right now: the spend safety check, or
 * the monthly budget at 90%+ (this month only). Pure; the rule engine reads it through
 * autopilotRepository.raisesStopped.
 */
export function raisesStoppedFrom(
  s: { mode?: string | null; safety_state?: string | null; budget_raises_month?: string | null } | null | undefined,
  now: number,
): boolean {
  if (!s || s.mode === 'off' || s.mode == null) return false;
  if (s.safety_state === 'raises_stopped' || s.safety_state === 'paused') return true;
  return !!s.budget_raises_month && s.budget_raises_month === monthKeyOf(now);
}

/** True for a pause the circuit breaker made (strategy or day-parting), not the seller. Pure, for the tests. */
export function isBreakerPause(reason: string | null | undefined): boolean {
  return /^(Day-parting )?circuit breaker:/i.test(String(reason ?? '').trim());
}

export { REJECTION_CODES } from '../types/autopilot.types.js';

/** Derived from the catalog on purpose — see the header. */
export const PRESET_KEYS: readonly string[] = RULE_PRESETS.map((p) => p.key);

/** Inclusive [min, max] bounds for every free numeric the model may choose. */
export const PLAN_BOUNDS = Object.freeze({
  'harvesting.minClicks':       [5, 100] as [number, number],
  'harvesting.maxAcosMultiple': [0.5, 2] as [number, number],
  'negation.minClicksNoSale':   [8, 100] as [number, number],
});

const DEFAULT_CHURN_WINDOW_DAYS = 14;

/**
 * Bounds for the semantic check below, as multiples of the account's target ACoS.
 *
 * Deliberately WIDE. This is not the threshold table — re-implementing that here would
 * make the model's judgement irrelevant, which is the whole reason it is being asked. It
 * only catches assignments that contradict the campaign's own numbers so plainly that no
 * amount of context could justify them.
 */
const CLEARLY_UNDER_TARGET = 0.7;   // acos <= 0.7 x target  → a winner, not a problem
const CLEARLY_OVER_TARGET  = 1.2;   // acos >  1.2 x target  → a problem, not a winner
/** Past this, "it is still finding its feet" stops being a defensible reading. */
const CLEARLY_NOT_NEW_DAYS = 120;
/**
 * Minimum orders before ACoS is treated as evidence.
 *
 * ONE, not five. Five was over-cautious and let three bad assignments through on a real
 * plan — including `scale_winners` on a campaign at 185% ACoS against a 25% target, which
 * the model justified by citing an ACoS of "5.2%" that appears nowhere in the data.
 *
 * The reasoning that made five look sensible was "few conversions make ACoS noisy". But
 * ACoS is spend ÷ sales: a campaign at 6.5% has returned roughly fifteen times its spend,
 * and one at 185% has returned barely half, and neither of those facts becomes unreliable
 * because the order count is small. The genuinely ambiguous case is a campaign with NO
 * sales at all, and `acos > 0` below already excludes it.
 */
const MIN_ORDERS_FOR_SIGNAL = 1;

/** Presets that cut spend. Wrong on a campaign already beating its target. */
const SPEND_CUTTING_PRESETS = new Set(['reduce_acos', 'liquidate', 'sb_protect_profit']);
/** Presets that push spend. Wrong on a campaign already well over target. */
const SPEND_PUSHING_PRESETS = new Set(['scale_winners', 'sb_grow_the_brand', 'sb_video_grow']);

/**
 * Does this assignment contradict the campaign's own numbers?
 *
 * Exported for testing, and because the reasoning is worth reading on its own. Returns the
 * reason when it does, null when the assignment is defensible.
 *
 * Why this exists: on the first real plan produced for a live account, the model assigned
 * `reduce_acos` to campaigns running at 9.6% and 6.7% ACoS against a 25% target — both
 * strong performers — with justifications that called 6.7% "high ACoS". Cutting bids there
 * loses sales. The structural guard could not see it: the shape was perfect, only the
 * judgement was inverted.
 */
export function contradictsMetrics(
  presetKey: string,
  c: { acos: number; orders: number; ageDays: number | null },
  targetAcos: number,
): string | null {
  if (!(targetAcos > 0)) return null;

  // A campaign with almost no conversions has an ACoS that means nothing. Judging it
  // either way would be noise, and the planner is entitled to its own call.
  const hasSignal = c.orders >= MIN_ORDERS_FOR_SIGNAL && c.acos > 0;

  if (hasSignal && SPEND_CUTTING_PRESETS.has(presetKey) && c.acos <= targetAcos * CLEARLY_UNDER_TARGET) {
    return `ACoS ${c.acos.toFixed(1)}% is well under the ${targetAcos}% target with ${c.orders} orders, cutting spend here loses sales.`;
  }

  if (hasSignal && SPEND_PUSHING_PRESETS.has(presetKey) && c.acos > targetAcos * CLEARLY_OVER_TARGET) {
    return `ACoS ${c.acos.toFixed(1)}% is well over the ${targetAcos}% target, pushing more spend into it deepens the loss.`;
  }

  // Age is a fact, not a judgement call: a campaign running for four months is not a launch.
  if (presetKey === 'new_launch' && c.ageDays !== null && c.ageDays >= CLEARLY_NOT_NEW_DAYS) {
    return `Campaign is ${c.ageDays} days old, too established to be treated as a new launch.`;
  }

  return null;
}
const SECONDS_PER_DAY = 86_400;
const MAX_REASON_LENGTH = 200;
/** Prompt v2 flags kept per plan at most. */
const MAX_FLAGS = 50;

const AssignmentSchema = z.object({
  campaignId: z.string().min(1),
  presetKey:  z.string().min(1),
  reason:     z.string().default(''),
  confidence: z.enum(['low', 'medium', 'high']).default('medium'),
  // Defaults to 'ai' because anything arriving from the model carries no source of its own.
  // The coverage pass below stamps its own additions 'rule_based'.
  source:     z.enum(['ai', 'rule_based']).default('ai'),
});

export const AutopilotPlanSchema = z.object({
  summary:     z.string().default(''),
  assignments: z.array(AssignmentSchema).default([]),
  harvesting: z.object({
    enabled:         z.boolean().default(false),
    campaignIds:     z.array(z.string()).default([]),
    minClicks:       z.number().default(10),
    maxAcosMultiple: z.number().default(1),
  }).default({ enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 }),
  negation: z.object({
    enabled:         z.boolean().default(false),
    minClicksNoSale: z.number().default(15),
    matchType:       z.enum(['NEGATIVE_EXACT', 'NEGATIVE_PHRASE']).default('NEGATIVE_EXACT'),
  }).default({ enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' }),
  notes: z.array(z.string()).default([]),
  budget_changes: z.array(z.object({
    campaignId:     z.string(),
    newDailyBudget: z.number(),
    reason:         z.string().default(''),
  })).default([]),
  placement_changes: z.array(z.object({
    campaignId:  z.string(),
    placement:   z.enum(['TOP', 'REST', 'PRODUCT_PAGE']),
    newModifier: z.number(),
    reason:      z.string().default(''),
  })).default([]),
  new_campaigns: z.array(z.object({
    asin:        z.string(),
    type:        z.enum(['EXACT', 'PRODUCT_TARGET', 'AUTO']),
    seeds:       z.array(z.string()).default([]),
    dailyBudget: z.number().default(0),
    reason:      z.string().default(''),
  })).default([]),
  flags: z.array(z.object({
    campaignId: z.string().nullable().default(null),
    asin:       z.string().nullable().default(null),
    type:       z.string().default('other'),
    message:    z.string().default(''),
  })).default([]),
});

/**
 * Only NaN gets the conservative fallback: it has no position on the number line, so
 * there is nothing to clamp it toward. Infinity does have one — Math.min/max place it at
 * the appropriate bound — and treating it as "unset" would quietly turn an absurdly large
 * model value into the safest possible one, hiding the very drift a clamp should expose.
 */
export function clamp(n: number, min: number, max: number): number {
  if (Number.isNaN(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/**
 * Strips a markdown code fence off a model reply.
 *
 * This lives here rather than inside the provider because a fenced reply is a normal,
 * expected thing for a model to do, and burying the handling in an untested provider
 * internal is how it stops being verifiable. Here it is one pure function with tests.
 */
export function stripJsonFences(raw: string): string {
  let out = raw.trim();
  out = out.replace(/^```(?:json)?\s*/i, '');
  out = out.replace(/```\s*$/,'');
  return out.trim();
}

/**
 * Accepts either an already-parsed object or a raw string, so a provider with enforced
 * structured output and one without both land in the same place.
 */
export function parsePlan(
  raw: unknown,
): { ok: true; plan: AutopilotPlan } | { ok: false; error: string } {
  let candidate: unknown = raw;

  if (typeof raw === 'string') {
    const text = stripJsonFences(raw);
    if (!text) return { ok: false, error: 'AI returned an empty response' };
    try {
      candidate = JSON.parse(text);
    } catch {
      return { ok: false, error: `AI response was not valid JSON: ${text.slice(0, 200)}` };
    }
  }

  const parsed = AutopilotPlanSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.join('.') || 'plan';
    return { ok: false, error: `Plan failed schema validation at ${where}: ${first?.message ?? 'unknown'}` };
  }

  return { ok: true, plan: parsed.data as AutopilotPlan };
}

export function normalizeAdType(raw: unknown): AdType | null {
  const v = String(raw ?? '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (v === 'SPONSORED_PRODUCTS' || v === 'SPONSORED_BRANDS' || v === 'SPONSORED_DISPLAY') {
    return v;
  }
  return null;
}

/**
 * Validates the seller's own settings. Separate from plan validation because bad settings
 * must be refused at the API boundary, long before a plan is ever generated from them.
 */
export function validateSettings(
  s: Pick<AutopilotSettings, 'target_acos' | 'bid_floor' | 'bid_ceiling' | 'break_even_acos'>,
  limits: BidLimits = { currency: null, minBid: null, decimals: 2 },
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];

  // PERCENT. The upper bound is loose on purpose — a launch campaign legitimately runs at
  // 200% ACoS — but a value over 1000 is almost always a fraction/percent mix-up.
  if (!Number.isFinite(s.target_acos ?? NaN) || (s.target_acos ?? 0) <= 0) {
    errors.push('A valid Target ACoS is required (a percentage, e.g. 30 for 30%).');
  } else if ((s.target_acos ?? 0) > 1000) {
    errors.push('Target ACoS looks wrong, it is a percentage (30 means 30%), not a fraction.');
  }

  if (s.break_even_acos != null && (!Number.isFinite(s.break_even_acos) || s.break_even_acos <= 0)) {
    errors.push('Break-even ACoS must be a positive percentage when supplied.');
  }

  // Null here means the seller has not filled the field in — the form leaves both blank on
  // purpose, because nothing should pick the bounds on their bids for them. The message
  // below is the same for blank and for nonsense, which is what the seller needs to hear.
  const floor   = s.bid_floor   ?? NaN;
  const ceiling = s.bid_ceiling ?? NaN;

  if (!Number.isFinite(floor) || floor <= 0) {
    errors.push('Bid floor must be greater than zero.');
  }
  if (!Number.isFinite(ceiling) || ceiling <= 0) {
    errors.push('Bid ceiling must be greater than zero.');
  }
  if (Number.isFinite(floor) && Number.isFinite(ceiling) && ceiling <= floor) {
    errors.push('Bid ceiling must be greater than bid floor.');
  }

  // The marketplace's own minimum, in the marketplace's own currency. A floor below it is
  // not a cheap bid — it is a bid Amazon rejects outright, so every adjustment the rule
  // engine derived from it would fail at the API and the seller would see nothing happen.
  // `minBid` is null only where the currency is unknown; there we check nothing further
  // rather than judge the figure against someone else's money.
  const unit = limits.currency ? `${limits.currency} ` : '';
  if (limits.minBid != null && Number.isFinite(floor) && floor > 0 && floor < limits.minBid) {
    errors.push(`Bid floor must be at least ${unit}${limits.minBid} on this marketplace.`);
  }
  if (limits.minBid != null && Number.isFinite(ceiling) && ceiling > 0 && ceiling < limits.minBid) {
    errors.push(`Bid ceiling must be at least ${unit}${limits.minBid} on this marketplace.`);
  }

  // Currencies with no minor unit (JPY). A fractional yen is not a bid Amazon accepts.
  if (limits.decimals === 0) {
    if (Number.isFinite(floor) && !Number.isInteger(floor)) {
      errors.push(`Bid floor must be a whole number of ${limits.currency ?? 'units'}.`);
    }
    if (Number.isFinite(ceiling) && !Number.isInteger(ceiling)) {
      errors.push(`Bid ceiling must be a whole number of ${limits.currency ?? 'units'}.`);
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * The main entry point. Returns the surviving plan plus a complete record of what was
 * dropped, truncated or clamped and why.
 *
 * Two failures reject the WHOLE plan rather than an individual assignment, because they
 * mean the plan cannot be trusted at all: a schema failure, and a floor/ceiling inversion
 * (which would otherwise be written onto every sub-rule as min_bid > max_bid).
 */
export function validatePlan(raw: unknown, ctx: GuardContext): GuardResult {
  const rejections: Rejection[] = [];

  const parsed = parsePlan(raw);
  if (!parsed.ok) {
    return {
      ok: false,
      plan: null,
      rejections: [{ code: 'SCHEMA_INVALID', detail: parsed.error }],
    };
  }

  if (!(ctx.bidCeiling > ctx.bidFloor)) {
    return {
      ok: false,
      plan: null,
      rejections: [{
        code: 'SETTINGS_INVALID',
        field: 'bid_ceiling',
        detail: `Bid ceiling (${ctx.bidCeiling}) must be greater than bid floor (${ctx.bidFloor}).`,
      }],
    };
  }

  const plan = parsed.plan;
  const byId = new Map(ctx.campaigns.map((c) => [c.campaignId, c]));
  const excluded = new Set(ctx.excludedCampaignIds);
  const manuallyManaged = new Set(ctx.manuallyManagedCampaignIds ?? []);
  const ruleManaged = new Set(ctx.ruleManagedCampaignIds ?? []);
  const churnWindowSec = (ctx.churnWindowDays ?? DEFAULT_CHURN_WINDOW_DAYS) * SECONDS_PER_DAY;

  const seen = new Set<string>();
  const kept: AutopilotPlan['assignments'] = [];

  for (const a of plan.assignments) {
    const campaign = byId.get(a.campaignId);
    if (!campaign) {
      rejections.push({ code: 'UNKNOWN_CAMPAIGN', campaignId: a.campaignId, detail: 'Campaign is not in the snapshot.' });
      continue;
    }
    if (excluded.has(a.campaignId)) {
      rejections.push({ code: 'CAMPAIGN_EXCLUDED', campaignId: a.campaignId, detail: 'Campaign is on the seller exclusion list.' });
      continue;
    }

    // A strategy the seller applied by hand outranks a weekly guess. Overriding it would
    // mean two strategies competing over the same keywords, and would undo a decision
    // someone made deliberately — without telling them.
    if (manuallyManaged.has(a.campaignId)) {
      rejections.push({
        code: 'CAMPAIGN_MANUALLY_MANAGED',
        campaignId: a.campaignId,
        detail: 'Campaign already has a strategy you applied yourself; Autopilot left it alone.',
      });
      continue;
    }

    // One strategy per lever: a Rule Book bid rule the seller switched on sets this campaign's
    // bids. Autopilot does not override it, and does not take the campaign out of the rule.
    if (ruleManaged.has(a.campaignId)) {
      rejections.push({
        code: 'CAMPAIGN_RULE_MANAGED',
        campaignId: a.campaignId,
        detail: 'A Rule Book bid rule you switched on sets this campaign\'s bids; Autopilot left it alone.',
      });
      continue;
    }

    // Enforced HERE and not only in the fallback planner. The guard is the authoritative
    // layer; leaving this to the fallback alone meant the AI path could create strategies
    // the rule-based path was forbidden from creating — a master rule and its sub-rules for
    // a campaign that will never bid again.
    if (campaign.state !== 'ENABLED') {
      rejections.push({
        code: 'CAMPAIGN_NOT_ELIGIBLE',
        campaignId: a.campaignId,
        detail: `Campaign is ${campaign.state}; a strategy on it could never run.`,
      });
      continue;
    }

    const preset = getPresetByKey(a.presetKey);
    if (!preset) {
      rejections.push({ code: 'UNKNOWN_PRESET', campaignId: a.campaignId, detail: `Unknown preset "${a.presetKey}".` });
      continue;
    }

    // Presets are ad-type specific and the catalog is authoritative. Note the known limit:
    // sb_video_grow and sb_grow_the_brand both declare SPONSORED_BRANDS, so this check
    // cannot tell a Video campaign from a Product Collection one. The prompt steers that;
    // nothing enforces it.
    const presetAdType = preset.adType ?? 'SPONSORED_PRODUCTS';
    if (presetAdType !== campaign.adType) {
      rejections.push({
        code: 'AD_TYPE_MISMATCH',
        campaignId: a.campaignId,
        detail: `Preset "${a.presetKey}" is ${presetAdType} but the campaign is ${campaign.adType}.`,
      });
      continue;
    }

    if (preset.needsBreakEven && !(Number.isFinite(ctx.breakEvenAcos ?? NaN) && (ctx.breakEvenAcos ?? 0) > 0)) {
      rejections.push({
        code: 'BREAK_EVEN_REQUIRED',
        campaignId: a.campaignId,
        detail: `Preset "${a.presetKey}" needs a break-even ACoS, which this account has not set.`,
      });
      continue;
    }

    if (seen.has(a.campaignId)) {
      rejections.push({ code: 'DUPLICATE_CAMPAIGN', campaignId: a.campaignId, detail: 'Campaign already assigned earlier in this plan.' });
      continue;
    }

    // Churn guard. Without it a borderline campaign flips between maintain_acos and
    // reduce_acos week after week, and every flip resets its bids — so no strategy is
    // ever given long enough to be judged on results.
    const current = campaign.currentPresetKey;
    const appliedAt = campaign.currentPresetAppliedAt;
    if (
      current && current !== a.presetKey &&
      appliedAt != null && (ctx.now - appliedAt) < churnWindowSec
    ) {
      const daysAgo = Math.floor((ctx.now - appliedAt) / SECONDS_PER_DAY);
      rejections.push({
        code: 'CHURN_GUARD',
        campaignId: a.campaignId,
        detail: `Strategy changed to "${current}" ${daysAgo}d ago; too soon to switch to "${a.presetKey}".`,
      });
      continue;
    }

    // ── semantic check, last: the shape is valid, but is the judgement? ──
    //
    // On a contradiction the assignment is SUBSTITUTED with the deterministic choice, not
    // dropped. Dropping would leave the campaign unmanaged, which is a worse outcome than
    // the thresholds' own answer — and the thresholds are the floor this feature promises
    // never to fall below.
    // Prompt v2: a locked campaign (changed outside Autopilot, protected, not to be
    // advertised, or still being measured) is left out of the plan, whatever was proposed.
    if (campaign.locked) {
      rejections.push({ code: 'CAMPAIGN_LOCKED', campaignId: a.campaignId, detail: `Locked (${campaign.locked}): left as it is.` });
      continue;
    }

    const rowTarget = campaign.targetAcos ?? ctx.targetAcos;
    const contradiction = contradictsMetrics(a.presetKey, campaign, rowTarget);
    if (contradiction) {
      const fallback = campaign.fallbackPresetKey;
      const usable = fallback
        && fallback !== a.presetKey
        && getPresetByKey(fallback)
        && (getPresetByKey(fallback)?.adType ?? 'SPONSORED_PRODUCTS') === campaign.adType
        && !contradictsMetrics(fallback, campaign, rowTarget);

      rejections.push({
        code: 'CONTRADICTS_METRICS',
        campaignId: a.campaignId,
        detail: usable
          ? `"${a.presetKey}" contradicts the numbers - ${contradiction} Replaced with "${fallback}".`
          : `"${a.presetKey}" contradicts the numbers - ${contradiction} No safe alternative, so the campaign was left alone.`,
      });

      if (!usable) continue;
      seen.add(a.campaignId);
      kept.push({
        campaignId: a.campaignId,
        presetKey: fallback as string,
        reason: contradiction.slice(0, MAX_REASON_LENGTH),
        confidence: 'medium',
      });
      continue;
    }

    seen.add(a.campaignId);
    kept.push({ ...a, reason: String(a.reason ?? '').slice(0, MAX_REASON_LENGTH) });
  }

  // ── coverage pass ──────────────────────────────────────────────────────────────────
  //
  // The model is only ever shown the top MAX_PROMPT_CAMPAIGNS campaigns by spend, so on a
  // large account everything below that line used to get nothing at all — no strategy, no
  // bid management, silently. Autopilot is meant to run the advertising, not the richest
  // slice of it.
  //
  // So every eligible campaign the plan left out gets the DETERMINISTIC choice here. That
  // costs no tokens and no API call: fallbackPresetKey was already computed for each
  // campaign when the context was built.
  //
  // The skips below mirror the loop above exactly, and deliberately raise no rejections: a
  // rejection records something that was PROPOSED and refused, and nothing here was ever
  // proposed. A campaign with no safe deterministic answer is simply left alone.
  const leverTargets = new Set(ctx.levers
    ? [...(plan.budget_changes ?? []), ...(plan.placement_changes ?? [])].map((x) => x.campaignId)
    : []);
  if (ctx.fillCoverage) {
    for (const c of ctx.campaigns) {
      if (seen.has(c.campaignId)) continue;
      if (excluded.has(c.campaignId)) continue;
      if (manuallyManaged.has(c.campaignId)) continue;
      if (ruleManaged.has(c.campaignId)) continue;
      if (c.locked) continue;
      // Prompt v2 Phase 2: the planner chose a budget or placement change for this campaign
      // instead of a new strategy; filling one in would make that change unmeasurable (and
      // the lever check would drop it).
      if (leverTargets.has(c.campaignId)) continue;
      if (c.state !== 'ENABLED') continue;

      const key = c.fallbackPresetKey;
      if (!key) continue;                       // not enough signal to act on

      const preset = getPresetByKey(key);
      if (!preset) continue;
      if ((preset.adType ?? 'SPONSORED_PRODUCTS') !== c.adType) continue;
      if (preset.needsBreakEven && !(Number.isFinite(ctx.breakEvenAcos ?? NaN) && (ctx.breakEvenAcos ?? 0) > 0)) continue;

      // Same churn rule as above: a strategy must be given time to work before it is
      // replaced, and that applies just as much to a change nobody asked for.
      if (
        c.currentPresetKey && c.currentPresetKey !== key &&
        c.currentPresetAppliedAt != null && (ctx.now - c.currentPresetAppliedAt) < churnWindowSec
      ) continue;

      seen.add(c.campaignId);
      kept.push({
        campaignId: c.campaignId,
        presetKey:  key,
        reason:     'Covered by the deterministic planner, outside the set the model was shown.',
        confidence: 'medium',
        source:     'rule_based',
      });
    }
  }

  // Cap AFTER filtering, so rejected assignments do not consume the budget.
  let capped = kept;
  if (kept.length > ctx.maxActionsPerRun) {
    capped = kept.slice(0, ctx.maxActionsPerRun);
    rejections.push({
      code: 'ACTION_CAP',
      detail: `Plan proposed ${kept.length} assignments; capped at ${ctx.maxActionsPerRun}. ${kept.length - ctx.maxActionsPerRun} dropped.`,
    });
  }

  const harvesting = { ...plan.harvesting };
  const negation   = { ...plan.negation };

  const clampField = (
    value: number,
    key: keyof typeof PLAN_BOUNDS,
  ): number => {
    const [min, max] = PLAN_BOUNDS[key];
    const next = clamp(value, min, max);
    if (next !== value) {
      rejections.push({
        code: 'VALUE_CLAMPED',
        field: key,
        detail: `${key} was ${value}; clamped to ${next} (allowed ${min}–${max}).`,
      });
    }
    return next;
  };

  harvesting.minClicks       = clampField(harvesting.minClicks, 'harvesting.minClicks');
  harvesting.maxAcosMultiple = clampField(harvesting.maxAcosMultiple, 'harvesting.maxAcosMultiple');
  negation.minClicksNoSale   = clampField(negation.minClicksNoSale, 'negation.minClicksNoSale');

  // Harvesting may only target campaigns the planner actually saw, and only live ones —
  // harvesting a keyword into a paused campaign spends the API call for nothing.
  const eligibleHarvest = (id: string) => byId.has(id) && !excluded.has(id) && byId.get(id)?.state === 'ENABLED' && !byId.get(id)?.locked;
  const unknownHarvest = harvesting.campaignIds.filter((id) => !eligibleHarvest(id));
  if (unknownHarvest.length) {
    for (const id of unknownHarvest) {
      rejections.push({ code: 'UNKNOWN_CAMPAIGN', campaignId: id, detail: 'Harvesting target is not an eligible campaign.' });
    }
    harvesting.campaignIds = harvesting.campaignIds.filter(eligibleHarvest);
  }

  // Prompt v2 Phase 2: budget moves, placement changes and new campaigns, checked against the
  // final assignments (one change per campaign) and the account's mode, steps and budget.
  const strategyChanged = new Set(capped.filter((a) => a.presetKey !== byId.get(a.campaignId)?.currentPresetKey).map((a) => a.campaignId));
  const levers = ctx.levers
    ? validateLevers(plan, new Map(ctx.campaigns.map((c) => [c.campaignId, {
      campaignId: c.campaignId, adType: c.adType, state: c.state, dailyBudget: c.dailyBudget ?? 0,
      locked: c.locked ?? null, strategyChanged: strategyChanged.has(c.campaignId), placements: c.placements ?? {},
    }])), ctx.levers)
    : { budget_changes: [], placement_changes: [], new_campaigns: [], rejections: [] as Rejection[] };
  if (!ctx.levers) {
    const n = (plan.budget_changes?.length ?? 0) + (plan.placement_changes?.length ?? 0) + (plan.new_campaigns?.length ?? 0);
    if (n) rejections.push({ code: 'LEVER_OFF', detail: `${n} budget / placement / new campaign item(s) dropped: no lever is available for this plan.` });
  }
  rejections.push(...levers.rejections);

  return {
    ok: true,
    plan: {
      summary: plan.summary,
      assignments: capped,
      harvesting,
      negation,
      notes: plan.notes,
      // Prompt v2 flags: kept only for campaigns the planner saw (or none), at most MAX_FLAGS,
      // messages trimmed. A flag changes nothing; it is for a person to read.
      flags: (plan.flags ?? [])
        .filter((f) => f.message.trim() && (!f.campaignId || byId.has(f.campaignId)))
        .slice(0, MAX_FLAGS)
        .map((f) => ({ ...f, message: f.message.trim().slice(0, MAX_REASON_LENGTH * 2) })),
      budget_changes: levers.budget_changes.map((b) => ({ ...b, oldDailyBudget: byId.get(b.campaignId)?.dailyBudget ?? undefined })),
      placement_changes: levers.placement_changes,
      new_campaigns: levers.new_campaigns,
    },
    rejections,
  };
}

/**
 * One account's Autopilot state for the admin list, from its marketplaces' settings: on in
 * any marketplace wins ('auto' over 'suggest'), else 'paused' when set up but paused, else
 * null. Pure, for the tests.
 */
export function autopilotAdminStatus(settings: Array<{ mode?: string | null; paused_at?: number | null }>): 'auto' | 'suggest' | 'paused' | null {
  const set = settings.filter((s) => s.mode === 'auto' || s.mode === 'suggest');
  const live = set.filter((s) => s.paused_at == null);
  if (live.some((s) => s.mode === 'auto')) return 'auto';
  if (live.length) return 'suggest';
  return set.length ? 'paused' : null;
}

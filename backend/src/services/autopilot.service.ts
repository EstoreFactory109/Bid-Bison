/**
 * autopilot.service.ts — every Autopilot decision lives here.
 *
 * Layering, following first-analysis-email.{service,worker}.ts:
 *   repository → SQL for the two autopilot tables only
 *   service    → THIS FILE: readiness, snapshot assembly, the AI call and its fallback
 *                ladder, guard invocation, supersede-then-apply ordering, plan bookkeeping
 *   worker     → one await into here
 *   util       → pure functions (guard, prompt)
 *
 * UNITS: every ACoS is PERCENT (30 = 30%), matching the engine's (cost/sales)*100.
 * Bid floor/ceiling are currency.
 *
 * The one rule that governs the whole file: the AI writes CONFIGURATION, never actions.
 * Nothing here talks to Amazon. Strategies are created through rulePresetService, exactly
 * as a human using the AI Strategies screen would create them, and the existing rule
 * engine remains the only thing that writes a bid.
 */

import { userManagementRepository } from '../repositories/user-management.repository.js';
import { invalidateAdminUsersList } from '../utils/cache.util.js';
import { autopilotRepository, type AutopilotPlanRow } from '../repositories/autopilot.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { HARVEST_RULE_NAME, HARVEST_RULE_NAMES, NEGATE_IN_SOURCE_CAMPAIGN, nameInClause } from '../constants/automation-rule-names.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { activeBidRuleCampaigns, removeFromStrategy, rulePresetService } from './rule-preset.service.js';
import { safeJson } from '../utils/json.util.js';
import { aiProvider } from '../lib/ai-provider.js';
import { autopilotQueue, ruleEvaluationQueue } from '../lib/queue.js';
import { parsePlan, raisesStoppedFrom, validatePlan, validateSettings, normalizeAdType } from '../utils/autopilot-guard.util.js';
import type { LeverContext } from '../utils/autopilot-levers.util.js';
import { autopilotLeversService, type LeverOutcome } from './autopilot-levers.service.js';
import { minDailyBudget } from '../utils/bid-limits.util.js';
import type { AiMessage } from '../types/advertising.types.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { buildAutopilotBatches, buildFallbackPlan, fallbackPresetFor, mergeBatchPlans } from '../utils/autopilot-prompt.util.js';
import { getPresetByKey } from '../config/rule-presets.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import { lifecycleActivationService } from './lifecycle-activation.service.js';
import { daypartingAutopilotService } from './dayparting-autopilot.service.js';
import {
  BREAKER_GRACE_AFTER_RESUME_DAYS, BREAKER_MIN_CAMPAIGN_AGE_DAYS, autopilotAdminStatus, breakerLevel, nextSafety,
  safetyClearsAt, safetyMarkOf, isBreakerPause, type BreakerVerdict, type SafetyStep,
} from '../utils/autopilot-guard.util.js';
import { queueAutopilotNotice } from '../queues/email-sequence.queue.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { KpiSnapshot } from '../types/advertising.types.js';
import type {
  AutopilotSettings,
  AutopilotSnapshot,
  AutopilotCampaignSnapshot,
  AutopilotPlan,
  AdType,
  GuardContext,
  GuardResult,
  PlanTrigger,
  PlanSource,
  PlanStatus,
  Rejection,
  SafetyDetail,
} from '../types/autopilot.types.js';
import { nowSec, ymd } from '../utils/time.util.js';
import { round1 } from '../utils/number.util.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { wasteNegativeMinClicks } from '../utils/harvest-campaign.util.js';

const SECONDS_PER_DAY = 86_400;

/**
 * Output cap for a plan. A 60-campaign plan is roughly 60 assignments of ~40 tokens plus a
 * summary and notes, so 4k was close enough to the edge that a verbose model would be cut
 * mid-JSON — which reads as an invalid plan and silently demotes the account to the
 * rule-based planner. Output tokens are billed only when generated, so headroom is free.
 */
const PLAN_MAX_TOKENS = 12_000;

/**
 * Zero, not the provider default.
 *
 * OpenAI defaults to 1.0 — maximum variation — and this is a classification task over
 * numbers, where variation is only a source of error. Left unset, the first real plan for a
 * live account came back assigning `reduce_acos` to campaigns at 9.6% and 6.7% ACoS against
 * a 25% target, with reasoning that called 6.7% "high". Same prompt, same data, a different
 * answer each run is not judgement; it is noise.
 */
const PLAN_TEMPERATURE = 0;

/**
 * While a brand-new account's reports are still arriving, a plan finds nothing to plan on.
 * It is retried every few hours instead of waiting a week for the next weekly slot — that
 * week of silence is exactly what made a seller ask "did Autopilot even start?".
 */
export const NO_DATA_RETRY_HOURS = 6;
/** 28 × 6h = 7 days, after which the weekly slot takes over. */
export const NO_DATA_MAX_ATTEMPTS = 28;
export const NO_DATA_ERROR = 'NO_DATA: Waiting for your Amazon advertising data to arrive.';

// normalizeAsins lives in utils/autopilot-goal.util.ts (pure); re-exported here for existing importers.
import { DEFAULT_MAX_STEP_PCT, goalProblems, normalizeAsins, normalizeGoalInput } from '../utils/autopilot-goal.util.js';
import { buildV2Context } from './autopilot-context.service.js';
import { autopilotWasteGuardService } from './autopilot-waste-guard.service.js';
import { autopilotApprovalService } from './autopilot-approval.service.js';
export { normalizeAsins };

/** The account's last 30 days, for the default bid ceiling (autopilotService.bidStats). */
export interface AccountBidStats {
  cpc: number | null;
  /** Ad sales per order. */
  orderValue: number | null;
  /** Orders per click (0..1). */
  cvr: number | null;
  orders: number;
}

/** Orders needed before the ceiling is worked out from order value and conversion rate. */
export const CEILING_MIN_ORDERS = 10;

/**
 * Bid limits a seller who only gave a target ACoS gets: the marketplace minimum as the floor,
 * and as the ceiling the most a click may cost at the target, order value x target ACoS x
 * conversion rate (ad expert, Nov 2026: the average CPC mixes cheap and expensive keywords).
 * With fewer than CEILING_MIN_ORDERS orders, or no target, three times the average cost per
 * click. Never below ten floors, so a brand-new account still gets room to bid. A bare number
 * is read as the average CPC. Pure, for the tests.
 */
export function defaultBidLimits(
  stats: AccountBidStats | number | null,
  limits: { minBid: number | null; decimals: number },
  targetAcos?: number | null,
): { bid_floor: number; bid_ceiling: number } {
  const s: AccountBidStats = typeof stats === 'number' || stats == null
    ? { cpc: stats ?? null, orderValue: null, cvr: null, orders: 0 }
    : stats;
  const floor = limits.minBid ?? 0.02;
  const f = 10 ** limits.decimals;
  const affordable = s.orders >= CEILING_MIN_ORDERS && s.orderValue != null && s.orderValue > 0
    && s.cvr != null && s.cvr > 0 && targetAcos != null && targetAcos > 0
    ? s.orderValue * (targetAcos / 100) * s.cvr
    : 0;
  const fromCpc = s.cpc != null && s.cpc > 0 ? s.cpc * 3 : 0;
  const ceiling = Math.max(affordable > 0 ? affordable : fromCpc, floor * 10);
  return { bid_floor: floor, bid_ceiling: Math.round(ceiling * f) / f };
}

/** The tenant DB, in the { dbName } shape this service passes around. */
async function requireDb(userId: string): Promise<{ dbName: string }> {
  return { dbName: await requireTenantDbName(userId) };
}

/** A window of `days` ending yesterday, offset back by `endingDaysAgo`. */
export function dateWindow(now: number, days: number, endingDaysAgo = 1): { start: string; end: string } {
  const end = new Date((now - endingDaysAgo * SECONDS_PER_DAY) * 1000);
  const start = new Date(end.getTime() - (days - 1) * SECONDS_PER_DAY * 1000);
  return { start: ymd(start), end: ymd(end) };
}

function rowToKpi(r: RowDataPacket): KpiSnapshot {
  return {
    impressions: Number(r['impressions'] ?? 0),
    clicks:      Number(r['clicks'] ?? 0),
    spend:       Number(r['spend'] ?? 0),
    sales:       Number(r['sales'] ?? 0),
    orders:      Number(r['orders'] ?? 0),
    acos:        Number(r['acos'] ?? 0),
    roas:        Number(r['roas'] ?? 0),
    cpc:         Number(r['cpc'] ?? 0),
    ctr:         Number(r['ctr'] ?? 0),
    cvr:         Number(r['cvr'] ?? 0),
  };
}

const EMPTY_KPI: KpiSnapshot = {
  impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0, acos: 0, roas: 0, cpc: 0, ctr: 0, cvr: 0,
};

export function sumKpi(list: KpiSnapshot[]): KpiSnapshot {
  const t = list.reduce((acc, k) => ({
    ...acc,
    impressions: acc.impressions + k.impressions,
    clicks:      acc.clicks + k.clicks,
    spend:       acc.spend + k.spend,
    sales:       acc.sales + k.sales,
    orders:      acc.orders + k.orders,
  }), { ...EMPTY_KPI });

  // Derived figures must be recomputed from the totals, never averaged from the parts —
  // averaging per-campaign ACoS weights a $2 campaign the same as a $2,000 one.
  t.acos = t.sales > 0 ? (t.spend / t.sales) * 100 : 0;
  t.roas = t.spend > 0 ? t.sales / t.spend : 0;
  t.cpc  = t.clicks > 0 ? t.spend / t.clicks : 0;
  t.ctr  = t.impressions > 0 ? (t.clicks / t.impressions) * 100 : 0;
  t.cvr  = t.clicks > 0 ? (t.orders / t.clicks) * 100 : 0;
  return t;
}

/** Flattens the repository's {sp,sb,sd} buckets — the bucket IS the ad type. */
export function flattenBuckets(
  buckets: { sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] },
): Map<string, { adType: AdType; name: string; kpi: KpiSnapshot }> {
  const out = new Map<string, { adType: AdType; name: string; kpi: KpiSnapshot }>();
  const add = (rows: RowDataPacket[], adType: AdType) => {
    for (const r of rows) {
      const id = String(r['campaign_id'] ?? '');
      if (!id) continue;
      out.set(id, { adType, name: String(r['campaign_name'] ?? id), kpi: rowToKpi(r) });
    }
  };
  add(buckets.sp, 'SPONSORED_PRODUCTS');
  add(buckets.sb, 'SPONSORED_BRANDS');
  add(buckets.sd, 'SPONSORED_DISPLAY');
  return out;
}

/**
 * Days since the campaign started, or null when we genuinely do not know.
 *
 * Null rather than 0 on purpose. A campaign missing from all_campaign_list (sync lag, or a
 * row with no start_date) previously read as "0 days old", which the new_launch branch of
 * the fallback planner treats as a brand-new campaign to be nursed rather than trimmed. A
 * long-running campaign quietly bleeding money would have been protected by the very rule
 * meant to protect launches. Unknown must not masquerade as young.
 */
function ageDaysFrom(startDate: unknown, now: number): number | null {
  if (!startDate) return null;
  const parsed = Date.parse(String(startDate));
  if (Number.isNaN(parsed)) return null;
  const days = Math.floor((now * 1000 - parsed) / (SECONDS_PER_DAY * 1000));
  return days > 0 ? days : 0;
}

/**
 * Settings that carry the two numbers Autopilot cannot plan without.
 *
 * `bid_floor` and `bid_ceiling` are nullable in the table because "not configured yet" is a
 * real state — the seller enters them, nothing invents them. Everything on the planning
 * path needs them present, so the check happens once, at the entry points, and the rest of
 * the path is typed against a shape where they cannot be null.
 */
export type RunnableSettings = AutopilotSettings & { bid_floor: number; bid_ceiling: number };

export function assertRunnable(s: AutopilotSettings): asserts s is RunnableSettings {
  if (s.bid_floor == null || s.bid_ceiling == null) {
    throw new Error('Autopilot needs a bid floor and a bid ceiling before it can plan.');
  }
}

/**
 * Flips the status of a master Autopilot created, whichever kind it is.
 *
 * rulePresetService.setStrategyStatus refuses anything that is not an AI-Strategy master —
 * a deliberate guard so the strategy endpoints can never touch a seller's hand-made rule.
 * But Autopilot now also owns a `search_term` master for keyword harvesting, which that
 * guard would reject, so staging it INACTIVE and never being able to turn it on again is
 * exactly what would have happened.
 *
 * Ownership is already established by the caller: every id passed here came out of
 * autopilot_plans.applied_master_ids, which is a stronger claim than rule_mode anyway.
 */
async function setOwnMasterStatus(
  userId: string,
  dbName: string,
  masterId: number,
  status: 'ACTIVE' | 'INACTIVE',
): Promise<void> {
  // The lookup is an optimisation, not a gate. If it fails — or the repository has nothing
  // to say about this id — fall through to the strategy path, which is what every one of
  // these ids was before harvesting existed.
  let ruleType = '';
  try {
    const found = await advertisingRepository.getMasterRuleById(dbName, masterId);
    ruleType = String((found?.master as Record<string, unknown> | null | undefined)?.['rule_type'] ?? '');
  } catch {
    ruleType = '';
  }

  if (ruleType === 'search_term') {
    await advertisingRepository.updateRuleStatus(dbName, masterId, status);
    return;
  }
  await rulePresetService.setStrategyStatus(userId, masterId, status, { internal: true });
}

/** Campaign id -> Rule Book bid rule name; unreadable = none (logged), so planning goes on. */
async function ruleBookBidCampaigns(dbName: string, marketplaceId: string): Promise<Map<string, string>> {
  return activeBidRuleCampaigns(dbName, marketplaceId).catch((err: unknown) => {
    logger.warn(`autopilot: Rule Book bid rules not read marketplace=${marketplaceId} db=${dbName}: ${err instanceof Error ? err.message : String(err)}`);
    return new Map<string, string>();
  });
}

/**
 * One strategy per lever, at activation: Autopilot's own strategies give up every campaign a
 * switched-on Rule Book bid rule of the seller's sets (a rule switched on after the plan was
 * made). Autopilot never overrides the seller's rule and never edits it. Recorded in the diary
 * (`left_out_rule_book`). Returns the strategies left with no campaign, which stay off.
 */
async function leaveRuleBookCampaignsOut(
  dbName: string, marketplaceId: string, masterIds: number[], planId: number,
): Promise<Set<number>> {
  const emptied = new Set<number>();
  const ruled = await ruleBookBidCampaigns(dbName, marketplaceId);
  if (!ruled.size || !masterIds.length) return emptied;
  const left: Array<{ id: string; name: string; rule: string }> = [];
  for (const masterId of masterIds) {
    try {
      const { master } = await advertisingRepository.getMasterRuleById(dbName, Number(masterId));
      if (!master) continue;
      const m = master as Record<string, unknown>;
      const list = safeJson<Record<string, string>>(m['campaign_list'], {});
      const ids = Object.keys(list).filter((id) => ruled.has(id));
      if (!ids.length) continue;
      const out = await removeFromStrategy(dbName, {
        id: Number(masterId), name: String(m['name'] ?? ''), campaign_list: list, description: m['description'],
      }, ids);
      if (!Object.keys(out.next).length) emptied.add(Number(masterId));
      for (const id of ids) left.push({ id, name: list[id] || id, rule: ruled.get(id) ?? '' });
    } catch (err) {
      logger.warn(`autopilot: could not leave Rule Book campaigns out of master=${masterId} plan=${planId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (left.length) {
    const rules = [...new Set(left.map((l) => `"${l.rule}"`))].slice(0, 3).join(', ');
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'left_out_rule_book', plan_id: planId,
      detail: { campaigns: left },
      message: `Autopilot left ${left.length} campaign(s) alone because your Rule Book bid rule ${rules} sets their bids. ` +
        'To let Autopilot set them, switch the rule off or take those campaigns out of it.',
    });
    logger.info(`autopilot: left ${left.length} Rule Book campaign(s) out of plan=${planId} marketplace=${marketplaceId} emptied=${[...emptied].join(',') || '-'}`);
  }
  return emptied;
}

// The name Autopilot's own harvesting rule carries, so it can find and update its own, plus
// the legacy name rules written before the "(by Bid Bison AI)" suffix still hold. See
// constants/automation-rule-names.ts for why the lookup has to accept both.

/**
 * Creates or updates Autopilot's single `search_term` rule for a marketplace.
 *
 * Matched by NAME rather than by a stored id: the id would have to live on a settings row
 * that a tenant restore or a manual delete can disagree with, and a dangling id silently
 * creates a second rule doing the same job. The name is what the seller sees in the
 * Keyword Harvesting page, so a mismatch is visible rather than silent.
 */
async function upsertHarvestRule(
  dbName: string,
  marketplaceId: string,
  cfg: {
    activate: boolean;
    campaignList: Record<string, string>;
    criteria: Array<Record<string, unknown>>;
    negativeCriteria: Array<Record<string, unknown>>;
    negTargets: string[];
    negMatch: string;
  },
): Promise<number | null> {
  // Nothing to harvest and nothing to block: writing the rule would put a row in the
  // seller's list that can never do anything. Blocking alone is a valid rule.
  if (!cfg.criteria.length && !cfg.negativeCriteria.length) return null;

  const pool = getTenantPool(dbName);
  const ts = nowSec();
  const status = cfg.activate ? 'ACTIVE' : 'INACTIVE';

  const names = nameInClause(HARVEST_RULE_NAMES);
  const [found] = await pool.query<RowDataPacket[]>(
    `SELECT id, name FROM master_rule_data
      WHERE rule_type = 'search_term' AND marketplace_id = ? AND ${names.sql} AND deleted_at IS NULL
      LIMIT 1`,
    [marketplaceId, ...names.params],
  );
  const foundRow = (found as RowDataPacket[])[0];
  let masterId = Number(foundRow?.['id'] ?? 0);

  if (masterId) {
    // Renamed in place when it is still carrying the old name, so existing accounts pick up
    // the "(by Bid Bison AI)" mark on their next plan instead of needing a migration — and
    // so the seller stops seeing two different names for the same thing across accounts.
    const needsRename = String(foundRow?.['name'] ?? '') !== HARVEST_RULE_NAME;
    await pool.query(
      needsRename
        ? `UPDATE master_rule_data SET name = ?, rule_status = ?, rule_mode = 'auto-run', updated_at = ? WHERE id = ?`
        : `UPDATE master_rule_data SET rule_status = ?, rule_mode = 'auto-run', updated_at = ? WHERE id = ?`,
      needsRename ? [HARVEST_RULE_NAME, status, ts, masterId] : [status, ts, masterId],
    );
    if (needsRename) {
      await pool.query(
        `UPDATE rule_management SET rule_name = ?, updated_at = ? WHERE master_rule_id = ?`,
        [HARVEST_RULE_NAME, ts, masterId],
      ).catch(() => null);
    }
  } else {
    const [ins] = await pool.query<ResultSetHeader>(
      // No advertising_type column on master_rule_data — the UI sends that field to the
      // rule API, which drops it. Writing it in raw SQL fails with Unknown column.
      `INSERT INTO master_rule_data
         (name, rule_type, rule_mode, rule_status, schedule_type,
          marketplace_id, campaign_list, created_at, updated_at)
       VALUES (?, 'search_term', 'auto-run', ?, 'daily', ?, '{}', ?, ?)`,
      [HARVEST_RULE_NAME, status, marketplaceId, ts, ts],
    );
    masterId = ins.insertId;
  }

  const subValues = [
    JSON.stringify(cfg.campaignList),
    JSON.stringify(cfg.criteria),
    JSON.stringify(cfg.negativeCriteria),
    JSON.stringify(cfg.negTargets),
    JSON.stringify([cfg.negMatch]),
    ts,
  ];

  const [subs] = await pool.query<RowDataPacket[]>(
    `SELECT id FROM rule_management WHERE master_rule_id = ? AND rule_type = 'search_term' LIMIT 1`,
    [masterId],
  );
  const subId = Number((subs as RowDataPacket[])[0]?.['id'] ?? 0);

  if (subId) {
    await pool.query(
      `UPDATE rule_management
          SET campaign_list = ?, criteria = ?, negative_criteria = ?,
              move_to_negative_targeting_ids = ?, move_to_negative_targeting_type = ?,
              updated_at = ?
        WHERE id = ?`,
      [...subValues, subId],
    );
  } else {
    await pool.query(
      `INSERT INTO rule_management
         (master_rule_id, rule_name, rule_type, campaign_list, criteria, negative_criteria,
          move_to_negative_targeting_ids, move_to_negative_targeting_type,
          filtered_by, time_periods, rule_status, marketplace_id, created_at, updated_at)
       VALUES (?, ?, 'search_term', ?, ?, ?, ?, ?, '[]', '[]', 'ACTIVE', ?, ?, ?)`,
      [masterId, HARVEST_RULE_NAME, ...subValues.slice(0, 5), marketplaceId, ts, ts],
    );
  }

  return masterId;
}

/** The GuardContext implied by a snapshot plus the seller's settings. */
export function guardContextFrom(
  snapshot: AutopilotSnapshot,
  settings: RunnableSettings,
  now: number,
  manuallyManaged: string[] = [],
  ruleManaged: string[] = [],
): GuardContext {
  return {
    campaigns: snapshot.campaigns.map((c) => ({
      campaignId:             c.campaignId,
      adType:                 c.adType,
      state:                  c.state,
      currentPresetKey:       c.currentStrategy?.presetKey ?? null,
      currentPresetAppliedAt: c.currentStrategy?.appliedAt ?? null,
      acos:                   c.metrics.acos ?? 0,
      orders:                 c.metrics.orders ?? 0,
      ageDays:                c.ageDays,
      // Computed here, not inside the guard: the guard must not depend on the planner,
      // or the two would be free to disagree about what the deterministic answer is.
      fallbackPresetKey:      fallbackPresetFor(c, c.v2?.target_acos ?? snapshot.settings.targetAcos)?.presetKey ?? null,
      locked:                 c.v2?.locked ?? null,
      ...(c.v2 ? { targetAcos: c.v2.target_acos } : {}),
      dailyBudget:            c.dailyBudget,
      placements:             Object.fromEntries((c.v2?.placements ?? []).map((p) => [p.placement, { clicks: p.clicks, modifier: p.modifier }])),
    })),
    levers:              leverContextFrom(snapshot, settings, now),
    // The goal's effective target (prompt v2); the seller's target ACoS on older snapshots.
    targetAcos:          snapshot.settings.targetAcos,
    excludedCampaignIds: settings.excluded_campaigns,
    manuallyManagedCampaignIds: manuallyManaged,
    ruleManagedCampaignIds: ruleManaged,
    breakEvenAcos:       settings.break_even_acos,
    maxActionsPerRun:    settings.max_actions_per_run,
    // Autopilot manages the whole account. The model only sees the top campaigns by spend,
    // so the guard fills in the deterministic choice for every other live campaign.
    fillCoverage:        true,
    bidFloor:            settings.bid_floor,
    bidCeiling:          settings.bid_ceiling,
    now,
  };
}

/**
 * What the Phase 2 lever checks need, from the snapshot's goal block (prompt v2). Undefined on
 * a snapshot without one, which turns every lever off.
 */
function leverContextFrom(snapshot: AutopilotSnapshot, settings: AutopilotSettings, now: number): LeverContext | undefined {
  const g = snapshot.goal;
  if (!g) return undefined;
  const stockDays = new Map<string, number | null>();
  for (const c of snapshot.campaigns) for (const a of c.v2?.asins ?? []) stockDays.set(a.asin, a.stock_days);
  for (const p of g.uncoveredProducts ?? []) stockDays.set(p.asin, p.stock_days);
  const orphans = new Map<string, { terms: Set<string>; asins: Set<string> }>();
  for (const o of g.orphanWinners ?? []) {
    if (!o.asin) continue;
    const e = orphans.get(o.asin) ?? { terms: new Set<string>(), asins: new Set<string>() };
    if (o.is_asin) e.asins.add(o.term.toUpperCase()); else e.terms.add(o.term.toLowerCase());
    orphans.set(o.asin, e);
  }
  const minBudget = minDailyBudget(snapshot.marketplaceId);
  return {
    mode: g.mode, allowBudget: g.allowBudgetChanges, allowPlacement: g.allowPlacementChanges, allowNew: g.allowNewCampaigns,
    maxBudgetStepPct: g.maxBudgetStepPct ?? DEFAULT_MAX_STEP_PCT, maxPlacementStepPct: g.maxPlacementStepPct ?? DEFAULT_MAX_STEP_PCT,
    growthStepPct: g.growthStepPct, monthlyBudget: g.monthlyBudget, projectedMonthSpend: g.projectedMonthSpend, daysLeft: g.daysLeft,
    spend30: snapshot.account.spend ?? 0, raisesStopped: raisesStoppedFrom(settings, now), minDailyBudget: minBudget,
    newCampaignDailyBudget: g.newCampaignDailyBudget ?? minBudget * 10,
    doNotAdvertise: new Set(g.doNotAdvertise), stockDays,
    uncovered: new Set((g.uncoveredProducts ?? []).map((p) => p.asin)), orphans,
  };
}

/**
 * Compares the last 7 days with the 7 before them.
 *
 * Exported and pure so the breaker can be tested without a database. Both conditions must
 * hold: spend can legitimately jump when a seller raises budgets or a launch lands, and a
 * worsening ACoS alone is normal noise. Together they mean the last plan made things worse,
 * and a fresh plan is unlikely to fix what a stop will.
 */
/**
 * The breaker's two 7-day windows over ESTABLISHED campaigns only: one at least
 * BREAKER_MIN_CAMPAIGN_AGE_DAYS old, or, when its start date is unknown, one that already
 * spent in the earlier week. Like is compared with like, so a launch never reads as a fault.
 * Pure, for the tests.
 */
export function breakerKpis(
  recent: Map<string, { kpi: KpiSnapshot }>,
  prior: Map<string, { kpi: KpiSnapshot }>,
  ageDaysOf: (campaignId: string) => number | null,
): { recent7: KpiSnapshot; prior7: KpiSnapshot; excluded: number } {
  const r: KpiSnapshot[] = [];
  const p: KpiSnapshot[] = [];
  let excluded = 0;
  for (const id of new Set([...recent.keys(), ...prior.keys()])) {
    const age = ageDaysOf(id);
    const priorSpend = prior.get(id)?.kpi.spend ?? 0;
    const isNew = age != null ? age < BREAKER_MIN_CAMPAIGN_AGE_DAYS : priorSpend <= 0;
    if (isNew) { if ((recent.get(id)?.kpi.spend ?? 0) > 0 || priorSpend > 0) excluded++; continue; }
    if (recent.has(id)) r.push(recent.get(id)!.kpi);
    if (prior.has(id)) p.push(prior.get(id)!.kpi);
  }
  return { recent7: sumKpi(r), prior7: sumKpi(p), excluded };
}

export function shouldTripCircuitBreaker(
  recent: KpiSnapshot,
  prior: KpiSnapshot,
  targetAcos?: number | null,
): BreakerVerdict {
  return breakerLevel(recent, prior, targetAcos);
}

/** The words the banner, the diary and the emails use for a safety check. Pure, for the tests. */
export function safetyWords(
  step: SafetyStep,
  d: { spend_up_pct: number | null; acos: number | null; target_acos: number | null },
  clearsAt: number,
): { subject: string; heading: string; paragraphs: string[]; diary: string } {
  const date = new Date(clearsAt * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const what = `Your ad spend over the last 7 days is up ${Math.round(d.spend_up_pct ?? 0)}% on the week before, `
    + `and ACoS is ${d.acos != null ? `${d.acos.toFixed(1)}%` : 'up'}`
    + `${d.target_acos != null ? `, above your ${d.target_acos}% target` : ''}.`;
  const clearRule = `It checks every day. Once spend and ACoS have been back within limits for 3 days, it switches back by itself, ${date} at the earliest.`;
  switch (step) {
    case 'stop_raises':
      return {
        subject: 'Autopilot stopped raising bids for now',
        heading: 'Autopilot stopped raising bids for now',
        paragraphs: [what, 'To protect your budget, the AI is not raising any bids. It still lowers bids that cost too much, blocks wasteful search terms and does everything else as usual.', clearRule],
        diary: `Safety check: bid raises stopped. ${what}`,
      };
    case 'pause':
    case 'escalate':
      return {
        subject: 'Autopilot paused itself to protect your budget',
        heading: 'Autopilot paused itself to protect your budget',
        paragraphs: [what, 'Spend at least doubled, so Autopilot paused. Your other strategies and rules keep running.', clearRule.replace('switches back by itself', 'starts again by itself')],
        diary: `Safety check: Autopilot paused. ${what}`,
      };
    default:
      return {
        subject: 'Autopilot is back to normal',
        heading: 'Spend is back within limits',
        paragraphs: ['Spend and ACoS have been back within limits for 3 days, so Autopilot is working normally again, bid raises included.'],
        diary: 'Safety check cleared: spend and ACoS are back within limits, Autopilot works normally again.',
      };
  }
}

/** The dry-run job of one strategy of a plan (BullMQ ids may not hold a colon). */
const DRY_RUN_ROWS_MAX = 500;
const previewJobId = (planId: number, masterId: number): string => `autopilot-preview-${planId}-${masterId}`;

export const autopilotService = {
  /**
   * Mirrors this account's Autopilot state onto users (Manage Users shows and filters by it).
   * Best-effort: the list is a guide, and the 6-hour sales-snapshot sweep repairs it.
   */
  async syncAdminFlag(userId: string | number, dbName: string): Promise<void> {
    try {
      const status = autopilotAdminStatus(await autopilotRepository.listSettingsStrict(dbName));
      await userManagementRepository.setAutopilotStatus(Number(userId), status, nowSec());
      await invalidateAdminUsersList();
    } catch (err) {
      logger.debug(`autopilot: admin flag not synced userId=${userId}: ${(err as Error).message}`);
    }
  },

  /**
   * Exposed so the controller can run a plan inline without duplicating the user lookup.
   * generatePlan takes dbName rather than resolving it itself because the worker already
   * has it on the job payload and re-reading the users row per tick would be wasteful.
   */
  async resolveDb(userId: string): Promise<{ dbName: string }> {
    return requireDb(userId);
  },

  /** What Autopilot is running for a marketplace — harvesting, stock rules, strategies. */
  async getAutomationSummary(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    return autopilotRepository.getAutomationSummary(dbName, marketplaceId);
  },

  /** Whether Autopilot has actually created its harvesting rule yet, and its status. */
  async getHarvestRule(userId: string, marketplaceId: string): Promise<{ id: number; status: string } | null> {
    const { dbName } = await requireDb(userId);
    return autopilotRepository.getHarvestRule(dbName, marketplaceId);
  },

  async getSettings(userId: string, marketplaceId: string): Promise<AutopilotSettings | null> {
    const { dbName } = await requireDb(userId);
    return autopilotRepository.getSettings(dbName, marketplaceId);
  },

  /**
   * Persists settings and, when Autopilot is being switched ON, enqueues a plan straight
   * away.
   *
   * This — not the first-analysis-email hook — is the PRIMARY trigger. A seller who
   * enables Autopilot months after signing up never passes through that sweep, because it
   * only ever looks at accounts whose first data has not yet been claimed.
   */
  async saveSettings(
    userId: string,
    marketplaceId: string,
    input: Partial<AutopilotSettings>,
    /** `aiBidLimits`: "Let the AI set them" in Change settings, the floor and ceiling are worked out again. */
    opts: { aiBidLimits?: boolean } = {},
  ): Promise<AutopilotSettings> {
    const { dbName } = await requireDb(userId);
    const existing = await autopilotRepository.getSettings(dbName, marketplaceId);

    const minMult = input.dayparting_min_mult ?? existing?.dayparting_min_mult ?? 0.6;
    const maxMult = input.dayparting_max_mult ?? existing?.dayparting_max_mult ?? 1.4;
    if (!(minMult >= 0.1 && minMult <= 1 && maxMult >= 1 && maxMult <= 3)) {
      throw new Error('Day-parting multipliers must be valid: minimum between 0.1 and 1, maximum between 1 and 3.');
    }

    const merged = {
      target_acos:     input.target_acos     ?? existing?.target_acos     ?? null,
      break_even_acos: input.break_even_acos ?? existing?.break_even_acos ?? null,
      // No fallback default. These used to land on 0.2 / 2.5 when the seller left them
      // blank, which meant a missing bid ceiling was silently replaced by a house figure
      // instead of being reported — and Autopilot then planned against a number nobody
      // had chosen. Null flows through to validateSettings below, which says so plainly.
      bid_floor:       opts.aiBidLimits ? null : input.bid_floor   ?? existing?.bid_floor   ?? null,
      bid_ceiling:     opts.aiBidLimits ? null : input.bid_ceiling ?? existing?.bid_ceiling ?? null,
    };
    const nextMode = input.mode ?? existing?.mode ?? 'off';

    // A seller who gives only a target ACoS still gets a working Autopilot: the bid limits
    // fall back to the marketplace minimum and three times their average click cost. They
    // can change both under "Advanced".
    if (nextMode !== 'off' && (merged.bid_floor == null || merged.bid_ceiling == null)) {
      const stats = await this.bidStats(dbName, marketplaceId).catch(() => null);
      const d = defaultBidLimits(stats, getBidLimits(marketplaceId), merged.target_acos);
      if (merged.bid_floor == null) merged.bid_floor = d.bid_floor;
      if (merged.bid_ceiling == null) merged.bid_ceiling = Math.max(d.bid_ceiling, merged.bid_floor * 2);
    }

    const includedAsins = input.included_asins !== undefined ? normalizeAsins(input.included_asins) : undefined;
    if (input.included_asins !== undefined && Array.isArray(input.included_asins)
        && input.included_asins.length > 0 && includedAsins!.length === 0) {
      throw new Error('Those do not look like Amazon ASINs. An ASIN has 10 letters and numbers, like B0C1234567.');
    }
    if (input.monthly_budget_cap != null && !(Number(input.monthly_budget_cap) > 0)) {
      throw new Error('The monthly budget must be greater than 0.');
    }

    // Validate when Autopilot will run on these numbers, AND whenever this call is setting
    // one — the bid limits are edited on the AI Strategies page, which can happen while the
    // switch is still off, and a ceiling below the floor accepted silently there would only
    // surface days later as a refusal to turn on.
    //
    // A seller switching OFF is still never blocked by a target ACoS they have not filled
    // in: that call carries `mode` alone and no numbers, so neither condition holds.
    //
    // `!= null`, not `!== undefined`: an explicit null is a seller clearing a field, and the
    // very first save an account makes carries nulls for the floor and ceiling the form
    // leaves blank. Those have to store as "not set yet" rather than be rejected before the
    // seller has entered anything.
    const settingNumbers =
      input.target_acos != null || input.break_even_acos != null ||
      input.bid_floor != null   || input.bid_ceiling != null;
    if (nextMode !== 'off' || settingNumbers) {
      const check = validateSettings(merged, getBidLimits(marketplaceId));
      if (!check.ok) throw new Error(check.errors.join(' '));
    }

    // Prompt v2: the seller's goal and rules. Only the fields sent are written; a goal that
    // cannot run (ROAS with no value, growth with no ACoS ceiling) is refused while Autopilot
    // is on or the goal is being changed.
    const goal = normalizeGoalInput(input);
    if (goal.errors.length) throw new Error(goal.errors.join(' '));
    const goalTouched = Object.keys(goal.patch).some((k) => k === 'goal_type' || k === 'goal_value' || k === 'growth_max_acos');
    if (nextMode !== 'off' || goalTouched) {
      const problems = goalProblems({
        goal_type:       goal.patch.goal_type ?? existing?.goal_type ?? 'ACOS',
        goal_value:      goal.patch.goal_value !== undefined ? goal.patch.goal_value : existing?.goal_value ?? null,
        growth_max_acos: goal.patch.growth_max_acos !== undefined ? goal.patch.growth_max_acos : existing?.growth_max_acos ?? null,
        break_even_acos: merged.break_even_acos,
      });
      if (problems.length) throw new Error(problems.join(' '));
    }

    await autopilotRepository.upsertSettings(dbName, marketplaceId, {
      mode: nextMode,
      ...merged,
      ...goal.patch,
      ...(input.aggressiveness      !== undefined ? { aggressiveness: input.aggressiveness } : {}),
      ...(input.max_actions_per_run !== undefined ? { max_actions_per_run: input.max_actions_per_run } : {}),
      ...(input.excluded_campaigns  !== undefined ? { excluded_campaigns: input.excluded_campaigns } : {}),
      ...(input.harvesting_enabled  !== undefined ? { harvesting_enabled: input.harvesting_enabled } : {}),
      ...(input.harvest_min_clicks          !== undefined ? { harvest_min_clicks: input.harvest_min_clicks } : {}),
      ...(input.harvest_max_acos_multiple   !== undefined ? { harvest_max_acos_multiple: input.harvest_max_acos_multiple } : {}),
      ...(input.negation_min_clicks_no_sale !== undefined ? { negation_min_clicks_no_sale: input.negation_min_clicks_no_sale } : {}),
      ...(input.negation_match_type         !== undefined ? { negation_match_type: input.negation_match_type } : {}),
      ...(input.negation_enabled    !== undefined ? { negation_enabled: input.negation_enabled } : {}),
      ...(input.dayparting_enabled  !== undefined ? { dayparting_enabled: input.dayparting_enabled } : {}),
      ...(input.dayparting_min_mult !== undefined ? { dayparting_min_mult: input.dayparting_min_mult } : {}),
      ...(input.dayparting_max_mult !== undefined ? { dayparting_max_mult: input.dayparting_max_mult } : {}),
      ...(includedAsins !== undefined ? { included_asins: includedAsins } : {}),
      ...(input.monthly_budget_cap !== undefined ? { monthly_budget_cap: input.monthly_budget_cap == null ? null : Number(input.monthly_budget_cap) } : {}),
      ...(input.pause_at_cap !== undefined ? { pause_at_cap: input.pause_at_cap === true } : {}),
    });

    await this.recordSettingsEvents(dbName, marketplaceId, existing, {
      mode: nextMode,
      target_acos: merged.target_acos,
      included_asins: includedAsins ?? existing?.included_asins ?? [],
      monthly_budget_cap: input.monthly_budget_cap !== undefined
        ? (input.monthly_budget_cap == null ? null : Number(input.monthly_budget_cap))
        : (existing?.monthly_budget_cap ?? null),
    });

    // Switching OFF must actually stop the bid changes, not just stop new plans.
    //
    // Without this, "Off" left every strategy Autopilot had already activated running, and
    // the rule engine went on adjusting bids daily — so the most obvious control in the
    // feature did less than its label promised, and the seller would have had to find the
    // separate Pause button to get what they thought they had just done.
    const turningOff = nextMode === 'off' && (existing?.mode ?? 'off') !== 'off';
    if (turningOff) {
      const stopped = await this.deactivateOwnStrategies(userId, dbName, marketplaceId);
      logger.info(`autopilot: switched off userId=${userId} mkt=${marketplaceId}, deactivated ${stopped} strategy(ies)`);
    }

    // Day-parting autopilot: switching Autopilot off, or day-parting off, removes its schedules
    // and restores the bids they moved. Switching it on plans straight away when data allows.
    const wasDaypartingOn = (existing?.dayparting_enabled ?? false) && (existing?.mode ?? 'off') !== 'off';
    const isDaypartingOn = (input.dayparting_enabled ?? existing?.dayparting_enabled ?? false) && nextMode !== 'off';
    if (wasDaypartingOn && !isDaypartingOn) {
      await daypartingAutopilotService.removeAll(dbName, marketplaceId);
    } else if (!wasDaypartingOn && isDaypartingOn) {
      void daypartingAutopilotService.generatePlan(userId, dbName, marketplaceId, 'enabled')
        .catch((err: Error) => logger.info(`autopilot: day-parting first plan not made userId=${userId} mkt=${marketplaceId}: ${err.message}`));
    }

    const turningOn = nextMode !== 'off' && (existing?.mode ?? 'off') === 'off';
    // The products changed while Autopilot is on: plan again for the new set straight away,
    // rather than leaving the old campaigns managed until the weekly slot.
    const scopeChanged = !turningOn && nextMode !== 'off' && existing?.paused_at == null
      && includedAsins !== undefined
      && includedAsins.join(',') !== (existing?.included_asins ?? []).join(',');
    if (turningOn || scopeChanged) {
      // A fresh job id every time. The old fixed id (`autopilot_first_{user}_{mkt}`) collided
      // with the finished job BullMQ keeps, so every later "plan now" for the same account
      // was silently dropped as a duplicate — an account whose first plan ran before its data
      // arrived never got a second one.
      await this.enqueuePlan(userId, dbName, marketplaceId, 'first', 0);
    }

    // The monthly cap was set, changed or removed: run the pacer now, so the budgets follow
    // straight away (and are handed back the moment the cap is removed).
    const capChanged = (input.monthly_budget_cap !== undefined
      && (input.monthly_budget_cap ?? null) !== (existing?.monthly_budget_cap ?? null))
      || (input.pause_at_cap !== undefined && input.pause_at_cap !== (existing?.pause_at_cap ?? false));
    if (capChanged || (turningOn && (existing?.monthly_budget_cap ?? null) != null)) {
      await autopilotQueue.add(
        'budget-pace',
        { userId, dbName, marketplaceId, trigger: 'manual' as PlanTrigger, task: 'pace' },
        { jobId: `autopilot_pace_${userId}_${marketplaceId}_${nowSec()}` },
      ).catch((err: Error) => logger.warn(`autopilot: pacer not enqueued userId=${userId}: ${err.message}`));
    }

    const saved = await autopilotRepository.getSettings(dbName, marketplaceId);
    if (!saved) throw new Error('Failed to save Autopilot settings.');
    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
    void this.syncAdminFlag(userId, dbName);
    return saved;
  },

  /** Account-wide average cost per click over the last 30 days, or null with no clicks. */
  async averageCpc(dbName: string, marketplaceId: string): Promise<number | null> {
    return (await this.bidStats(dbName, marketplaceId)).cpc;
  },

  /** The account's last 30 days for the default bid ceiling: CPC, order value, conversion rate. */
  async bidStats(dbName: string, marketplaceId: string): Promise<AccountBidStats> {
    const w = dateWindow(nowSec(), 30);
    const buckets = await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, w.start, w.end);
    const t = sumKpi([...flattenBuckets(buckets).values()].map((v) => v.kpi));
    return {
      cpc: t.clicks > 0 ? t.spend / t.clicks : null,
      orderValue: t.orders > 0 ? t.sales / t.orders : null,
      cvr: t.clicks > 0 ? t.orders / t.clicks : null,
      orders: t.orders,
    };
  },

  /** Queues a plan with a job id that can never collide with an earlier one. */
  async enqueuePlan(
    userId: string, dbName: string, marketplaceId: string, trigger: PlanTrigger, attempt: number, delayMs = 0,
  ): Promise<void> {
    await autopilotQueue.add(
      'first-plan',
      { userId, dbName, marketplaceId, trigger, task: 'plan', attempt },
      { jobId: `autopilot_plan_${userId}_${marketplaceId}_${nowSec()}_${attempt}`, ...(delayMs ? { delay: delayMs } : {}) },
    ).catch((err: Error) =>
      logger.warn(`autopilot: plan not enqueued userId=${userId} mkt=${marketplaceId}: ${err.message}`),
    );
  },

  /** The diary lines a settings save produces: started / stopped / goal changed. */
  async recordSettingsEvents(
    dbName: string,
    marketplaceId: string,
    before: AutopilotSettings | null,
    after: { mode: string; target_acos: number | null; included_asins: string[]; monthly_budget_cap: number | null },
  ): Promise<void> {
    const wasOn = (before?.mode ?? 'off') !== 'off';
    const isOn = after.mode !== 'off';
    const how = after.mode === 'auto' ? 'Do it for me' : 'Ask me first';
    const products = after.included_asins.length ? `${after.included_asins.length} chosen product(s)` : 'all products';
    const cap = after.monthly_budget_cap != null ? `, monthly budget ${after.monthly_budget_cap}` : '';
    const detail = { mode: after.mode, target_acos: after.target_acos, products: after.included_asins.length, monthly_budget_cap: after.monthly_budget_cap };

    if (!wasOn && isOn) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'started', detail,
        message: `You started Autopilot (${how}, target ACoS ${after.target_acos ?? '?'}%, ${products}${cap}).`,
      });
      return;
    }
    if (wasOn && !isOn) {
      await autopilotRepository.addEvent(dbName, { marketplace_id: marketplaceId, kind: 'stopped', detail, message: 'You switched Autopilot off.' });
      return;
    }
    if (!isOn || !before) return;
    const changes: string[] = [];
    if (before.mode !== after.mode) changes.push(`now "${how}"`);
    if ((before.target_acos ?? null) !== (after.target_acos ?? null)) changes.push(`target ACoS ${after.target_acos}%`);
    if ((before.included_asins ?? []).join(',') !== after.included_asins.join(',')) changes.push(products);
    if ((before.monthly_budget_cap ?? null) !== (after.monthly_budget_cap ?? null)) {
      changes.push(after.monthly_budget_cap != null ? `monthly budget ${after.monthly_budget_cap}` : 'no monthly budget');
    }
    if (changes.length) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'settings_changed', detail,
        message: `You changed Autopilot: ${changes.join(', ')}.`,
      });
    }
  },

  /**
   * Builds the planner's input from data that already exists.
   *
   * Three existing reads, no new SQL: getCampaignMetricsSnapshot for the numbers (called
   * three times for the 30-day window and the two 7-day windows the trend and the circuit
   * breaker need), listAllCampaignsMeta for ad type / state / start date, and
   * listActiveStrategies for what is already running.
   */
  async buildSnapshot(
    userId: string,
    marketplaceId: string,
    settings: RunnableSettings,
    now = nowSec(),
  ): Promise<{
    snapshot: AutopilotSnapshot;
    recent7: KpiSnapshot;
    prior7: KpiSnapshot;
    /** Campaigns left out of recent7/prior7 for being too new (see breakerKpis). */
    breakerExcluded: number;
    /** Campaigns a hand-applied AI Strategy already covers — Autopilot must not touch them. */
    manuallyManaged: string[];
    /** Campaigns whose bids a switched-on Rule Book bid rule sets: Autopilot leaves them alone too. */
    ruleManaged: string[];
    /** Campaigns with any data at all, before the product filter. Zero = data not arrived. */
    campaignsWithData: number;
  }> {
    const { dbName } = await requireDb(userId);

    const w30    = dateWindow(now, 30);
    const wRecent = dateWindow(now, 7);
    const wPrior  = dateWindow(now, 7, 8);

    const [buckets30, bucketsRecent, bucketsPrior, meta, strategies] = await Promise.all([
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, w30.start, w30.end),
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, wRecent.start, wRecent.end),
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, wPrior.start, wPrior.end),
      advertisingRepository.listAllCampaignsMeta(dbName, { marketplace_id: marketplaceId }),
      rulePresetService.listActiveStrategies(userId, marketplaceId).catch(() => ({ records: [], total: 0 })),
    ]);
    const ruleManaged = await ruleBookBidCampaigns(dbName, marketplaceId);

    const m30     = flattenBuckets(buckets30);
    const mRecent = flattenBuckets(bucketsRecent);
    const mPrior  = flattenBuckets(bucketsPrior);

    // campaign_id → the Autopilot strategy currently managing it. A strategy's
    // campaign_list is a {campaignId: name} map, and one strategy may cover many campaigns.
    //
    // ONLY ACTIVE masters count. listActiveStrategies does not filter on rule_status
    // despite its name, so without this check a plan that was staged and never approved
    // would register as the campaign's "current strategy" — and the churn guard would then
    // refuse to propose anything different for 14 days. One ignored plan would quietly
    // suspend planning for a fortnight, which is the opposite of what the guard is for.
    const ownMasterIds = await autopilotRepository.listOwnMasterIds(dbName, marketplaceId);
    // The waste guard (Ask me first, before approval) is a stopgap, not a strategy the plan chose:
    // counted as the campaign's current strategy, the churn guard would hold the real one off for 14 days.
    const guardIds = new Set(await autopilotRepository.wasteGuardIds(dbName, marketplaceId));

    const currentByCampaign = new Map<string, { presetKey: string; appliedAt: number }>();
    // Campaigns an ACTIVE strategy covers that Autopilot did NOT create — i.e. ones the
    // seller applied themselves from the AI Strategies page. Autopilot leaves these alone:
    // an explicit human choice for a specific campaign outranks a weekly guess, and the
    // alternative is two strategies fighting over the same keywords.
    const manuallyManaged = new Set<string>();

    for (const s of strategies.records as Array<Record<string, unknown>>) {
      if (String(s['rule_status'] ?? '') !== 'ACTIVE') continue;
      if (guardIds.has(Number(s['id']))) continue;
      const presetKey = s['preset_key'] ? String(s['preset_key']) : null;
      if (!presetKey) continue;
      const appliedAt = Number(s['updated_at'] ?? s['created_at'] ?? 0);
      const list = (s['campaign_list'] ?? {}) as Record<string, unknown>;
      const isOurs = ownMasterIds.has(Number(s['id']));

      for (const campaignId of Object.keys(list)) {
        if (isOurs) currentByCampaign.set(campaignId, { presetKey, appliedAt });
        else manuallyManaged.add(campaignId);
      }
    }

    const metaById = new Map<string, RowDataPacket>();
    for (const row of meta) {
      const id = String(row['campaign_id'] ?? '');
      if (id && !metaById.has(id)) metaById.set(id, row);
    }

    // "Only these products": Autopilot looks after the campaigns that advertise at least one
    // of them, and nothing else. Null = every product.
    const inScope = settings.included_asins?.length
      ? new Set(await autopilotRepository.campaignsAdvertising(dbName, marketplaceId, settings.included_asins))
      : null;

    const campaigns: AutopilotCampaignSnapshot[] = [];
    for (const [campaignId, entry] of m30) {
      if (inScope && !inScope.has(campaignId)) continue;
      const metaRow = metaById.get(campaignId);
      // The metrics bucket is authoritative for ad type; all_campaign_list is the
      // fallback, and normalizeAdType guards against legacy pipeline spellings there.
      const adType = entry.adType ?? normalizeAdType(metaRow?.['ad_type']) ?? 'SPONSORED_PRODUCTS';

      const recent = mRecent.get(campaignId)?.kpi ?? EMPTY_KPI;
      const prior  = mPrior.get(campaignId)?.kpi ?? EMPTY_KPI;
      const spendTrendPct = prior.spend > 0 ? ((recent.spend - prior.spend) / prior.spend) * 100 : 0;

      campaigns.push({
        campaignId,
        campaignName: String(metaRow?.['campaign_name'] ?? entry.name),
        adType,
        state:        String(metaRow?.['state'] ?? 'ENABLED').toUpperCase(),
        dailyBudget:  Number(metaRow?.['budget_amount'] ?? 0),
        ageDays:      ageDaysFrom(metaRow?.['start_date'], now),
        metrics:      entry.kpi,
        trend: {
          acos7d:  recent.acos,
          acos30d: entry.kpi.acos,
          spendTrendPct,
        },
        currentStrategy: currentByCampaign.get(campaignId) ?? null,
        // Phase 3 owns this — it is what turns the planner into a feedback loop.
        lastPlanOutcome: null,
      });
    }

    // Prompt v2: the seller's goal, the month's spend, and what code knows about each campaign
    // (own target, products and their stock, placements, last AI change, locks). Every part of
    // it is best-effort; a part that cannot be read is left empty and noted, never fatal.
    // The budget month is TODAY's month (on the 1st nothing of it is in the reports yet).
    const monthStart = `${ymd(new Date(now * 1000)).slice(0, 8)}01`;
    const spendMtd = w30.end < monthStart ? 0 : await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, monthStart, w30.end)
      .then((b) => sumKpi([...flattenBuckets(b).values()].map((v) => v.kpi)).spend)
      .catch((err: Error) => { logger.warn(`autopilot: month-to-date spend not read: ${err.message}`); return 0; });
    const targeting = new Map<string, string>();
    for (const [id, row] of metaById) targeting.set(id, String(row['targeting_settings'] ?? ''));
    const v2 = await buildV2Context(dbName, marketplaceId, settings, {
      userId,
      campaigns,
      recent: new Map([...mRecent].map(([id, e]) => [id, e.kpi])),
      account30: sumKpi(campaigns.map((c) => c.metrics)),
      account7: sumKpi([...mRecent].filter(([id]) => !inScope || inScope.has(id)).map(([, e]) => e.kpi)),
      spendMtd, targeting, end: w30.end, now,
    });
    for (const c of campaigns) {
      const extra = v2.perCampaign.get(c.campaignId);
      if (extra) c.v2 = extra;
    }
    if (v2.notes.length) logger.info(`autopilot: plan data gaps userId=${userId} mkt=${marketplaceId}: ${v2.notes.join('; ')}`);

    const snapshot: AutopilotSnapshot = {
      marketplaceId,
      // The real marketplace currency, not a hardcoded USD. Bid floor and ceiling are
      // denominated in it, so telling a UK or German seller's planner "USD" states
      // something false about the only figures it is asked to respect.
      // 'unknown currency' rather than 'USD' for the one marketplace whose currency we do
      // not record. The old fallback put a specific, wrong currency in front of the model
      // next to the seller's bid floor and ceiling; saying we do not know is at least true.
      currency: getMarketplaceById(marketplaceId)?.currency_code ?? 'unknown currency',
      settings: {
        // Prompt v2: the ACoS the goal works out to (ROAS 3 -> 33.3%); the seller's target for ACOS.
        targetAcos:     v2.goal.effectiveTargetAcos,
        breakEven:      settings.break_even_acos,
        bidFloor:       settings.bid_floor,
        bidCeiling:     settings.bid_ceiling,
        aggressiveness: settings.aggressiveness,
      },
      dateRange: w30,
      account:   sumKpi(campaigns.map((c) => c.metrics)),
      campaigns,
      goal:      v2.goal,
    };

    const breaker = breakerKpis(mRecent, mPrior, (id) => ageDaysFrom(metaById.get(id)?.['start_date'], now));
    return {
      snapshot,
      recent7: breaker.recent7,
      prior7:  breaker.prior7,
      breakerExcluded: breaker.excluded,
      manuallyManaged: [...manuallyManaged],
      ruleManaged: [...ruleManaged.keys()],
      campaignsWithData: m30.size,
    };
  },

  /**
   * The main entry point, called by the worker.
   *
   * Fallback ladder — every branch writes exactly ONE autopilot_plans row, so a plan is
   * never silently not produced:
   *   provider disabled   → rule-based, no network call at all
   *   provider throws     → rule-based
   *   reply unparseable   → one retry with a corrective nudge, then rule-based
   */
  async generatePlan(
    userId: string,
    dbName: string,
    marketplaceId: string,
    trigger: PlanTrigger,
    attempt = 0,
  ): Promise<{ planId: number; source: PlanSource; status: string; rejections: Rejection[] }> {
    // Platform kill switch, checked first and uncached so switching it off stops the very
    // next tick rather than the next deploy. Defaults to false during beta.
    if (!(await appSettingsRepository.getAutopilotEnabled())) {
      throw new Error('Autopilot is not enabled on this platform.');
    }

    // CROSS-TENANT GUARD. Everything below this line assumes userId and dbName describe the
    // same account, and two different sources feed them:
    //
    //   - `dbName` arrives on the job payload (or a CLI argument), and is used to read
    //     settings and write autopilot_plans;
    //   - `userId` is what rulePresetService uses, and it derives the database itself.
    //
    // If they ever disagree, Autopilot reads ONE seller's target ACoS, bid floor and
    // ceiling and applies them to ANOTHER seller's campaigns. Nothing downstream could
    // detect that, because each half is internally consistent.
    //
    // They can disagree for two mundane reasons: a repeatable job carries its payload
    // indefinitely, so a tenant re-provisioned to a new db_name keeps a stale name until
    // the next restart re-registers it; and scripts/triggerAutopilotPlan.ts takes the two
    // as separate arguments, where a mistyped database name is silent.
    const expected = await requireDb(userId);
    if (expected.dbName !== dbName) {
      throw new Error(
        `Refusing to plan: database mismatch for user ${userId}, job says "${dbName}", account is "${expected.dbName}".`,
      );
    }

    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    if (!settings || settings.mode === 'off' || settings.paused_at != null) {
      throw new Error('Autopilot is not active for this marketplace.');
    }
    // saveSettings already refuses a non-off mode without these, so this only catches a row
    // written around the API — a hand-inserted test row, or a column added later with no
    // value. Planning against an absent floor would mean no lower bound on any bid it sets.
    assertRunnable(settings);

    const now = nowSec();
    const { snapshot, recent7, prior7, breakerExcluded, manuallyManaged, ruleManaged, campaignsWithData } = await this.buildSnapshot(userId, marketplaceId, settings, now);

    let source: PlanSource = 'rule_based';
    let rawContent: string | null = null;
    let model: string | null = null;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let aiError: string | null = null;
    let planCandidate: AutopilotPlan | unknown = null;
    // The guard result that goes with planCandidate.
    //
    // Carried forward rather than recomputed. validatePlan SUBSTITUTES a contradictory
    // assignment with the deterministic one, so re-validating its own output finds a clean
    // plan and returns zero rejections — silently erasing the record of every correction it
    // just made. The plan stayed right; the audit trail did not, and rejection-code
    // frequency is the whole early-warning system for a drifting prompt.
    let validated: GuardResult | null = null;

    if (!aiProvider.isEnabled()) {
      aiError = 'AI provider not configured, used rule-based planner.';
      planCandidate = buildFallbackPlan(snapshot);
    } else {
      // Prompt v2: every live campaign, one request per batch of 100 (highest spend first),
      // the answers merged into ONE plan and checked by the guard once. A batch whose reply
      // stays unusable after one corrective retry is dropped: its campaigns get the guard's
      // deterministic choice (fillCoverage), and the plan says so in its notes.
      const batches = buildAutopilotBatches(snapshot);
      try {
        const raws: string[] = [];
        const parsed: AutopilotPlan[] = [];
        const dropped: string[] = [];
        for (const [i, b] of batches.entries()) {
          const ask = (msgs: AiMessage[]) => aiProvider.complete(msgs, { systemPrompt: b.systemPrompt, jsonSchema: b.jsonSchema, maxTokens: PLAN_MAX_TOKENS, temperature: PLAN_TEMPERATURE, effort: 'medium' });
          let result = await ask(b.messages);
          model = result.model;
          inputTokens  = (inputTokens ?? 0) + (result.usage?.inputTokens ?? 0);
          outputTokens = (outputTokens ?? 0) + (result.usage?.outputTokens ?? 0);
          let p = parsePlan(result.content);
          if (!p.ok) {
            // The model's own bad reply goes back as the assistant turn, so "that reply" refers
            // to something it can see.
            result = await ask([
              ...b.messages,
              { role: 'assistant', content: result.content.slice(0, 2000) },
              { role: 'user', content: `That reply was rejected: ${p.error}. Reply with the plan JSON only, matching the schema exactly.` },
            ]);
            model = result.model;
            inputTokens  = (inputTokens ?? 0) + (result.usage?.inputTokens ?? 0);
            outputTokens = (outputTokens ?? 0) + (result.usage?.outputTokens ?? 0);
            p = parsePlan(result.content);
          }
          raws.push(result.content);
          if (p.ok) parsed.push(p.plan); else dropped.push(`batch ${i + 1} of ${batches.length}: ${p.error}`);
        }
        rawContent = raws.length === 1 ? raws[0]! : JSON.stringify(raws);

        if (!parsed.length) {
          aiError = `AI plan rejected twice (${dropped[0] ?? 'unknown'}), used rule-based planner.`;
          planCandidate = buildFallbackPlan(snapshot);
        } else {
          const ctx = guardContextFrom(snapshot, settings, now, manuallyManaged, ruleManaged);
          const pass = validatePlan(mergeBatchPlans(parsed), ctx);
          if (pass.ok) {
            source = 'ai';
            if (dropped.length) pass.plan!.notes.push(`${dropped.length} of ${batches.length} batches were not usable; their campaigns got the rule-based choice.`);
            planCandidate = pass.plan;
            validated = pass;
          } else {
            aiError = `AI plan rejected (${pass.rejections[0]?.detail ?? 'unknown'}), used rule-based planner.`;
            planCandidate = buildFallbackPlan(snapshot);
          }
        }
      } catch (err) {
        aiError = `AI call failed (${err instanceof Error ? err.message : String(err)}), used rule-based planner.`;
        planCandidate = buildFallbackPlan(snapshot);
      }
    }

    // Only the fallback still needs validating here — an AI plan already carries the
    // result of the pass that produced it. The fallback is expected to come through with
    // zero rejections (pinned by its own test); running it through anyway keeps a single
    // definition of what a written plan must satisfy.
    if (!validated) {
      const ctx = guardContextFrom(snapshot, settings, now, manuallyManaged, ruleManaged);
      validated = validatePlan(planCandidate, ctx);
    }

    // The review screen shows campaign names beside budget / placement moves (the model only
    // writes ids).
    if (validated.plan) {
      const names = new Map(snapshot.campaigns.map((c) => [c.campaignId, c.campaignName]));
      for (const item of [...(validated.plan.budget_changes ?? []), ...(validated.plan.placement_changes ?? [])]) {
        item.campaignName = names.get(item.campaignId);
      }
    }

    const planId = await autopilotRepository.insertPlan(dbName, {
      marketplace_id: marketplaceId,
      status:         'pending',
      source,
      trigger,
      snapshot:       JSON.stringify(snapshot),
      raw_plan:       rawContent,
      validated_plan: validated.plan ? JSON.stringify(validated.plan) : null,
      rejections:     JSON.stringify(validated.rejections),
      model,
      input_tokens:   inputTokens,
      output_tokens:  outputTokens,
      error:          aiError,
    });

    // Prompt v2: what advertising cannot fix goes in the diary too, so a seller on "Do it for
    // me" (who never opens the plan review) still sees it on the Autopilot page.
    const flags = validated.plan?.flags ?? [];
    if (flags.length) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'needs_person', plan_id: planId,
        message: `${flags.length} thing${flags.length === 1 ? '' : 's'} for you to look at: ${flags.slice(0, 2).map((f) => f.message).join(' ')}`,
        detail: { flags },
      });
    }

    // Delete the INACTIVE masters left behind by any earlier plan that was staged and never
    // approved, BEFORE marking those plans superseded.
    //
    // Without this they are unreachable but permanent: supersedeOpenPlans only changes the
    // plan row's status, so every weekly cycle in suggest mode would leave another full set
    // of dead master_rule_data + rule_management rows behind — one per preset per campaign,
    // forever, on an account that never even switched Autopilot on properly.
    await this.cleanupStagedPlans(userId, dbName, marketplaceId, planId);

    await autopilotRepository.supersedeOpenPlans(dbName, marketplaceId, planId);

    logger.info(
      `autopilot: plan=${planId} source=${source} trigger=${trigger} ` +
      `assignments=${validated.plan?.assignments.length ?? 0} rejections=${validated.rejections.length} ` +
      `userId=${userId} mkt=${marketplaceId}`,
    );

    // Prompt v2 Phase 2: budget moves, placement changes and proposed campaigns are actions too.
    const leverItems = (validated.plan?.budget_changes?.length ?? 0) + (validated.plan?.placement_changes?.length ?? 0) + (validated.plan?.new_campaigns?.length ?? 0);
    if (!validated.ok || !validated.plan || (validated.plan.assignments.length === 0 && leverItems === 0)) {
      await this.recordEmptyPlan(userId, dbName, marketplaceId, planId, {
        campaignsWithData, inScope: snapshot.campaigns.length,
        scoped: (settings.included_asins?.length ?? 0) > 0, attempt,
      });
      // Nothing actionable. The row stays `pending` as a record that we looked and decided
      // nothing needed doing — which is a legitimate outcome, not a failure.
      //
      // last_planned_at is deliberately NOT stamped here. It is the latch enqueueFirstPlan
      // reads, and the commonest way to reach this branch is an account that switched
      // automation on during onboarding, before a single campaign had synced. Stamping it
      // would record "already planned" for a run that planned nothing, and disarm the
      // readiness hook that exists precisely to plan once the data arrives — leaving the
      // seller with nothing happening until their weekly slot, up to seven days away.
      return { planId, source, status: 'pending', rejections: validated.rejections };
    }

    // Stamped only once a plan has something in it. Re-arming cannot loop: every caller of
    // enqueueFirstPlan has its own one-shot latch, and the jobId is deterministic.
    await autopilotRepository.touchLastPlanned(dbName, marketplaceId, now);

    // The circuit breaker runs BEFORE anything is written, not between staging and
    // activation. Checked later it would fire after the account's live strategies had
    // already been superseded, stranding it with no automation at all — the safety
    // mechanism would cause the outage it exists to prevent.
    //
    // Spend up 100%+ (ACoS worse and above target) pauses, as before; spend up 50%+ only stops
    // the AI's bid raises and the plan goes ahead (applySafety).
    if (settings.mode === 'auto') {
      const step = await this.applySafety(userId, dbName, marketplaceId, settings,
        { recent7, prior7, excluded: breakerExcluded }, now, { planId, triggerOnly: true });
      if (step === 'pause' || step === 'escalate') {
        return { planId, source, status: 'failed', rejections: validated.rejections };
      }
    }

    const staged = await this.stagePlan(userId, dbName, planId);

    // Staging can legitimately fail (every bulkApplyPreset threw). Nothing live was changed
    // in that case, so the account keeps running what it was running; just stop here rather
    // than throwing and burning a worker retry on something a retry cannot fix.
    if (staged.status !== 'staged') {
      return { planId, source, status: staged.status, rejections: validated.rejections };
    }

    if (settings.mode === 'auto') {
      const applied = await this.activatePlan(userId, planId, dbName);
      // activatePlan rolls itself back and marks the plan failed when nothing could be
      // activated, so report what actually happened rather than assuming success.
      return {
        planId,
        source,
        status: applied.activated > 0 ? 'applied' : 'failed',
        rejections: validated.rejections,
      };
    }

    // Ask me first: while the plan waits, wasted spend still comes down on its campaigns.
    const guarded = await autopilotWasteGuardService.sync(userId, dbName, marketplaceId, settings, validated.plan, snapshot)
      .catch((err: Error) => { logger.warn(`autopilot: waste guard not synced userId=${userId} plan=${planId}: ${err.message}`); return 0; });

    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'plan_ready', plan_id: planId,
      detail: { campaigns: validated.plan.assignments.length },
      message: `Autopilot made a plan for ${validated.plan.assignments.length} campaign(s). It is waiting for your approval.${guarded ? ` Until then it cuts wasted spend on ${guarded} campaign(s) and raises nothing.` : ''}`,
    });
    // Tell the seller by email: a staged plan used to wait unseen for weeks (Dec 2026). One email
    // per plan for the first APPROVAL_EMAIL_STOP_DAYS of waiting, then the weekly summary reminds.
    await autopilotApprovalService.notifyReady(userId, dbName, marketplaceId, planId, validated.plan.assignments.length, {
      guarded, blocks: settings.negation_enabled === true, cap: settings.monthly_budget_cap != null,
    })
      .catch((err: unknown) => logger.warn(`autopilot: plan-ready email not queued userId=${userId} plan=${planId}: ${err instanceof Error ? err.message : String(err)}`));
    return { planId, source, status: 'staged', rejections: validated.rejections };
  },

  /** The marketplace's Advertising connection is flagged for reconnecting (revoked or lost access). */
  async adsNeedReconnect(dbName: string, marketplaceId: string): Promise<boolean> {
    try {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT 1 FROM user_credentials
          WHERE credential_type = 'Advertising-API' AND marketplace_id = ? AND deleted_at IS NULL AND reconnect_required_at IS NOT NULL LIMIT 1`,
        [marketplaceId],
      );
      return (rows as RowDataPacket[]).length > 0;
    } catch {
      return false; // unknown: keep waiting and retrying as before
    }
  },

  /**
   * What an empty plan means, said out loud — and, when it is empty only because the data
   * has not arrived yet, a retry in a few hours instead of a week of silence.
   */
  async recordEmptyPlan(
    userId: string, dbName: string, marketplaceId: string, planId: number,
    info: { campaignsWithData: number; inScope: number; scoped: boolean; attempt: number },
  ): Promise<void> {
    if (info.campaignsWithData === 0) {
      await autopilotRepository.updatePlan(dbName, planId, { error: NO_DATA_ERROR });
      // No data because Amazon stopped giving it (the connection needs the seller), not
      // because it has not arrived yet: say so, and stop retrying every six hours for a week.
      if (await this.adsNeedReconnect(dbName, marketplaceId)) {
        const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['waiting_for_data', 'needs_reconnect', 'planned', 'plan_ready', 'applied', 'nothing_to_do']);
        if (last?.kind !== 'needs_reconnect') {
          await autopilotRepository.addEvent(dbName, {
            marketplace_id: marketplaceId, kind: 'needs_reconnect', plan_id: planId,
            message: "Autopilot is waiting: Amazon stopped sharing this account's advertising data with Bid Bison. Reconnect Amazon Advertising in Settings; Autopilot picks it up again on its next run.",
          });
        }
        return;
      }
      // One diary line per wait, not one per retry.
      const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['waiting_for_data', 'planned', 'plan_ready', 'applied', 'nothing_to_do']);
      if (last?.kind !== 'waiting_for_data') {
        await autopilotRepository.addEvent(dbName, {
          marketplace_id: marketplaceId, kind: 'waiting_for_data', plan_id: planId,
          message: 'Autopilot is on and waiting for your Amazon data. It will try again every few hours.',
        });
      }
      if (info.attempt < NO_DATA_MAX_ATTEMPTS) {
        await this.enqueuePlan(userId, dbName, marketplaceId, 'first', info.attempt + 1, NO_DATA_RETRY_HOURS * 3600 * 1000);
      }
      return;
    }
    if (info.scoped && info.inScope === 0) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'nothing_to_do', plan_id: planId,
        message: 'None of the products you chose are in a campaign with recent data, so there was nothing to change.',
      });
      return;
    }
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'nothing_to_do', plan_id: planId,
      detail: { campaigns: info.inScope },
      message: `Autopilot checked ${info.inScope} campaign(s) and found nothing worth changing right now.`,
    });
  },

  /**
   * Writes the plan's strategies as INACTIVE masters and enqueues a dry-run of each.
   *
   * Staging before approval is forced by how preview works: previewStrategy needs a
   * master_rule_id, so there is no way to dry-run a strategy that does not yet exist. It
   * is safe because the rule engine only ever sweeps ACTIVE masters.
   *
   * Assignments are grouped BY PRESET, not per campaign: the engine already fans out over
   * campaign_list via `campaign_id IN (...)`, so eleven calls cover any plan, however many
   * campaigns it touches.
   */
  /**
   * Turns the plan's harvesting and negation block into the ONE thing that actually
   * harvests: a `search_term` master rule, in the shape keyword-harvesting.worker.ts reads.
   *
   * Until this existed the block was generated, validated, stored — and read by nothing.
   * Autopilot reported harvesting as "on" while no search term was ever promoted, and the
   * thresholds a seller entered at onboarding went into a column no worker opened.
   *
   * ONE rule per marketplace, updated in place rather than recreated each week. A fresh
   * rule every Monday would reset the schedule anchor, scatter the seller's history across
   * a growing pile of near-identical rules in the Keyword Harvesting page, and give them
   * nothing stable to edit.
   *
   * Staged INACTIVE and activated with the rest of the plan, so `suggest` mode does not
   * quietly start adding keywords to live campaigns before anyone has approved anything.
   */
  async syncHarvestingRule(
    dbName: string,
    marketplaceId: string,
    settings: AutopilotSettings,
    plan: AutopilotPlan,
    activate: boolean,
    opts: { blockOnly?: boolean } = {},
  ): Promise<number | null> {
    // The SELLER's switches decide (Autopilot setup, "Keywords" step; both on by default).
    // They used to be ANDed with the model's `enabled`, which the prompt told it to leave off
    // and the rule-based fallback always sets false: That Mouse ran Autopilot for 10+ days
    // with both switches on and not one term was harvested or blocked, while the page said it
    // would. The plan still picks the campaigns and the thresholds.
    // blockOnly: Ask me first before any plan was approved. Blocking wasted terms cuts spend, so it
    // runs from the start; adding keywords spends, so it waits for the seller's OK.
    const harvestOn = settings.harvesting_enabled && !opts.blockOnly;
    const negateOn  = settings.negation_enabled;
    if (!harvestOn && !negateOn) return null;

    // The campaigns to harvest FROM. The plan names them when the model picked a subset;
    // otherwise every campaign it assigned a strategy to, which is the set Autopilot is
    // managing. An empty list makes the worker return immediately, so there is nothing to
    // write.
    const campaignIds = (plan.harvesting?.campaignIds?.length
      ? plan.harvesting.campaignIds
      : plan.assignments.map((a) => a.campaignId));
    const campaignList: Record<string, string> = {};
    for (const id of new Set(campaignIds)) campaignList[String(id)] = '';
    if (!Object.keys(campaignList).length) return null;

    const target = settings.target_acos ?? 0;
    // The seller's own figures win over the model's. They stated them once, deliberately;
    // the model re-proposes them every week.
    const minClicks   = settings.harvest_min_clicks ?? plan.harvesting?.minClicks ?? 10;
    const acosMult    = settings.harvest_max_acos_multiple ?? plan.harvesting?.maxAcosMultiple ?? 1;
    // Blocking a wasteful term (0 orders) waits for at least 2 / the account's conversion rate
    // clicks (ad expert, Nov 2026): an account converting 1 click in 20 has not proved a term
    // wasteful at 15 clicks. The seller's own figure, when they gave one, still wins; the
    // plan's or the default is raised to that level (wasteNegativeMinClicks).
    const negClicks   = settings.negation_min_clicks_no_sale
      ?? (negateOn
        ? wasteNegativeMinClicks(
          plan.negation?.minClicksNoSale ?? 15,
          (await this.bidStats(dbName, marketplaceId).catch(() => null))?.cvr ?? null,
        )
        : plan.negation?.minClicksNoSale ?? 15);
    const negMatch    = settings.negation_match_type ?? plan.negation?.matchType ?? 'NEGATIVE_EXACT';

    // Promote a term only once it has converted. Clicks and ACoS alone would promote a
    // term that spent the money without ever producing an order.
    const criteria = harvestOn ? [
      { attribute: 'clicks', operator: '>=', value: minClicks },
      { attribute: 'orders', operator: '>=', value: 1 },
      ...(target > 0 ? [{ attribute: 'acos', operator: '<=', value: Math.round(target * acosMult * 100) / 100 }] : []),
    ] : [];

    // Negate the opposite case: enough clicks to be sure, and nothing to show for them.
    const negativeCriteria = negateOn ? [
      { attribute: 'clicks', operator: '>=', value: negClicks },
      { attribute: 'orders', operator: '==', value: 0 },
    ] : [];

    // The worker needs BOTH a negative criteria and target campaigns before it will negate.
    // Each term is blocked in the campaign where it wasted the money, not in every managed
    // campaign: a term that never sells in one may sell in another.
    const negTargets = negativeCriteria.length ? [NEGATE_IN_SOURCE_CAMPAIGN] : [];

    return upsertHarvestRule(dbName, marketplaceId, {
      activate,
      campaignList,
      criteria,
      negativeCriteria,
      negTargets,
      negMatch,
    });
  },

  async stagePlan(
    userId: string,
    dbName: string,
    planId: number,
  ): Promise<{ status: PlanStatus; appliedIds: number[] }> {
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row?.validated_plan) throw new Error('Plan not found or has nothing to apply.');

    const settings = await autopilotRepository.getSettings(dbName, row.marketplace_id);
    if (!settings) throw new Error('Autopilot settings not found for this marketplace.');
    assertRunnable(settings);

    const plan = JSON.parse(row.validated_plan) as AutopilotPlan;

    const snapshot = row.snapshot ? (JSON.parse(row.snapshot) as AutopilotSnapshot) : null;
    const byId = new Map((snapshot?.campaigns ?? []).map((c) => [c.campaignId, c]));
    // The ACoS the goal works out to (prompt v2); the seller's target on older snapshots.
    const accountTarget = snapshot?.goal?.effectiveTargetAcos ?? settings.target_acos ?? 0;

    // One strategy per (preset, target, bid cap): campaigns whose products carry the seller's
    // own target or bid cap (prompt v2 product rules) get a strategy of their own, so the
    // engine works each to its own figures. Without product rules this is one per preset.
    const groups = new Map<string, { presetKey: string; target: number; ceiling: number | null; campaigns: Array<{ campaign_id: string; campaign_name: string }> }>();
    for (const a of plan.assignments) {
      const c = byId.get(a.campaignId);
      const target = c?.v2?.target_acos ?? accountTarget;
      const ceiling = c?.v2?.bid_ceiling != null && settings.bid_ceiling != null ? Math.min(c.v2.bid_ceiling, settings.bid_ceiling) : (c?.v2?.bid_ceiling ?? null);
      const key = `${a.presetKey}|${target}|${ceiling ?? ''}`;
      const g = groups.get(key) ?? { presetKey: a.presetKey, target, ceiling, campaigns: [] };
      g.campaigns.push({ campaign_id: a.campaignId, campaign_name: c?.campaignName ?? a.campaignId });
      groups.set(key, g);
    }

    // NOTHING LIVE CHANGES HERE. Superseding the strategies a campaign is currently running
    // happens in activatePlan, not at staging time, and that separation is load-bearing:
    //
    //   - in suggest mode, merely PROPOSING a plan would otherwise switch the seller's
    //     working automation off and leave it off until they got round to approving;
    //   - in auto mode, the circuit breaker runs between staging and activation, so a trip
    //     would leave the old strategies deactivated and the new ones never activated —
    //     the safety mechanism would strand the account with no automation at all;
    //   - and a failure inside the create loop below would do the same.
    //
    // Staging writes only INACTIVE rows, which the rule engine never sweeps. It is inert.
    const appliedIds: number[] = [];
    for (const { presetKey, target, ceiling, campaigns } of groups.values()) {
      const preset = getPresetByKey(presetKey);
      if (!preset) continue;
      // A product's own bid cap below the account floor: the floor comes down under it (half
      // the cap, never under Amazon's minimum) so the strategy's limits stay valid.
      const minBid = getBidLimits(row.marketplace_id).minBid ?? 0.02;
      const floor = ceiling != null && settings.bid_floor != null && ceiling <= settings.bid_floor
        ? Math.max(minBid, Math.round((ceiling / 2) * 100) / 100)
        : settings.bid_floor;
      try {
        const result = await rulePresetService.bulkApplyPreset(userId, {
          preset_key:     presetKey,
          marketplace_id: row.marketplace_id,
          campaigns,
          target_acos:    target,
          ...(settings.break_even_acos != null ? { break_even: settings.break_even_acos } : {}),
          bid_floor:      floor,
          bid_ceiling:    ceiling ?? settings.bid_ceiling,
          // Always INACTIVE here. `auto` mode activates in a separate, explicit step so
          // the circuit breaker gets a chance to run between staging and activation.
          activate:       false,
          run_now:        false,
        });
        // ids is plural: a campaign list too large for the TEXT column is chunked into
        // several masters, and every one of them must be tracked for revert to work.
        appliedIds.push(...(result.ids ?? []));
      } catch (err) {
        logger.error(`autopilot: bulkApplyPreset failed preset=${presetKey} plan=${planId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // A plan that proposed assignments but created nothing is a failure, not a staged plan.
    // Left as 'staged' the seller would press Apply, activate zero masters, and be told it
    // worked — the worst possible outcome for a feature whose whole value is trust.
    if (plan.assignments.length > 0 && appliedIds.length === 0) {
      await autopilotRepository.updatePlan(dbName, planId, {
        status: 'failed',
        error: `Could not create any strategy from ${plan.assignments.length} assignment(s). See the logs for the per-preset failures.`,
      });
      logger.error(`autopilot: staging produced no strategies plan=${planId} userId=${userId}`);
      // Nothing live was touched, so the account keeps running whatever it was running.
      return { status: 'failed', appliedIds: [] };
    }

    // Harvesting rides along in applied_master_ids on purpose: that is what "Pause
    // Autopilot" and switching the mode off read, so the harvester stops with everything
    // else rather than carrying on alone after the seller thought they had turned it off.
    // Ask me first: the rule runs while the plan waits (it used to be switched off by every new
    // plan, even one the seller had approved before). Blocking only until a plan has been approved.
    const suggest = settings.mode === 'suggest';
    const approvedBefore = suggest && (await autopilotRepository.listPlans(dbName, { marketplace_id: row.marketplace_id, status: 'applied' }, 1, 0)).total > 0;
    const harvestId = await this.syncHarvestingRule(dbName, row.marketplace_id, settings, plan, suggest, { blockOnly: suggest && !approvedBefore })
      .catch((err: Error) => {
        logger.warn(`autopilot: harvesting rule failed plan=${planId}: ${err.message}`);
        return null;
      });
    if (harvestId) appliedIds.push(harvestId);

    await autopilotRepository.updatePlan(dbName, planId, {
      status: 'staged',
      applied_master_ids: appliedIds,
      staged_at: nowSec(),
    });

    // Dry-run each staged strategy so the seller sees what would change. Results land in
    // adv_applied_rule_logs with status='dry_run' and are read through the existing
    // get-applied-rule-logs endpoint — no new endpoint needed.
    // All at once, each with a known job id (the review screen asks which are still queued).
    await Promise.all(appliedIds.map((masterId) =>
      rulePresetService.previewStrategy(userId, masterId, row.marketplace_id, { jobId: previewJobId(planId, masterId), urgent: true })
        .catch((err: Error) => logger.warn(`autopilot: preview failed master=${masterId}: ${err.message}`)),
    ));

    logger.info(`autopilot: staged plan=${planId} masters=${appliedIds.length} userId=${userId}`);
    // Returns what it just wrote rather than re-reading the row. The caller only needs to
    // know whether staging succeeded, and a re-read is both a wasted query and a chance
    // for the answer to disagree with the write that produced it.
    return { status: 'staged', appliedIds };
  },

  /**
   * Removes the strategies created by earlier plans that are still sitting `staged` —
   * i.e. written but never approved — so a superseded plan leaves nothing behind.
   *
   * Only `staged` plans are touched. An `applied` plan's masters are live and are handled
   * by the supersede-before-apply step in stagePlan instead; deleting them here would take
   * a campaign's working strategy away and leave it unmanaged until the new plan lands.
   */
  async cleanupStagedPlans(
    userId: string,
    dbName: string,
    marketplaceId: string,
    exceptPlanId: number,
  ): Promise<number> {
    const { rows } = await autopilotRepository
      .listPlans(dbName, { marketplace_id: marketplaceId, status: 'staged' }, 50, 0)
      .catch(() => ({ rows: [] as AutopilotPlanRow[], total: 0 }));

    // The harvesting rule is one rule per marketplace that every plan points at, rewritten in
    // place by the plan being staged now: deleting it here lost its history and, in Ask me
    // first, the blocking it does while plans wait.
    const shared = new Set(rows.length ? await autopilotRepository.harvestRuleIds(dbName, marketplaceId).catch(() => [] as number[]) : []);

    let removed = 0;
    for (const plan of rows) {
      if (plan.id === exceptPlanId) continue;
      for (const masterId of plan.applied_master_ids) {
        if (shared.has(Number(masterId))) continue;
        await rulePresetService.deleteStrategy(userId, masterId)
          .then(() => { removed += 1; })
          .catch((err: Error) =>
            logger.warn(`autopilot: cleanup failed master=${masterId} plan=${plan.id}: ${err.message}`),
          );
      }
      // A staged plan supersedes nothing (that only happens at activation), so this loop is
      // normally empty. Kept as a safety net for any row that recorded ids before the
      // supersede step moved out of stagePlan.
      for (const masterId of plan.superseded_master_ids) {
        await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE')
          .catch((err: Error) =>
            logger.warn(`autopilot: cleanup restore failed master=${masterId} plan=${plan.id}: ${err.message}`),
          );
      }
    }

    if (removed) logger.info(`autopilot: cleaned up ${removed} stale staged master(s) userId=${userId} mkt=${marketplaceId}`);
    return removed;
  },

  /**
   * Flips a staged plan's masters to ACTIVE. This is what the UI's "Apply" really does, and
   * it is the ONLY point at which anything the rule engine can see changes.
   *
   * Supersede-then-activate, in that order. Two ACTIVE masters over one campaign means two
   * sets of tiers bidding against each other in the same daily sweep, with whichever ran
   * last winning by accident. Deactivating first makes that impossible rather than unlikely.
   *
   * The gap is deliberately the short way round: a campaign is briefly unmanaged between
   * the two calls, rather than unmanaged for however long a staged plan sits unapproved.
   */
  async activatePlan(userId: string, planId: number, dbNameHint?: string): Promise<{ id: number; activated: number; superseded: number; expected: number; levers?: LeverOutcome }> {
    const dbName = dbNameHint ?? (await requireDb(userId)).dbName;
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row) throw new Error('Plan not found');
    if (row.status !== 'staged') throw new Error(`Plan is ${row.status}, so there is nothing to activate.`);

    const plan = row.validated_plan
      ? (JSON.parse(row.validated_plan) as AutopilotPlan)
      : { assignments: [] as AutopilotPlan['assignments'] } as AutopilotPlan;
    const targeted = new Set(plan.assignments.map((a) => a.campaignId));
    const newMasters = new Set(row.applied_master_ids);

    // A plan with no strategies (only budget / placement / campaign items, prompt v2 Phase 2)
    // must not supersede the strategies that are running: there is nothing to replace them with.
    if (!row.applied_master_ids.length) {
      const levers = await autopilotLeversService.applyPlanLevers(userId, dbName, row.marketplace_id, planId, plan);
      await autopilotRepository.updatePlan(dbName, planId, { status: 'applied', applied_at: nowSec() });
      return { id: planId, activated: 0, superseded: 0, expected: 0, levers };
    }

    // Ask me first: the waste guard kept spend down while the plan waited. The plan's strategies
    // carry the same cut, so it goes now (deleted, not superseded: a revert must not bring it back).
    await autopilotWasteGuardService.remove(userId, dbName, row.marketplace_id)
      .catch((err: Error) => logger.warn(`autopilot: waste guard not removed plan=${planId}: ${err.message}`));

    const superseded: number[] = [];
    const [existing, owned] = await Promise.all([
      rulePresetService.listActiveStrategies(userId, row.marketplace_id)
        .catch(() => ({ records: [] as Array<Record<string, unknown>>, total: 0 })),
      autopilotRepository.listOwnMasterIds(dbName, row.marketplace_id),
    ]);

    for (const s of existing.records as Array<Record<string, unknown>>) {
      if (String(s['rule_status'] ?? '') !== 'ACTIVE') continue;
      const masterId = Number(s['id']);
      // Autopilot supersedes only what Autopilot created. A strategy the seller applied
      // themselves from the AI Strategies page is an explicit decision, and replacing it
      // without being asked is not Autopilot's call — buildSnapshot keeps those campaigns
      // out of the plan entirely, so reaching one here would already be a bug.
      if (!owned.has(masterId)) continue;
      // Never deactivate a master this same plan created — they are INACTIVE at this point,
      // so the status check already excludes them, but the guard costs nothing and the
      // failure it prevents (a plan superseding itself) is silent and total.
      if (newMasters.has(masterId)) continue;
      // EVERY earlier Autopilot strategy goes, not only those sharing a campaign with the new
      // plan: the latest plan is the whole of what Autopilot runs. Keeping the ones whose
      // campaigns dropped out of the plan left them bidding for ever on campaigns the plan no
      // longer chose (audit, Nov 2026: three stale strategies still on beside the latest plan,
      // and every one counted as "managed" by the monthly cap).
      try {
        await setOwnMasterStatus(userId, dbName, masterId, 'INACTIVE');
        superseded.push(masterId);
      } catch (err) {
        logger.warn(`autopilot: failed to supersede master=${masterId} plan=${planId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // One strategy per lever: campaigns a Rule Book bid rule of the seller's took over since
    // the plan was made are left out (the rule wins); a strategy left with none stays off.
    const emptied = await leaveRuleBookCampaignsOut(dbName, row.marketplace_id, row.applied_master_ids, planId);

    let activated = 0;
    for (const masterId of row.applied_master_ids) {
      if (emptied.has(Number(masterId))) continue;
      try {
        await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE');
        activated += 1;
      } catch (err) {
        logger.warn(`autopilot: activate failed master=${masterId} plan=${planId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // If not one new strategy could be activated, put back what was just superseded rather
    // than leaving the campaign with nothing running at all.
    if (activated === 0 && superseded.length > 0) {
      for (const masterId of superseded) {
        await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE')
          .catch((err: Error) => logger.warn(`autopilot: rollback restore failed master=${masterId}: ${err.message}`));
      }
      await autopilotRepository.updatePlan(dbName, planId, {
        status: 'failed',
        error: 'No strategy could be activated; the previous strategies were restored.',
      });
      logger.error(`autopilot: activation failed entirely plan=${planId} userId=${userId}, restored ${superseded.length} strategy(ies)`);
      return { id: planId, activated: 0, superseded: 0, expected: row.applied_master_ids.length };
    }

    await autopilotRepository.updatePlan(dbName, planId, {
      status: 'applied',
      superseded_master_ids: superseded,
      applied_at: nowSec(),
    });
    // Ask me first: the harvesting rule only blocked while the plan waited. Approved, it adds
    // winners too (same rule, rewritten in place).
    const approvedSettings = await autopilotRepository.getSettings(dbName, row.marketplace_id).catch(() => null);
    if (approvedSettings?.mode === 'suggest') {
      await this.syncHarvestingRule(dbName, row.marketplace_id, approvedSettings, plan, true)
        .catch((err: Error) => logger.warn(`autopilot: harvesting rule not widened plan=${planId}: ${err.message}`));
    }
    logger.info(`autopilot: applied plan=${planId} masters=${activated}/${row.applied_master_ids.length} superseded=${superseded.length} userId=${userId}`);
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: row.marketplace_id, kind: 'applied', plan_id: planId,
      detail: { strategies: activated, campaigns: targeted.size },
      message: `Autopilot started ${activated} strategy(ies) on ${targeted.size} campaign(s). Bid changes begin with the next AI check (every 48 hours).`,
    });
    // Prompt v2 Phase 2: the plan's budget moves and placement changes (practice unless
    // AUTOPILOT_LEVERS_LIVE), and a diary line for proposed campaigns waiting for an OK.
    const levers = await autopilotLeversService.applyPlanLevers(userId, dbName, row.marketplace_id, planId, plan)
      .catch((err: Error) => { logger.warn(`autopilot: levers not applied plan=${planId}: ${err.message}`); return undefined; });
    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId).catch((err: Error) => logger.warn(`autopilot: lifecycle update failed: ${err.message}`));
    return { id: planId, activated, superseded: superseded.length, expected: row.applied_master_ids.length, ...(levers ? { levers } : {}) };
  },

  /**
   * The seller's Apply. With `autoNext` (the "Apply the next plans by themselves" box, Dec 2026)
   * an Ask me first account moves to Do it for me once this plan is live, so later plans start
   * on their own; Change settings switches it back. Only after a real activation: a failed one
   * changes no mode.
   */
  async approvePlan(userId: string, planId: number, opts: { autoNext?: boolean } = {}): Promise<Awaited<ReturnType<typeof this.activatePlan>> & { mode_changed?: boolean }> {
    const { dbName } = await requireDb(userId);
    const result = await this.activatePlan(userId, planId, dbName);
    if (!opts.autoNext || (result.activated === 0 && result.expected > 0)) return result;
    const row = await autopilotRepository.getPlanById(dbName, planId);
    const settings = row ? await autopilotRepository.getSettings(dbName, row.marketplace_id) : null;
    if (!row || settings?.mode !== 'suggest') return result;
    await this.saveSettings(userId, row.marketplace_id, { mode: 'auto' });
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: row.marketplace_id, kind: 'mode_changed', plan_id: planId,
      message: 'You chose to let Autopilot apply its next plans by itself (Do it for me). Change it back any time in Change settings.',
    }).catch((err: Error) => logger.warn(`autopilot: mode diary line failed plan=${planId}: ${err.message}`));
    return { ...result, mode_changed: true };
  },

  /**
   * Prompt v2 Phase 2: creates proposed campaign `index` of a plan, after the seller's click.
   * The start bid is the account's own 30-day cost per click (inside the bid limits).
   */
  async createProposedCampaign(userId: string, planId: number, index: number): Promise<{ campaign_id: string }> {
    const { dbName } = await requireDb(userId);
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row) throw new Error('Plan not found.');
    const stats = await this.bidStats(dbName, row.marketplace_id).catch(() => null);
    return autopilotLeversService.createProposedCampaign(userId, dbName, planId, index, stats?.cpc ?? null);
  },

  /** Rejects a staged plan: delete what it created, restore what it superseded. */
  async discardPlan(userId: string, planId: number): Promise<{ id: number; removed: number; restored: number }> {
    const { dbName } = await requireDb(userId);
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row) throw new Error('Plan not found');

    // The harvesting rule is one rule per marketplace, shared by every plan. In Ask me first it
    // blocks wasted terms while plans wait, so saying no to a plan leaves it running.
    const keep = new Set<number>();
    if ((await autopilotRepository.getSettings(dbName, row.marketplace_id).catch(() => null))?.mode === 'suggest') {
      for (const id of await autopilotRepository.harvestRuleIds(dbName, row.marketplace_id).catch(() => [] as number[])) keep.add(id);
    }

    let removed = 0;
    for (const masterId of row.applied_master_ids) {
      if (keep.has(Number(masterId))) continue;
      await rulePresetService.deleteStrategy(userId, masterId)
        .then(() => { removed += 1; })
        .catch((err: Error) => logger.warn(`autopilot: discard failed master=${masterId}: ${err.message}`));
    }

    let restored = 0;
    for (const masterId of row.superseded_master_ids) {
      await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE')
        .then(() => { restored += 1; })
        .catch((err: Error) => logger.warn(`autopilot: restore failed master=${masterId}: ${err.message}`));
    }

    await autopilotRepository.updatePlan(dbName, planId, { status: 'discarded' });
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: row.marketplace_id, kind: 'discarded', plan_id: planId,
      message: 'You said no to a plan. Nothing was changed.',
    });
    return { id: planId, removed, restored };
  },

  /**
   * Reverts an APPLIED plan.
   *
   * Be precise about what this does: it deactivates the strategies the plan created and
   * reactivates the ones it replaced. It does NOT restore bids already written to Amazon —
   * that would need a per-entity snapshot taken before each run. The UI copy must say
   * "stops further changes", never "undoes changes".
   */
  async revertPlan(userId: string, planId: number): Promise<{ id: number; deactivated: number; restored: number }> {
    const { dbName } = await requireDb(userId);
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row) throw new Error('Plan not found');

    let deactivated = 0;
    for (const masterId of row.applied_master_ids) {
      await setOwnMasterStatus(userId, dbName, masterId, 'INACTIVE')
        .then(() => { deactivated += 1; })
        .catch((err: Error) => logger.warn(`autopilot: revert failed master=${masterId}: ${err.message}`));
    }

    let restored = 0;
    for (const masterId of row.superseded_master_ids) {
      await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE')
        .then(() => { restored += 1; })
        .catch((err: Error) => logger.warn(`autopilot: restore failed master=${masterId}: ${err.message}`));
    }

    await autopilotRepository.updatePlan(dbName, planId, { status: 'discarded' });
    logger.info(`autopilot: reverted plan=${planId} deactivated=${deactivated} restored=${restored} userId=${userId}`);
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: row.marketplace_id, kind: 'discarded', plan_id: planId,
      message: 'You stopped a plan. Autopilot will make no more changes from it.',
    });
    return { id: planId, deactivated, restored };
  },

  /**
   * Deactivates every strategy Autopilot currently has running for this marketplace, and
   * nothing else.
   *
   * Shared by the Pause button and by switching the mode to `off`, because both must mean
   * the same thing to a seller: Autopilot stops changing my bids. Ownership is taken from
   * autopilot_plans, never from rule_mode — see listOwnMasterIds.
   */
  /** Switches the latest applied plan's strategies back on (after a pause). Returns how many. */
  async reactivateLatestApplied(userId: string, dbName: string, marketplaceId: string): Promise<number> {
    const { rows } = await autopilotRepository.listPlans(dbName, { marketplace_id: marketplaceId, status: 'applied' }, 1, 0)
      .catch(() => ({ rows: [] as AutopilotPlanRow[], total: 0 }));
    const plan = rows[0];
    // Ask me first: the waste guard of the plan still waiting goes back on with the rest.
    const guard = await autopilotRepository.wasteGuardIds(dbName, marketplaceId);
    let n = 0;
    if (guard.length) {
      const guardEmptied = await leaveRuleBookCampaignsOut(dbName, marketplaceId, guard, plan?.id ?? 0);
      for (const masterId of guard) {
        if (guardEmptied.has(masterId)) continue;
        await setOwnMasterStatus(userId, dbName, masterId, 'ACTIVE')
          .then(() => { n += 1; })
          .catch((err: Error) => logger.warn(`autopilot: reactivate failed waste guard master=${masterId}: ${err.message}`));
      }
    }
    if (!plan) return n;
    // Rule Book bid rules switched on while Autopilot was paused keep their campaigns.
    const emptied = await leaveRuleBookCampaignsOut(dbName, marketplaceId, plan.applied_master_ids, plan.id);
    for (const masterId of plan.applied_master_ids) {
      if (emptied.has(Number(masterId))) continue;
      await setOwnMasterStatus(userId, dbName, Number(masterId), 'ACTIVE')
        .then(() => { n += 1; })
        .catch((err: Error) => logger.warn(`autopilot: reactivate failed master=${masterId} plan=${plan.id}: ${err.message}`));
    }
    return n;
  },

  async deactivateOwnStrategies(userId: string, dbName: string, marketplaceId: string): Promise<number> {
    const [strategies, owned] = await Promise.all([
      rulePresetService.listActiveStrategies(userId, marketplaceId)
        .catch(() => ({ records: [] as Array<Record<string, unknown>>, total: 0 })),
      autopilotRepository.listOwnMasterIds(dbName, marketplaceId),
    ]);

    let deactivated = 0;
    for (const s of strategies.records as Array<Record<string, unknown>>) {
      if (String(s['rule_status'] ?? '') !== 'ACTIVE') continue;
      const masterId = Number(s['id']);
      if (!owned.has(masterId)) continue;
      await setOwnMasterStatus(userId, dbName, masterId, 'INACTIVE')
        .then(() => { deactivated += 1; })
        .catch((err: Error) => logger.warn(`autopilot: deactivate failed master=${masterId}: ${err.message}`));
    }
    return deactivated;
  },

  /**
   * Kill switch: stop planning AND deactivate everything Autopilot currently runs.
   *
   * Only masters carrying rule_mode='AI_STRATEGY' are touched — setStrategyStatus refuses
   * anything else — so a seller's hand-written rules survive a pause untouched.
   */
  async pause(userId: string, marketplaceId: string, reason = 'Paused by user'): Promise<{ deactivated: number }> {
    const { dbName } = await requireDb(userId);
    await autopilotRepository.pauseAutopilot(dbName, marketplaceId, reason);
    void this.syncAdminFlag(userId, dbName);

    const deactivated = await this.deactivateOwnStrategies(userId, dbName, marketplaceId);
    await daypartingAutopilotService.removeAll(dbName, marketplaceId);
    logger.info(`autopilot: paused userId=${userId} mkt=${marketplaceId} deactivated=${deactivated} - ${reason}`);
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'paused',
      message: reason === 'Paused by user' ? 'You paused Autopilot.' : `Autopilot was paused: ${reason}`,
    });
    return { deactivated };
  },

  /**
   * Clears the pause and switches back on what the pause switched off: the strategies of the
   * latest applied plan. Without that, a resume within three days of the last plan turned
   * nothing on, and Autopilot showed "running" with no strategy active until the next weekly
   * plan (audit, Nov 2026: six days after a circuit-breaker resume). With no applied plan to
   * restore, a plan is made now.
   */
  async resume(userId: string, marketplaceId: string, message = 'You resumed Autopilot.'): Promise<void> {
    const { dbName } = await requireDb(userId);
    await autopilotRepository.resumeAutopilot(dbName, marketplaceId);
    // A resume ends the safety check's state too (the grace week below keeps it from
    // starting again on the same numbers). Best-effort: a tenant not migrated yet has no column.
    await autopilotRepository.setSafety(dbName, marketplaceId, { state: null, since: null, clearSince: null }, null)
      .catch((err: Error) => logger.warn(`autopilot: safety state not cleared on resume userId=${userId} mkt=${marketplaceId}: ${err.message}`));
    void this.syncAdminFlag(userId, dbName);
    // kind 'resumed' either way: it also starts the breaker's grace week.
    await autopilotRepository.addEvent(dbName, { marketplace_id: marketplaceId, kind: 'resumed', message });
    const s = await autopilotRepository.getSettings(dbName, marketplaceId);
    const restored = s && s.mode !== 'off' ? await this.reactivateLatestApplied(userId, dbName, marketplaceId) : 0;
    logger.info(`autopilot: resumed userId=${userId} mkt=${marketplaceId} restored=${restored} - ${message}`);
    if (s && s.mode !== 'off' && restored === 0) {
      await this.enqueuePlan(userId, dbName, marketplaceId, 'manual', 0);
    }
    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
  },

  /**
   * The breaker's two 7-day windows (established campaigns only, breakerKpis), without the
   * rest of the planner's snapshot: the daily safety check needs only these.
   */
  async breakerWindows(dbName: string, marketplaceId: string, now = nowSec()): Promise<{ recent7: KpiSnapshot; prior7: KpiSnapshot; excluded: number }> {
    const wRecent = dateWindow(now, 7);
    const wPrior = dateWindow(now, 7, 8);
    const [bucketsRecent, bucketsPrior, meta] = await Promise.all([
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, wRecent.start, wRecent.end),
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, wPrior.start, wPrior.end),
      advertisingRepository.listAllCampaignsMeta(dbName, { marketplace_id: marketplaceId }),
    ]);
    const startById = new Map<string, unknown>();
    for (const row of meta) {
      const id = String(row['campaign_id'] ?? '');
      if (id && !startById.has(id)) startById.set(id, row['start_date']);
    }
    const b = breakerKpis(flattenBuckets(bucketsRecent), flattenBuckets(bucketsPrior), (id) => ageDaysFrom(startById.get(id), now));
    return { recent7: b.recent7, prior7: b.prior7, excluded: b.excluded };
  },

  /**
   * Runs the spend safety check on two 7-day windows and acts on it (utils/autopilot-guard.util.ts
   * nextSafety): starts a raises stop or a pause, keeps it, or ends it (at least SAFETY_MIN_DAYS
   * from the start, and SAFETY_CLEAR_DAYS of clear numbers). Diary line and seller email on start
   * and on end. `triggerOnly` (plan time): only starts or escalates; keeping and ending are the
   * daily tick's. Returns the step taken.
   */
  async applySafety(
    userId: string,
    dbName: string,
    marketplaceId: string,
    settings: AutopilotSettings,
    w: { recent7: KpiSnapshot; prior7: KpiSnapshot; excluded: number },
    now: number,
    opts: { planId?: number; triggerOnly?: boolean } = {},
  ): Promise<SafetyStep> {
    const verdict = shouldTripCircuitBreaker(w.recent7, w.prior7, settings.target_acos);
    if (verdict.trip && w.excluded > 0) {
      verdict.reason += ` (${w.excluded} campaign${w.excluded === 1 ? '' : 's'} under ${BREAKER_MIN_CAMPAIGN_AGE_DAYS} days old left out)`;
    }
    const cur = safetyMarkOf(settings);
    // A seller who resumed Autopilot has looked at the numbers and chosen to carry on:
    // starting again on the same numbers the next minute only stops all optimisation.
    const resumed = verdict.trip
      ? await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['resumed']).catch(() => null)
      : null;
    const inGrace = !!resumed && now - resumed.created_at < BREAKER_GRACE_AFTER_RESUME_DAYS * SECONDS_PER_DAY;
    if (inGrace && resumed) {
      logger.info(`autopilot: safety check would trip but the seller resumed ${Math.floor((now - resumed.created_at) / 3600)}h ago, carrying on userId=${userId} mkt=${marketplaceId} - ${verdict.reason}`);
    }
    const { mark, step } = nextSafety(cur, verdict.level, now, inGrace);
    const starts = step === 'stop_raises' || step === 'pause' || step === 'escalate';
    if (opts.triggerOnly && !starts) return 'none';
    if (step === 'none') return step;

    const fail = (what: string) => (err: Error) =>
      logger.warn(`autopilot: safety ${what} not stored userId=${userId} mkt=${marketplaceId}: ${err.message}`);

    if (step === 'hold' || step === 'clearing') {
      await autopilotRepository.setSafety(dbName, marketplaceId, mark).catch(fail(step));
      return step;
    }

    const detail: SafetyDetail | null = starts ? {
      spend_up_pct: verdict.spendChangePct == null ? null : round1(verdict.spendChangePct),
      acos: round1(w.recent7.acos), prior_acos: round1(w.prior7.acos),
      target_acos: settings.target_acos, reason: verdict.reason,
    } : null;

    if (starts) {
      await autopilotRepository.setSafety(dbName, marketplaceId, mark, detail).catch(fail(step));
      if (step !== 'stop_raises') {
        if (opts.planId != null) {
          await autopilotRepository.updatePlan(dbName, opts.planId, { status: 'failed', error: `Circuit breaker: ${verdict.reason}` });
        }
        await autopilotRepository.pauseAutopilot(dbName, marketplaceId, `Circuit breaker: ${verdict.reason}`);
        void this.syncAdminFlag(userId, dbName);
      }
      logger.warn(`autopilot: safety check ${step} userId=${userId} mkt=${marketplaceId} plan=${opts.planId ?? '-'} - ${verdict.reason}`);
    } else if (cur.state === 'paused' && settings.paused_at != null) {
      // step === 'clear' on a breaker pause: Autopilot starts again (resume also clears the mark).
      await this.resume(userId, marketplaceId,
        'Autopilot started again by itself: spend and ACoS have been back within limits for 3 days.');
    } else {
      await autopilotRepository.setSafety(dbName, marketplaceId, mark, null).catch(fail(step));
    }

    const words = safetyWords(step, detail ?? settings.safety_detail ?? { spend_up_pct: null, acos: null, target_acos: settings.target_acos }, safetyClearsAt(mark, now));
    // A pause keeps the diary line it always had ('failed', which the timeline already shows).
    const paused = step === 'pause' || step === 'escalate';
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId,
      kind: paused ? 'failed' : step === 'clear' ? 'safety_cleared' : 'safety_raises_stopped',
      plan_id: opts.planId ?? null, detail,
      message: paused ? `Autopilot paused itself to protect your money: ${verdict.reason}` : words.diary,
    });
    // One email when it starts (or escalates) and one when it ends; the job id keeps a retry
    // from sending the same one twice.
    await queueAutopilotNotice(userId, {
      logAs: step === 'clear' ? 'Autopilot safety check cleared' : 'Autopilot safety check',
      subject: words.subject, heading: words.heading, paragraphs: words.paragraphs,
    }, `autopilot-safety-${step}-${userId}-${marketplaceId}-${step === 'clear' ? now : mark.since ?? now}`);
    return step;
  },

  /**
   * Daily (the budget-pace tick): the spend safety check for one marketplace. Starts, keeps or
   * ends a raises stop or a breaker pause; a seller's own pause is never touched, and Autopilot
   * switched off forgets any state. Returns what happened, for the log.
   */
  async safetyCheck(userId: string, dbName: string, marketplaceId: string): Promise<SafetyStep | 'off' | 'seller_pause'> {
    const s = await autopilotRepository.getSettings(dbName, marketplaceId);
    if (!s || s.mode === 'off') {
      if (s?.safety_state) {
        await autopilotRepository.setSafety(dbName, marketplaceId, { state: null, since: null, clearSince: null }, null)
          .catch((err: Error) => logger.warn(`autopilot: safety state not cleared (off) userId=${userId}: ${err.message}`));
      }
      return 'off';
    }
    // Paused by a person (not by the breaker): the safety check stays out of it, so it can
    // neither take over the pause nor resume it later (review, Nov 2026: a seller pause during
    // "raises stopped" was escalated, renamed a breaker pause and then resumed on its own).
    if (s.paused_at != null && (!isBreakerPause(s.paused_reason ?? null) || safetyMarkOf(s).state !== 'paused')) {
      if (!isBreakerPause(s.paused_reason ?? null) && s.safety_state) {
        await autopilotRepository.setSafety(dbName, marketplaceId, { state: null, since: null, clearSince: null }, null)
          .catch((err: Error) => logger.warn(`autopilot: safety state not cleared (seller pause) userId=${userId}: ${err.message}`));
      }
      return 'seller_pause';
    }
    const now = nowSec();
    const w = await this.breakerWindows(dbName, marketplaceId, now);
    return this.applySafety(userId, dbName, marketplaceId, s, w, now);
  },

  async listPlans(
    userId: string,
    q: { marketplace_id?: string; status?: AutopilotPlanRow['status'] },
    limit = 25,
    offset = 0,
  ): Promise<{ rows: AutopilotPlanRow[]; total: number }> {
    const { dbName } = await requireDb(userId);
    return autopilotRepository.listPlans(dbName, q, limit, offset);
  },

  async getPlan(userId: string, planId: number): Promise<AutopilotPlanRow | null> {
    const { dbName } = await requireDb(userId);
    return autopilotRepository.getPlanById(dbName, planId);
  },

  /**
   * The review screen's "bid changes this would make": every strategy of the plan in ONE read
   * (the screen used to ask once per strategy, several times over), plus how many of the
   * previews are still queued or running so it knows when to stop waiting. A finished job is
   * removed from the queue, so a job that is gone has finished (or never started).
   */
  async dryRun(userId: string, planId: number, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const plan = await autopilotRepository.getPlanById(dbName, planId);
    if (!plan) return null;
    const masterIds = plan.applied_master_ids ?? [];
    const [found, jobs] = await Promise.all([
      autopilotRepository.listDryRunRows(dbName, marketplaceId, masterIds, DRY_RUN_ROWS_MAX + 1),
      Promise.all(masterIds.map((id) => ruleEvaluationQueue.getJob(previewJobId(planId, id)).catch(() => null))),
    ]);
    const pending = jobs.filter(Boolean).length;
    return {
      rows: found.slice(0, DRY_RUN_ROWS_MAX),
      truncated: found.length > DRY_RUN_ROWS_MAX,
      strategies: masterIds.length,
      pending,
    };
  },

  /**
   * The SECONDARY trigger, called from the first-analysis-email sweep when a new account's
   * data settles.
   *
   * Deliberately self-contained and fire-and-forget-safe: it is a no-op when Autopilot is
   * off, paused, or has already planned, and it uses a deterministic jobId so BullMQ
   * dedupes repeat calls. That is what keeps it from entangling with the email feature —
   * that service gains one import and one `if`, and nothing about its own latch changes.
   */
  async enqueueFirstPlan(userId: string, dbName: string): Promise<void> {
    const all = await autopilotRepository.listSettings(dbName);
    for (const s of all) {
      if (s.mode === 'off' || s.paused_at != null || s.last_planned_at != null) continue;
      // Not the id the settings save uses: sharing one meant this call, made once the data
      // had arrived, was dropped as a duplicate of the earlier plan that ran on no data.
      await this.enqueuePlan(userId, dbName, s.marketplace_id, 'first', 0);
    }
  },
};

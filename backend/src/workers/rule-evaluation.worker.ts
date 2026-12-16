/**
 * rule-evaluation.worker.ts
 *
 * Evaluates all ACTIVE rules for a user+marketplace and — when mode='live' —
 * applies the resulting bid/budget changes via the Amazon Advertising API.
 *
 * Supported rule types:
 *   bid    → keyword-level bid changes (SP targeting report)
 *   budget → campaign-level budget changes (all_campaign_list)
 *
 * Flow per sub-rule:
 *   1. Fetch entities (keywords or campaigns) filtered by campaign_list + filtered_by
 *   2. Compute 30-day aggregate KPI metrics per entity
 *   3. Evaluate ALL criteria (AND logic)
 *   4. Compute new bid / budget
 *   5. Skip if unchanged or already applied today (dedup guard)
 *   6. Live: call Amazon API in one batched request
 *   7. Log every outcome in adv_applied_rule_logs
 */

import { Worker }                       from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import type { Pool, RowDataPacket }     from 'mysql2/promise';
import { redisConnection }              from '../queues/redis.js';
import { ruleEvalSlotDay } from '../utils/schedule-catchup.util.js';
import { ruleEvalHeartbeat }            from '../services/rule-eval-heartbeat.service.js';
import { getTenantPool }                from '../lib/tenant-db.js';
import { ensureAppliedRuleLogSchema } from '../lib/applied-rule-log-schema.js';
import { recordBaseline, type BaselineEntityType, type BaselineRow } from '../lib/automation-baseline.js';
import { changeEventService, adTypeOf as changeAdTypeOf, type ChangeEventInput } from '../services/change-event.service.js';
import { AmazonAdvertisingClient }      from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES }                  from '../lib/queue.js';
import { evaluateRule, computeNewBid, computeNewBudget, computeNewPortfolioBudget } from '../utils/rule-engine.util.js';
import { PAUSE_STREAK_DAYS, STOCK_STALE_DAYS, adPauseBlock, computeDaysOfStock, coverWithReceiving, decideGuardAction, demandSample, guardDataNotes, guardRunSummary, guardSignals, multiOfferStock, pauseHeir, skuStockOf, skuStockText, type DailyUnitsRow, type OtherRuleState, type SkuStock } from '../utils/inventory-guard.util.js';
import { isRuleDueToday, nextDueDate } from '../utils/rule-schedule.util.js';
import { newRunTally } from '../utils/rule-run-summary.util.js';
import { noteChecked, noteLogged, noteNothingToCheck, ruleRunStore, storeRunSummary } from '../lib/rule-run-store.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { parseStrategyAdType, parseStrategyLookbackDays } from '../utils/ad-type.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { atLeastFloor } from '../utils/max-bid.util.js';
import { inHoldout } from '../utils/ai-holdout.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { RAISES_STOPPED_TEXT, isSevereBleeder, watchOnlyCut, watchText, allowedCostPerOrder, applyManualCeiling, cautiousCut, cautiousRaise, changeText, directionGuard, heldText, isNoConvertTier, manualCapRestore, manualCapText, manualRestoreText, raiseBrokeCeiling, raiseStillPays, rollbackBid, rollbackLimit, rollbackText, tierMinClicks, wasteMinClicks, wasteStep, wasteVerdict } from '../utils/ai-raise.util.js';
import { capBid } from '../utils/max-bid.util.js';
import { learnedMinBids, maxBidResolver } from '../repositories/max-bid.repository.js';
import { sdBidControlRepository } from '../repositories/sd-bid-control.repository.js';
import { flagFromRefusals } from '../services/sd-bid-control.service.js';
import { placementRepository } from '../repositories/placement.repository.js';
import { holdForPlacements, type PlacementSpend, type Placements } from '../utils/placement-cpc.util.js';
import { placementTunerService, placementWindow } from '../services/placement-tuner.service.js';
import { lowImpressionService } from '../services/low-impression.service.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger }                       from '../utils/logger.js';
import { loadDailyUnitsByAsin, loadFirstSeenDates, loadOutOfStockDates, loadSkuStock, loadStockByAsin, resolveGuardAsins, type StockReading } from '../repositories/inventory.repository.js';
import { bandFor, bandLimitText, parseStockBidBands } from '../utils/stock-rule.util.js';
import { dataFetchGate }                from '../services/data-fetch-gate.service.js';
import { subscriptionPauseGate }        from '../services/subscription-pause-gate.service.js';
import {
  AD_TYPE_KEY, AiCheck, aiCheckStore, aiPlacementHold, aiHoldSet, aiManualCaps, aiOrderValues, aiRaisesStopped, aiRollbacks, aiSeen, currentAiScope, lastScheduledCheckAt, orderValueFor, targetAcosOf,
  type NoteInfo,
} from '../services/ai-check.service.js';
import { AI_DATA_LAG_DAYS, aiCheckDueToday, aiScheduleOf } from '../utils/ai-check.util.js';
import { maybeQueueFirstCheckEmail } from '../services/ai-check-email.service.js';
import { aiCheckSchemaService } from '../services/user-db-migration.service.js';
import type { RuleEvaluationJobData }   from '../types/advertising.types.js';
import { dateValueToYmd as toYmd, shiftYmdUtc as shiftYmdDays, todayYmd as today } from '../utils/time.util.js';
import { chunk as chunked } from '../utils/number.util.js';
import { FORM_BID_ACTIONS, formCampaignMap } from '../utils/bid-lever.util.js';

// ─── helpers ─────────────────────────────────────────────────────────────────

/** Returns YYYY-MM-DD for a rolling window ending (yesterday - delayDays). */
export function lookbackRange(days = 30, delayDays = 0): { start: string; end: string } {
  const end   = new Date();
  end.setDate(end.getDate() - 1 - delayDays); // yesterday minus any delay offset
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { start: fmt(start), end: fmt(end) };
}

/**
 * Resolve a sub-rule's stored `time_periods` JSON into a concrete {start, end} date range.
 * Falls back to `fallback` when time_periods is absent, empty, or invalid — this keeps
 * AI-strategy sub-rules (which store [] for time_periods) and any legacy rules working
 * exactly as before.
 */
export function resolveSubRuleRange(
  rawTimePeriods: unknown,
  fallback: { start: string; end: string },
): { start: string; end: string } {
  const tp = safeJson<unknown>(rawTimePeriods, null);
  // AI strategies store [], unset rules store null — both fall back unchanged
  if (!tp || Array.isArray(tp) || typeof tp !== 'object') return fallback;

  const t    = tp as Record<string, unknown>;
  const type = String(t['type'] ?? '');
  const fmt  = (d: Date) => d.toISOString().slice(0, 10);

  if (type === 'lookback_period') {
    const days      = Math.max(1, Number(t['days']       ?? 30));
    const delayDays = Math.max(0, Number(t['delay_days'] ?? 0));
    return lookbackRange(days, delayDays);
  }

  if (type === 'date_range') {
    // Dates may arrive as full ISO strings ("2026-07-06T…") or plain "YYYY-MM-DD"
    const s = String(t['start_date'] ?? '').slice(0, 10);
    const e = String(t['end_date']   ?? '').slice(0, 10);
    if (s && e && s <= e) return { start: s, end: e };
    return fallback;
  }

  if (type === 'month_to_date') {
    const now       = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    return periodToDate(fmt(firstOfMonth), fmt(yesterday), 'month_to_date');
  }

  if (type === 'week_to_date') {
    const now        = new Date();
    const yesterday  = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const monday = new Date(now);
    monday.setDate(now.getDate() - ((now.getDay() + 6) % 7)); // ISO Monday
    return periodToDate(fmt(monday), fmt(yesterday), 'week_to_date');
  }

  return fallback;
}

/**
 * A *-to-date window ends YESTERDAY, so on the first day of the period the start
 * is after the end: on the 1st of a month, month_to_date spans
 * (1st → last day of the previous month); on a Monday, week_to_date spans
 * (Monday → Sunday).
 *
 * The range is returned UNCHANGED, because the resulting zero-row SQL is the
 * correct outcome — a period-to-date rule genuinely has no data to judge on the
 * period's first day, and widening it to the rolling fallback would make the
 * rule fire on data the user never asked it to consider.
 *
 * What was missing is the signal. Previously this happened silently once a month
 * (and once a week), so an operator asking "why did my rule do nothing today?"
 * had nothing to go on. The log line is the whole point of this helper.
 */
function periodToDate(start: string, end: string, label: string): { start: string; end: string } {
  if (start > end) {
    logger.info(
      `rule-eval: ${label} window is empty today (${start} → ${end}), the period began ` +
      `today and *-to-date ends yesterday, so there is no data to evaluate yet. ` +
      `No entities will match; this is expected on the first day of the period.`,
    );
  }
  return { start, end };
}

function safeJson<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

// Normalize a value that may be a JS Date (mysql2 returns DATE columns as Date objects — the
// tenant pool has no dateStrings), an ISO string, or a YYYY-MM-DD string into YYYY-MM-DD.
// Returns undefined for empty/invalid input.
export { toYmd };

// ─── dedup / retry guard ────────────────────────────────────────────────────

// Stop retrying an entity after this many failed days (with no success in between).
export const GIVE_UP_AFTER_FAILED_DAYS = 3;

/**
 * Returns the set of `keywordId|campaignId` entities to SKIP this run for a sub-rule.
 * An entity is skipped when either:
 *   (a) it was already attempted today (success OR failed) — at most one attempt per
 *       day, so repeated firings of the scheduled job never re-apply or re-log; or
 *   (b) it has failed on >= GIVE_UP_AFTER_FAILED_DAYS distinct days since its last
 *       success — a persistently failing entity is retried daily for a few days, then
 *       given up (otherwise it would be re-attempted and re-logged forever).
 *
 * Compares the `date` column (stored 'YYYY-MM-DD', same as today()) — NOT
 * DATE(created_at): created_at is epoch MILLISECONDS, which DATE() cannot parse, so the
 * old guard matched nothing and every run re-applied/re-logged the same entities.
 *
 * `scopeIds` narrows the log scan to the campaign/portfolio IDs this sub-rule's caller
 * is already operating over. Every caller only ever calls `.has()` with an entity ID
 * drawn from a candidate list already filtered to this exact same ID list, and every
 * written log row carries its owning campaign/portfolio ID (COALESCE(keyword_id,
 * campaign_id) picks the keyword/target ID as entity_id, but campaign_id is still always
 * populated on the row) — so narrowing here only drops rows that could never be looked
 * up anyway. MEMORY: previously scanned every entity this rule_id has EVER touched across
 * its entire history, marketplace-wide, even though every caller already knows the exact
 * scope. All 7 call sites guarantee scopeIds is non-empty before calling this function.
 */
async function entitiesToSkip(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
  scopeIds: string[],
  opts: { bids?: boolean } = {},
): Promise<Set<string>> {
  const td = today();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(keyword_id, campaign_id) AS entity_id,
            DATE_FORMAT(date, '%Y-%m-%d') AS d, status
     FROM adv_applied_rule_logs
     WHERE rule_id = ? AND marketplace_id = ? AND date >= DATE_SUB(?, INTERVAL 30 DAY)
       AND campaign_id IN (${scopeIds.map(() => '?').join(',')})`,
    [ruleId, marketplaceId, td, ...scopeIds],
  ).catch((err) => {
    // A failure here empties the skip set (dedup fails OPEN), so in live mode the same
    // entities get re-applied and re-logged. Surface it instead of masquerading as "nothing
    // applied yet" so a real DB fault is diagnosable.
    logger.error(`rule-eval: entitiesToSkip query failed for rule=${ruleId}, dedup will fail open: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

  type Agg = { attemptedToday: boolean; lastSuccess: string; failedDays: Set<string> };
  const byEntity = new Map<string, Agg>();
  for (const r of rows as RowDataPacket[]) {
    const id = String(r['entity_id'] ?? '');
    if (!id) continue;
    const d = String(r['d'] ?? '');
    const status = String(r['status'] ?? '');
    let a = byEntity.get(id);
    if (!a) { a = { attemptedToday: false, lastSuccess: '', failedDays: new Set() }; byEntity.set(id, a); }
    if (d === td) a.attemptedToday = true;
    if (status === 'success') { if (d > a.lastSuccess) a.lastSuccess = d; }
    else if (status === 'failed') a.failedDays.add(d);
  }

  const skip = new Set<string>();
  for (const [id, a] of byEntity) {
    const failedSinceSuccess = [...a.failedDays].filter(d => d > a.lastSuccess).length;
    if (a.attemptedToday || failedSinceSuccess >= GIVE_UP_AFTER_FAILED_DAYS) skip.add(id);
  }
  for (const id of await recentlyUndone(pool, marketplaceId, scopeIds)) skip.add(id);
  // An AI strategy leaves alone what it changed recently and is still measuring, or what the
  // change already fixed. Only inside an AI check scope; manual Rule Book rules are untouched.
  const ai = currentAiScope();
  if (ai) {
    // The seller's own lower bids first: aiHoldSet frees an AI raise that went above one.
    await aiManualCaps(pool, ai, scopeIds);
    if (opts.bids) await Promise.all([aiOrderValues(pool, ai, scopeIds), aiRollbacks(pool, ai, scopeIds), aiRaisesStopped(pool, ai)]);
  }
  if (ai) for (const id of await aiHoldSet(pool, ai, scopeIds)) skip.add(id);
  // Keywords the seller locked are never changed by the AI (bids or on/off).
  if (ai) for (const id of ai.check.locked) skip.add(id);
  // A keyword a person changed in the last 14 days is theirs: the AI leaves it alone, raises and
  // cuts alike. Except an AI raise that went above the seller's own lower bid: the executor takes
  // that back to their bid (manualCapRestore).
  if (ai && opts.bids) {
    for (const id of ai.check.manualChanged) {
      if (raiseBrokeCeiling(ai.check.prior.get(id), ai.check.manualCaps.get(id))) continue;
      skip.add(id);
      ai.check.manualProtected.add(id);
    }
  }
  // A comparison-group keyword already held back by an earlier tier of this check is not
  // looked at again today, like a keyword that was changed (utils/ai-holdout.util.ts).
  if (ai && opts.bids) for (const id of ai.check.holdout) skip.add(id);
  // One change per keyword per check: an earlier tier already acted on it.
  if (ai && opts.bids) for (const id of ai.check.touched) skip.add(id);
  return skip;
}

/**
 * AI strategies only: the bid to roll back to when the AI's last change on this keyword was
 * judged worse and still stands (utils/ai-raise.util.ts), or when its last raise went above the
 * seller's own lower bid (back to that bid). A rollback that would raise is held at the seller's
 * own lower bid too. Null outside an AI check.
 */
function aiRollback(
  entityId: string, currentBid: number, decimals: number, m?: { orders: number; acos: number },
): { bid: number; text: (cur: string) => string } | null {
  const ai = currentAiScope();
  const prior = ai?.check.prior.get(entityId);
  if (!ai || !prior) return null;
  const cap = ai.check.manualCaps.get(entityId);
  const restore = manualCapRestore(prior, cap, currentBid, decimals);
  if (restore != null && cap) {
    ai.check.rolledBack.add(entityId);
    return { bid: restore, text: (cur) => manualRestoreText(prior, cap, cur) };
  }
  // A raise that now sells at or under target is kept, whatever the verdict said.
  if (m && raiseStillPays(prior, m, ai.targetAcos)) return null;
  const back = rollbackBid(prior, currentBid, decimals);
  if (back == null) return null;
  // Taking back a cut is a raise: held while the safety check has raises stopped.
  if (back > currentBid && ai.check.raisesStopped) return null;
  const held = applyManualCeiling(currentBid, back, cap);
  if (held.held) ai.check.manualHeld.add(entityId);
  if (held.bid === currentBid) return null;
  ai.check.rolledBack.add(entityId);
  return { bid: held.bid, text: (cur) => rollbackText(prior, cur) + (held.held && cap ? `, ${manualCapText(cap, cur)}` : '') };
}

/** What the executors know about a keyword, for the AI's `held` / `watching` rows. */
type AiInfo = NoteInfo & { cur: string };

/**
 * AI strategies only, after the rule and every cap have proposed a bid:
 *  - a raise rule never lowers and a cut rule never raises (directionGuard);
 *  - a raise needs evidence and moves in small steps (cautiousRaise);
 *  - a raise never goes above the seller's own lower bid (applyManualCeiling);
 *  - a cut on a keyword that still sells needs evidence and moves in small steps (cautiousCut).
 * `adjusted` = the bid sent differs from what the rule asked for, so the log line says so;
 * `note` is added to that line. A change held back entirely is noted for the report.
 * Manual Rule Book rules pass through untouched.
 */
/** The account's signup time (unix seconds), for the learning period. Unreadable = unknown. */
async function accountCreatedAt(userId: string | number): Promise<number | null> {
  try {
    const u = await userRepository.findById(userId);
    return Number(u?.created_at) || null;
  } catch {
    return null;
  }
}

function aiAdjust(
  entityId: string, ruleType: string, currentBid: number, proposedBid: number,
  m: { clicks: number; orders: number; acos: number; cpc?: number; spend?: number }, decimals: number,
  info?: AiInfo & { adGroupId?: string | null }, floor?: number,
): { bid: number; adjusted: boolean; note?: string; proposed?: number } {
  const ai = currentAiScope();
  if (!ai) return { bid: proposedBid, adjusted: false };
  // A waste-only cut (spend with no sale, the strategy's own no-sale tier did not match) is a
  // gentle step, not the tier's full action.
  const proposed = ai.check.wasteFlagged.has(entityId) ? wasteStep(currentBid, proposedBid, decimals) : proposedBid;
  const guarded = directionGuard(ruleType, currentBid, proposed);
  const prior = ai.check.prior.get(entityId);
  const noteHeld = (reason: string | null) => {
    if (reason && info) ai.check.note(ai, entityId, 'held', reason, { ...info, oldBid: currentBid, newBid: proposedBid, metrics: m });
  };
  // Learning period: only severe bleeders are cut (at most 25%); everything else is reported
  // as what the AI would have done, never sent.
  const watchUntil = ai.check.watchUntil;
  if (watchUntil && guarded !== currentBid) {
    const severe = guarded < currentBid && isSevereBleeder({
      clicks: m.clicks, orders: m.orders, acos: m.acos, targetAcos: ai.targetAcos,
      spend: m.spend ?? (m.cpc ?? 0) * m.clicks,
      allowedCpo: allowedCostPerOrder(orderValueFor(ai, info?.adGroupId, info?.campaignId), ai.targetAcos),
    });
    if (!severe) {
      ai.check.watchHeld.add(entityId);
      noteHeld(watchText(guarded > currentBid ? 'raise' : 'lower', info?.cur ?? '', currentBid, guarded, watchUntil));
      return { bid: currentBid, adjusted: false };
    }
    const bid = watchOnlyCut(currentBid, guarded, decimals, floor ?? 0);
    return { bid, adjusted: bid !== guarded, proposed: guarded };
  }
  if (guarded > currentBid) {
    // Autopilot's safety check (spend spike or monthly budget at 90%+) stops every AI raise.
    if (ai.check.raisesStopped) {
      ai.check.raiseHeld.set(entityId, 'safety_check');
      noteHeld(RAISES_STOPPED_TEXT);
      return { bid: currentBid, adjusted: false };
    }
    const r = cautiousRaise({
      currentBid, proposedBid: guarded, clicks: m.clicks, orders: m.orders, acos: m.acos,
      targetAcos: ai.targetAcos, prior, decimals, rollback: rollbackLimit(ai.check.rollbacks.get(entityId), 'raise'),
    });
    if (r.note) ai.check.raiseHeld.set(entityId, r.note);
    if (r.bid === currentBid) { noteHeld(heldText(r.note, m, ai.targetAcos)); return { bid: currentBid, adjusted: false }; }
    const cap = ai.check.manualCaps.get(entityId);
    const c = applyManualCeiling(currentBid, r.bid, cap);
    if (c.held && cap) {
      ai.check.manualHeld.add(entityId);
      const text = manualCapText(cap, info?.cur ?? '');
      if (c.bid === currentBid) { noteHeld(`Raise ${text}`); return { bid: currentBid, adjusted: false }; }
      return { bid: c.bid, adjusted: true, note: text };
    }
    return { bid: r.bid, adjusted: r.note === 'step_capped' };
  }
  if (guarded < currentBid) {
    const r = cautiousCut({
      currentBid, proposedBid: guarded, clicks: m.clicks, orders: m.orders, prior, decimals,
      acos: m.acos, cpc: m.cpc, targetAcos: ai.targetAcos, floor, early: ai.check.early,
      rollback: rollbackLimit(ai.check.rollbacks.get(entityId), 'lower'),
    });
    if (r.note) ai.check.cutHeld.set(entityId, r.note);
    if (r.bid === currentBid) noteHeld(heldText(r.note, m, ai.targetAcos));
    return { bid: r.bid, adjusted: r.note === 'step_capped', proposed: guarded };
  }
  return { bid: guarded, adjusted: false };
}

/**
 * AI strategies only, for the strategy's no-sale tier (isNoConvertTier) when its own criteria did
 * not match: the reason to cut a keyword with no orders that spent more than an order may cost,
 * or null. When it is left, the reason is noted for the report ("watching"). Never for a keyword
 * with an order.
 */
function aiWaste(entityId: string, criteria: unknown, m: { clicks: number; spend: number; orders: number }, info: AiInfo & { adGroupId?: string | null }): string | null {
  const ai = currentAiScope();
  if (!ai) return null;
  const v = wasteVerdict({
    clicks: m.clicks, spend: m.spend, orders: m.orders, cur: info.cur, minClicks: tierMinClicks(criteria),
    allowedCpo: allowedCostPerOrder(orderValueFor(ai, info.adGroupId, info.campaignId), ai.targetAcos),
    wasteClicks: wasteMinClicks(ai.cvr),
  });
  if (!v) return null;
  if (v.act) { ai.check.wasteFlagged.add(entityId); return v.reason; }
  ai.check.note(ai, entityId, 'watching', v.reason, { ...info, metrics: m });
  return null;
}

/** The log / History line of an executor's bid change. */
function bidChangeText(
  rollback: { text: (cur: string) => string } | null, waste: string | null,
  label: string, cur: string, oldBid: number, newBid: number, adj: { adjusted: boolean; note?: string; proposed?: number },
): string {
  if (rollback) return rollback.text(cur);
  const line = changeText(label, cur, oldBid, newBid, adj.adjusted, adj.proposed) + (adj.note ? `, ${adj.note}` : '');
  return waste ? `${waste}. ${line}` : line;
}

/**
 * How long a rule keeps its hands off something the seller just undid on the History page.
 * Without it the next run re-applies the very change they took back — their Undo would last
 * a day and look broken.
 */
export const UNDO_HOLD_DAYS = 7;

/**
 * Ids (keywords, targets, campaigns) the seller undid a change on in the last UNDO_HOLD_DAYS
 * days, within these campaigns. Matched on campaign as well as on the entity itself because
 * a campaign-level rule's scope ids are campaign ids. Fails open — an empty hold only means
 * a rule may act as it did before History existed.
 */
async function recentlyUndone(pool: Pool, marketplaceId: string, scopeIds: string[]): Promise<string[]> {
  if (!scopeIds.length) return [];
  const marks = scopeIds.map(() => '?').join(',');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT DISTINCT entity_id FROM change_events
      WHERE marketplace_id = ? AND undo_of_id IS NOT NULL
        AND created_at >= UNIX_TIMESTAMP() - ?
        AND (campaign_id IN (${marks}) OR entity_id IN (${marks}))`,
    [marketplaceId, UNDO_HOLD_DAYS * 86_400, ...scopeIds, ...scopeIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  return (rows as RowDataPacket[]).map(r => String(r['entity_id'] ?? '')).filter(Boolean);
}

// ─── log helper ───────────────────────────────────────────────────────────────

/**
 * Works out what, if anything, this log row should pin a baseline for.
 *
 * Pure and exported so the mapping is testable without a database — it is the only thing
 * standing between a seller pressing Undo and the value they get back, and a mistake here
 * is invisible until the day someone uses it.
 *
 * Returns null for rows with nothing restorable: a preview, a failure, a "no change"
 * remark, or a rule whose effect is not a number we captured beforehand.
 */
export function baselineFromLog(
  p: Parameters<typeof writeLog>[1],
): BaselineRow | null {
  const kw     = p.keyword_id ? String(p.keyword_id) : '';
  const target = p.target_id  ? String(p.target_id)  : '';
  const camp   = p.campaign_id ? String(p.campaign_id) : '';
  // TARGETING_EXPRESSION match types are auto-targeting clauses and product targets; they
  // are restored through the targets API, not the keywords one, so they must not be
  // recorded as keywords.
  const asTarget = isTargetingClause(p.match_type);

  const common = {
    campaign_id: camp || null,
    campaign_name: p.campaign_name ?? null,
    ad_group_id: p.ad_group_id ?? null,
    entity_text: p.keyword_text ?? p.target_text ?? null,
    match_type: p.match_type ?? null,
    advertising_type: p.advertising_type ?? null,
    feature: 'bid',
  };

  if (p.old_state != null) {
    if (kw) {
      return { ...common, entity_type: asTarget ? 'target_state' : 'keyword_state',
               entity_id: kw, original_state: p.old_state };
    }
    if (camp) return { ...common, entity_type: 'campaign_state', entity_id: camp, original_state: p.old_state };
    return null;
  }

  if (p.old_budget != null) {
    if (!camp) return null;
    return {
      ...common,
      entity_type: p.baseline_entity_type ?? 'campaign_budget',
      entity_id: camp,
      original_budget: p.old_budget,
    };
  }

  if (p.old_bid != null) {
    const id = kw || target;
    if (!id) return null;
    return {
      ...common,
      entity_type: p.baseline_entity_type ?? (kw ? (asTarget ? 'target' : 'keyword') : 'target'),
      entity_id: id,
      original_bid: p.old_bid,
    };
  }

  return null;
}

/**
 * Turns an applied-rule log row into a History entry, or null when it changed nothing.
 *
 * Pure and exported for the tests, like baselineFromLog above. Only `success` rows ever
 * reach History — a preview or a refusal did not happen.
 *
 * The inventory guard is told apart by the ASIN it alone fills; its pause/resume carries no
 * state columns, so the direction comes from its own sentence ("Pause ad…" / "Re-enable…").
 */
export function changeFromLog(p: Parameters<typeof writeLog>[1]): ChangeEventInput | null {
  if (p.status !== 'success') return null;
  const kw   = p.keyword_id ? String(p.keyword_id) : '';
  const tgt  = p.target_id  ? String(p.target_id)  : '';
  const camp = p.campaign_id ? String(p.campaign_id) : '';
  const asTarget = isTargetingClause(p.match_type);

  const base = {
    marketplace_id: p.marketplace_id,
    ad_type: changeAdTypeOf(p.advertising_type),
    match_type: p.match_type ?? null,
    campaign_id: camp || null,
    campaign_name: p.campaign_name ?? null,
    ad_group_id: p.ad_group_id ?? null,
    ad_group_name: p.ad_group_name ?? null,
    source: 'rule' as const,
    source_id: p.master_rule_id || p.rule_id || null,
  };

  if (p.asin) {
    if (!tgt) return null;
    const text = String(p.display_change_text ?? '');
    const pausing = /^pause/i.test(text);
    const resuming = /^re-?enable/i.test(text);
    if (!pausing && !resuming) return null;
    return {
      ...base, source: 'stock_guard', entity_type: 'product_ad', entity_id: tgt, entity_label: p.asin,
      field: 'state', old_value: pausing ? 'ENABLED' : 'PAUSED', new_value: pausing ? 'PAUSED' : 'ENABLED',
    };
  }

  if (p.new_state != null) {
    if (kw) {
      return { ...base, entity_type: asTarget ? 'target' : 'keyword', entity_id: kw,
               entity_label: p.keyword_text ?? p.target_text ?? null,
               field: 'state', old_value: p.old_state ?? null, new_value: p.new_state };
    }
    if (!camp) return null;
    return { ...base, entity_type: 'campaign', entity_id: camp, entity_label: p.campaign_name ?? null,
             field: 'state', old_value: p.old_state ?? null, new_value: p.new_state };
  }

  if (p.new_budget != null) {
    if (!camp) return null;
    const isPortfolio = p.baseline_entity_type === 'portfolio_budget';
    return { ...base, entity_type: isPortfolio ? 'portfolio' : 'campaign', entity_id: camp,
             entity_label: p.campaign_name ?? null,
             campaign_id: isPortfolio ? null : camp, campaign_name: isPortfolio ? null : (p.campaign_name ?? null),
             field: 'budget', old_value: p.old_budget ?? null, new_value: p.new_budget };
  }

  if (p.new_bid != null) {
    const id = kw || tgt;
    if (!id) return null;
    return { ...base, entity_type: kw && !asTarget ? 'keyword' : 'target', entity_id: id,
             entity_label: p.keyword_text ?? p.target_text ?? null,
             field: 'bid', old_value: p.old_bid ?? null, new_value: p.new_bid };
  }

  return null;
}

async function writeLog(
  pool: Pool,
  p: {
    date: string; rule_type: string; rule_id: number; master_rule_id: number;
    advertising_type?: string;
    campaign_id?: string; campaign_name?: string;
    ad_group_id?: string; ad_group_name?: string;
    keyword_id?: string;  keyword_text?: string; match_type?: string;
    // Product-scoped rules (the inventory guard) identify their entity by ASIN and
    // carry the SP product-ad id in target_id. target_text stays empty for them:
    // there is no keyword or target involved, and repeating the ASIN there would
    // print the same value twice in the log table.
    target_id?: string;   target_text?: string;  asin?: string;
    old_bid?: number;   new_bid?: number;
    old_budget?: number; new_budget?: number;
    // Not stored in the log row — the table has no state columns and does not need any,
    // since display_change_text already says it in words. These exist so the baseline
    // capture below gets the prior state as data rather than by parsing that sentence.
    old_state?: string;  new_state?: string;
    // Overrides the derivation in baselineFromLog, for the one case it cannot see: a
    // portfolio budget rule writes the portfolio id into campaign_id, so by shape alone it
    // is indistinguishable from a campaign budget change.
    baseline_entity_type?: BaselineEntityType;
    marketplace_id: string; status: string;
    display_change_text?: string; remark?: string;
    // The numbers the AI decided on, for its own record (bid_decisions.metrics). Not stored in
    // the log row.
    ai_metrics?: Record<string, number>;
  },
): Promise<void> {
  noteLogged(p.status);
  // Widen status int → VARCHAR on legacy tenants before writing, so 'success' /
  // 'dry_run' / 'failed' are stored verbatim instead of coercing to 0. Memoized.
  await ensureAppliedRuleLogSchema(pool);
  const sql =
    `INSERT INTO adv_applied_rule_logs
       (date, rule_type, rule_id, master_rule_id, advertising_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        keyword_id, keyword_text, match_type,
        target_id, target_text, asin,
        old_bid, new_bid, old_budget, new_budget,
        display_change_text, remark, marketplace_id, status, created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?,?,?, ?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, UNIX_TIMESTAMP()*1000,UNIX_TIMESTAMP()*1000)`;
  const params = [
    p.date, p.rule_type, p.rule_id, p.master_rule_id, p.advertising_type ?? null,
    p.campaign_id ?? null, p.campaign_name ?? null,
    p.ad_group_id ?? null, p.ad_group_name ?? null,
    p.keyword_id ?? null, p.keyword_text ?? null, p.match_type ?? null,
    p.target_id ?? null, p.target_text ?? null, p.asin ?? null,
    p.old_bid ?? null, p.new_bid ?? null,
    p.old_budget ?? null, p.new_budget ?? null,
    p.display_change_text ?? null, p.remark ?? null,
    p.marketplace_id, p.status,
  ];
  // A live apply whose log row fails to write is invisible to entitiesToSkip next run, so the
  // same entity gets re-applied daily. Retry a few times before giving up, and log at ERROR
  // (not warn) on total failure so the duplicate-apply risk is visible.
  // NOTE: the dedup `date` written here and the compare in entitiesToSkip both derive from
  // today() (UTC), so they stay internally consistent regardless of DB session timezone.
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await pool.query(sql, params);
      // Only for changes Amazon accepted. A dry run changed nothing, so recording a
      // baseline for it would pin "original" to the value the seller still has — and the
      // first real change afterwards would then find the key taken and go unrecorded.
      if (p.status === 'success') {
        const base = baselineFromLog(p);
        if (base) await recordBaseline(pool, p.marketplace_id, base);
        const change = changeFromLog(p);
        if (change) await changeEventService.record(pool, [change]);
        const ai = currentAiScope();
        if (ai && p.rule_type === 'bid' && p.master_rule_id === ai.masterId) await ai.check.recordChange(ai, p);
      }
      return;
    }
    catch (e) { lastErr = e; }
  }
  logger.error(`rule-eval: log insert FAILED after 3 attempts (rule=${p.rule_id} entity=${p.keyword_id ?? p.campaign_id ?? '?'} status=${p.status}), entity may be re-applied next run: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

// ─── apply-then-log helper ──────────────────────────────────────────────────
//
// Applies bid changes to Amazon and writes ONE log row per entity reflecting the
// ACTUAL result: 'success' when Amazon accepted it, 'failed' (with the reason in
// remark) when it did not. Previously each path logged 'success' before the API
// call and only console-logged errors, so failed applies looked successful.
//
// Routing: entities are split into keyword vs target updates so auto-targeting /
// product-targeting clauses (match_type TARGETING_EXPRESSION*) go through the
// targets API instead of the keywords API (which rejects them). Callers pass the
// appropriate appliers for the ad type (SP: both, SB: keyword, SD: target).

type LogBase = Omit<Parameters<typeof writeLog>[1], 'status' | 'remark'>;
// A pending change is EITHER a bid change (bid set) OR a state change (state set).
type PendingApply = { entityId: string; isTarget: boolean; bid?: number; state?: 'ENABLED' | 'PAUSED'; log: LogBase };
type BidResp = Array<{ code?: string; campaignId?: string; keywordId?: string; targetId?: string; adId?: string; details?: string }>;
type Appliers = {
  keyword?: (u: Array<{ keywordId: string; bid: number; adGroupId?: string }>) => Promise<BidResp>;
  target?: (u: Array<{ targetId: string; bid: number }>) => Promise<BidResp>;
  keywordState?: (u: Array<{ keywordId: string; state: string }>) => Promise<BidResp>;
  targetState?: (u: Array<{ targetId: string; state: string }>) => Promise<BidResp>;
};

// Auto-targeting ("close-match" etc.) and manual product/category targets report a
// match_type of TARGETING_EXPRESSION*; everything else is a real keyword.
export function isTargetingClause(matchType: unknown): boolean {
  return /TARGETING_EXPRESSION/i.test(String(matchType ?? ''));
}

export function buildResultMap(resp: BidResp): Map<string, { ok: boolean; reason?: string }> {
  const m = new Map<string, { ok: boolean; reason?: string }>();
  for (const r of resp ?? []) {
    // adId before campaignId: a product-ad response carries both, and the ad is the
    // entity the caller looked up. normalizeUpdateResponse also mirrors the ad id
    // into campaignId, so either would work today — reading the real field means
    // this keeps working if that mirroring ever goes away.
    const id = String(r?.keywordId ?? r?.targetId ?? r?.adId ?? r?.campaignId ?? '');
    if (!id) continue;
    const ok = String(r?.code ?? '').toUpperCase() === 'SUCCESS';
    m.set(id, ok ? { ok: true } : { ok: false, reason: r?.details || r?.code || 'Amazon API error' });
  }
  return m;
}

async function applyAndLog(
  pool: Pool,
  mode: string,
  pendingIn: PendingApply[],
  appliers: Appliers,
): Promise<number> {
  let pending = pendingIn;
  if (!pending.length) return 0;

  // The comparison group: an AI strategy's bid change to a keyword in the holdout is not sent.
  // It is recorded as what the AI would have done, so its results can be compared with the
  // changes that were made (services/ai-impact.service.ts).
  const ai = currentAiScope();
  if (ai) for (const p of pending) if (p.state == null && p.log.rule_type === 'bid') ai.check.touched.add(p.entityId);
  const pct = ai && pending.every(p => p.state == null && p.log.rule_type === 'bid') ? ai.check.holdoutPct : 0;
  if (ai && pct > 0) {
    const held = pending.filter(p => !ai.check.holdoutExcluded.has(p.entityId)
      && inHoldout(String(p.log.marketplace_id ?? ''), p.entityId, pct));
    if (held.length) {
      for (const p of held) await ai.check.recordHoldout(ai, p.log);
      pending = pending.filter(p => !held.includes(p));
      if (!pending.length) return 0;
    }
  }

  // Preview: never call Amazon, just record the intended change.
  if (mode !== 'live') {
    for (const p of pending) await writeLog(pool, { ...p.log, status: 'dry_run' });
    return 0;
  }

  const result = new Map<string, { ok: boolean; reason?: string }>();
  const run = async (
    list: PendingApply[],
    fn: ((u: never) => Promise<BidResp>) | undefined,
    payload: (p: PendingApply) => unknown,
  ): Promise<void> => {
    if (!list.length) return;
    if (!fn) {
      for (const p of list) result.set(p.entityId, { ok: false, reason: 'No API route for this entity type' });
      return;
    }
    try {
      const resp = await fn(list.map(payload) as never);
      const rm = buildResultMap(resp);
      for (const p of list) result.set(p.entityId, rm.get(p.entityId) ?? { ok: false, reason: 'No response from Amazon for this entity' });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      for (const p of list) result.set(p.entityId, { ok: false, reason });
    }
  };

  // State-change rules (pause/enable) route to the state appliers; bid rules to the bid appliers.
  // A given applyAndLog call is entirely one kind (one rule = one action).
  const isStateMode = pending.some(p => p.state != null);
  if (isStateMode) {
    await run(pending.filter(p => !p.isTarget), appliers.keywordState, p => ({ keywordId: p.entityId, state: p.state }));
    await run(pending.filter(p => p.isTarget), appliers.targetState, p => ({ targetId: p.entityId, state: p.state }));
  } else {
    // adGroupId is required by the SB keyword endpoint; SP ignores it. Sourced from the log row.
    await run(pending.filter(p => !p.isTarget), appliers.keyword, p => ({ keywordId: p.entityId, bid: p.bid, adGroupId: p.log.ad_group_id }));
    await run(pending.filter(p => p.isTarget), appliers.target, p => ({ targetId: p.entityId, bid: p.bid }));
  }

  let applied = 0;
  for (const p of pending) {
    const r = result.get(p.entityId) ?? { ok: false, reason: 'Not attempted' };
    if (r.ok) applied++;
    // The AI check's report counts a refused bid change in its own group, not as "on track".
    else if (ai && !isStateMode) {
      ai.check.noteRefused(p.entityId, r.reason, {
        label: String(p.log.keyword_text ?? p.log.target_text ?? ''), matchType: p.log.match_type ?? null,
        campaignId: p.log.campaign_id ?? null, campaignName: p.log.campaign_name ?? null,
        oldBid: p.log.old_bid ?? null, newBid: p.log.new_bid ?? null,
      });
    }
    await writeLog(pool, { ...p.log, status: r.ok ? 'success' : 'failed', ...(r.ok ? {} : { remark: r.reason }) });
  }
  return applied;
}

// Guard for entity-scoped rules (bid / keyword-target state): the campaign filter is
// applied only when campaignIds is non-empty, so an empty list would run the rule against
// the ENTIRE marketplace. A rule that was scoped to campaigns but whose campaign_list parses
// empty is either genuinely empty or a truncated/corrupt TEXT column — either way, skip it.
// (executeBudgetRule / executeCampaignStateRule already bail on empty campaignIds inline.)
// AI strategies always carry a non-empty campaign_list, so this never affects them.
export function shouldSkipUnscoped(sub: Record<string, unknown>, campaignIds: string[], ruleId: number): boolean {
  if (campaignIds.length) return false;
  // Truncation/corruption is only detectable when campaign_list is still a raw JSON STRING that
  // parsed to nothing (presets store it as a string). A normalized custom rule has already been
  // turned into an object/map, so an empty object there is just a legitimately empty selection —
  // don't raise the scary "truncated" error for it.
  const raw = sub['campaign_list'];
  const rawCl = typeof raw === 'string' ? raw.trim() : '';
  if (rawCl && rawCl !== '{}' && rawCl !== '[]') {
    logger.error(
      `rule-eval: rule=${ruleId} campaign_list present but parsed empty (len=${rawCl.length}), ` +
      `skipping to avoid a marketplace-wide apply (likely truncated/corrupt campaign_list)`,
    );
  } else {
    logger.info(`rule-eval: rule=${ruleId} has no campaigns, skipping`);
  }
  return true;
}

// ─── bid executors: the shared pieces ─────────────────────────────────────────
//
// The three bid executors (Sponsored Products, Brands, Display) differ in where their data
// comes from (report table and columns, where the current bid is read, what is skipped before
// a rule looks at an entity) and in the Amazon routes. Everything from "does the rule match"
// to "what is sent and logged" is the same, and lives here: bidRuleSetup (limits), decideBid
// (the AI steps in order), bidPending (the log row) and sendBids (the Amazon route per ad type).

type BidAdKey = 'SP' | 'SB' | 'SD';

/**
 * What really differs between the ad types once a bid is decided: the log's ad type, whether an
 * entity goes to the targets route, and the Amazon client methods.
 */
const BID_SPECS: Record<BidAdKey, {
  advertisingType: string;
  isTarget: (matchType: string | undefined) => boolean;
  appliers: (client: AmazonAdvertisingClient, data: RuleEvaluationJobData, pending: PendingApply[]) => Appliers;
}> = {
  SP: {
    advertisingType: 'SPONSORED_PRODUCTS',
    // Keywords → keywords API, targeting clauses → targets API.
    isTarget: (m) => isTargetingClause(m),
    appliers: (client) => ({
      keyword: (u) => client.bulkUpdateKeywordBids(u),
      target:  (u) => client.bulkUpdateSpTargetBids(u),
    }),
  },
  SB: {
    advertisingType: 'SPONSORED_BRANDS',
    // SB product/category targets are their own Amazon resource (/sb/targets); sent to
    // /sb/keywords they were refused every time. PUT /sb/targets also needs each target's ad
    // group and campaign: without them Amazon answers "Ad group was not found." (user 668,
    // Nov 2026: every AI bid change on its SB ASIN targets, 830 in four days).
    isTarget: (m) => isTargetingClause(m),
    appliers: (client, _data, pending) => {
      const groupOf = new Map(pending.map((p) => [p.entityId, {
        adGroupId: p.log.ad_group_id ? String(p.log.ad_group_id) : undefined,
        campaignId: p.log.campaign_id ? String(p.log.campaign_id) : undefined,
      }]));
      return {
        keyword: (u) => client.bulkUpdateSbKeywordBids(u),
        target:  (u) => client.bulkUpdateSbTargetBids(u.map((t) => ({ ...t, ...groupOf.get(t.targetId) }))),
      };
    },
  },
  SD: {
    advertisingType: 'SPONSORED_DISPLAY',
    isTarget: () => true, // SD path is target-based
    appliers: (client, data, pending) => {
      const groupOf = new Map(pending.map((p) => [p.entityId, { adGroupId: p.log.ad_group_id, campaignId: p.log.campaign_id }]));
      return {
        target: async (u) => {
          const resp = await client.bulkUpdateSdTargetBids(u);
          // Amazon's refusal "... enabled optimization rule" flags the ad group, so the next run
          // skips it instead of failing on it every time.
          const refused = [...buildResultMap(resp)].filter(([, r]) => !r.ok)
            .map(([id, r]) => ({ reason: r.reason, adGroupId: groupOf.get(id)?.adGroupId ?? null, campaignId: groupOf.get(id)?.campaignId ?? null }));
          await flagFromRefusals(data.dbName, data.marketplaceId, refused);
          return resp;
        },
      };
    },
  },
};

/** The marketplace's bid limits and the sub-rule, parsed once per bid sub-rule. */
interface BidRuleSetup {
  ruleId: number;
  decimals: number;
  /** The currency floor, or Amazon's own minimum for the ad type when a refusal told us a higher one. */
  floor: number;
  cur: string;
  /** The seller's max bid per ad type (account_max_bids), and the SP stock cap per ad group. */
  maxOf: Awaited<ReturnType<typeof maxBidResolver>>;
  /** Placement adjustments per campaign; empty unless the placement hold applies (SP AI strategies). */
  placements: Map<string, Placements>;
  /** Spend per placement over the tuner's 14 settled days: which placement % the hold allows for. */
  placementSpend: Map<string, PlacementSpend>;
  criteria: unknown[];
  campaignIds: string[];
  filteredBy: Array<{ field: string; value: string }>;
}

async function bidRuleSetup(
  data: RuleEvaluationJobData, sub: Record<string, unknown>, key: BidAdKey, withPlacements = false,
): Promise<BidRuleSetup> {
  // Currency precision and floor for THIS marketplace. JPY has no minor unit, so its bids
  // are whole yen; everywhere else this is the familiar 2 decimals and a US-cent-scale
  // floor. `minBid` is null only for a marketplace whose currency we do not record.
  const { minBid, decimals } = getBidLimits(data.marketplaceId);
  // The seller's max bid per ad type (account_max_bids): a rule never raises past it, and a
  // bid already above it comes down to it when the rule touches the keyword.
  const maxOf = await maxBidResolver(data.dbName, data.marketplaceId);
  // AI strategies keep the REAL cost per click under their max and the account max: Amazon
  // charges up to bid x (1 + the highest placement %), so the bid ceiling is the max divided by
  // that (That Mouse, Oct 2026: Top of search +20% took 25p bids to 30p a click). Placements as
  // campaign-sync last read them; none read yet = no adjustment known, nothing changes.
  const placements = withPlacements
    ? await placementRepository.placementsOf(data.dbName, data.marketplaceId).catch(() => new Map<string, Placements>())
    : new Map<string, Placements>();
  const placementSpend = withPlacements && placements.size
    ? await placementRepository.spendByPlacement(data.dbName, data.marketplaceId, placementWindow().start, placementWindow().end).catch(() => new Map<string, PlacementSpend>())
    : new Map<string, PlacementSpend>();
  // Amazon's own minimum for the ad type, when a refusal has told us one (it can sit above the currency floor).
  const floor = Math.max(minBid ?? 0.02, (await learnedMinBids(data.dbName, data.marketplaceId))[key] ?? 0);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  return {
    ruleId: Number(sub['id']), decimals, floor, maxOf, placements, placementSpend,
    cur: currencySymbolFor(data.marketplaceId),
    criteria: safeJson<unknown[]>(sub['criteria'], []),
    campaignIds: Object.keys(campaignList).filter(Boolean),
    filteredBy: safeJson<Array<{ field: string; value: string }>>(sub['filtered_by'], []),
  };
}

/** `t.campaign_id IN (...)` when the sub-rule names campaigns. */
function addCampaignFilter(conds: string[], params: unknown[], campaignIds: string[]): void {
  if (!campaignIds.length) return;
  conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`);
  params.push(...campaignIds);
}

/**
 * The sub-rule's match type filter (SP / SB). Enabled status is already in the query, and the
 * campaign type is handled through campaign_list.
 */
function addMatchTypeFilter(conds: string[], params: unknown[], filteredBy: Array<{ field: string; value: string }>): void {
  for (const f of filteredBy) {
    if (!f.field || !f.value) continue;
    if (f.field === 'match_type') { conds.push('t.match_type = ?'); params.push(f.value); }
  }
}

/** Current bids from all_targeting_list (kept fresh by bid-sync), for SB/SD whose reports carry none. */
async function currentBidsById(pool: Pool, marketplaceId: string, campaignIds: string[]): Promise<Map<string, number>> {
  // MEMORY: scoped to this sub-rule's campaigns instead of the whole marketplace: every lookup
  // only ever asks for an id drawn from a report fetch already filtered to the same campaigns.
  const [bidRows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS bid FROM all_targeting_list
     WHERE marketplace_id = ? AND keyword_bid > 0
       AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY keyword_id`,
    [marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const out = new Map<string, number>();
  for (const r of bidRows as RowDataPacket[]) out.set(String(r['keyword_id'] ?? ''), Number(r['bid'] ?? 0));
  return out;
}

/**
 * The SB/SD campaigns billed per thousand viewable impressions (vCPM), from Amazon's cost type
 * as campaign-sync saved it (the campaign reports never carry it). Click and ACoS rules never
 * touch them ("silent damage" guard). Scoped to the sub-rule's campaigns; unknown = not vCPM;
 * fails open to none.
 */
async function vcpmCampaignsOf(pool: Pool, marketplaceId: string, campaignIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!campaignIds.length) return out;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT campaign_id, MAX(cost_type) AS cost_type FROM all_campaign_list
     WHERE marketplace_id = ? AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY campaign_id`,
    [marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  for (const r of rows as RowDataPacket[]) {
    if (String(r['cost_type'] ?? '').toLowerCase() === 'vcpm') out.add(String(r['campaign_id'] ?? ''));
  }
  return out;
}

/** The metrics every ad type's report gives a keyword/target, as numbers. */
function reportMetrics(row: RowDataPacket) {
  return {
    impressions: Number(row['impressions'] ?? 0),
    clicks:      Number(row['clicks'] ?? 0),
    spend:       Number(row['spend'] ?? 0),
    sales:       Number(row['sales'] ?? 0),
    orders:      Number(row['orders'] ?? 0),
    acos:        Number(row['acos'] ?? 0),
    roas:        Number(row['roas'] ?? 0),
    cpc:         Number(row['cpc'] ?? 0),
    ctr:         Number(row['ctr'] ?? 0),
    cvr:         Number(row['cvr'] ?? 0),
  };
}

/** What happens before the entity loop: today's skips and whether the no-sale tier also cuts waste. */
async function startBidLoop(pool: Pool, data: RuleEvaluationJobData, s: BidRuleSetup, sub: Record<string, unknown>) {
  const applied = await entitiesToSkip(pool, s.ruleId, data.marketplaceId, s.campaignIds, { bids: true });
  return {
    applied,
    td: today(),
    // AI strategies: the no-sale tier also cuts spend above what an order may cost (aiWaste).
    wasteTier: Boolean(currentAiScope()) && isNoConvertTier(s.criteria, sub['bid_change_type']),
  };
}

/** A keyword/target an executor hands to decideBid. */
interface BidCandidate {
  id: string;
  /** The bid the rule works from, the rollback compares with and the log shows as old. */
  baseBid: number;
  metrics: ReturnType<typeof reportMetrics> & Record<string, number>;
  /** For the AI (held / watching rows, waste) and the log row: SD targets have no match type. */
  info: AiInfo & { adGroupId: string; campaignId: string; campaignName: string; matchType?: string };
  adGroupName: string;
  /** SP only: the ad group whose stock cap also applies (maxBidResolver). */
  capAdGroupId?: string;
}

/** The rule's own words for the change, e.g. "INCREASE 10%" or "DECREASE $0.25". */
function ruleLabel(sub: Record<string, unknown>, cur: string): string {
  return sub['bid_value_type'] === 'PERCENTAGE'
    ? `${sub['bid_change_type']} ${sub['bid_value']}%`
    : `${sub['bid_change_type']} ${cur}${sub['bid_value']}`;
}

/** The rule's bid, held at the max (account / stock cap) and the floor. */
function ruleBid(sub: Record<string, unknown>, s: BidRuleSetup, base: number, cap: number | null): number {
  // The floor AND the rounding both have to come from the marketplace. A yen bid rounded
  // to 2 decimals is not a bid; a yen bid floored at 0.02 then rounded to whole yen is
  // ZERO, which is worse than the bug it replaces. The two go together or neither works.
  return atLeastFloor(capBid(computeNewBid(base, {
    bid_change_type: (sub['bid_change_type'] as never) ?? 'INCREASE',
    bid_value:       Number(sub['bid_value'] ?? 0),
    bid_value_type:  (sub['bid_value_type'] as never) ?? 'FIXED',
    min_bid:         sub['min_bid'] != null ? Number(sub['min_bid']) : undefined,
    max_bid:         sub['max_bid'] != null ? Number(sub['max_bid']) : undefined,
    max_afford_bid:  sub['max_afford_bid'] != null ? Number(sub['max_afford_bid']) : undefined,
  }, s.decimals), cap, s.decimals), s.floor);
}

/**
 * One keyword/target through the rule, in this order: the AI's rollback of a change judged worse
 * (before any rule is looked at), the rule's criteria, the waste check of the no-sale tier, the
 * rule's bid held at the max and the floor, the placement hold (SP AI strategies), then the AI's
 * guards (aiAdjust). Null when the rule does not match. `newBid` equal to the base bid = no change.
 */
function decideBid(
  s: BidRuleSetup, sub: Record<string, unknown>, key: BidAdKey, wasteTier: boolean, c: BidCandidate,
): { newBid: number; displayText: string; heldForPlacements: boolean } | null {
  // The AI changed this campaign's Top of Search boost in this check: its bids wait for the next one.
  if (aiPlacementHold(c.info.campaignId)) return null;
  noteChecked();
  // A raise by the AI that made things worse is taken back before any rule is looked at.
  const rollback = aiRollback(c.id, c.baseBid, s.decimals, c.metrics);
  let passed = rollback ? true : evaluateRule({ criteria: s.criteria as never }, c.metrics).passed;
  const waste = !passed && wasteTier ? aiWaste(c.id, s.criteria, c.metrics, c.info) : null;
  if (waste) passed = true;
  if (!passed) return null;

  const cap = s.maxOf(key, c.info.campaignId, c.capAdGroupId, c.id);
  let newBid = ruleBid(sub, s, c.baseBid, cap);
  let heldForPlacements = false;
  const placements = s.placements.get(c.info.campaignId);
  if (placements) {
    const held = holdForPlacements(newBid, [
      sub['max_bid'] != null ? Number(sub['max_bid']) : null,
      sub['max_afford_bid'] != null ? Number(sub['max_afford_bid']) : null,
      cap,
    ], placements, s.floor, s.decimals, s.placementSpend.get(c.info.campaignId));
    if (held.held) { newBid = held.bid; heldForPlacements = true; }
  }
  const adj = rollback ? { bid: rollback.bid, adjusted: false }
    : aiAdjust(c.id, String(sub['bid_change_type'] ?? 'INCREASE'), c.baseBid, newBid, c.metrics, s.decimals, c.info, s.floor);
  return {
    newBid: adj.bid,
    heldForPlacements,
    displayText: bidChangeText(rollback, waste, ruleLabel(sub, s.cur), s.cur, c.baseBid, adj.bid, adj),
  };
}

/** The pending change and its adv_applied_rule_logs row. */
function bidPending(
  data: RuleEvaluationJobData, masterId: number, s: BidRuleSetup, key: BidAdKey, td: string,
  c: BidCandidate, newBid: number, displayText: string,
): PendingApply {
  const spec = BID_SPECS[key];
  return {
    entityId: c.id,
    isTarget: spec.isTarget(c.info.matchType),
    bid: newBid,
    log: {
      date: td, rule_type: 'bid', rule_id: s.ruleId, master_rule_id: masterId,
      advertising_type: spec.advertisingType,
      campaign_id:   c.info.campaignId,
      campaign_name: c.info.campaignName,
      ad_group_id:   c.info.adGroupId,
      ad_group_name: c.adGroupName,
      keyword_id:    c.id, // SD: the target id is stored in keyword_id
      keyword_text:  c.info.label,
      ...(c.info.matchType !== undefined ? { match_type: c.info.matchType } : {}),
      old_bid: c.baseBid, new_bid: newBid,
      display_change_text: displayText,
      marketplace_id: data.marketplaceId,
      ai_metrics: { clicks: c.metrics.clicks, orders: c.metrics.orders, acos: c.metrics.acos },
    },
  };
}

/** Sends the bids through the ad type's Amazon routes and logs each entity's real result. */
async function sendBids(pool: Pool, data: RuleEvaluationJobData, key: BidAdKey, pending: PendingApply[]): Promise<number> {
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  return applyAndLog(pool, data.mode, pending, BID_SPECS[key].appliers(client, data, pending));
}

// ─── bid rule ─────────────────────────────────────────────────────────────────

async function executeBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
  /** An AI strategy (or Autopilot) rule: its bids allow for the campaign's placement adjustments. */
  aiStrategy = false,
): Promise<void> {
  const s = await bidRuleSetup(data, sub, 'SP', aiStrategy);
  const { ruleId, campaignIds } = s;
  let heldForPlacements = 0;

  if (!s.criteria.length) {
    logger.info(`rule-eval: bid rule=${ruleId} has no criteria, skipping`);
    return;
  }
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  // ── fetch keyword-level metrics ──
  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.keyword_id IS NOT NULL',
    't.keyword_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];
  addCampaignFilter(conds, params, campaignIds);
  addMatchTypeFilter(conds, params, s.filteredBy);

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- The keyword/target phrase lives in t.targeting; t.keyword is always
       -- empty in sp_targeting_report, which is why logs showed a blank target.
       t.keyword_id, MAX(t.targeting) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       MAX(t.keyword_bid) AS current_bid,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)     AS spend,
       ROUND(IFNULL(SUM(t.sales14d),0),2)  AS sales,
       IFNULL(SUM(t.purchases14d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales14d)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)        AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases14d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM sp_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) {
    logger.info(
      `rule-eval: bid rule=${ruleId} found 0 keywords ` +
      `(campaigns=${campaignIds.length}, window=${start}..${end}), ` +
      `no enabled keyword-level data for the selected campaigns. ` +
      `Note: auto/PAT campaigns use targets, not keywords, and are not evaluated by this path.`,
    );
    return;
  }

  const { applied, td, wasteTier } = await startBidLoop(pool, data, s, sub);
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0;

  for (const kw of keywords) {
    evaluated++;
    const keywordId = String(kw['keyword_id'] ?? '');
    aiSeen(keywordId);
    if (applied.has(keywordId)) continue; // already processed today

    // The report's bid, never below the floor (a missing bid is the floor).
    const currentBid = Math.max(Number(kw['current_bid'] ?? s.floor), s.floor);
    const adGroupId = String(kw['ad_group_id'] ?? '');
    const c: BidCandidate = {
      id: keywordId, baseBid: currentBid, metrics: reportMetrics(kw),
      adGroupName: String(kw['ad_group_name'] ?? ''), capAdGroupId: adGroupId,
      info: {
        label: String(kw['keyword'] ?? ''), matchType: String(kw['match_type'] ?? ''), cur: s.cur,
        campaignId: String(kw['campaign_id'] ?? ''), campaignName: String(kw['campaign_name'] ?? ''),
        adGroupId, oldBid: Number(kw['current_bid'] ?? 0),
      },
    };
    const d = decideBid(s, sub, 'SP', wasteTier, c);
    if (!d) continue;
    matched++;
    if (d.heldForPlacements) heldForPlacements++;

    // Diagnostic: show why a matched keyword does/doesn't change bid.
    logger.info(
      `rule-eval: bid rule=${ruleId} kw=${keywordId} current=${currentBid} new=${d.newBid} ` +
      `action=${String(sub['bid_change_type'])} value=${String(sub['bid_value'])} ` +
      `type=${String(sub['bid_value_type'])} min=${String(sub['min_bid'])} max=${String(sub['max_bid'])}`,
    );

    if (d.newBid === currentBid) continue; // bid unchanged
    pending.push(bidPending(data, masterId, s, 'SP', td, c, d.newBid, d.displayText));
  }

  const appliedCount = await sendBids(pool, data, 'SP', pending);

  logger.info(
    `rule-eval: bid rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}` +
    (heldForPlacements ? ` held_for_placements=${heldForPlacements}` : ''),
  );
}

// ─── budget rule ──────────────────────────────────────────────────────────────

async function executeBudgetRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  // Same currency as the bids, so the same precision: a budget of ¥1,000.50 is no more a
  // quantity than a bid of ¥1.50 is.
  const budgetDecimals = getBidLimits(data.marketplaceId).decimals;
  const cur            = currencySymbolFor(data.marketplaceId);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const campaignIds  = Object.keys(campaignList).filter(Boolean);

  if (!campaignIds.length) { noteNothingToCheck('No campaigns are picked in this rule, so it has nothing to check.'); return; }
  if (!criteria.length) { noteNothingToCheck('This rule has no conditions, so it has nothing to check.'); return; }

  // ── fetch campaign metrics + current budget ──
  const [campRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       c.campaign_id, c.campaign_name, c.budget_amount AS current_budget, c.budget_type,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)    AS spend,
       ROUND(IFNULL(SUM(t.sales14d),0),2) AS sales,
       IFNULL(SUM(t.purchases14d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales14d)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)        AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases14d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM all_campaign_list c
     LEFT JOIN sp_targeting_report t
       ON  t.campaign_id = c.campaign_id
       AND t.marketplace_id = c.marketplace_id
       AND t.report_date BETWEEN ? AND ?
     WHERE c.marketplace_id = ? AND c.campaign_id IN (${campaignIds.map(() => '?').join(',')})
     GROUP BY c.campaign_id`,
    [start, end, data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);

  const campaigns = campRows as RowDataPacket[];
  if (!campaigns.length) { noteNothingToCheck('None of the campaigns in this rule were found in your account.'); return; }

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
  const td      = today();
  let matched   = 0;

  for (const camp of campaigns) {
    const campaignId = String(camp['campaign_id'] ?? '');
    if (applied.has(campaignId)) continue;

    const metrics = {
      impressions: Number(camp['impressions'] ?? 0),
      clicks:      Number(camp['clicks'] ?? 0),
      spend:       Number(camp['spend'] ?? 0),
      sales:       Number(camp['sales'] ?? 0),
      orders:      Number(camp['orders'] ?? 0),
      acos:        Number(camp['acos'] ?? 0),
      roas:        Number(camp['roas'] ?? 0),
      cpc:         Number(camp['cpc'] ?? 0),
      ctr:         Number(camp['ctr'] ?? 0),
      cvr:         Number(camp['cvr'] ?? 0),
    };

    noteChecked();
    const result = evaluateRule({ criteria: criteria as never }, metrics);
    if (!result.passed) continue;

    matched++;
    const currentBudget = Math.max(Number(camp['current_budget'] ?? 1), 1);
    const newBudget = computeNewBudget(
      currentBudget,
      Number(sub['increase_by_percentage'] ?? 0),
      sub['increased_budget_amount'] != null ? Number(sub['increased_budget_amount']) : undefined,
      budgetDecimals,
    );

    if (newBudget === currentBudget) continue;

    const budgetType    = String(camp['budget_type'] ?? 'DAILY');
    const displayText   = `Budget ${cur}${currentBudget} → ${cur}${newBudget} (${budgetType})`;

    if (data.mode === 'live') {
      try {
        const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
        await client.updateCampaignBudget(campaignId, newBudget, budgetType);
        // Keep local cache in sync
        await pool.query(
          `UPDATE all_campaign_list SET budget_amount = ?, updated_at = UNIX_TIMESTAMP()
           WHERE campaign_id = ? AND marketplace_id = ?`,
          [newBudget, campaignId, data.marketplaceId],
        ).catch((err: unknown) => {
          logger.warn(`rule-eval: local budget copy not updated campaign=${campaignId}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.error(`rule-eval: budget update failed campaign=${campaignId}: ${reason}`);
        await writeLog(pool, {
          date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
          campaign_id: campaignId, campaign_name: String(camp['campaign_name'] ?? ''),
          old_budget: currentBudget, new_budget: newBudget,
          display_change_text: displayText, remark: reason,
          marketplace_id: data.marketplaceId, status: 'failed',
        });
        continue;
      }
    }

    await writeLog(pool, {
      date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
      campaign_id:   campaignId,
      campaign_name: String(camp['campaign_name'] ?? ''),
      old_budget: currentBudget, new_budget: newBudget,
      display_change_text: displayText,
      marketplace_id: data.marketplaceId,
      status: data.mode === 'live' ? 'success' : 'dry_run',
    });
  }

  logger.info(
    `rule-eval: budget rule=${ruleId} matched=${matched} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── portfolio budget-cap rule (Rule Book custom rules) ──────────────────────────
// Adjusts a PORTFOLIO's budget cap (not a campaign budget). Scopes by portfolio ids from the
// sub-rule, aggregates portfolio-level spend across SP/SB/SD (reusing getPortfolioCampaignMetrics),
// evaluates criteria, and applies via the portfolio update endpoint. Portfolio-level metrics
// available here are spend/sales/clicks/impressions and their ratios (acos/roas/cpc/ctr); orders
// and cvr are not aggregated per-portfolio and evaluate as 0.
async function executePortfolioBudgetRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId       = Number(sub['id']);
  // Same currency as the bids, so the same precision: a budget of ¥1,000.50 is no more a
  // quantity than a bid of ¥1.50 is.
  const budgetDecimals = getBidLimits(data.marketplaceId).decimals;
  const cur            = currencySymbolFor(data.marketplaceId);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const portfolioIds = (safeJson<unknown[]>(sub['portfolio_ids'], []) as unknown[]).map((v) => String(v ?? '').trim()).filter(Boolean);
  if (!criteria.length) { logger.info(`rule-eval: portfolio rule=${ruleId} has no criteria, skipping`); return; }
  if (!portfolioIds.length) { logger.info(`rule-eval: portfolio rule=${ruleId} has no portfolios, skipping`); return; }

  // Portfolio-level metrics don't include orders/cvr (not aggregated per portfolio); those would
  // evaluate as 0 and make a criterion like `orders < N` or `cvr < N` match unconditionally.
  // Skip loudly rather than mis-fire on a metric we can't compute at the portfolio level.
  const UNAVAILABLE = new Set(['unit_ordered', 'total_orders', 'cvr']);
  const badAttr = (criteria as Array<Record<string, unknown>>).find((c) => UNAVAILABLE.has(String(c?.['attribute'] ?? '')));
  if (badAttr) {
    logger.warn(`rule-eval: portfolio rule=${ruleId} uses a metric not available at portfolio level ("${String(badAttr['attribute'])}"), skipping to avoid a false match`);
    return;
  }

  const action = String(sub['bid_change_type'] ?? '').toUpperCase();
  const valueType = String(sub['bid_value_type'] ?? 'FIXED').toUpperCase() === 'PERCENTAGE' ? 'PERCENTAGE' : 'FIXED';
  const value = Number(sub['bid_value'] ?? 0);
  if (!['INCREASE', 'DECREASE', 'SET_TO'].includes(action)) {
    logger.info(`rule-eval: portfolio rule=${ruleId} unsupported action "${action}", skipping`);
    return;
  }

  // Portfolio-level metrics across SP/SB/SD (sum each ad type's per-campaign spend into the
  // owning portfolio).
  const metricsByPortfolio = new Map<string, { spend: number; sales: number; clicks: number; impressions: number }>();
  try {
    const m = await advertisingRepository.getPortfolioCampaignMetrics(data.dbName, data.marketplaceId, start, end);
    const pidByCampaign = new Map<string, string>();
    for (const c of m.campaigns) {
      const pid = String(c['portfolio_id'] ?? ''); const cid = String(c['campaign_id'] ?? '');
      if (pid && cid) pidByCampaign.set(cid, pid);
    }
    const addRows = (rows: RowDataPacket[]) => {
      for (const r of rows) {
        const pid = pidByCampaign.get(String(r['campaign_id'] ?? '')); if (!pid) continue;
        const agg = metricsByPortfolio.get(pid) ?? { spend: 0, sales: 0, clicks: 0, impressions: 0 };
        agg.spend += Number(r['spend'] ?? 0); agg.sales += Number(r['sales14d'] ?? 0);
        agg.clicks += Number(r['clicks'] ?? 0); agg.impressions += Number(r['impressions'] ?? 0);
        metricsByPortfolio.set(pid, agg);
      }
    };
    addRows(m.sp); addRows(m.sb); addRows(m.sd);
  } catch (err) {
    logger.error(`rule-eval: portfolio metrics query failed rule=${ruleId}: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  // Current caps + policy/dates from the local portfolio cache.
  const [portRows] = await pool.query<RowDataPacket[]>(
    `SELECT portfolio_id, name, amount AS current_cap, policy, start_date, end_date, currency_code
     FROM campaign_portfolios WHERE marketplace_id = ? AND portfolio_id IN (${portfolioIds.map(() => '?').join(',')})`,
    [data.marketplaceId, ...portfolioIds],
  ).catch(() => [[] as RowDataPacket[], null]);
  const portById = new Map<string, RowDataPacket>();
  for (const r of portRows as RowDataPacket[]) portById.set(String(r['portfolio_id']), r);

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, portfolioIds);
  const td = today();
  let matched = 0;
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);

  for (const pid of portfolioIds) {
    if (applied.has(pid)) continue;
    const port = portById.get(pid);
    const currentCap = Number(port?.['current_cap'] ?? 0);
    // A percent change needs an existing cap; only an absolute SET_TO can seed a capless portfolio.
    if (currentCap <= 0 && !(action === 'SET_TO' && value > 0)) continue;

    const agg = metricsByPortfolio.get(pid) ?? { spend: 0, sales: 0, clicks: 0, impressions: 0 };
    const metrics = {
      impressions: agg.impressions, clicks: agg.clicks, spend: agg.spend, sales: agg.sales,
      orders: 0, unit_ordered: 0,
      acos: agg.sales > 0 ? Math.round((agg.spend / agg.sales) * 10000) / 100 : 0,
      roas: agg.spend > 0 ? Math.round((agg.sales / agg.spend) * 100) / 100 : 0,
      cpc:  agg.clicks > 0 ? Math.round((agg.spend / agg.clicks) * 100) / 100 : 0,
      ctr:  agg.impressions > 0 ? Math.round((agg.clicks / agg.impressions) * 10000) / 100 : 0,
      cvr: 0,
    };
    noteChecked();
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;

    const newCap = computeNewPortfolioBudget(
      currentCap, action as 'INCREASE' | 'DECREASE' | 'SET_TO', valueType, value, undefined, budgetDecimals,
    );
    if (newCap === currentCap) continue;
    const name = String(port?.['name'] ?? '');
    const disp = `Portfolio budget cap ${cur}${currentCap} → ${cur}${newCap}`;
    let status = 'dry_run', remark: string | undefined;

    if (data.mode === 'live') {
      try {
        const res = await client.updatePortfolioBudget(pid, {
          amount: newCap,
          currencyCode: String(port?.['currency_code'] ?? 'USD'),
          // mysql2 returns DATE columns as JS Date objects; normalize to YYYY-MM-DD so the
          // client's date formatting produces a valid Amazon date (not "Mon Jul 20 2026 …").
          startDate: toYmd(port?.['start_date']),
          endDate: toYmd(port?.['end_date']),
          // Left out when never stored: the client reads the policy and dates from Amazon.
          policy: port?.['policy'] ? String(port['policy']) : undefined,
        });
        status = res.ok ? 'success' : 'failed';
        remark = res.ok ? undefined : res.reason;
        if (res.ok) {
          await pool.query(
            `UPDATE campaign_portfolios SET amount = ?, updated_at = UNIX_TIMESTAMP() WHERE portfolio_id = ? AND marketplace_id = ?`,
            [newCap, pid, data.marketplaceId],
          ).catch((err: unknown) => {
            logger.warn(`rule-eval: local portfolio cap not updated portfolio=${pid}: ${err instanceof Error ? err.message : String(err)}`);
            return null;
          });
        }
      } catch (err) { status = 'failed'; remark = err instanceof Error ? err.message : String(err); }
    }

    await writeLog(pool, {
      date: td, rule_type: 'budget', rule_id: ruleId, master_rule_id: masterId,
      campaign_id: pid, campaign_name: name,
      old_budget: currentCap, new_budget: newCap,
      // campaign_id carries the portfolio id on this rule, so the baseline cannot be
      // classified from the row's shape alone — say which it is.
      baseline_entity_type: 'portfolio_budget',
      display_change_text: disp, remark, marketplace_id: data.marketplaceId, status,
    });
  }
  logger.info(`rule-eval: portfolio-budget rule=${ruleId} matched=${matched} mode=${data.mode} userId=${data.userId}`);
}

// ─── state rule: pause / enable (Rule Book custom rules — SP) ────────────────────
// Maps a sub-rule action of 'paused'/'enabled' to a state change. Returns the target
// state, or null when the action is not a state action (bid/budget/do_nothing/etc.).
export function stateActionOf(sub: Record<string, unknown>): 'ENABLED' | 'PAUSED' | null {
  const a = String(sub['bid_change_type'] ?? '').toLowerCase();
  if (a === 'paused')  return 'PAUSED';
  if (a === 'enabled') return 'ENABLED';
  return null;
}

// Keyword/target pause-or-enable for SP custom rules. Mirrors executeBidRule's keyword fetch +
// criteria eval, but applies a STATE change (not a bid) and only touches entities NOT already in
// the target state (query filters to the opposite ad_keyword_status).
async function executeStateRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
  targetState: 'ENABLED' | 'PAUSED',
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const filteredBy   = safeJson<Array<{ field: string; value: string }>>(sub['filtered_by'], []);
  const campaignIds  = Object.keys(campaignList).filter(Boolean);
  if (!criteria.length) { logger.info(`rule-eval: state rule=${ruleId} has no criteria, skipping`); return; }
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  // Act on entities currently in the OPPOSITE state (so it's a real change / natural no-op skip).
  const fromState = targetState === 'PAUSED' ? 'ENABLED' : 'PAUSED';
  const conds: string[] = [
    't.marketplace_id = ?', 't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = ?', 't.keyword_id IS NOT NULL', 't.keyword_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end, fromState];
  if (campaignIds.length) { conds.push(`t.campaign_id IN (${campaignIds.map(() => '?').join(',')})`); params.push(...campaignIds); }
  for (const f of filteredBy) if (f.field === 'match_type' && f.value) { conds.push('t.match_type = ?'); params.push(f.value); }

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT t.keyword_id, MAX(t.targeting) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name, t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       IFNULL(SUM(t.impressions),0) AS impressions, IFNULL(SUM(t.clicks),0) AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2) AS spend, ROUND(IFNULL(SUM(t.sales14d),0),2) AS sales,
       IFNULL(SUM(t.purchases14d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales14d)/NULLIF(SUM(t.cost),0),0),2) AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2) AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases14d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM sp_targeting_report t WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type`,
    // NOTE: unlike the bid paths, state (pause/enable) rules intentionally OMIT
    // `HAVING SUM(impressions) > 0` — a common pause rule targets dormant/zero-impression
    // keywords ("pause dead keywords"), which the HAVING filter would exclude.
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) { logger.info(`rule-eval: state rule=${ruleId} found 0 ${fromState} entities`); return; }

  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
  const td = today();
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0;
  for (const kw of keywords) {
    const keywordId = String(kw['keyword_id'] ?? '');
    if (!keywordId || applied.has(keywordId)) continue;
    evaluated++;
    const metrics = {
      impressions: Number(kw['impressions'] ?? 0), clicks: Number(kw['clicks'] ?? 0), spend: Number(kw['spend'] ?? 0),
      sales: Number(kw['sales'] ?? 0), orders: Number(kw['orders'] ?? 0), unit_ordered: Number(kw['orders'] ?? 0),
      acos: Number(kw['acos'] ?? 0), roas: Number(kw['roas'] ?? 0), cpc: Number(kw['cpc'] ?? 0),
      ctr: Number(kw['ctr'] ?? 0), cvr: Number(kw['cvr'] ?? 0),
    };
    noteChecked();
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;
    pending.push({
      entityId: keywordId,
      isTarget: isTargetingClause(kw['match_type']),
      state: targetState,
      log: {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId, advertising_type: 'SPONSORED_PRODUCTS',
        campaign_id: String(kw['campaign_id'] ?? ''), campaign_name: String(kw['campaign_name'] ?? ''),
        ad_group_id: String(kw['ad_group_id'] ?? ''), ad_group_name: String(kw['ad_group_name'] ?? ''),
        keyword_id: keywordId, keyword_text: String(kw['keyword'] ?? ''), match_type: String(kw['match_type'] ?? ''),
        display_change_text: `${targetState === 'PAUSED' ? 'Pause' : 'Enable'}: ${fromState} → ${targetState}`,
        // The prior state as data, so Undo can restore it without re-parsing the sentence
        // above. Neither column is written to the log row.
        old_state: fromState, new_state: targetState,
        marketplace_id: data.marketplaceId,
      },
    });
  }

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const appliedCount = await applyAndLog(pool, data.mode, pending, {
    keywordState: (u) => client.bulkUpdateKeywordStates(u),
    targetState:  (u) => client.bulkUpdateSpTargetStates(u),
  });
  logger.info(`rule-eval: state(${targetState}) rule=${ruleId} evaluated=${evaluated} matched=${matched} applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}`);
}

// Campaign pause/enable for SP custom rules. Fetches campaigns like executeBudgetRule and applies
// a campaign state change to those currently in the opposite state.
async function executeCampaignStateRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
  targetState: 'ENABLED' | 'PAUSED',
): Promise<void> {
  const ruleId       = Number(sub['id']);
  const criteria     = safeJson<unknown[]>(sub['criteria'], []);
  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const campaignIds  = Object.keys(campaignList).filter(Boolean);
  if (!criteria.length || !campaignIds.length) return;

  const [campRows] = await pool.query<RowDataPacket[]>(
    `SELECT c.campaign_id, c.campaign_name, c.state AS current_state,
       IFNULL(SUM(t.impressions),0) AS impressions, IFNULL(SUM(t.clicks),0) AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2) AS spend, ROUND(IFNULL(SUM(t.sales14d),0),2) AS sales,
       IFNULL(SUM(t.purchases14d),0) AS orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales14d),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales14d)/NULLIF(SUM(t.cost),0),0),2) AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2) AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases14d)/NULLIF(SUM(t.clicks),0))*100,0),2) AS cvr
     FROM all_campaign_list c
     LEFT JOIN sp_targeting_report t ON t.campaign_id=c.campaign_id AND t.marketplace_id=c.marketplace_id AND t.report_date BETWEEN ? AND ?
     WHERE c.marketplace_id = ? AND c.campaign_id IN (${campaignIds.map(() => '?').join(',')}) GROUP BY c.campaign_id`,
    [start, end, data.marketplaceId, ...campaignIds],
  ).catch(() => [[] as RowDataPacket[], null]);

  const campaigns = campRows as RowDataPacket[];
  if (!campaigns.length) return;
  const applied = await entitiesToSkip(pool, ruleId, data.marketplaceId, campaignIds);
  const td = today();
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  let matched = 0, ok = 0;

  for (const camp of campaigns) {
    const campaignId = String(camp['campaign_id'] ?? '');
    if (!campaignId || applied.has(campaignId)) continue;
    if (String(camp['current_state'] ?? '').toUpperCase() === targetState) continue; // already in target state
    const metrics = {
      impressions: Number(camp['impressions'] ?? 0), clicks: Number(camp['clicks'] ?? 0), spend: Number(camp['spend'] ?? 0),
      sales: Number(camp['sales'] ?? 0), orders: Number(camp['orders'] ?? 0), unit_ordered: Number(camp['orders'] ?? 0),
      acos: Number(camp['acos'] ?? 0), roas: Number(camp['roas'] ?? 0), cpc: Number(camp['cpc'] ?? 0),
      ctr: Number(camp['ctr'] ?? 0), cvr: Number(camp['cvr'] ?? 0),
    };
    noteChecked();
    if (!evaluateRule({ criteria: criteria as never }, metrics).passed) continue;
    matched++;
    const disp = `${targetState === 'PAUSED' ? 'Pause' : 'Enable'} campaign: ${String(camp['current_state'] ?? '')} → ${targetState}`;
    let status = 'dry_run', remark: string | undefined;
    if (data.mode === 'live') {
      try {
        const resp = await client.bulkUpdateSPCampaigns([{ campaignId, state: targetState } as never]);
        const good = (resp ?? []).some(r => String(r?.code).toUpperCase() === 'SUCCESS');
        status = good ? 'success' : 'failed';
        if (good) ok++; else remark = 'Amazon did not confirm the campaign state change';
      } catch (err) { status = 'failed'; remark = err instanceof Error ? err.message : String(err); }
    }
    await writeLog(pool, {
      date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId, advertising_type: 'SPONSORED_PRODUCTS',
      campaign_id: campaignId, campaign_name: String(camp['campaign_name'] ?? ''),
      old_state: String(camp['current_state'] ?? ''), new_state: targetState,
      display_change_text: disp, remark, marketplace_id: data.marketplaceId, status,
    });
  }
  logger.info(`rule-eval: campaign-state(${targetState}) rule=${ruleId} matched=${matched} applied=${ok} mode=${data.mode} userId=${data.userId}`);
}

// ─── inventory guard: pause a product's ads before it runs out of stock ──────
//
// Scope 'products' + action Pause. Unlike every other executor here the entity is
// an ASIN, and the lever is the SP product ad — the narrowest thing that can take
// one product out of a campaign without silencing the other ASINs beside it.
//
// The decision is days of COVER (stock ÷ average units/day), not a unit count,
// and it is deliberately asymmetric: pausing waits for two consecutive breaches,
// resuming happens on the first run that clears. See inventory-guard.util.ts.
//
// Resume re-enables ONLY the ads recorded in adv_inventory_guard_state. A paused
// ad serves nothing, so it disappears from sp_advertised_product_report the next
// day — recording the ads is what makes resume possible at all, and it is also
// what stops us from switching on ads the seller paused for their own reasons.

/** Sub-rule scope that routes to the inventory guard. */
export const INVENTORY_GUARD_SCOPE = 'products';

/** Default sales window. Overridden per rule by an explicit time_periods. */
export const INVENTORY_GUARD_LOOKBACK_DAYS = 14;

/** How many paused-day stamps to keep per ASIN — comfortably more than any lookback. */
const PAUSED_DATES_KEEP = 45;

/** Ids per IN(...) clause when fanning the per-ASIN queries out. */
const ASIN_QUERY_CHUNK = 500;

/** Ad types the inventory guard can switch off. */
export type GuardAdType = 'SPONSORED_PRODUCTS' | 'SPONSORED_DISPLAY';

type PausedAd = {
  adId: string;
  /**
   * Which API this ad belongs to. Recorded because SP and SD are switched through
   * different endpoints, and a resume has only this row to go on — by then the ad
   * has stopped appearing in the reports. Absent on rows written before the guard
   * covered SD, so readers default it to Sponsored Products.
   */
  adType?: GuardAdType;
  campaignId?: string;
  campaignName?: string;
  adGroupId?: string;
  adGroupName?: string;
  /** The ad's SKU (offer), for the logs. Absent on rows written before Dec 2026. */
  sku?: string;
};

type GuardStateRow = {
  asin: string;
  sku?: string;
  consecutiveBelowDays: number;
  isPaused: boolean;
  lastEvalDate?: string;
  pausedAds: PausedAd[];
  pausedDates: string[];
};

/**
 * ASINs a sub-rule was scoped to. Accepts every shape the form and the older rows
 * have produced: a JSON array of strings, an array of objects carrying the ASIN
 * under one of the names the various listings use, or a map keyed by ASIN.
 * Upper-cased because ASINs are compared against report columns that are not.
 */
export function normalizeAsinList(raw: unknown): string[] {
  const parsed = safeJson<unknown>(raw, []);
  const values: unknown[] = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Object.keys(parsed as Record<string, unknown>)
      : [];

  const out = new Set<string>();
  for (const v of values) {
    const raw2 = v && typeof v === 'object'
      ? (v as Record<string, unknown>)['asin']
        ?? (v as Record<string, unknown>)['asin1']
        ?? (v as Record<string, unknown>)['advertised_asin']
        ?? (v as Record<string, unknown>)['child_asin']
      : v;
    const asin = String(raw2 ?? '').trim().toUpperCase();
    if (asin) out.add(asin);
  }
  return [...out];
}

function safeJsonArray<T>(raw: unknown): T[] {
  const parsed = safeJson<unknown>(raw, []);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

async function loadGuardStates(
  pool: Pool,
  ruleId: number,
  marketplaceId: string,
): Promise<Map<string, GuardStateRow>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT asin, sku, consecutive_below_days, is_paused,
            DATE_FORMAT(last_eval_date, '%Y-%m-%d') AS last_eval_date,
            paused_ads, paused_dates
     FROM adv_inventory_guard_state
     WHERE rule_id = ? AND marketplace_id = ?`,
    [ruleId, marketplaceId],
  ).catch((err) => {
    // Losing the state means losing the streak AND the record of which ads we
    // paused. Continuing would risk re-pausing and, worse, resuming nothing.
    // Surface it and let the caller abandon this run.
    throw new Error(`adv_inventory_guard_state read failed: ${err instanceof Error ? err.message : String(err)}`);
  });

  const out = new Map<string, GuardStateRow>();
  for (const r of rows as RowDataPacket[]) {
    const asin = String(r['asin'] ?? '').trim().toUpperCase();
    if (!asin) continue;
    const lastEvalDate = r['last_eval_date'] ? String(r['last_eval_date']) : undefined;
    const sku = r['sku'] ? String(r['sku']) : undefined;
    out.set(asin, {
      asin,
      ...(sku && { sku }),
      consecutiveBelowDays: Number(r['consecutive_below_days'] ?? 0),
      isPaused: Number(r['is_paused'] ?? 0) === 1,
      ...(lastEvalDate && { lastEvalDate }),
      pausedAds: safeJsonArray<PausedAd>(r['paused_ads']),
      pausedDates: safeJsonArray<string>(r['paused_dates']),
    });
  }
  return out;
}

async function saveGuardState(
  pool: Pool,
  ruleId: number,
  masterId: number,
  marketplaceId: string,
  row: GuardStateRow & {
    stockQty: number | null;
    avgDailyUnits: number | null;
    validDays: number | null;
    daysRemaining: number | null;
    pausedAt?: number;
    resumedAt?: number;
    evalDate: string;
  },
): Promise<void> {
  // days_remaining is a FLOAT column: Infinity has no representation there, so
  // unlimited cover is stored as NULL. The decision never reads this back — every
  // run recomputes it — so NULL costs nothing but honesty in the diagnostics.
  const days = row.daysRemaining !== null && Number.isFinite(row.daysRemaining) ? row.daysRemaining : null;
  const dates = row.pausedDates.slice(-PAUSED_DATES_KEEP);

  await pool.query(
    `INSERT INTO adv_inventory_guard_state
       (rule_id, master_rule_id, marketplace_id, asin, sku,
        consecutive_below_days, last_eval_date,
        stock_qty, avg_daily_units, valid_days, days_remaining,
        is_paused, paused_at, resumed_at, paused_ads, paused_dates,
        created_at, updated_at)
     VALUES (?,?,?,?,?, ?,?, ?,?,?,?, ?,?,?,?,?, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       master_rule_id         = VALUES(master_rule_id),
       sku                    = COALESCE(VALUES(sku), sku),
       consecutive_below_days = VALUES(consecutive_below_days),
       last_eval_date         = VALUES(last_eval_date),
       stock_qty              = VALUES(stock_qty),
       avg_daily_units        = VALUES(avg_daily_units),
       valid_days             = VALUES(valid_days),
       days_remaining         = VALUES(days_remaining),
       is_paused              = VALUES(is_paused),
       paused_at              = COALESCE(VALUES(paused_at), paused_at),
       resumed_at             = COALESCE(VALUES(resumed_at), resumed_at),
       paused_ads             = VALUES(paused_ads),
       paused_dates           = VALUES(paused_dates),
       updated_at             = UNIX_TIMESTAMP()`,
    [
      ruleId, masterId, marketplaceId, row.asin, row.sku ?? null,
      row.consecutiveBelowDays, row.evalDate,
      row.stockQty, row.avgDailyUnits, row.validDays, days,
      row.isPaused ? 1 : 0, row.pausedAt ?? null, row.resumedAt ?? null,
      JSON.stringify(row.pausedAds), JSON.stringify(dates),
    ],
  );
}

/** Which API a recorded ad belongs to; rows written before SD was covered are Sponsored Products. */
const guardAdTypeOf = (a: PausedAd): GuardAdType => a.adType ?? 'SPONSORED_PRODUCTS';

/**
 * Switches product ads to `state`, grouped by ad type because the two go through different
 * endpoints (SP is v3 with a wrapper body, SD is still v2 with a bare array). Amazon's answer
 * per ad id; an ad Amazon said nothing about counts as failed.
 */
async function setGuardAdStates(
  client: AmazonAdvertisingClient,
  ads: PausedAd[],
  state: 'PAUSED' | 'ENABLED',
): Promise<Map<string, { ok: boolean; reason?: string }>> {
  const byType = new Map<GuardAdType, { adId: string; state: string }[]>();
  for (const a of ads) {
    if (!a.adId) continue;
    const list = byType.get(guardAdTypeOf(a));
    if (list) list.push({ adId: a.adId, state });
    else byType.set(guardAdTypeOf(a), [{ adId: a.adId, state }]);
  }
  const results = new Map<string, { ok: boolean; reason?: string }>();
  for (const [adType, updates] of byType) {
    try {
      const resp = adType === 'SPONSORED_DISPLAY'
        ? await client.bulkUpdateSdProductAdStates(updates)
        : await client.bulkUpdateProductAdStates(updates);
      const map = buildResultMap(resp);
      for (const u of updates) results.set(u.adId, map.get(u.adId) ?? { ok: false, reason: 'No response from Amazon for this ad' });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      for (const u of updates) results.set(u.adId, { ok: false, reason });
    }
  }
  return results;
}

/**
 * Stock per ASIN for the stock rule, plus every SKU's own figure. An ASIN that also sells
 * merchant fulfilled is read as the sum of its SKUs (`multiOfferStock`): the FBA reports alone
 * read B0FZLSQK14 as out of stock while its FBM offer had 13 to sell, and its ads were paused
 * (That Mouse UK, Dec 2026). FBA-only ASINs keep `loadStockByAsin`'s figure, unchanged.
 */
async function loadGuardStock(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
): Promise<{ stock: Map<string, StockReading>; unknown: Map<string, string>; skus: Map<string, SkuStock[]> }> {
  const [{ stock, unknown }, skus] = await Promise.all([
    loadStockByAsin(pool, marketplaceId, asins),
    loadSkuStock(pool, marketplaceId, asins),
  ]);
  for (const [asin, list] of skus) {
    const combined = multiOfferStock(list);
    if (!combined) continue;
    if ('unknown' in combined) {
      stock.delete(asin);
      unknown.set(asin, combined.unknown);
    } else {
      stock.set(asin, combined);
      unknown.delete(asin);
    }
  }
  return { stock, unknown, skus };
}

/** "SKU X (FBA): 0 units, per the FBA Manage Inventory report; " for a log remark, or '' when unknown. */
function skuNote(skus: readonly SkuStock[] | undefined, sku: string | undefined): string {
  const own = skuStockOf(skus ?? [], sku);
  return own ? `${skuStockText(own)}; ` : sku ? `SKU ${sku}; ` : '';
}

/** Recorded ads, one per ad id (the first record wins). */
function uniqueAds(ads: PausedAd[]): PausedAd[] {
  const seen = new Set<string>();
  return ads.filter((a) => Boolean(a.adId) && !seen.has(a.adId) && Boolean(seen.add(a.adId)));
}

/**
 * Pauses recorded under an EARLIER sub-rule of the same stock rule are moved onto the current one.
 *
 * Editing a rule rewrites its sub-rules with new ids, and the guard state is kept per sub-rule,
 * so the new sub-rule started with nothing paused and never re-enabled what the old one had
 * paused (Jack, Nov 2026: products restocked to 102 units still off three weeks later). Once
 * moved, the normal resume brings them back at the rule's resume level. Idempotent: a second
 * run finds nothing to move. Live runs only (a test run writes no state).
 */
export async function adoptEarlierSubRulePauses(
  pool: Pool,
  ruleId: number,
  masterId: number,
  marketplaceId: string,
): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, asin, sku, paused_ads, paused_dates, paused_at
       FROM adv_inventory_guard_state
      WHERE master_rule_id = ? AND marketplace_id = ? AND rule_id <> ? AND is_paused = 1`,
    [masterId, marketplaceId, ruleId],
  );
  if (!(rows as RowDataPacket[]).length) return 0;
  const current = await loadGuardStates(pool, ruleId, marketplaceId);

  let moved = 0;
  for (const r of rows as RowDataPacket[]) {
    const asin = String(r['asin'] ?? '').trim().toUpperCase();
    if (!asin) continue;
    const cur = current.get(asin);
    const ads = uniqueAds([...(cur?.isPaused ? cur.pausedAds : []), ...safeJsonArray<PausedAd>(r['paused_ads'])]);
    if (ads.length) {
      const dates = [...new Set([...(cur?.pausedDates ?? []), ...safeJsonArray<string>(r['paused_dates'])])].sort().slice(-PAUSED_DATES_KEEP);
      await pool.query(
        `INSERT INTO adv_inventory_guard_state
           (rule_id, master_rule_id, marketplace_id, asin, sku, consecutive_below_days,
            is_paused, paused_at, paused_ads, paused_dates, created_at, updated_at)
         VALUES (?,?,?,?,?,0, 1,?,?,?, UNIX_TIMESTAMP(), UNIX_TIMESTAMP())
         ON DUPLICATE KEY UPDATE
           is_paused    = 1,
           paused_at    = COALESCE(paused_at, VALUES(paused_at)),
           paused_ads   = VALUES(paused_ads),
           paused_dates = VALUES(paused_dates),
           updated_at   = UNIX_TIMESTAMP()`,
        [ruleId, masterId, marketplaceId, asin, r['sku'] ?? null, r['paused_at'] ?? null, JSON.stringify(ads), JSON.stringify(dates)],
      );
      moved++;
    }
    await pool.query(
      `UPDATE adv_inventory_guard_state SET is_paused = 0, paused_ads = '[]', updated_at = UNIX_TIMESTAMP() WHERE id = ?`,
      [r['id']],
    );
  }
  if (moved) logger.info(`rule-eval: inventory guard rule=${ruleId} master=${masterId} took over ${moved} paused product(s) from an earlier version of the rule`);
  return moved;
}

/**
 * Ads paused by a stock rule that no longer runs (switched off, set to run manually, or
 * deleted). Only the rule's own run re-enables what it paused, so these stayed off for ever
 * (Jack, Nov 2026). Once the product is in stock again they are switched back on. Stock that
 * cannot be read keeps them paused. Scheduled live sweep only, once per account and marketplace.
 */
export async function resumeStoppedRulePauses(pool: Pool, data: RuleEvaluationJobData): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.id, s.rule_id, s.master_rule_id, s.asin, s.paused_ads
       FROM adv_inventory_guard_state s
       LEFT JOIN master_rule_data m
         ON m.id = s.master_rule_id AND m.deleted_at IS NULL AND m.rule_status = 'ACTIVE'
        AND COALESCE(m.rule_mode, '') <> 'manual'
      WHERE s.marketplace_id = ? AND s.is_paused = 1 AND s.master_rule_id IS NOT NULL AND m.id IS NULL`,
    [data.marketplaceId],
  );
  const stopped = rows as RowDataPacket[];
  if (!stopped.length) return 0;

  const asins = [...new Set(stopped.map((r) => String(r['asin'] ?? '').trim().toUpperCase()).filter(Boolean))];
  const { stock, skus } = await loadGuardStock(pool, data.marketplaceId, asins);
  const inStock = stopped.filter((r) => (stock.get(String(r['asin'] ?? '').toUpperCase())?.qty ?? 0) > 0);
  if (!inStock.length) return 0;

  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const results = await setGuardAdStates(client, uniqueAds(inStock.flatMap((r) => safeJsonArray<PausedAd>(r['paused_ads']))), 'ENABLED');
  const td = today();
  let resumed = 0;
  for (const r of inStock) {
    const asin = String(r['asin']).toUpperCase();
    const reading = stock.get(asin);
    const stillPaused: PausedAd[] = [];
    for (const ad of safeJsonArray<PausedAd>(r['paused_ads'])) {
      const res = results.get(ad.adId) ?? { ok: false, reason: 'Not attempted' };
      if (!res.ok) stillPaused.push(ad);
      await writeLog(pool, {
        date: td, rule_type: 'bid', rule_id: Number(r['rule_id']), master_rule_id: Number(r['master_rule_id']),
        advertising_type: guardAdTypeOf(ad),
        campaign_id: ad.campaignId, campaign_name: ad.campaignName,
        ad_group_id: ad.adGroupId, ad_group_name: ad.adGroupName,
        target_id: ad.adId, asin,
        display_change_text: `Re-enable ad (stock rule no longer runs)${ad.sku ? `, SKU ${ad.sku}` : ''}: ${reading?.qty} in stock`,
        remark: res.ok
          ? `${skuNote(skus.get(asin), ad.sku)}this stock rule paused the ad, the rule is now off, and the product is in stock again (${reading?.qty} units, ${reading?.source ?? 'stock report'})`
          : res.reason,
        marketplace_id: data.marketplaceId, status: res.ok ? 'success' : 'failed',
      });
    }
    await pool.query(
      `UPDATE adv_inventory_guard_state
          SET is_paused = ?, paused_ads = ?, resumed_at = IF(? = 0, UNIX_TIMESTAMP(), resumed_at), updated_at = UNIX_TIMESTAMP()
        WHERE id = ?`,
      [stillPaused.length ? 1 : 0, JSON.stringify(stillPaused), stillPaused.length, r['id']],
    );
    if (!stillPaused.length) resumed++;
  }
  logger.info(`rule-eval: re-enabled ${resumed} in-stock product(s) paused by stock rules that no longer run userId=${data.userId} marketplace=${data.marketplaceId}`);
  return resumed;
}

/**
 * Other running stock rules' saved state for these products (a different master, switched on,
 * scheduled, not deleted), for `pauseHeir`. Unreadable = none, the rule then resumes as before.
 */
async function loadOtherRuleStates(
  pool: Pool,
  masterId: number,
  marketplaceId: string,
  asins: string[],
): Promise<Map<string, OtherRuleState[]>> {
  const out = new Map<string, OtherRuleState[]>();
  if (!asins.length) return out;
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT s.rule_id, s.master_rule_id, s.asin, s.is_paused, s.consecutive_below_days,
            DATE_FORMAT(s.last_eval_date, '%Y-%m-%d') AS last_eval_date, m.name
       FROM adv_inventory_guard_state s
       JOIN master_rule_data m
         ON m.id = s.master_rule_id AND m.deleted_at IS NULL AND m.rule_status = 'ACTIVE'
        AND COALESCE(m.rule_mode, '') <> 'manual'
      WHERE s.marketplace_id = ? AND s.master_rule_id <> ?
        AND s.asin IN (${asins.map(() => '?').join(',')})
        AND (s.is_paused = 1 OR s.consecutive_below_days > 0)`,
    [marketplaceId, masterId, ...asins],
  );
  for (const r of rows as RowDataPacket[]) {
    const asin = String(r['asin'] ?? '').trim().toUpperCase();
    if (!asin) continue;
    const list = out.get(asin) ?? [];
    list.push({
      ruleId: Number(r['rule_id']), masterId: Number(r['master_rule_id']), name: String(r['name'] ?? '').trim(),
      isPaused: Number(r['is_paused'] ?? 0) === 1, consecutiveBelowDays: Number(r['consecutive_below_days'] ?? 0),
      lastEvalDate: r['last_eval_date'] ? String(r['last_eval_date']) : null,
    });
    out.set(asin, list);
  }
  return out;
}

/**
 * Moves a product's paused ads onto another stock rule's state (see `pauseHeir`): that rule
 * then holds them and re-enables them at its own resume level.
 */
async function handPauseOver(
  pool: Pool,
  heir: OtherRuleState,
  marketplaceId: string,
  asin: string,
  ads: PausedAd[],
  dates: string[],
): Promise<void> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, is_paused, paused_ads, paused_dates FROM adv_inventory_guard_state
      WHERE rule_id = ? AND marketplace_id = ? AND asin = ? LIMIT 1`,
    [heir.ruleId, marketplaceId, asin],
  );
  const row = (rows as RowDataPacket[])[0];
  if (!row) throw new Error(`no state row for rule ${heir.ruleId}`);
  const own = Number(row['is_paused'] ?? 0) === 1 ? safeJsonArray<PausedAd>(row['paused_ads']) : [];
  const merged = uniqueAds([...own, ...ads]);
  const mergedDates = [...new Set([...safeJsonArray<string>(row['paused_dates']), ...dates])].sort().slice(-PAUSED_DATES_KEEP);
  // paused_at before is_paused: MySQL applies SET assignments left to right.
  await pool.query(
    `UPDATE adv_inventory_guard_state
        SET paused_at = IF(is_paused = 1, paused_at, UNIX_TIMESTAMP()),
            is_paused = 1, paused_ads = ?, paused_dates = ?, updated_at = UNIX_TIMESTAMP()
      WHERE id = ?`,
    [JSON.stringify(merged), JSON.stringify(mergedDates), row['id']],
  );
}

/** One advertised ad, from whichever report described it. */
type AdvertisedAd = PausedAd & { asin: string; adType: GuardAdType; sku?: string };

/**
 * Every ad for these ASINs, Sponsored Products and Sponsored Display alike.
 *
 * Sponsored Brands is absent because it has nothing to switch off at this level:
 * an SB ad is one creative carrying a brand headline and a set of products, with
 * no per-ASIN entity. Removing one product from it would mean editing the creative
 * (and re-moderation by Amazon), and pausing the ad would silence the brand and
 * every other product in it — a far worse outcome than the stockout being avoided.
 *
 * No campaign filter and no date window here, by design: see resolveGuardAsins.
 */
async function loadProductAds(
  pool: Pool,
  marketplaceId: string,
  asins: string[],
): Promise<AdvertisedAd[]> {
  if (!asins.length) return [];
  const out: AdvertisedAd[] = [];

  for (const batch of chunked(asins, ASIN_QUERY_CHUNK)) {
    const holes = batch.map(() => '?').join(',');

    // Sponsored Products. No UPPER() on the column: the tenant tables are
    // utf8mb4_unicode_ci, so the comparison is already case-insensitive, and
    // wrapping the column in a function would stop its index being used.
    const [spRows] = await pool.query<RowDataPacket[]>(
      `SELECT advertised_asin AS asin, MAX(advertised_sku) AS sku, ad_id,
              campaign_id, MAX(campaign_name) AS campaign_name,
              ad_group_id, MAX(ad_group_name) AS ad_group_name
       FROM sp_advertised_product_report
       WHERE marketplace_id = ?
         AND ad_id IS NOT NULL AND ad_id <> ''
         AND advertised_asin IN (${holes})
       GROUP BY advertised_asin, ad_id, campaign_id, ad_group_id`,
      [marketplaceId, ...batch],
    ).catch((err) => {
      logger.error(`rule-eval: inventory guard SP ad query failed: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });

    for (const r of spRows as RowDataPacket[]) {
      const sku = r['sku'] ? String(r['sku']) : undefined;
      out.push({
        asin: String(r['asin'] ?? '').toUpperCase(),
        adType: 'SPONSORED_PRODUCTS',
        adId: String(r['ad_id'] ?? ''),
        campaignId: String(r['campaign_id'] ?? ''),
        campaignName: String(r['campaign_name'] ?? ''),
        adGroupId: String(r['ad_group_id'] ?? ''),
        adGroupName: String(r['ad_group_name'] ?? ''),
        ...(sku && { sku }),
      });
    }

    // Sponsored Display. Its columns come in two generations: `asin`/`sku` and
    // `ad_group_id`/`ad_group_name` were added later and default to '0', while
    // `promoted_asin`/`promoted_sku` and `group_id`/`group_name` are the originals.
    // COALESCE over both so a row from either era resolves.
    const sdAsin = `COALESCE(NULLIF(asin, ''), NULLIF(promoted_asin, '0'))`;
    const sdSku = `COALESCE(NULLIF(sku, ''), NULLIF(promoted_sku, '0'))`;
    const sdGroupId = `COALESCE(NULLIF(ad_group_id, '0'), group_id)`;
    const sdGroupName = `COALESCE(NULLIF(ad_group_name, '0'), group_name)`;

    const [sdRows] = await pool.query<RowDataPacket[]>(
      `SELECT ${sdAsin} AS asin, MAX(${sdSku}) AS sku, ad_id,
              campaign_id, MAX(campaign_name) AS campaign_name,
              ${sdGroupId} AS ad_group_id, MAX(${sdGroupName}) AS ad_group_name
       FROM sd_product_ads_report
       WHERE marketplace_id = ?
         AND ad_id IS NOT NULL AND ad_id <> ''
         AND ${sdAsin} IN (${holes})
       GROUP BY ${sdAsin}, ad_id, campaign_id, ${sdGroupId}`,
      [marketplaceId, ...batch],
    ).catch((err) => {
      // Degrades to Sponsored Products only rather than abandoning the run: half a
      // pause still stops half the wasted spend, and the log says which half.
      logger.warn(`rule-eval: inventory guard SD ad query failed, SD ads will not be paused: ${err instanceof Error ? err.message : String(err)}`);
      return [[] as RowDataPacket[], null];
    });

    for (const r of sdRows as RowDataPacket[]) {
      const asin = String(r['asin'] ?? '').toUpperCase();
      if (!asin) continue;
      const sku = r['sku'] ? String(r['sku']) : undefined;
      out.push({
        asin,
        adType: 'SPONSORED_DISPLAY',
        adId: String(r['ad_id'] ?? ''),
        campaignId: String(r['campaign_id'] ?? ''),
        campaignName: String(r['campaign_name'] ?? ''),
        adGroupId: String(r['ad_group_id'] ?? ''),
        adGroupName: String(r['ad_group_name'] ?? ''),
        ...(sku && { sku }),
      });
    }
  }

  return out;
}

async function executeInventoryGuardRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const ruleId = Number(sub['id']);

  // Logged on ENTRY, before any early return. Every other line this function can
  // emit is conditional, so "nothing in the log" was ambiguous between "the guard
  // never ran" and "it ran and bailed" — and those need completely different
  // things looking at.
  logger.info(
    `rule-eval: inventory guard entered rule=${ruleId} master=${masterId} ` +
    `mode=${data.mode} marketplace=${data.marketplaceId} window=${start}..${end}`,
  );

  const criteria = safeJson<unknown[]>(sub['criteria'], []);
  // A rule with max bid bands and no pause level only lowers bids (That Mouse, Nov 2026: "drop
  // the max bid to 8p under 2 weeks of stock instead of turning ads off"). It pauses nothing,
  // and switches back on whatever an earlier version of it paused.
  const bands = parseStockBidBands(sub);
  if (!criteria.length && !bands.length) {
    logger.info(`rule-eval: inventory guard rule=${ruleId} has no criteria, skipping`);
    return;
  }

  // The seller's RESUME condition, stored in negative_criteria.
  //
  // negative_criteria is the column for "the condition that reverses this rule's
  // action", which is exactly what a resume level is; for a search_term rule the
  // same column carries the terms to negate. Scoping one column's meaning to the
  // rule type is the existing convention here (see parseSubRule's note on
  // filtered_by.keyword_match_type), and it is what lets the resume level ship
  // without a new column: rule_management already has this one on every tenant
  // (negativeCriteriaBackfillService), whereas a new column would be missing until
  // its backfill completed — and this SELECT failing takes down EVERY rule for that
  // tenant, not just this one.
  //
  // Empty means the seller never set a separate level, including every rule saved
  // before this existed: the resume then mirrors the pause condition, which is the
  // single-threshold behaviour those rules were written under.
  const resumeCriteria = safeJson<unknown[]>(sub['negative_criteria'], []);

  const campaignList = safeJson<Record<string, string>>(sub['campaign_list'], {});
  const scopedCampaignIds = Object.keys(campaignList).filter(Boolean);
  const scopedAsins = normalizeAsinList(sub['asin_included']);
  // No campaigns and no ASINs is not an error here — it is the default, and means
  // every advertised product in the marketplace. See resolveGuardAsins.

  if (data.mode === 'live') {
    // Best-effort: without it the rule runs as before (earlier pauses stay where they are).
    await adoptEarlierSubRulePauses(pool, ruleId, masterId, data.marketplaceId).catch((err) => {
      logger.error(`rule-eval: inventory guard rule=${ruleId} could not take over earlier pauses: ${err instanceof Error ? err.message : String(err)}`);
    });
  }
  const states = await loadGuardStates(pool, ruleId, data.marketplaceId);

  // Two steps, and the order is the whole behaviour: the scope chooses WHICH
  // PRODUCTS the rule watches — an ASIN list, some campaigns, or by default the
  // whole marketplace — and then every ad for those products is collected,
  // Sponsored Products and Sponsored Display, in any campaign. A product with no
  // stock left should not still be advertised somewhere the rule happened not to
  // be pointed.
  const watchedAsins = await resolveGuardAsins(
    pool, data.marketplaceId, scopedCampaignIds, scopedAsins,
  );
  const advertised = await loadProductAds(pool, data.marketplaceId, watchedAsins);

  const adsByAsin = new Map<string, AdvertisedAd[]>();
  for (const ad of advertised) {
    if (!ad.asin || !ad.adId) continue;
    const list = adsByAsin.get(ad.asin);
    if (list) list.push(ad); else adsByAsin.set(ad.asin, [ad]);
  }

  // An ASIN this rule already paused MUST stay in the sweep even though it has
  // dropped out of the advertised-product report: a paused ad serves nothing, so
  // it stops being reported the day after we pause it. Without this union the
  // product would never be resumed.
  const pausedAsins = [...states.values()].filter(s => s.isPaused).map(s => s.asin);
  const universe = [...new Set([...adsByAsin.keys(), ...pausedAsins])];

  if (!universe.length) {
    logger.info(
      `rule-eval: inventory guard rule=${ruleId} found no advertised products in scope, ` +
      `the advertising reports hold no rows for this marketplace`,
    );
    return;
  }

  const [stockResult, salesResult, oosByAsin, firstSeen] = await Promise.all([
    loadGuardStock(pool, data.marketplaceId, universe),
    loadDailyUnitsByAsin(pool, data.marketplaceId, universe, start, end),
    loadOutOfStockDates(pool, data.marketplaceId, universe, start, end),
    loadFirstSeenDates(pool, data.marketplaceId, universe, shiftYmdDays(start, -30)),
  ]);
  const stockByAsin = stockResult.stock;
  const stockUnknownByAsin = stockResult.unknown;
  const skusByAsin = stockResult.skus;
  const unitsByAsin = salesResult.units;
  const diag0 = salesResult.diagnostics;
  const salesSourceByAsin = salesResult.sources;

  // One line per run saying what the two SP-API reports actually provided. Without
  // it, "the rule did nothing" has three indistinguishable causes: the sales table
  // is empty, its data ends before the window, or its ASIN keys do not match the
  // ones the advertising reports use.
  const diag = diag0;
  logger.info(
    `rule-eval: inventory guard rule=${ruleId} inputs, asins=${universe.length} ` +
    `stockKnown=${stockByAsin.size} stockUnknown=${stockUnknownByAsin.size} ` +
    `salesRowsInWindow=${diag.rowsInWindow} salesLatestDate=${diag.latestDate ?? 'none'} ` +
    `ordersLatestDate=${diag.ordersLatestDate ?? 'none'} window=${start}..${end} ` +
    `matchedByChildAsin=${diag.matchedByChild} matchedByParentAsin=${diag.matchedByParent} ` +
    `matchedByOrdersReport=${diag.matchedByOrders} oosHistoryAsins=${oosByAsin.size}`,
  );
  const anyMatched = diag.matchedByChild + diag.matchedByParent + diag.matchedByOrders;
  if (anyMatched > 0 && diag.matchedByOrders > 0 && !diag.latestDate) {
    logger.info(
      `rule-eval: inventory guard rule=${ruleId}, fba_sales_and_traffic_report is empty for ` +
      `this marketplace, so demand for ${diag.matchedByOrders} product(s) was taken from the ` +
      `orders report instead. Days of cover is still measured; the sales & traffic report is ` +
      `the preferred source and is worth fixing.`,
    );
  } else if (diag.latestDate && diag.latestDate < start) {
    logger.warn(
      `rule-eval: inventory guard rule=${ruleId}, fba_sales_and_traffic_report ends at ` +
      `${diag.latestDate}, before the window start ${start}, so no product has usable sales ` +
      `history. The sales & traffic report is not syncing; days of cover cannot be judged ` +
      `until it does.`,
    );
  } else if (!diag.latestDate) {
    logger.warn(
      `rule-eval: inventory guard rule=${ruleId}, fba_sales_and_traffic_report holds no rows ` +
      `at all for marketplace ${data.marketplaceId}, and the orders report ` +
      `${diag.ordersLatestDate ? `ends at ${diag.ordersLatestDate}` : 'is empty too'}. ` +
      `Check that the 'get_sales_and_traffic_report' and ` +
      `'get_flat_file_all_orders_data_by_order_date_general' SP-API events are scheduled and downloading.`,
    );
  } else if (diag.rowsInWindow > 0 && anyMatched === 0) {
    logger.warn(
      `rule-eval: inventory guard rule=${ruleId}, the sales report has ${diag.rowsInWindow} rows ` +
      `in ${start}..${end} but none of them match any advertised ASIN. The advertising and ` +
      `SP-API reports are keyed differently for this account.`,
    );
  }

  const td = today();
  const windowDays = Math.max(
    1,
    Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1,
  );

  type Planned = {
    asin: string;
    state: GuardStateRow;
    decision: ReturnType<typeof decideGuardAction>;
    metrics: { stockQty: number | null; avgDailyUnits: number | null; validDays: number | null; daysRemaining: number | null };
    explain: string;
    /** Set when the numbers could not be established; no action is ever taken then. */
    inconclusive?: 'no_stock_data' | 'insufficient_history';
    /** Set when the pause was abandoned because Amazon's ad states could not be read. */
    deferred?: boolean;
    /** True when this ASIN had no state row before this run. */
    firstSighting: boolean;
    /** Another running stock rule still wants it off and took the pause over (pauseHeir). */
    handedTo?: OtherRuleState;
  };

  const planned: Planned[] = [];
  let alreadyEvaluated = 0;
  // Products whose stock figure is older than STOCK_STALE_DAYS, for the run summary.
  const staleStock: string[] = [];

  for (const asin of universe) {
    const prior = states.get(asin);
    const state: GuardStateRow = prior ?? {
      asin,
      consecutiveBelowDays: 0,
      isPaused: false,
      pausedAds: [],
      pausedDates: [],
    };

    // One LIVE evaluation per ASIN per day: a manual "Run now" after the scheduled
    // sweep must not advance the streak twice and pause a day early. A preview is
    // exempt — it writes no state, so it cannot double-advance anything, and
    // skipping it here would show an empty preview to anyone who looked after the
    // day's scheduled run had already gone through.
    if (data.mode === 'live' && state.lastEvalDate === td) { alreadyEvaluated++; continue; }

    const sku = adsByAsin.get(asin)?.find(a => a.sku)?.sku ?? state.sku;
    const reading = stockByAsin.get(asin);
    const unknownReason = stockUnknownByAsin.get(asin);

    // EVERY covered day counts, including the ones with no row.
    //
    // A day the source covered on which this product has no sales row sold nothing
    // — that is data, not a gap. Averaging over only the days that HAVE rows was
    // the single worst error here: a product with 6 units across 4 order-days out
    // of 14 came out at 1.5/day instead of 0.43/day, so its days of cover read
    // 1.3 instead of 4.7 and it would have been paused three days early. Filling
    // the covered days with explicit zeros also turns "sold nothing at all" from
    // "not enough history" into what it really is — unlimited cover.
    //
    // Days beyond the source's reach are left out entirely, so a report that is
    // behind narrows the sample instead of diluting it with false zeros.
    //
    // "Covered" is per source and per day: only days on which the product's own source holds
    // rows at all. A day the report failed (429) or has not arrived yet (Sales & Traffic
    // refused with 403) is a gap, and used to be counted as zero sales: That Mouse's fast
    // sellers then averaged a fraction of their real rate and were never paused. And a
    // product launched inside the window is counted from its first day, not from before it
    // existed.
    const ownSource = salesSourceByAsin.get(asin);
    const { dailyUnits, salesSource } = demandSample({
      own: unitsByAsin.get(asin) ?? [], ownSource,
      salesTrafficDates: salesResult.coveredDates.salesTraffic, orderDates: salesResult.coveredDates.orders,
      start, end, launched: firstSeen.get(asin) ?? null,
    });

    const stockAge = reading?.asOf ? Math.max(0, Math.round((Date.parse(`${td}T00:00:00Z`) - Date.parse(`${reading.asOf}T00:00:00Z`)) / 86_400_000)) : null;
    if (stockAge !== null && stockAge > STOCK_STALE_DAYS) staleStock.push(asin);
    const result = computeDaysOfStock({
      stockQty: reading ? reading.qty : null,
      ...(reading && { stockSource: reading.source }),
      ...(unknownReason && { stockUnknownReason: unknownReason }),
      dailyUnits,
      ...(salesSource && { salesSource }),
      ...(oosByAsin.has(asin) && { outOfStockDates: oosByAsin.get(asin)! }),
      pausedDates: new Set(state.pausedDates),
      windowDays,
    });

    if (sku) state.sku = sku;

    if (!result.ok) {
      planned.push({
        asin,
        state,
        // Nothing is decided from an unusable figure: the streak and the paused
        // flag are carried through untouched.
        decision: { action: 'hold', consecutiveBelowDays: state.consecutiveBelowDays, reason: result.explain },
        metrics: { stockQty: null, avgDailyUnits: null, validDays: result.validDays, daysRemaining: null },
        explain: result.explain,
        inconclusive: result.reason,
        firstSighting: !prior,
      });
      continue;
    }

    const metrics = {
      days_of_stock: result.daysRemaining,
      stock_qty: result.stockQty,
      avg_daily_units: result.avgDailyUnits,
      valid_days: result.validDays,
    };

    // Units Amazon is receiving now (Manage Inventory report) may hold off a pause, never
    // resume: the resume level is read on fulfillable stock only (guardSignals). With no
    // resume level configured, "recovered" is simply "no longer matching the pause condition"
    // on fulfillable stock, the one-threshold behaviour, preserved for rules that predate it.
    const receiving = reading?.receiving ?? 0;
    const coverForPause = coverWithReceiving({ stockQty: result.stockQty, avgDailyUnits: result.avgDailyUnits, daysRemaining: result.daysRemaining, receiving });
    const { pauseMatched, resumeMatched } = guardSignals({
      criteria, resumeCriteria, metrics, coverForPause, receiving, isPaused: state.isPaused,
      matches: (c, m) => evaluateRule({ criteria: c as never }, m).passed,
    });
    const urgentCover = state.isPaused ? result.daysRemaining : coverForPause;

    planned.push({
      asin,
      state,
      decision: decideGuardAction(
        { consecutiveBelowDays: state.consecutiveBelowDays, isPaused: state.isPaused },
        { pauseMatched, resumeMatched },
        PAUSE_STREAK_DAYS,
        Number.isFinite(urgentCover) ? urgentCover : null,
      ),
      metrics: {
        stockQty: result.stockQty,
        avgDailyUnits: result.avgDailyUnits,
        validDays: result.validDays,
        daysRemaining: result.infinite ? null : result.daysRemaining,
      },
      explain: receiving > 0
        ? `${result.explain}; ${receiving} units being received at Amazon count toward the pause check ` +
          `(${Number.isFinite(coverForPause) ? `${coverForPause} days` : 'unlimited cover'} with them), not toward switching ads back on`
        : result.explain,
      firstSighting: !prior,
    });
  }

  // daysRemaining is null in two very different situations, and telling a seller
  // "unknown" when the truth is "this will never run out" would be misleading.
  const coverOf = (p: Planned) =>
    p.metrics.daysRemaining !== null
      ? `${p.metrics.daysRemaining} days of cover`
      : p.inconclusive ? 'stock unknown' : 'unlimited cover';

  // ── preview ────────────────────────────────────────────────────────────────
  // No Amazon calls and no state writes, so a "Run now" preview can be repeated
  // freely. One row per ASIN (not per ad) with the arithmetic behind the verdict:
  // the point of a preview here is the number, not the ad list.
  if (data.mode !== 'live') {
    // A preview answers "what would this rule do right now?", so the previous
    // answer is noise. Without this, every run stacked another row per product on
    // the same day and the newest verdict was indistinguishable from the one
    // before it.
    //
    // Scoped by MASTER rule id, not by sub-rule id. updateRule deletes and
    // re-creates a master's sub-rules on every save, so each edit gives the rule a
    // new sub-rule id — and rows written under the previous ids are exactly the
    // stale ones still on screen, which a rule_id-scoped delete could never reach.
    // The log modal reads by master for the same reason. A stock rule has one
    // sub-rule by construction, so this cannot touch a sibling's rows.
    //
    // dry_run only: nothing that records a real change is ever removed.
    await pool.query(
      `DELETE FROM adv_applied_rule_logs
       WHERE master_rule_id = ? AND marketplace_id = ? AND date = ? AND status = 'dry_run'`,
      [masterId, data.marketplaceId, td],
    ).catch((err) => {
      logger.warn(
        `rule-eval: inventory guard rule=${ruleId} could not clear the previous preview, ` +
        `older rows will remain alongside this one: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    const previewBands = parseStockBidBands(sub);
    const previewCur = currencySymbolFor(data.marketplaceId);
    for (const p of planned) {
      const band = p.inconclusive ? null : bandFor(previewBands, p.metrics.daysRemaining);
      await writeLog(pool, {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
        asin: p.asin,
        display_change_text: (band ? `Would hold bids at ${bandLimitText(band, previewCur)} or less. ` : '') + (p.decision.action === 'pause'
          ? `Would pause ads (low stock): ${coverOf(p)}`
          : p.decision.action === 'resume'
            ? `Would re-enable ads (stock recovered): ${coverOf(p)}`
            : !p.inconclusive && !p.state.isPaused && p.decision.consecutiveBelowDays > 0
              // A preview of a rule that has never run live starts from a streak of
              // zero, so a breaching product shows up here rather than as a pause.
              // Saying only "no change" would read as if the rule had missed it.
              ? `Would pause once low for ${PAUSE_STREAK_DAYS} days running: ${coverOf(p)}`
              : !p.inconclusive && p.state.isPaused
                // Paused, and stock has not reached the resume level yet.
                ? `Would stay paused until the resume level: ${coverOf(p)}`
                : `No change: ${coverOf(p)}`),
        // An inconclusive verdict sets decision.reason TO the explanation, so
        // printing both repeated the same sentence twice in the log.
        remark: p.inconclusive ? p.explain : `${p.explain}; ${p.decision.reason}`,
        marketplace_id: data.marketplaceId, status: 'dry_run',
      });
    }
    logger.info(
      `rule-eval: inventory guard rule=${ruleId} preview asins=${planned.length} ` +
      `pause=${planned.filter(p => p.decision.action === 'pause').length} ` +
      `resume=${planned.filter(p => p.decision.action === 'resume').length} userId=${data.userId}`,
    );
    return;
  }

  // ── live ───────────────────────────────────────────────────────────────────
  const toPause = planned.filter(p => p.decision.action === 'pause' && !p.inconclusive);
  let toResume = planned.filter(p => p.decision.action === 'resume' && !p.inconclusive);
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);

  // Two stock rules on one product: a resume here must not switch on ads another running stock
  // rule still wants off (it would pause them again: on, off, on). That rule takes the pause
  // over instead and re-enables at its own level, so the stricter outcome wins. Best-effort: a
  // failure here resumes as before.
  if (toResume.length) {
    try {
      const others = await loadOtherRuleStates(pool, masterId, data.marketplaceId, toResume.map(p => p.asin));
      for (const p of toResume) {
        const heir = pauseHeir(others.get(p.asin) ?? [], td);
        if (!heir) continue;
        await handPauseOver(pool, heir, data.marketplaceId, p.asin, p.state.pausedAds, p.state.pausedDates);
        p.handedTo = heir;
      }
    } catch (err) {
      logger.error(`rule-eval: inventory guard rule=${ruleId} could not check other stock rules before re-enabling: ${err instanceof Error ? err.message : String(err)}`);
    }
    toResume = toResume.filter(p => !p.handedTo);
  }

  // Which ads to pause has to come from Amazon, not from the report: an ad the
  // seller paused themselves must not be recorded as ours, or resume would later
  // switch it back on against their wishes. If that lookup fails we pause nothing
  // rather than pausing blind.
  const enabledByAsin = new Map<string, AdvertisedAd[]>();
  // Each ad is paused on its own SKU's stock: an ad whose SKU has no usable figure is left
  // running (and said so), never paused on another SKU's figure (adPauseBlock).
  const pausableByAsin = new Map<string, AdvertisedAd[]>();
  const blockedByAsin = new Map<string, Array<{ ad: AdvertisedAd; reason: string }>>();
  for (const p of toPause) {
    const skus = skusByAsin.get(p.asin) ?? [];
    const ok: AdvertisedAd[] = [];
    const blocked: Array<{ ad: AdvertisedAd; reason: string }> = [];
    for (const ad of adsByAsin.get(p.asin) ?? []) {
      const reason = adPauseBlock(ad.sku, skus);
      if (reason) blocked.push({ ad, reason }); else ok.push(ad);
    }
    pausableByAsin.set(p.asin, ok);
    if (blocked.length) blockedByAsin.set(p.asin, blocked);
  }
  if (toPause.length) {
    const wanted = toPause.flatMap(p => pausableByAsin.get(p.asin) ?? []);
    // Only the ads of the products actually being paused are looked up — never a
    // whole campaign — so the request stays proportional to the handful of
    // products whose stock has run low.
    const spIds = [...new Set(wanted.filter(a => a.adType === 'SPONSORED_PRODUCTS').map(a => a.adId).filter(Boolean))];
    const sdIds = new Set(wanted.filter(a => a.adType === 'SPONSORED_DISPLAY').map(a => a.adId).filter(Boolean));

    try {
      const liveEnabled = new Set<string>();

      if (spIds.length) {
        const live = await client.listSpProductAds({ adIds: spIds, states: ['ENABLED'] });
        // Re-checked client-side: if Amazon ignored the stateFilter, an ad the
        // seller paused would otherwise be recorded as ours and re-enabled later.
        for (const a of live) if (a.state === 'ENABLED') liveEnabled.add(a.adId);
      }

      if (sdIds.size) {
        // Sponsored Display cannot be asked about specific ads (its v2 listing
        // takes only a state filter), so the account's enabled ads are paged and
        // narrowed here.
        const live = await client.listSdProductAds({ states: ['enabled'] });
        for (const a of live) if (a.state === 'ENABLED' && sdIds.has(a.adId)) liveEnabled.add(a.adId);
      }

      for (const p of toPause) {
        const ads = (pausableByAsin.get(p.asin) ?? []).filter(a => liveEnabled.has(a.adId));
        if (ads.length) enabledByAsin.set(p.asin, ads);
      }
    } catch (err) {
      // Deferred as a whole product, not per ad type. A product paused on one ad
      // type and left running on the other keeps spending on clicks that cannot
      // convert, and `paused_ads` would then hold half the story — so the resume
      // would only ever restore half of it. Better to act tomorrow, completely.
      const reason = err instanceof Error ? err.message : String(err);
      logger.error(
        `rule-eval: inventory guard rule=${ruleId} could not read live product-ad states, ` +
        `pausing nothing this run: ${reason}`,
      );
      for (const p of toPause) {
        await writeLog(pool, {
          date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
          asin: p.asin,
          display_change_text: `Pause deferred: ${coverOf(p)}`,
          remark: `${p.explain}; could not confirm which ads are live (${reason}), nothing paused`,
          marketplace_id: data.marketplaceId, status: 'failed',
        });
      }
      // Marked rather than dropped: the loop below would otherwise still see
      // action 'pause' with no ads to pause and write a second, contradictory
      // "nothing to pause" row for the same ASIN. The streak is still saved, so
      // tomorrow's run acts immediately once Amazon answers again.
      for (const p of toPause) p.deferred = true;
      toPause.length = 0;
    }
  }

  // Pauses first, then resumes, as before.
  const results = new Map([
    ...await setGuardAdStates(client, toPause.flatMap(p => enabledByAsin.get(p.asin) ?? []), 'PAUSED'),
    ...await setGuardAdStates(client, toResume.flatMap(p => p.state.pausedAds), 'ENABLED'),
  ]);

  let paused = 0, resumed = 0, held = 0, failed = 0;

  for (const p of planned) {
    const action = p.inconclusive || p.deferred ? 'hold' : p.decision.action;
    let isPaused = p.state.isPaused;
    let pausedAds = p.state.pausedAds;
    let pausedAt: number | undefined;
    let resumedAt: number | undefined;
    const pausedDates = [...p.state.pausedDates];

    if (action === 'pause') {
      const ads = enabledByAsin.get(p.asin) ?? [];
      const okAds: PausedAd[] = [];

      const skus = skusByAsin.get(p.asin);
      for (const ad of ads) {
        const r = results.get(ad.adId) ?? { ok: false, reason: 'Not attempted' };
        if (r.ok) okAds.push({ adId: ad.adId, adType: ad.adType, campaignId: ad.campaignId, campaignName: ad.campaignName, adGroupId: ad.adGroupId, adGroupName: ad.adGroupName, ...(ad.sku && { sku: ad.sku }) });
        else failed++;
        await writeLog(pool, {
          date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
          advertising_type: guardAdTypeOf(ad),
          campaign_id: ad.campaignId, campaign_name: ad.campaignName,
          ad_group_id: ad.adGroupId, ad_group_name: ad.adGroupName,
          target_id: ad.adId, asin: p.asin,
          display_change_text: `Pause ad (low stock)${ad.sku ? `, SKU ${ad.sku}` : ''}: ${coverOf(p)}`,
          remark: r.ok ? `${skuNote(skus, ad.sku)}${p.explain}; ${p.decision.reason}` : r.reason,
          marketplace_id: data.marketplaceId, status: r.ok ? 'success' : 'failed',
        });
      }

      // Ads left running because their own SKU's stock is unknown. Logged on the first
      // attempts only, like "Nothing to pause" below: the product keeps qualifying daily.
      if (p.state.consecutiveBelowDays < PAUSE_STREAK_DAYS) {
        for (const { ad, reason } of blockedByAsin.get(p.asin) ?? []) {
          await writeLog(pool, {
            date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
            advertising_type: guardAdTypeOf(ad),
            campaign_id: ad.campaignId, campaign_name: ad.campaignName,
            ad_group_id: ad.adGroupId, ad_group_name: ad.adGroupName,
            target_id: ad.adId, asin: p.asin,
            display_change_text: `Not paused${ad.sku ? `, SKU ${ad.sku}` : ''}: its own stock is unknown`,
            remark: `${reason}; the product is low (${coverOf(p)}), but this ad is not paused on another SKU's stock`,
            marketplace_id: data.marketplaceId, status: 'skipped',
          });
        }
      }

      if (okAds.length) {
        isPaused = true;
        pausedAds = okAds;
        pausedAt = Math.floor(Date.now() / 1000);
        if (!pausedDates.includes(td)) pausedDates.push(td);
        paused++;
      } else if (!ads.length && !(pausableByAsin.get(p.asin)?.length === 0 && blockedByAsin.has(p.asin)) && p.state.consecutiveBelowDays < PAUSE_STREAK_DAYS) {
        // Nothing was live to pause — every ad for this ASIN is already off.
        // Recording it as ours would let a later resume switch on ads the seller
        // turned off themselves, so the flag stays false.
        //
        // Logged only on the first attempt: because the flag stays false the rule
        // keeps qualifying to pause every single day afterwards, and without this
        // condition it would file the same row daily for every product whose ads
        // the seller had already switched off.
        await writeLog(pool, {
          date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
          asin: p.asin,
          display_change_text: `Nothing to pause: ${coverOf(p)}`,
          remark: `${p.explain}; ${p.decision.reason}, but none of this product's ads are currently enabled`,
          marketplace_id: data.marketplaceId, status: 'skipped',
        });
      }
    } else if (action === 'resume' && p.handedTo) {
      const heir = p.handedTo;
      await writeLog(pool, {
        date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
        asin: p.asin,
        display_change_text: `Kept paused by another stock rule: ${coverOf(p)}`,
        remark: `${p.explain}; this rule's re-enable level was reached, but stock rule ` +
          `"${heir.name || `#${heir.masterId}`}" covers the same product and still wants its ads off, ` +
          `so it keeps them paused and re-enables them at its own level`,
        marketplace_id: data.marketplaceId, status: 'skipped',
      });
      pausedAds = [];
      isPaused = false;
      held++;
    } else if (action === 'resume') {
      const stillPaused: PausedAd[] = [];

      for (const ad of p.state.pausedAds) {
        const r = results.get(ad.adId) ?? { ok: false, reason: 'Not attempted' };
        if (!r.ok) { stillPaused.push(ad); failed++; }
        await writeLog(pool, {
          date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
          advertising_type: guardAdTypeOf(ad),
          campaign_id: ad.campaignId, campaign_name: ad.campaignName,
          ad_group_id: ad.adGroupId, ad_group_name: ad.adGroupName,
          target_id: ad.adId, asin: p.asin,
          display_change_text: `Re-enable ad (stock recovered)${ad.sku ? `, SKU ${ad.sku}` : ''}: ${coverOf(p)}`,
          remark: r.ok ? `${skuNote(skusByAsin.get(p.asin), ad.sku)}${p.explain}; ${p.decision.reason}` : r.reason,
          marketplace_id: data.marketplaceId, status: r.ok ? 'success' : 'failed',
        });
      }

      // Only the ads that failed stay on the books, so the next run retries
      // exactly those and nothing else.
      pausedAds = stillPaused;
      isPaused = stillPaused.length > 0;
      if (!isPaused) resumedAt = Math.floor(Date.now() / 1000);
      // The ads were off for most of today, so today's sales are not a clean
      // demand signal either.
      if (!pausedDates.includes(td)) pausedDates.push(td);
      if (stillPaused.length < p.state.pausedAds.length) resumed++;
    } else {
      held++;
      if (isPaused && !pausedDates.includes(td)) pausedDates.push(td);

      // A hold is logged only when it carries information. Logging every quiet
      // hold would add a row per product per day and bury the rows that matter.
      // Not for an unjudged product: its streak is only carried over from earlier runs, and
      // labelling it "Pause pending: stock unknown" read as a decision that was never made.
      const pausePending = !isPaused && !p.deferred && !p.inconclusive && p.decision.consecutiveBelowDays > 0;
      const blindHold = Boolean(p.inconclusive) && (isPaused || p.firstSighting);
      // A paused product whose stock has climbed out of the pause level but not yet
      // reached the seller's resume level. Logged on the day it crosses in — the
      // streak clearing while still paused is exactly that moment — and not again
      // while it waits. Without it the only visible record would be the pause,
      // leaving "stock is back up, why are the ads still off?" unanswered.
      const enteredResumeWait =
        isPaused && !p.inconclusive && !p.deferred &&
        p.state.consecutiveBelowDays > 0 && p.decision.consecutiveBelowDays === 0;

      if (pausePending || blindHold || enteredResumeWait) {
        await writeLog(pool, {
          date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId,
          asin: p.asin,
          display_change_text: pausePending
            ? `Pause pending: ${coverOf(p)}`
            : enteredResumeWait
              ? `Waiting for the resume level: ${coverOf(p)}`
              : isPaused ? 'Still paused, stock unknown' : 'Not evaluated, stock unknown',
          remark: p.inconclusive ? p.explain : `${p.explain}; ${p.decision.reason}`,
          marketplace_id: data.marketplaceId, status: 'skipped',
        });
      }
    }

    try {
      await saveGuardState(pool, ruleId, masterId, data.marketplaceId, {
        ...p.state,
        consecutiveBelowDays: p.decision.consecutiveBelowDays,
        isPaused,
        pausedAds,
        pausedDates,
        ...p.metrics,
        ...(pausedAt !== undefined && { pausedAt }),
        ...(resumedAt !== undefined && { resumedAt }),
        evalDate: td,
      });
    } catch (err) {
      // The state row is the streak AND the record of which ads are ours. Losing
      // the write means tomorrow re-evaluates from stale numbers, so it must be
      // loud rather than swallowed.
      logger.error(
        `rule-eval: inventory guard rule=${ruleId} failed to save state for asin=${p.asin}: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Max bid by days of stock (services/stock-band-caps.service.ts): each judged product inside a
  // band caps the SP ad groups advertising it (amount band) or each keyword in them, locked
  // once from its bid (percent band); out of every band, its caps lift (bids are not raised
  // back). Products not judged this run keep their caps. Then bids already above a cap are
  // lowered (History source stock_guard, with the reason). Best-effort: a failure here never
  // undoes the pauses above.
  let capNote = '';
  try {
    const { applyStockBidBands } = await import('../services/stock-band-caps.service.js');
    const capped = await applyStockBidBands({
      userId: String(data.userId), dbName: data.dbName, marketplaceId: data.marketplaceId, ruleId: masterId, bands,
      judged: planned.filter((p) => !p.inconclusive).map((p) => ({
        asin: p.asin,
        daysOfCover: p.metrics.daysRemaining,
        spAdGroups: (adsByAsin.get(p.asin) ?? []).flatMap((ad) => (ad.adType === 'SPONSORED_PRODUCTS' && ad.adGroupId
          ? [{ ad_group_id: ad.adGroupId, campaign_id: ad.campaignId || null }] : [])),
      })),
    });
    if (capped.lowered) {
      const { products, lowered } = capped;
      capNote = `; max bid held for ${products} product${products === 1 ? '' : 's'} by days of stock` +
        (capped.pctProducts ? ` (${capped.pctProducts} at a % of the bid, locked when it entered the band)` : '') +
        (lowered.attempted ? `, ${lowered.lowered} of ${lowered.attempted} bids lowered${lowered.failed ? ` (${lowered.failed} refused: ${lowered.reason})` : ''}` : '');
    }
  } catch (err) {
    logger.error(`rule-eval: inventory guard rule=${ruleId} could not apply its max bid bands: ${err instanceof Error ? err.message : String(err)}`);
    capNote = '; the max bid bands could not be applied this run';
  }

  logger.info(
    `rule-eval: inventory guard rule=${ruleId} asins=${planned.length} paused=${paused} resumed=${resumed} ` +
    `held=${held} adFailures=${failed} skippedAlreadyEvaluated=${alreadyEvaluated} ` +
    `mode=${data.mode} userId=${data.userId} marketplace=${data.marketplaceId}`,
  );

  // One summary row per run in the rule's log: what it checked, what it did, every product it
  // could not judge and why, and how fresh the data was. Products used to be logged only on a
  // change or on the first day they could not be judged, so a rule working from stale reports
  // looked exactly like one with nothing to do. Status 'skipped' so it never counts as a change.
  if (planned.length) {
    const pending = planned.filter(p => !p.inconclusive && !p.state.isPaused && p.decision.action !== 'pause' && p.decision.consecutiveBelowDays > 0).length;
    const skipped = planned.filter(p => p.inconclusive);
    noteChecked(planned.length);
    await writeLog(pool, {
      date: td, rule_type: 'bid', rule_id: ruleId, master_rule_id: masterId, asin: '',
      display_change_text: guardRunSummary({ checked: planned.length, paused, resumed, pending, skipped: skipped.length }),
      remark: guardDataNotes({
        today: td, windowEnd: end,
        salesTrafficLatest: diag.latestDate ?? null, ordersLatest: diag.ordersLatestDate ?? null,
        staleStock: staleStock.length,
        skipped: skipped.map(p => ({ asin: p.asin, reason: p.explain })),
      }) + capNote,
      marketplace_id: data.marketplaceId, status: 'skipped',
    });
  }
}

// ─── Sponsored Brands bid rule (AI Strategies — SB) ─────────────────────────────
// Mirrors executeBidRule but reads sb_targeting_report (populated by the 'SB Targeting'
// /sbTargeting report), computes the SB-specific NTB order-share signal, and pushes via
// the SB keyword endpoint. Reached only for rules whose master metadata sets
// ad_type=SPONSORED_BRANDS — never for SP/custom rules.

async function executeSbBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const s = await bidRuleSetup(data, sub, 'SB');
  const { ruleId, campaignIds } = s;

  if (!s.criteria.length) {
    logger.info(`rule-eval(SB): sub-rule ${ruleId} has no criteria, skipping`);
    return;
  }
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.keyword_id IS NOT NULL',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];
  addCampaignFilter(conds, params, campaignIds);
  addMatchTypeFilter(conds, params, s.filteredBy);

  const [kwRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- keyword_text can land blank (the pipeline's global KEY_MAP maps keywordText→
       -- a 'keyword' column that sb_targeting_report lacks); fall back to targeting_text
       -- so logs show the actual target phrase instead of an empty label.
       t.keyword_id, MAX(COALESCE(NULLIF(t.keyword_text, ''), t.targeting_text)) AS keyword, t.match_type,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       MAX(t.keyword_bid) AS current_bid,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)                AS spend,
       ROUND(IFNULL(SUM(t.sales),0),2)               AS sales,
       IFNULL(SUM(t.purchases),0)                    AS orders,
       IFNULL(SUM(t.new_to_brand_purchases),0)       AS ntb_orders,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales),0))*100,0),2)              AS acos,
       ROUND(IFNULL(SUM(t.sales)/NULLIF(SUM(t.cost),0),0),2)                    AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)                   AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2)      AS ctr,
       ROUND(IFNULL((SUM(t.purchases)/NULLIF(SUM(t.clicks),0))*100,0),2)        AS cvr,
       ROUND(IFNULL((SUM(t.new_to_brand_purchases)/NULLIF(SUM(t.purchases),0))*100,0),2) AS ntb_order_share
     FROM sb_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.keyword_id, t.campaign_id, t.ad_group_id, t.match_type
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const keywords = kwRows as RowDataPacket[];
  if (!keywords.length) {
    logger.info(`rule-eval(SB): sub-rule ${ruleId} found 0 keywords (window=${start}..${end}), no SB keyword data in sb_targeting_report for this marketplace`);
    return;
  }

  // sb_targeting_report.keyword_bid is not populated by Amazon's report API, so the live bids
  // come from all_targeting_list.
  const bidByKeyword = await currentBidsById(pool, data.marketplaceId, campaignIds);
  // SB video/brand campaigns can bill per thousand impressions too; skipped like SD's.
  const vcpmCampaigns = await vcpmCampaignsOf(pool, data.marketplaceId, campaignIds);

  const { applied, td, wasteTier } = await startBidLoop(pool, data, s, sub);
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0, skippedNoBid = 0, skippedTheme = 0, skippedVcpm = 0;

  for (const kw of keywords) {
    const keywordId = String(kw['keyword_id'] ?? '');
    // SB theme targeting ("keywords related to your brand / landing page") is its own Amazon
    // resource (/sb/themes), not a keyword: sent to /sb/keywords it was refused with
    // INVALID_ARGUMENT on every run (account audit, Nov 2026). Left alone until themes have a
    // verified route, and kept out of the AI check's counts (nothing is ever sent for it).
    if (String(kw['match_type'] ?? '').toUpperCase() === 'THEME') { skippedTheme++; continue; }
    if (keywordId) aiSeen(keywordId);
    if (!keywordId || applied.has(keywordId)) continue;
    if (vcpmCampaigns.has(String(kw['campaign_id'] ?? ''))) { skippedVcpm++; continue; } // never touch vCPM

    const currentBid = bidByKeyword.get(keywordId);
    if (!currentBid || currentBid <= 0) { skippedNoBid++; continue; }

    evaluated++;
    // From the floor, as SP and SD: a bid below Amazon's minimum is decided from the minimum,
    // so a cut can never send a HIGHER bid than the one live (a 0.05 bid cut by 50% sent 0.12).
    const baseBid = Math.max(currentBid, s.floor);
    const c: BidCandidate = {
      id: keywordId, baseBid,
      metrics: { ...reportMetrics(kw), ntb_order_share: Number(kw['ntb_order_share'] ?? 0) },
      adGroupName: String(kw['ad_group_name'] ?? ''),
      info: {
        label: String(kw['keyword'] ?? ''), matchType: String(kw['match_type'] ?? ''), cur: s.cur,
        campaignId: String(kw['campaign_id'] ?? ''), campaignName: String(kw['campaign_name'] ?? ''),
        adGroupId: String(kw['ad_group_id'] ?? ''), oldBid: currentBid,
      },
    };
    const d = decideBid(s, sub, 'SB', wasteTier, c);
    if (!d) continue;
    matched++;
    if (d.newBid === baseBid) continue;

    pending.push(bidPending(data, masterId, s, 'SB', td, c, d.newBid, d.displayText));
  }

  const appliedCount = await sendBids(pool, data, 'SB', pending);

  logger.info(
    `rule-eval(SB): rule=${ruleId} evaluated=${evaluated} matched=${matched} ` +
    `skippedNoBid=${skippedNoBid} skippedTheme=${skippedTheme} skippedVcpm=${skippedVcpm} applied=${appliedCount}/${pending.length} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── Sponsored Display bid rule (AI Strategies — SD Lanes A & B, CPC) ────────────
// Target-level (ASIN/category/audience). SD report tables carry no current bid and no
// cost type, so the current bid is sourced from all_targeting_list and vCPM campaigns
// are sourced from sd_campaigns_report. Targets on vCPM campaigns or without a known
// current bid are skipped (Lane C / vCPM is deferred). Reached only for SD strategies.

/**
 * The newest report day across Sponsored Products, Brands and Display (YYYY-MM-DD, formatted
 * in SQL so the server's timezone cannot shift it), or null when there is none.
 */
async function newestReportDay(pool: Pool, marketplaceId: string): Promise<string | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT GREATEST(
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sp_targeting_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sb_targeting_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sd_targeting_report WHERE marketplace_id = ?), '')
     ) AS d`,
    [marketplaceId, marketplaceId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const d = String((rows as RowDataPacket[])[0]?.['d'] ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

async function executeSdBidRule(
  pool: Pool,
  data: RuleEvaluationJobData,
  masterId: number,
  sub: Record<string, unknown>,
  start: string,
  end: string,
): Promise<void> {
  const s = await bidRuleSetup(data, sub, 'SD');
  const { ruleId, campaignIds } = s;

  if (!s.criteria.length) return;
  if (shouldSkipUnscoped(sub, campaignIds, ruleId)) return;

  // vCPM campaigns to skip (never run click/ACoS rules on vCPM — "silent damage" guard).
  const vcpmCampaigns = await vcpmCampaignsOf(pool, data.marketplaceId, campaignIds);

  // Current SD target bids (the report has none) — keyed by target/keyword id.
  const bidByTarget = await currentBidsById(pool, data.marketplaceId, campaignIds);

  // Ad groups with an Amazon cost control rule on: Amazon sets their bids and refuses every
  // change, so their targets are skipped like vCPM ones (never sent). Fails open to none.
  const amazonSetGroups = await sdBidControlRepository.controlledAdGroups(data.dbName, data.marketplaceId);

  const conds: string[] = [
    't.marketplace_id = ?',
    't.report_date BETWEEN ? AND ?',
    't.ad_keyword_status = "ENABLED"',
    't.targeting_id IS NOT NULL',
    't.targeting_id != ""',
  ];
  const params: unknown[] = [data.marketplaceId, start, end];
  addCampaignFilter(conds, params, campaignIds);

  const [tgtRows] = await pool.query<RowDataPacket[]>(
    `SELECT
       -- targeting_text can be blank (the sdTargeting report carries targetingExpression,
       -- not a text); fall back to targeting_expression so logs show the real target.
       t.targeting_id, MAX(COALESCE(NULLIF(t.targeting_text, ''), t.targeting_expression)) AS target_text,
       t.campaign_id, MAX(t.campaign_name) AS campaign_name,
       t.ad_group_id, MAX(t.ad_group_name) AS ad_group_name,
       IFNULL(SUM(t.impressions),0) AS impressions,
       IFNULL(SUM(t.clicks),0)      AS clicks,
       ROUND(IFNULL(SUM(t.cost),0),2)   AS spend,
       ROUND(IFNULL(SUM(t.sales),0),2)  AS sales,
       IFNULL(SUM(t.purchases),0)   AS orders,
       IFNULL(SUM(t.detail_page_views),0) AS dpv,
       ROUND(IFNULL((SUM(t.cost)/NULLIF(SUM(t.sales),0))*100,0),2) AS acos,
       ROUND(IFNULL(SUM(t.sales)/NULLIF(SUM(t.cost),0),0),2)       AS roas,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.clicks),0),0),2)      AS cpc,
       ROUND(IFNULL((SUM(t.clicks)/NULLIF(SUM(t.impressions),0))*100,0),2) AS ctr,
       ROUND(IFNULL((SUM(t.purchases)/NULLIF(SUM(t.clicks),0))*100,0),2)   AS cvr,
       ROUND(IFNULL(SUM(t.cost)/NULLIF(SUM(t.detail_page_views),0),0),2)   AS cost_per_dpv
     FROM sd_targeting_report t
     WHERE ${conds.join(' AND ')}
     GROUP BY t.targeting_id, t.campaign_id, t.ad_group_id
     HAVING SUM(t.impressions) > 0`,
    params,
  ).catch(() => [[] as RowDataPacket[], null]);

  const targets = tgtRows as RowDataPacket[];
  if (!targets.length) return;

  const { applied, td, wasteTier } = await startBidLoop(pool, data, s, sub);
  const pending: PendingApply[] = [];
  let evaluated = 0, matched = 0, skippedVcpm = 0, skippedNoBid = 0, skippedAmazonSets = 0;

  for (const tg of targets) {
    const targetId  = String(tg['targeting_id'] ?? '');
    const campaignId = String(tg['campaign_id'] ?? '');
    if (targetId) aiSeen(targetId);
    if (!targetId || applied.has(targetId)) continue;
    if (vcpmCampaigns.has(campaignId)) { skippedVcpm++; continue; } // never touch vCPM
    if (amazonSetGroups.has(String(tg['ad_group_id'] ?? ''))) { skippedAmazonSets++; continue; } // Amazon sets the bid
    const currentBid = bidByTarget.get(targetId);
    if (!currentBid || currentBid <= 0) { skippedNoBid++; continue; } // no reliable bid → skip
    evaluated++;

    const baseBid = Math.max(currentBid, s.floor);
    const c: BidCandidate = {
      id: targetId, baseBid,
      metrics: { ...reportMetrics(tg), cost_per_dpv: Number(tg['cost_per_dpv'] ?? 0) },
      adGroupName: String(tg['ad_group_name'] ?? ''),
      info: {
        label: String(tg['target_text'] ?? ''), cur: s.cur, campaignId, campaignName: String(tg['campaign_name'] ?? ''),
        adGroupId: String(tg['ad_group_id'] ?? ''), oldBid: currentBid,
      },
    };
    const d = decideBid(s, sub, 'SD', wasteTier, c);
    if (!d) continue;
    matched++;
    if (d.newBid === baseBid) continue;

    pending.push(bidPending(data, masterId, s, 'SD', td, c, d.newBid, d.displayText));
  }

  const appliedCount = await sendBids(pool, data, 'SD', pending);

  logger.info(
    `rule-eval(SD): rule=${ruleId} evaluated=${evaluated} matched=${matched} applied=${appliedCount}/${pending.length} ` +
    `skippedVcpm=${skippedVcpm} skippedNoBid=${skippedNoBid} ` +
    `skippedAmazonSetsBid=${skippedAmazonSets}${skippedAmazonSets ? ' (ad group has an Amazon cost control rule on)' : ''} mode=${data.mode} userId=${data.userId}`,
  );
}

// ─── main evaluation ──────────────────────────────────────────────────────────

// ─── rule-book (manual) → engine shape adapter ─────────────────────────────────
// Manual rules created via the Rule Book UI are persisted in a UI-oriented shape that
// differs from the engine's canonical shape (which AI-Strategy presets already use).
// normalizeFormSubRule maps a form-shaped sub-rule into the canonical shape so the
// existing executeBidRule / executeBudgetRule consume it unchanged.
//
// It is shape-detecting and idempotent: any field already in canonical form is passed
// through untouched, so preset rules are a guaranteed no-op (and the caller skips it
// for presets anyway).
// FORM_BID_ACTIONS: utils/bid-lever.util.ts (shared with the one-strategy-per-lever check).

// Portfolio budget-cap action tokens (from the client rulePortfolioDD) → canonical
// {action, valueType}. Reuses the same bid_change_type/bid_value_type/bid_value fields that
// executePortfolioBudgetRule reads.
const FORM_PORTFOLIO_ACTIONS: Record<string, { type: string; valueType: string }> = {
  decrease_budget_caps_percent: { type: 'DECREASE', valueType: 'PERCENTAGE' },
  decrease_budget_caps_value:   { type: 'DECREASE', valueType: 'FIXED' },
  increase_budget_caps_percent: { type: 'INCREASE', valueType: 'PERCENTAGE' },
  increase_budget_caps_value:   { type: 'INCREASE', valueType: 'FIXED' },
  set_budget_caps:              { type: 'SET_TO',   valueType: 'FIXED' },
};

export function normalizeFormSubRule(sub: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...sub };

  // 1) Criteria — coerce each threshold to a number. The form stores it as a string,
  //    which breaks the engine's strict '=' comparison (e.g. 0 === "0" is false).
  //    Applied to negative_criteria too: it carries the inventory guard's resume
  //    level and the search-term rule's wasteful-term thresholds, and both are
  //    evaluated by the same comparator, so both need the same coercion.
  const coerceThresholds = (raw: unknown): unknown[] | undefined => {
    const conds = safeJson<unknown[]>(raw, []);
    if (!Array.isArray(conds) || !conds.length) return undefined;
    return conds.map((c) => {
      const cond = (c ?? {}) as Record<string, unknown>;
      return { ...cond, value: Number(cond['value']) };
    });
  };

  const criteria = coerceThresholds(sub['criteria']);
  if (criteria) out['criteria'] = criteria;

  const negativeCriteria = coerceThresholds(sub['negative_criteria']);
  if (negativeCriteria) out['negative_criteria'] = negativeCriteria;

  // 2) Bid action — map the form's action token to {bid_change_type, bid_value_type}.
  //    Canonical tokens (INCREASE/DECREASE/SET_TO) and non-bid actions
  //    (paused/enabled/do_nothing) are not in the map and are left untouched.
  const action = FORM_BID_ACTIONS[String(sub['bid_change_type'] ?? '')];
  if (action) {
    out['bid_change_type'] = action.type;
    out['bid_value_type']  = action.valueType;
    out['bid_value']       = Number(sub['bid_value'] ?? 0);
    // The form exposes a single limit box: a floor for decreases, a ceiling otherwise.
    const raw = sub['max_bid'];
    const limit = raw != null && raw !== '' ? Number(raw) : undefined;
    const safeLimit = limit != null && !Number.isNaN(limit) ? limit : undefined;
    if (action.type === 'DECREASE') {
      out['min_bid'] = safeLimit;
      out['max_bid'] = undefined;
    } else {
      out['max_bid'] = safeLimit;
    }
  }

  // 2b) Portfolio budget-cap action — same canonical fields as the bid path.
  const pAction = FORM_PORTFOLIO_ACTIONS[String(sub['bid_change_type'] ?? '')];
  if (pAction) {
    out['bid_change_type'] = pAction.type;
    out['bid_value_type']  = pAction.valueType;
    out['bid_value']       = Number(sub['bid_value'] ?? 0);
  }

  // 3) filtered_by / campaign_list — the form nests campaigns inside a filtered_by
  //    object; the engine wants a campaign_list map plus a filtered_by array of
  //    {field,value}. Only convert when filtered_by is an object (form shape); an
  //    array (canonical) is left as-is.
  const fb = safeJson<unknown>(sub['filtered_by'], null);
  if (fb && !Array.isArray(fb) && typeof fb === 'object') {
    const obj = fb as Record<string, unknown>;
    const clMap = formCampaignMap(obj);
    if (clMap) out['campaign_list'] = clMap;
    // Portfolio scope: the form nests portfolio ids under filtered_by.portfolio_list (array or
    // a single id). Surface them as a flat portfolio_ids array for executePortfolioBudgetRule,
    // since the reshaped filtered_by array below drops them.
    const pl = obj['portfolio_list'];
    if (pl != null && pl !== '') {
      // `String(v ?? '')` rather than `String(v)`: String(null) is the
      // four-character string 'null', which is TRUTHY and so survived
      // `.filter(Boolean)`. The bogus id then reached the portfolio query and
      // matched nothing. (JSON.stringify turns an undefined array element into
      // null, so a blank form field lands here as null.) Mirrors
      // normalizeCampaignIds in keyword-harvesting.worker, which already did this.
      out['portfolio_ids'] = (Array.isArray(pl) ? pl : [pl])
        .map((v) => String(v ?? '').trim())
        .filter(Boolean);
    }
    const filters: Array<{ field: string; value: string }> = [];
    if (obj['keyword_match_type']) {
      filters.push({ field: 'match_type', value: String(obj['keyword_match_type']) });
    }
    out['filtered_by'] = filters;
    // A stock rule's max bid bands ride in filtered_by (utils/stock-rule.util.ts); kept for the guard.
    if (obj['max_bid_bands'] !== undefined) out['max_bid_bands'] = obj['max_bid_bands'];
  }

  return out;
}

/** Tenants whose AI check tables were confirmed this process, so the DDL check runs once. */
const aiTablesReady = new Set<string>();

async function ensureAiTables(dbName: string): Promise<boolean> {
  if (aiTablesReady.has(dbName)) return true;
  try {
    await aiCheckSchemaService.ensureForTenant(dbName);
    aiTablesReady.add(dbName);
    return true;
  } catch (err) {
    logger.warn(`rule-eval: AI check tables unavailable for ${dbName}, running without a check record: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

export async function runRuleEvaluation(data: RuleEvaluationJobData): Promise<void> {
  const holder: { check: AiCheck | null; dataNoted?: boolean } = { check: null };
  try {
    await runRuleEvaluationBody(data, holder);
    await holder.check?.finish(true);
    if (holder.check) void maybeQueueFirstCheckEmail(String(data.userId), data.dbName, holder.check);
  } catch (err) {
    await holder.check?.finish(false);
    throw err;
  } finally {
    aiCheckStore.enterWith(undefined);
  }
}

async function runRuleEvaluationBody(data: RuleEvaluationJobData, holder: { check: AiCheck | null; dataNoted?: boolean }): Promise<void> {
  // Scheduled sweeps delay the window end by 1 day so they don't act on the still-arriving
  // latest day (Amazon report/attribution lag). On-demand "Run now" (masterRuleId set) keeps
  // delayDays=0 — the user explicitly wants the freshest possible data.
  const delayDays = data.masterRuleId ? 0 : 1;
  const { start, end } = lookbackRange(30, delayDays);
  const pool = getTenantPool(data.dbName);

  // Freshness signal: if the newest SP report row is older than the window end, the data
  // pipeline is lagging and rules are evaluating over an incomplete window. Warn (don't
  // block) so a stalled pipeline is visible instead of silently shrinking the window.
  const [freshRows] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(report_date) AS latest FROM sp_targeting_report WHERE marketplace_id = ?`,
    [data.marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null]);
  const latest = toYmd((freshRows as RowDataPacket[])[0]?.['latest']);
  if (latest && latest < end) {
    logger.warn(
      `rule-eval: sp_targeting_report latest=${latest} is older than window end=${end} ` +
      `for userId=${data.userId} marketplace=${data.marketplaceId}, report pipeline may be lagging`,
    );
  }

  // Load ACTIVE master rules for this marketplace (or a specific one).
  // When masterRuleId is set, this is an on-demand ("Run now") trigger: run that
  // exact rule regardless of mode. Otherwise it's the scheduled sweep, which skips
  // rules whose rule_mode is 'manual' so they only ever run on demand.
  // COALESCE keeps NULL / 'auto-run' / 'AI_STRATEGY' rules running unchanged — only
  // an explicit 'manual' is excluded.
  const masterWhere = data.masterRuleId
    ? 'marketplace_id = ? AND deleted_at IS NULL AND id = ?'
    : data.aiCheckNow
      ? 'marketplace_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE" AND rule_mode = \'AI_STRATEGY\''
      : 'marketplace_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE" AND COALESCE(rule_mode, \'\') <> \'manual\'';
  const masterParams = data.masterRuleId
    ? [data.marketplaceId, data.masterRuleId]
    : [data.marketplaceId];

  const [masterRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, description, rule_type, rule_mode, campaign_list,
            schedule_type, schedule_day, schedule_day_name, schedule_week_days,
            created_at, previous_execution_time
     FROM master_rule_data WHERE ${masterWhere}`,
    masterParams,
  ).catch((err) => {
    // If this fails the whole job silently does nothing (masters=[] → early return) and looks
    // healthy. Log it so a DB fault is distinguishable from "this tenant has no rules".
    logger.error(`rule-eval: master_rule_data query failed for userId=${data.userId} marketplace=${data.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    return [[] as RowDataPacket[], null];
  });

  // Before the masters check: an account whose only stock rule was switched off has no masters.
  if (!data.masterRuleId && !data.aiCheckNow && data.mode === 'live') {
    await resumeStoppedRulePauses(pool, data).catch((err) => {
      logger.error(`rule-eval: re-enabling ads of stopped stock rules failed userId=${data.userId} marketplace=${data.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  const masters = masterRows as RowDataPacket[];
  if (!masters.length) return;

  // ONE AI check cycle for the account (aiCheckDueToday): every AI strategy is checked in the
  // same run, so a check covers every managed campaign. Null when the anchor cannot be read
  // (no check tables): each strategy then keeps its own cadence, as before.
  const hasAi = masters.some((m) => String(m['rule_mode'] ?? '') === 'AI_STRATEGY');
  const aiAnchor = hasAi && !data.masterRuleId && !data.aiCheckNow && (await ensureAiTables(data.dbName))
    ? await lastScheduledCheckAt(pool, data.marketplaceId)
    : undefined;
  const aiCycleDue = aiAnchor === undefined ? null : aiCheckDueToday(aiAnchor, today());
  if (aiCycleDue === false) {
    logger.info(`rule-eval: AI check not due today (last ${new Date(Number(aiAnchor) * 1000).toISOString().slice(0, 10)}), AI strategies wait userId=${data.userId} marketplace=${data.marketplaceId}`);
  }

  let totalBidRules = 0;
  let totalBudgetRules = 0;
  let totalStateRules = 0;

  for (const master of masters) {
    const masterId = Number(master['id']);
    const runTally = newRunTally();
    ruleRunStore.enterWith(runTally);

    // Honour the schedule the rule's author set. The sweep fires daily, so this is
    // what turns "every 3 days" or "Mondays only" from a stored preference into
    // actual behaviour — those columns used to be written by the form, shown on the
    // View Rule screen, and read by nothing.
    //
    // An on-demand "Run now" ignores the schedule: the user asked for it today.
    // Every AI strategy is checked on one fixed 48-hour cadence (CHECK_EVERY_DAYS), whatever
    // schedule it was created with — the point is a check the seller can rely on.
    const isAiStrategy = String((master as Record<string, unknown>)['rule_mode'] ?? '') === 'AI_STRATEGY';
    const schedCfg = isAiStrategy ? aiScheduleOf(master as Record<string, unknown>) : (master as Record<string, unknown>);
    if (data.aiCheckNow) {
      // Asked for now: no schedule check.
    } else if (!data.masterRuleId && isAiStrategy && aiCycleDue !== null) {
      if (!aiCycleDue) continue;
    } else if (!data.masterRuleId) {
      const verdict = isRuleDueToday(schedCfg, today());
      if (!verdict.due) {
        logger.info(
          `rule-eval: skipping master=${masterId} today - ${verdict.reason} ` +
          `(userId=${data.userId} marketplace=${data.marketplaceId})`,
        );
        continue;
      }
    }

    // Ad type comes from the master's description metadata (existing column).
    // Every SP/custom rule resolves to SPONSORED_PRODUCTS → unchanged behavior.
    const adType = parseStrategyAdType((master as Record<string, unknown>)['description']);
    // SB/SD strategies may use a longer lookback (e.g. SD Lane B / SB Video = 45 days),
    // read from the master metadata. SP keeps the global 30-day window unchanged.
    const baseRange = adType === 'SPONSORED_PRODUCTS'
      ? { start, end }
      : lookbackRange(parseStrategyLookbackDays((master as Record<string, unknown>)['description']), delayDays);
    // AI strategies leave out the last days whose sales are still landing (AI_DATA_LAG_DAYS),
    // the same window length shifted back, never less lag than the sweep's own delay.
    const lagKey = AD_TYPE_KEY[adType] ?? 'SP';
    const stratRange = isAiStrategy && AI_DATA_LAG_DAYS[lagKey] > delayDays
      ? lookbackRange(adType === 'SPONSORED_PRODUCTS' ? 30 : parseStrategyLookbackDays((master as Record<string, unknown>)['description']), AI_DATA_LAG_DAYS[lagKey])
      : baseRange;

    // Enter this master's AI check scope (or leave any previous master's). Everything below —
    // entitiesToSkip, writeLog — finds it through AsyncLocalStorage.
    if (isAiStrategy) {
      if (!holder.check && (await ensureAiTables(data.dbName))) {
        holder.check = await AiCheck.open(pool, {
          marketplaceId: data.marketplaceId,
          trigger: data.masterRuleId || data.aiCheckNow ? 'manual' : 'schedule',
          live: data.mode === 'live',
          accountCreatedAt: await accountCreatedAt(data.userId),
        });
        // Once per check, before any AI bid rule: the Top of Search boost of SP campaigns.
        if (holder.check && !data.masterRuleId) {
          const tunerJob = { userId: data.userId, dbName: data.dbName, marketplaceId: data.marketplaceId, live: data.mode === 'live' };
          await placementTunerService.run(tunerJob, holder.check, masters as Array<Record<string, unknown>>);
          // Keywords with almost no impressions: raised before the tiers, which leave them alone after.
          await lowImpressionService.run(tunerJob, holder.check, masters as Array<Record<string, unknown>>);
        }
      }
      if (holder.check && !holder.dataNoted) {
        holder.dataNoted = true;
        holder.check.noteDataThrough(await newestReportDay(pool, data.marketplaceId), today());
      }
      holder.check?.noteScope(Object.keys(safeJson<Record<string, unknown>>((master as Record<string, unknown>)['campaign_list'], {}) ?? {}));
      aiCheckStore.enterWith(
        holder.check
          ? holder.check.scopeFor(
              masterId, AD_TYPE_KEY[adType] ?? 'SP',
              targetAcosOf((master as Record<string, unknown>)['description']), stratRange.end,
            )
          : undefined,
      );
    } else {
      aiCheckStore.enterWith(undefined);
    }

    // The action class (bid/budget/search_term) lives on the master rule. Preset
    // (AI-Strategy) rules are already in the engine's canonical shape and must be
    // passed through without normalization.
    const masterRuleType = String((master as Record<string, unknown>)['rule_type'] ?? '');
    const isPreset = String((master as Record<string, unknown>)['rule_mode'] ?? '') === 'AI_STRATEGY';

    // On-demand ("Run now") triggers evaluate the rule regardless of active state —
    // the user explicitly asked to run it, and manual rules have no Active toggle.
    // The scheduled sweep still only runs ACTIVE sub-rules (unchanged).
    const subWhere = data.masterRuleId
      ? 'master_rule_id = ? AND deleted_at IS NULL'
      // NULL counts as active: the master's status is the switch, and the stock and harvesting
      // rules Autopilot wrote with raw SQL left the sub-rule's status empty, so the scheduled
      // sweep silently skipped them.
      : 'master_rule_id = ? AND deleted_at IS NULL AND (rule_status = "ACTIVE" OR rule_status IS NULL)';
    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_type, criteria, negative_criteria,
              bid_change_type, bid_value, bid_value_type, min_bid, max_bid, max_afford_bid,
              campaign_list, asin_included, filtered_by, time_periods,
              budget_rule_type, increase_by_percentage, increased_budget_amount
       FROM rule_management
       WHERE ${subWhere}`,
      [masterId],
    ).catch(() => [[] as RowDataPacket[], null]);

    // An active AI strategy with no rules inside changes nothing, for ever, while looking
    // "on" (account audit, Nov 2026: two strategies since July). Say so in the check.
    if (!(subRows as RowDataPacket[]).length) noteNothingToCheck('This rule has no conditions switched on, so it has nothing to check.');
    if (isAiStrategy && !(subRows as RowDataPacket[]).length) {
      logger.warn(`rule-eval: AI strategy master=${masterId} has no active sub-rules, it changes nothing userId=${data.userId} marketplace=${data.marketplaceId}`);
      holder.check?.noteEmptyStrategy(Object.keys(safeJson<Record<string, unknown>>((master as Record<string, unknown>)['campaign_list'], {}) ?? {}));
    }

    for (const sub of subRows as RowDataPacket[]) {
      // Action class is the MASTER rule's type. Manual rule-book rules store the
      // targeting type (keywords/targets/…) on the sub-rule, so it must not be read
      // from there. Fall back to the sub-rule only for legacy rows that stored it there.
      const subRuleType = String(sub['rule_type'] ?? '');
      const actionClass =
        masterRuleType === 'bid' || masterRuleType === 'budget' || masterRuleType === 'search_term'
          ? masterRuleType
          : subRuleType;

      // Translate manual rule-book rules into the engine's canonical shape. Preset
      // (AI-Strategy) rules are already canonical and pass through untouched.
      const normSub = isPreset
        ? (sub as Record<string, unknown>)
        : normalizeFormSubRule(sub as Record<string, unknown>);

      // Resolve the date window for this sub-rule from its stored time_periods.
      // AI-strategy sub-rules store [] → falls back to stratRange (unchanged).
      // Custom rules with no time_periods set → also falls back to stratRange.
      // Only custom rules with an explicit time_periods object get the user's setting.
      // An AI raise tier reads the latest days (ad expert, Nov 2026): late sales only make ACoS
      // look worse, so a raise decided on them is already cautious. Cuts keep the lag.
      const aiRaiseTier = isAiStrategy && String(sub['bid_change_type'] ?? '').toUpperCase() === 'INCREASE';
      const subRange = resolveSubRuleRange(sub['time_periods'], aiRaiseTier ? baseRange : stratRange);

      // Pause/enable (state) actions take priority over the bid/budget action class —
      // they're a state change, not a bid/budget change. SP-only (custom Rule Book rules).
      const stateAction = stateActionOf(normSub);

      // A products-scoped sub-rule is the inventory guard, and it is handled here —
      // BEFORE the ad-type branches below — because it is the one rule that is not
      // about an ad type at all. Its subject is the product: once that product is
      // out of stock, every ad for it comes down, Sponsored Products and Sponsored
      // Display alike. Reaching the ad-type guard below would have it skipped for
      // anything but Sponsored Products, which is the opposite of the intent.
      if (String(sub['rule_type'] ?? '') === INVENTORY_GUARD_SCOPE) {
        if (!stateAction) {
          // A stale or missing action (a scope switched in the form, 'do_nothing')
          // must not fall through to the bid branch: executeBidRule would run the
          // KEYWORD bid path over this rule's campaigns — an entirely different
          // rule from the one the seller wrote.
          logger.info(
            `rule-eval: skipping products sub-rule ${sub['id']} master=${masterId}, ` +
            `its action is not a pause, so there is nothing for the inventory guard to do`,
          );
          continue;
        }
        if (stateAction !== 'PAUSED') {
          // The guard owns both directions of the switch: the same rule pauses a
          // product and re-enables what it paused, so an ENABLED action here would
          // be a second, conflicting owner of the same ads.
          logger.info(
            `rule-eval: skipping products sub-rule ${sub['id']} master=${masterId}, ` +
            `the inventory guard re-enables its own paused ads, so only a Pause action is supported`,
          );
          continue;
        }

        totalStateRules++;
        try {
          // Days of cover is a 14-day measure by default, not the 30-day window the
          // ad-performance rules use. An explicit time_periods still wins.
          const guardRange = resolveSubRuleRange(
            sub['time_periods'],
            lookbackRange(INVENTORY_GUARD_LOOKBACK_DAYS, delayDays),
          );
          await executeInventoryGuardRule(pool, data, masterId, normSub, guardRange.start, guardRange.end);
        } catch (err) {
          logger.error(
            `rule-eval: products sub-rule ${sub['id']} master=${masterId} failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
        continue;
      }

      if (stateAction && adType !== 'SPONSORED_PRODUCTS') {
        // State (pause/enable) execution reads sp_targeting_report and applies via the SP
        // state endpoints, so it is SP-only. Rule Book is SP-only by design and presets never
        // emit paused/enabled, so this branch is defensive: if an SB/SD rule ever carries a
        // state action, skip it rather than misroute an SB/SD entity id to the SP API.
        logger.info(
          `rule-eval: skipping ${adType} state sub-rule ${sub['id']} master=${masterId}, ` +
          `pause/enable is supported for Sponsored Products only`,
        );
      } else if (stateAction) {
        totalStateRules++;
        const scope = String(sub['rule_type'] ?? '');
        try {
          if (scope === 'campaigns') {
            await executeCampaignStateRule(pool, data, masterId, normSub, subRange.start, subRange.end, stateAction);
          } else {
            await executeStateRule(pool, data, masterId, normSub, subRange.start, subRange.end, stateAction);
          }
        } catch (err) {
          logger.error(
            `rule-eval: state sub-rule ${sub['id']} master=${masterId} failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      } else if (actionClass === 'bid') {
        totalBidRules++;
        if (adType === 'SPONSORED_PRODUCTS') {
          // Isolate execution: one bad sub-rule must never abort the whole job and
          // starve the remaining rules in this run.
          try {
            await executeBidRule(pool, data, masterId, normSub, subRange.start, subRange.end, isPreset);
          } catch (err) {
            logger.error(
              `rule-eval: SP bid sub-rule ${sub['id']} master=${masterId} failed: ` +
              `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else if (adType === 'SPONSORED_BRANDS' || adType === 'SPONSORED_DISPLAY') {
          // Isolate SB/SD execution: a failure in a new ad-type path must never abort the
          // whole job and starve the remaining SP/budget rules in this run.
          try {
            if (adType === 'SPONSORED_BRANDS') {
              await executeSbBidRule(pool, data, masterId, normSub, subRange.start, subRange.end);
            } else {
              await executeSdBidRule(pool, data, masterId, normSub, subRange.start, subRange.end);
            }
          } catch (err) {
            logger.error(
              `rule-eval: ${adType} sub-rule ${sub['id']} master=${masterId} failed: ` +
              `${err instanceof Error ? err.message : String(err)}`,
            );
          }
        } else {
          logger.info(
            `rule-eval: skipping ${adType} bid sub-rule ${sub['id']} master=${masterId}, unknown ad type`,
          );
        }
      } else if (actionClass === 'budget') {
        totalBudgetRules++;
        const scope = String(sub['rule_type'] ?? '');
        // Campaign budget is SP-only (executeBudgetRule → SP /sp/campaigns). Portfolio budget
        // caps are ad-type-agnostic (a portfolio spans ad types) and always resolve to SP here.
        // Guard: never send an SB/SD campaign-budget rule to the SP endpoint.
        if (scope !== 'portfolios' && adType !== 'SPONSORED_PRODUCTS') {
          logger.info(`rule-eval: skipping ${adType} budget sub-rule ${sub['id']} master=${masterId}, campaign budget is Sponsored Products only`);
          continue;
        }
        try {
          if (scope === 'portfolios') {
            await executePortfolioBudgetRule(pool, data, masterId, normSub, subRange.start, subRange.end);
          } else {
            await executeBudgetRule(pool, data, masterId, normSub, subRange.start, subRange.end);
          }
        } catch (err) {
          logger.error(
            `rule-eval: budget sub-rule ${sub['id']} master=${masterId} failed: ` +
            `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // 'search_term' handled by keyword harvesting (separate feature)
    }

    // What this run did (checked / changed / refused), shown on the Rule Book list: a run that
    // changed nothing writes no log row, so without this it left no trace at all (Alfresco,
    // Dec 2026). Search-term rules are run by the keyword-harvesting worker, which stores theirs.
    if (masterRuleType !== 'search_term') await storeRunSummary(pool, masterId, runTally, data.mode, 'rule-eval');

    // When the rule last actually ran, stamped on EVERY route into here — scheduled or
    // "Run now", live or preview. Separate from the scheduling anchor below on purpose:
    // that one must not move for a manual run, but "Last Run" has to, or a manual-mode
    // rule (which the sweep never touches) reads "Not run yet" no matter how often the
    // user runs it. Best-effort — a missing display timestamp is not worth failing a
    // completed run over.
    await pool.query(
      `UPDATE master_rule_data SET last_run_at = UNIX_TIMESTAMP() WHERE id = ?`,
      [masterId],
    ).catch((err) => {
      logger.warn(
        `rule-eval: could not stamp last_run_at for master=${masterId}: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    });

    // Stamp the run. previous_execution_time is what anchors an "every N days"
    // schedule, so without this write such a rule would be due every day forever;
    // next_execution_time is derived from the same predicate the skip above uses,
    // so the stored date cannot disagree with what will actually happen.
    //
    // Only the scheduled sweep stamps it. An on-demand "Run now" is an extra run
    // outside the schedule, and letting it move the anchor would silently push the
    // next scheduled run back by however long the seller's gap is.
    if (!data.masterRuleId && !data.aiCheckNow) {
      const ranAt = today();
      const next = nextDueDate(schedCfg, ranAt);
      await pool.query(
        `UPDATE master_rule_data
         SET previous_execution_time = UNIX_TIMESTAMP(?),
             next_execution_time = ${next ? 'UNIX_TIMESTAMP(?)' : 'NULL'},
             updated_at = UNIX_TIMESTAMP()
         WHERE id = ?`,
        next ? [ranAt, next, masterId] : [ranAt, masterId],
      ).catch((err) => {
        // A lost stamp makes an every-N-days rule run again tomorrow rather than
        // waiting — an extra evaluation, not a missed one. Worth surfacing, not
        // worth failing the run over.
        logger.warn(
          `rule-eval: could not stamp execution time for master=${masterId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }

  logger.info(
    `rule-eval: done bidRules=${totalBidRules} budgetRules=${totalBudgetRules} stateRules=${totalStateRules} ` +
    `mode=${data.mode} userId=${data.userId} marketplace=${data.marketplaceId}`,
  );
}

// ─── worker ───────────────────────────────────────────────────────────────────

let lastError = '';

const ruleEvaluationWorker = registerWorker(new Worker<RuleEvaluationJobData>(
  QUEUE_NAMES.RULE_EVALUATION,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'rule-evaluation')) return;
    if (await subscriptionPauseGate.shouldSkip(job.data.userId, 'rule-evaluation')) return;
    // The daily run of a whole account: once per slot day, whoever starts it (the scheduled job or a catch-up).
    const daily = job.data.mode === 'live' && !job.data.masterRuleId && !job.data.aiCheckNow;
    if (daily && !(await ruleEvalHeartbeat.claim(job.data.userId, job.data.marketplaceId, ruleEvalSlotDay(new Date())))) {
      logger.info(`rule-evaluation: today's run already taken, skipping jobId=${job.id} userId=${job.data.userId} marketplace=${job.data.marketplaceId}`);
      return;
    }
    await runRuleEvaluation(job.data);
  },
  { connection: redisConnection, concurrency: 2, autorun: false },
));

ruleEvaluationWorker.on('completed', (job) => {
  // The daily run of the whole account (not one rule, not "Check now"): the scheduler's catch-up reads it.
  if (job.data.mode === 'live' && !job.data.masterRuleId && !job.data.aiCheckNow) {
    void ruleEvalHeartbeat.mark(job.data.userId, job.data.marketplaceId);
  }
  logger.info(`rule-evaluation completed jobId=${job.id} userId=${job.data.userId} mode=${job.data.mode}`);
});

ruleEvaluationWorker.on('failed', (job, err) => {
  if (job && job.data.mode === 'live' && !job.data.masterRuleId && !job.data.aiCheckNow) {
    void ruleEvalHeartbeat.release(job.data.userId, job.data.marketplaceId, ruleEvalSlotDay(new Date()));
  }
  logger.error(`rule-evaluation failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

ruleEvaluationWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`rule-evaluation worker error: ${text}`);
});

// Auto-run in normal server/worker processes. Tests/CLI that only need runRuleEvaluation set
// RULE_WORKER_AUTORUN=false so importing this module doesn't start consuming jobs.
if (process.env['RULE_WORKER_AUTORUN'] !== 'false') {
  void ruleEvaluationWorker.run().catch((err) => {
    logger.error(`rule-evaluation worker failed to start: ${String(err)}`);
  });
}

export { ruleEvaluationWorker };

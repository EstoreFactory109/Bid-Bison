/**
 * ai-check.service.ts — the AI's 48-hour check, as seen by the rule-evaluation worker.
 *
 * WHAT THIS ADDS. The rule engine already decides every bid from the numbers. This wraps it
 * with the three things that were missing:
 *
 *   1. MEMORY OF ITS OWN LAST MOVE. Before a keyword is evaluated, the AI looks up the bid
 *      change it made earlier and judges it (see utils/ai-check.util.ts). A change that is
 *      still being measured, or that worked, is left alone this check.
 *   2. A RECORD. Every check is a row in `ai_check_runs`; every raise / lower / hold / keep is
 *      a row in `bid_decisions`; every judged earlier change is a row in `bid_outcomes`.
 *   3. SOMETHING TO SHOW. The seller-facing "AI is working" screens read those tables.
 *
 * HOW IT HOOKS IN. The worker opens an `AiCheck` once per sweep and, for each AI-strategy
 * master, enters an AsyncLocalStorage scope. Deep inside the executors, `entitiesToSkip`
 * asks `aiHoldSet` which keywords to leave alone and `writeLog` tells `recordChange` what was
 * changed — neither needs a new parameter threaded through the 3,000-line worker.
 *
 * EVERYTHING HERE IS BEST-EFFORT. A failure writing the record must never stop a bid change
 * (or the sweep); a failure reading history makes the AI act as it did before this existed.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { logger } from '../utils/logger.js';
import {
  COMPARE_WINDOW_DAYS,
  LOOKBACK_DAYS,
  headlineFor, headlineWithContext, dataIsStale,
  judgeChange,
  peerTrend,
  planFor,
  partitionCheck, countsOfBuckets,
  type CheckBuckets, type CheckBucketKey,
  type PeerTrend,
  type CheckCounts,
  type Direction,
  type Judgement,
  type WindowStats,
} from '../utils/ai-check.util.js';
import {
  EARLY_DAYS, MANUAL_CAP_HOLD_DAYS, ROLLBACK_HALF_STEP_DAYS, ROLLBACK_PREFIX,
  manualCeilings, notAppliedText, manuallyChanged, raiseBrokeCeiling, watchDaysFor, WATCH_NEW_ACCOUNT_DAYS, type ManualCap, type RollbackMark,
} from '../utils/ai-raise.util.js';
import { loadAveragePriceByAsin } from '../repositories/inventory.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { ymd, nowSec as now, daysBetween as daysBetweenYmd, shiftYmdUtc as addDaysYmd } from '../utils/time.util.js';
import { chunk } from '../utils/number.util.js';
import { TARGETING_REPORT, type TargetingReportCols } from '../utils/targeting-report.util.js';
import { holdoutPct, topSpendIds } from '../utils/ai-holdout.util.js';

export type AdTypeKey = 'SP' | 'SB' | 'SD';

export const AD_TYPE_KEY: Record<string, AdTypeKey> = {
  SPONSORED_PRODUCTS: 'SP',
  SPONSORED_BRANDS: 'SB',
  SPONSORED_DISPLAY: 'SD',
};
const AD_TYPE_NAME: Record<AdTypeKey, string> = {
  SP: 'SPONSORED_PRODUCTS',
  SB: 'SPONSORED_BRANDS',
  SD: 'SPONSORED_DISPLAY',
};

/** Where each ad type keeps its per-keyword daily numbers, and what the columns are called. */
const REPORT: Record<AdTypeKey, TargetingReportCols> = TARGETING_REPORT;

export { addDaysYmd };

export { daysBetweenYmd };

interface PriorChange {
  entityId: string;
  date: string;
  direction: Direction;
  oldBid: number;
  newBid: number;
  label: string;
  matchType: string;
  campaignId: string;
  campaignName: string;
  masterId: number;
  /** The change was itself a rollback (never rolled back again). */
  rollback: boolean;
}

export interface MasterScope {
  check: AiCheck;
  masterId: number;
  adType: AdTypeKey;
  /** The strategy's target ACoS (percentage), when its metadata carries one. */
  targetAcos: number | null;
  /** Last day of data the engine may use this run (the sweep ends a day early). */
  windowEnd: string;
  holds: Map<string, Promise<Set<string>>>;
  /** Preloads memoised per campaign list (manual ceilings, order values). */
  loads: Map<string, Promise<void>>;
  /** Expected value of one order, for the allowed cost per order (aiOrderValues). */
  orderValue: { byAdGroup: Map<string, number>; byCampaign: Map<string, number>; account: number | null };
  /** The account's conversion rate for this ad type (orders / clicks), from aiOrderValues; null = unknown. */
  cvr: number | null;
}

/** At most this many `watching` rows are stored per check (the biggest spenders). */
const MAX_WATCHING_ROWS = 300;

/** Identity of a keyword for a `held` / `watching` row. */
export interface NoteInfo {
  label: string;
  matchType?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  oldBid?: number | null;
  newBid?: number | null;
  metrics?: Record<string, number>;
}

type Note = { action: 'held' | 'watching'; reason: string; info: NoteInfo; adType: AdTypeKey; masterId: number };

/** Set by the worker around each AI-strategy master; read by entitiesToSkip / writeLog. */
export const aiCheckStore = new AsyncLocalStorage<MasterScope | undefined>();
export const currentAiScope = (): MasterScope | undefined => aiCheckStore.getStore();

/** Called by the executors for every keyword/target they look at, once per tier. */
export function aiSeen(entityId: string): void {
  const s = currentAiScope();
  if (!s) return;
  s.check.seen.add(entityId);
  // The strategy and ad type a keyword was checked under, for rows written at finish().
  if (!s.check.scopeOf.has(entityId)) s.check.scopeOf.set(entityId, { adType: s.adType, masterId: s.masterId });
}

/** True when this check changed the campaign's Top of Search boost: its bids wait for the next check. */
export function aiPlacementHold(campaignId: string): boolean {
  return Boolean(campaignId) && (currentAiScope()?.check.placementChanged.has(String(campaignId)) ?? false);
}

/** Reads `target_acos` from a strategy master's description metadata. */
export function targetAcosOf(description: unknown): number | null {
  try {
    const meta = JSON.parse(String(description ?? '')) as Record<string, unknown>;
    const v = Number(meta['target_acos']);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Days of spend the comparison group's top-spender exclusion and account size are read from. */
const HOLDOUT_SPEND_DAYS = 30;

/**
 * The comparison group for this check: its share by account size, and the top spenders that
 * never join it. Switched off by the seller (ai_settings) = 0. Fails open to the default share
 * with no exclusions (an unreadable report never empties the group).
 */
async function loadHoldoutPlan(pool: Pool, check: AiCheck): Promise<void> {
  try {
    const [cfg] = await pool.query<RowDataPacket[]>(
      'SELECT holdout_off FROM ai_settings WHERE marketplace_id = ?', [check.marketplaceId]);
    if (Number(cfg[0]?.['holdout_off']) === 1) { check.holdoutPct = 0; return; }
  } catch { /* no table yet: the group is on */ }
  const spend = new Map<string, number>();
  const since = addDaysYmd(ymd(new Date()), -HOLDOUT_SPEND_DAYS);
  for (const t of Object.values(REPORT)) {
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT ${t.id} AS id, SUM(cost) AS spend FROM ${t.table}
          WHERE marketplace_id = ? AND report_date >= ? GROUP BY ${t.id}`,
        [check.marketplaceId, since]);
      for (const r of rows) spend.set(String(r['id']), Number(r['spend']) || 0);
    } catch (err) {
      logger.warn(`ai-check: comparison group could not read ${t.table}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  check.holdoutPct = holdoutPct(process.env, spend.size || null);
  check.holdoutExcluded = topSpendIds(spend);
}

/**
 * The learning period's end (unix seconds) while it lasts, else null. Counted from the AI's
 * first check on the marketplace (now, when there is none yet). Pure.
 */
export function learningPeriodEnd(firstCheckAt: number | null | undefined, accountCreatedAt: number | null | undefined, at: number = now()): number | null {
  const start = firstCheckAt && firstCheckAt > 0 ? firstCheckAt : at;
  const until = start + watchDaysFor(start, accountCreatedAt) * 86_400;
  return at < until ? until : null;
}

/**
 * The learning period for a marketplace, for code outside a check (keyword harvesting, the
 * placement tuner). Unreadable = not in it (fails open to today's behaviour).
 */
export async function learningPeriodUntil(pool: Pool, marketplaceId: string, accountCreatedAt: number | null | undefined): Promise<number | null> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT MIN(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ?', [marketplaceId]);
    const firstAt = Number(rows[0]?.['at']) || null;
    // No AI check yet (outside a check there is no "this one"): counted from signup, so an
    // account whose AI never ran is not held in a learning period for ever.
    if (!firstAt) {
      if (!accountCreatedAt) return null;
      const until = accountCreatedAt + WATCH_NEW_ACCOUNT_DAYS * 86_400;
      return now() < until ? until : null;
    }
    return learningPeriodEnd(firstAt, accountCreatedAt);
  } catch {
    return null;
  }
}

/** The keywords/targets the seller locked on this marketplace. Unreadable = none. */
export async function loadKeywordLocks(pool: Pool, marketplaceId: string): Promise<Set<string>> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT entity_id FROM ai_keyword_locks WHERE marketplace_id = ?', [marketplaceId]);
    return new Set(rows.map((r) => String(r['entity_id'])));
  } catch {
    return new Set();
  }
}

export class AiCheck {
  id = 0;
  readonly seen = new Set<string>();
  readonly raised = new Set<string>();
  readonly lowered = new Set<string>();
  readonly measuring = new Set<string>();
  readonly kept = new Set<string>();
  /** Keywords in the comparison group: looked at, never changed (utils/ai-holdout.util.ts). */
  readonly holdout = new Set<string>();
  private readonly strategies = new Set<number>();
  private readonly campaigns = new Set<string>();
  /** Every campaign the checked strategies hold, looked at or not. */
  private readonly inScope = new Set<string>();
  /** Campaigns of active AI strategies that hold no rules (they change nothing). */
  private readonly emptyScope = new Set<string>();
  private emptyStrategies = 0;
  /** Newest report day, to tell "no data" apart from "nothing to do". */
  private context: { dataThrough: string | null; today: string } | null = null;
  private judgedWorked = 0;
  private judgedFlat = 0;
  private judgedWorse = 0;
  /** What the AI concluded about each keyword's previous change, for the next reason line. */
  readonly prior = new Map<string, Judgement & { date: string; direction: Direction; oldBid: number; newBid: number; rollback?: boolean }>();
  /** Raises refused or made smaller by utils/ai-raise.util.ts, and raises taken back. */
  readonly raiseHeld = new Map<string, string>();
  /** Cuts refused or made smaller on keywords that still sell (utils/ai-raise.util.ts cautiousCut). */
  readonly cutHeld = new Map<string, string>();
  readonly rolledBack = new Set<string>();
  /**
   * Everything a tier of this check already changed or sent: the next tiers leave it alone.
   * The report's bid does not move within a run, so a second tier used to act on the old bid
   * (the same rollback sent twice, a cut on top of a raise, Nov 2026).
   */
  readonly touched = new Set<string>();
  /** The seller's own lower bids (utils/ai-raise.util.ts manualCeilings), loaded per scope. */
  readonly manualCaps = new Map<string, ManualCap>();
  /** Raises held (or made smaller) at the seller's own lower bid. */
  readonly manualHeld = new Set<string>();
  /** Keywords the no-sale tier cut for spending more than an order may cost. */
  readonly wasteFlagged = new Set<string>();
  /** Keywords a person changed in the last MANUAL_CAP_HOLD_DAYS (manuallyChanged), left alone. */
  readonly manualChanged = new Set<string>();
  /** Of those, the ones this check skipped (counted in the headline). */
  readonly manualProtected = new Set<string>();
  /** The last rollback per keyword in ROLLBACK_HALF_STEP_DAYS (aiRollbacks). */
  readonly rollbacks = new Map<string, RollbackMark>();
  /**
   * Campaigns whose Top of Search adjustment this check changed (services/placement-tuner.service.ts).
   * Their bids are left alone for the rest of the check (aiPlacementHold), so the two moves are
   * never mixed up when the results come in.
   */
  readonly placementChanged = new Map<string, { direction: 'raise' | 'lower'; from: number; to: number; campaignName: string | null }>();
  /** The AI is in its first EARLY_DAYS on this marketplace: smaller cuts on keywords with no sale. */
  early = true;
  /** The comparison group's share on this account (0 = off: switched off by the seller). */
  holdoutPct = 0;
  /** The top-spending keywords, never in the comparison group. */
  holdoutExcluded = new Set<string>();
  /** Keywords the seller locked (ai_keyword_locks): never changed by the AI. */
  locked = new Set<string>();
  /** Learning period end (unix seconds) while the AI is only watching on this account; else null. */
  watchUntil: number | null = null;
  /** Changes held back because of the learning period ("would have"). */
  readonly watchHeld = new Set<string>();
  /**
   * AI bid raises are stopped for this marketplace (Autopilot's spend safety check, or the
   * monthly budget at 90%+): raises are held, cuts and everything else carry on. Loaded per
   * scope by aiRaisesStopped; false (fail open) when it cannot be read.
   */
  raisesStopped = false;
  /**
   * Why a keyword was not changed, written at finish() as `held` or `watching` rows for the ones
   * nothing else recorded: the report says why, instead of "on track".
   */
  readonly notes = new Map<string, Note>();

  note(scope: MasterScope, entityId: string, action: 'held' | 'watching', reason: string, info: NoteInfo): void {
    if (!entityId) return;
    // A hold says more than "watching": never replace it with the weaker one.
    if (action === 'watching' && this.notes.get(entityId)?.action === 'held') return;
    this.notes.set(entityId, { action, reason, info, adType: scope.adType, masterId: scope.masterId });
  }

  /** Bid changes Amazon refused in this check (applyAndLog): worked out, not made. */
  readonly refused = new Set<string>();
  /** What the refused changes were: the keyword, both bids and Amazon's reason (from the log row). */
  readonly refusedInfo = new Map<string, { reason: string; info: NoteInfo }>();
  /** The strategy and ad type each keyword was first checked under (aiSeen). */
  readonly scopeOf = new Map<string, { adType: AdTypeKey; masterId: number }>();

  /** Amazon refused a bid change the AI sent (applyAndLog). */
  noteRefused(entityId: string, reason: string | null | undefined, info: NoteInfo): void {
    if (!entityId) return;
    this.refused.add(entityId);
    this.refusedInfo.set(entityId, { reason: String(reason ?? '').trim(), info });
  }

  /**
   * Every keyword of this check in exactly one group (utils/ai-check.util.ts partitionCheck), so
   * the report's boxes, its tabs and the headline all add up to the number checked.
   */
  partition(): ReturnType<typeof partitionCheck> {
    const held = new Map<string, 'raise' | 'cut'>();
    const watching: string[] = [];
    for (const [id, n] of this.notes) {
      if (n.action === 'held') held.set(id, Number(n.info.newBid ?? 0) > Number(n.info.oldBid ?? 0) ? 'raise' : 'cut');
      else watching.push(id);
    }
    return partitionCheck({
      seen: this.seen, raised: this.raised, lowered: this.lowered, kept: this.kept, measuring: this.measuring,
      manualProtected: this.manualProtected, locked: this.locked, holdout: this.holdout, held, watching,
      // A raise / cut worked out and then made smaller, with no hold row: it did not go through.
      notApplied: [...this.refused, ...this.raiseHeld.keys(), ...this.cutHeld.keys(), ...this.manualHeld, ...this.watchHeld],
    });
  }

  /** Notes for keywords whose group is a note's (held / watching): exactly the report's rows for those tabs. */
  private openNotes(): Array<[string, Note]> {
    const { bucketOf } = this.partition();
    return [...this.notes].filter(([id, n]) => bucketOf.get(id) === (n.action === 'held' ? 'held' : 'watching'));
  }

  private constructor(
    private readonly pool: Pool,
    readonly marketplaceId: string,
    readonly aiMasterIds: number[],
  ) {}

  /**
   * Opens a check. Null when it cannot (preview mode, missing tables…): the engine then runs
   * exactly as it did before, with no holds and no record.
   */
  static async open(
    pool: Pool,
    p: { marketplaceId: string; trigger: 'schedule' | 'manual'; live: boolean; accountCreatedAt?: number | null },
  ): Promise<AiCheck | null> {
    try {
      const [masters] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM master_rule_data WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY'`,
        [p.marketplaceId],
      );
      const check = new AiCheck(pool, p.marketplaceId, masters.map((m) => Number(m['id'])));
      // The first check on this marketplace starts the AI's early weeks. Unreadable = early (the gentler side).
      const [first] = await pool.query<RowDataPacket[]>(
        `SELECT MIN(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ?`, [p.marketplaceId],
      ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
      const firstAt = Number(first?.[0]?.['at']) || 0;
      check.early = !firstAt || now() - firstAt < EARLY_DAYS * 86_400;
      check.watchUntil = learningPeriodEnd(firstAt, p.accountCreatedAt);
      await loadHoldoutPlan(pool, check);
      check.locked = await loadKeywordLocks(pool, p.marketplaceId);
      if (!p.live) return check; // previews still honour holds, but write nothing
      const [ins] = await pool.query<ResultSetHeader>(
        `INSERT INTO ai_check_runs (marketplace_id, status, \`trigger\`, created_at) VALUES (?, 'running', ?, ?)`,
        [p.marketplaceId, p.trigger, now()],
      );
      check.id = ins.insertId;
      return check;
    } catch (err) {
      logger.warn(`ai-check: could not open a check for ${p.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  scopeFor(masterId: number, adType: AdTypeKey, targetAcos: number | null, windowEnd: string): MasterScope {
    this.strategies.add(masterId);
    return {
      check: this, masterId, adType, targetAcos, windowEnd, holds: new Map(), loads: new Map(),
      orderValue: { byAdGroup: new Map(), byCampaign: new Map(), account: null }, cvr: null,
    };
  }

  noteCampaigns(ids: string[]): void {
    for (const id of ids) this.campaigns.add(id);
  }

  /** The newest report day (any ad type) and today, so a stopped data feed is named as such. */
  noteDataThrough(dataThrough: string | null, today: string): void {
    this.context = { dataThrough, today };
  }

  /** An active AI strategy with no rules inside: its campaigns are reported with that reason. */
  noteEmptyStrategy(campaignIds: string[]): void {
    this.emptyStrategies++;
    for (const id of campaignIds) if (id) { this.emptyScope.add(String(id)); this.inScope.add(String(id)); }
  }

  /** A checked strategy's whole campaign list, so a campaign left out is reported, not lost. */
  noteScope(ids: string[]): void {
    for (const id of ids) if (id) this.inScope.add(String(id));
  }

  /**
   * The in-scope campaigns this check did not look at, each with the reason a seller can act
   * on. Read from the campaign list the daily sync keeps; best-effort.
   */
  private async skipped(): Promise<Array<{ campaign_id: string; campaign_name: string | null; reason: string }>> {
    const ids = [...this.inScope].filter((id) => !this.campaigns.has(id));
    if (!ids.length) return [];
    const meta = new Map<string, RowDataPacket>();
    try {
      const [rows] = await this.pool.query<RowDataPacket[]>(
        `SELECT campaign_id, campaign_name, state FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (?)`,
        [this.marketplaceId, ids],
      );
      for (const r of rows) meta.set(String(r['campaign_id']), r);
    } catch { /* reasons fall back to the generic one */ }
    return ids.map((id) => {
      const m = meta.get(id);
      const state = String(m?.['state'] ?? '').toUpperCase();
      const stale = this.context && dataIsStale(this.context);
      const reason = this.emptyScope.has(id) ? 'Its AI strategy has no rules inside, so nothing is changed. Apply the strategy again.'
        : !m ? 'Not in your campaign list any more (removed on Amazon?)'
        : state === 'ARCHIVED' ? 'Campaign is archived'
          : state === 'PAUSED' ? 'Campaign is paused'
            : stale ? (this.context!.dataThrough ? `No new Amazon report data since ${this.context!.dataThrough}` : 'No Amazon report data has arrived')
              : 'No keywords or targets with data to check in the last 30 days';
      return { campaign_id: id, campaign_name: m?.['campaign_name'] ? String(m['campaign_name']) : null, reason };
    });
  }

  notePlacementChange(campaignId: string, c: { direction: 'raise' | 'lower'; from: number; to: number; campaignName: string | null }): void {
    if (campaignId) this.placementChanged.set(String(campaignId), c);
  }

  /** The campaigns whose placement changed, as skipped-campaign rows (their bids wait for the next check). */
  private placementSkipped(): Array<{ campaign_id: string; campaign_name: string | null; reason: string }> {
    return [...this.placementChanged].map(([id, p]) => ({
      campaign_id: id, campaign_name: p.campaignName,
      reason: `Placement changed this check: Top of Search boost ${p.direction === 'raise' ? 'raised' : 'lowered'} from ${p.from}% to ${p.to}%. Bids wait for the next check.`,
    }));
  }

  counts(): CheckCounts & { buckets: CheckBuckets } {
    const { buckets, bucketOf } = this.partition();
    const inGroup = (key: CheckBucketKey) => (id: string) => bucketOf.get(id) === key;
    return {
      strategies: this.strategies.size,
      campaigns: this.campaigns.size,
      ...countsOfBuckets(buckets),
      buckets,
      rolled_back: [...this.rolledBack].filter((id) => inGroup('lowered')(id) || inGroup('raised')(id)).length,
      manual_cap: [...this.manualHeld].filter((id) => !this.lowered.has(id)).length,
      waste_cut: [...this.wasteFlagged].filter(inGroup('lowered')).length,
      watch_until: this.watchUntil,
      watch_held: this.watchHeld.size,
      placement_raised: [...this.placementChanged.values()].filter((p) => p.direction === 'raise').length,
      placement_lowered: [...this.placementChanged.values()].filter((p) => p.direction === 'lower').length,
      judged_worked: this.judgedWorked,
      judged_flat: this.judgedFlat,
      judged_worse: this.judgedWorse,
    };
  }

  async finish(ok: boolean): Promise<void> {
    if (!this.id) return;
    const c = this.counts();
    const skippedOut = await this.skipped().catch(() => []);
    const skippedIds = new Set(skippedOut.map((r) => r.campaign_id));
    const skipped = [...skippedOut, ...this.placementSkipped().filter((r) => !skippedIds.has(r.campaign_id))];
    try {
      await this.pool.query(
        `UPDATE ai_check_runs SET status = ?, strategies = ?, campaigns = ?, seen = ?, raised = ?, lowered = ?,
                measuring = ?, kept = ?, left_alone = ?, judged_worked = ?, judged_flat = ?, judged_worse = ?,
                headline = ?, finished_at = ? WHERE id = ?`,
        [ok ? 'done' : 'failed', c.strategies, c.campaigns, c.seen, c.raised, c.lowered, c.measuring, c.kept,
         c.left_alone, c.judged_worked, c.judged_flat, c.judged_worse,
         headlineWithContext(c, this.context ? { ...this.context, emptyStrategies: this.emptyStrategies } : null).slice(0, 500), now(), this.id],
      );
      // Separate, so a tenant whose table has not got the columns yet still closes its check.
      await this.pool.query(
        `UPDATE ai_check_runs SET campaigns_in_scope = ?, skipped_campaigns = ? WHERE id = ?`,
        [Math.max(this.inScope.size, c.campaigns), skipped.length ? JSON.stringify(skipped.slice(0, 300)) : null, this.id],
      ).catch(() => null);
      await this.pool.query(`UPDATE ai_check_runs SET holdout = ? WHERE id = ?`, [c.holdout ?? 0, this.id]).catch(() => null);
      await this.pool.query(`UPDATE ai_check_runs SET held = ?, watching = ? WHERE id = ?`, [c.held ?? 0, c.watching ?? 0, this.id]).catch(() => null);
      await this.pool.query(`UPDATE ai_check_runs SET buckets = ? WHERE id = ?`, [JSON.stringify(c.buckets), this.id]).catch(() => null);
      await this.pool.query(`UPDATE ai_check_runs SET placement_raised = ?, placement_lowered = ? WHERE id = ?`, [c.placement_raised ?? 0, c.placement_lowered ?? 0, this.id]).catch(() => null);
      await this.writeNotes();
      await this.writeNotApplied();
    } catch (err) {
      logger.warn(`ai-check: could not close check ${this.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * One `not_applied` row per keyword in the "Did not go through" group, with why, so the report's
   * tab lists them (it only showed a count before, Dec 2026). Refusals carry the keyword from the
   * log row; the rest are named from all_targeting_list. Best-effort.
   */
  private async writeNotApplied(): Promise<void> {
    if (!this.id) return;
    const ids = [...this.partition().bucketOf].filter(([, b]) => b === 'not_applied').map(([id]) => id);
    if (!ids.length) return;
    try {
      const meta = new Map<string, RowDataPacket>();
      const unknown = ids.filter((id) => !this.refusedInfo.has(id));
      for (const part of chunk(unknown, 500)) {
        const [rows] = await this.pool.query<RowDataPacket[]>(
          `SELECT keyword_id, COALESCE(NULLIF(keyword, ''), targeting) AS label, match_type, campaign_id, campaign_name, keyword_bid
             FROM all_targeting_list WHERE marketplace_id = ? AND keyword_id IN (?)`,
          [this.marketplaceId, part],
        );
        for (const r of rows) meta.set(String(r['keyword_id']), r);
      }
      const rows = ids.map((id) => {
        const ref = this.refusedInfo.get(id);
        const m = meta.get(id);
        const info: NoteInfo = ref?.info ?? {
          label: String(m?.['label'] ?? ''), matchType: m?.['match_type'] ?? null,
          campaignId: m?.['campaign_id'] ?? null, campaignName: m?.['campaign_name'] ?? null,
          oldBid: m?.['keyword_bid'] != null ? Number(m['keyword_bid']) : null, newBid: null,
        };
        const reason = notAppliedText({
          refused: ref ? ref.reason : this.refused.has(id) ? '' : null,
          manualHeld: this.manualHeld.has(id), watchHeld: this.watchHeld.has(id),
          raiseNote: this.raiseHeld.get(id) ?? null, cutNote: this.cutHeld.get(id) ?? null,
        });
        const scope = this.scopeOf.get(id);
        return [
          this.id, this.marketplaceId, scope?.adType ?? 'SP', id, info.label.slice(0, 255), info.matchType ?? null,
          info.campaignId ?? null, String(info.campaignName ?? '').slice(0, 255), 'not_applied',
          info.oldBid ?? null, info.newBid ?? null, reason.slice(0, 500), scope?.masterId ?? null, now(),
        ];
      });
      for (const part of chunk(rows, 400)) {
        await this.pool.query(
          `INSERT INTO bid_decisions
             (check_id, marketplace_id, ad_type, entity_id, entity_label, match_type, campaign_id, campaign_name,
              action, old_bid, new_bid, reason, master_rule_id, created_at)
           VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
          part.flat(),
        );
      }
    } catch (err) {
      logger.warn(`ai-check: could not record not-applied rows: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The `held` / `watching` rows (best-effort, like every record here). */
  private async writeNotes(): Promise<void> {
    // Every hold is kept; "watching" rows (spend, no sale yet) only for the biggest spenders,
    // so a large account does not add thousands of rows to a kept-forever table each check.
    // The counts on the run are unaffected (they come from openNotes()).
    const all = this.openNotes();
    const spendOf = (n: Note): number => Number((n.info.metrics as { spend?: number } | undefined)?.spend ?? 0);
    const watching = all.filter(([, n]) => n.action === 'watching')
      .sort((a, b) => spendOf(b[1]) - spendOf(a[1]))
      .slice(0, MAX_WATCHING_ROWS);
    const rows = [...all.filter(([, n]) => n.action !== 'watching'), ...watching];
    if (!this.id || !rows.length) return;
    try {
      for (const part of chunk(rows, 400)) {
        await this.pool.query(
          `INSERT INTO bid_decisions
             (check_id, marketplace_id, ad_type, entity_id, entity_label, match_type, campaign_id, campaign_name,
              action, old_bid, new_bid, reason, metrics, master_rule_id, created_at)
           VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
          part.flatMap(([id, n]) => [
            this.id, this.marketplaceId, n.adType, id, n.info.label.slice(0, 255), n.info.matchType ?? null,
            n.info.campaignId ?? null, String(n.info.campaignName ?? '').slice(0, 255), n.action,
            n.info.oldBid ?? null, n.info.newBid ?? null, n.reason.slice(0, 500),
            n.info.metrics ? JSON.stringify(n.info.metrics) : null, n.masterId, now(),
          ]),
        );
      }
    } catch (err) {
      logger.warn(`ai-check: could not record held/watching rows: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The AI left these alone on purpose; one row each so the seller can see why. */
  async recordHolds(
    scope: MasterScope,
    rows: Array<{ change: PriorChange; action: 'measuring' | 'kept'; reason: string }>,
  ): Promise<void> {
    for (const r of rows) (r.action === 'measuring' ? this.measuring : this.kept).add(r.change.entityId);
    if (!this.id || !rows.length) return;
    try {
      for (const part of chunk(rows, 400)) {
        await this.pool.query(
          `INSERT INTO bid_decisions
             (check_id, marketplace_id, ad_type, entity_id, entity_label, match_type, campaign_id, campaign_name,
              action, old_bid, new_bid, reason, master_rule_id, created_at)
           VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
          part.flatMap(({ change: c, action, reason }) => [
            this.id, this.marketplaceId, scope.adType, c.entityId, c.label.slice(0, 255), c.matchType, c.campaignId,
            c.campaignName.slice(0, 255), action, c.oldBid, c.newBid, reason.slice(0, 500), scope.masterId, now(),
          ]),
        );
      }
    } catch (err) {
      logger.warn(`ai-check: could not record holds: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * A bid change the AI decided on for a comparison-group keyword: not sent to Amazon, kept as
   * what it would have done (action `holdout`), so services/ai-impact.service.ts can compare the
   * changes made with the same decisions left unmade. Never shown to the seller as a change.
   */
  async recordHoldout(
    scope: MasterScope,
    p: {
      keyword_id?: string; keyword_text?: string; match_type?: string; campaign_id?: string; campaign_name?: string;
      old_bid?: number; new_bid?: number; ai_metrics?: Record<string, number>;
    },
  ): Promise<void> {
    const id = String(p.keyword_id ?? '');
    if (!id) return;
    this.holdout.add(id);
    if (!this.id || p.old_bid == null || p.new_bid == null || p.old_bid === p.new_bid) return;
    try {
      await this.pool.query(
        `INSERT INTO bid_decisions
           (check_id, marketplace_id, ad_type, entity_id, entity_label, match_type, campaign_id, campaign_name,
            action, old_bid, new_bid, reason, metrics, master_rule_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [this.id, this.marketplaceId, scope.adType, id, String(p.keyword_text ?? '').slice(0, 255),
         p.match_type ?? null, p.campaign_id ?? null, String(p.campaign_name ?? '').slice(0, 255),
         'holdout', p.old_bid, p.new_bid,
         `Comparison group: the AI would have ${p.new_bid > p.old_bid ? 'raised' : 'lowered'} this bid; left unchanged to measure the AI against.`,
         p.ai_metrics ? JSON.stringify(p.ai_metrics) : null, scope.masterId, now()],
      );
    } catch (err) {
      logger.warn(`ai-check: could not record holdout for ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Called from writeLog when Amazon accepted a bid change made by an AI strategy. */
  async recordChange(
    scope: MasterScope,
    p: {
      keyword_id?: string; keyword_text?: string; match_type?: string; campaign_id?: string; campaign_name?: string;
      old_bid?: number; new_bid?: number; display_change_text?: string; ai_metrics?: Record<string, number>;
    },
  ): Promise<void> {
    const id = String(p.keyword_id ?? '');
    if (!id || p.old_bid == null || p.new_bid == null || p.old_bid === p.new_bid) return;
    const up = p.new_bid > p.old_bid;
    (up ? this.raised : this.lowered).add(id);
    if (!this.id) return;

    const m = p.ai_metrics;
    const facts = m
      ? ` Based on ${m['clicks'] ?? 0} clicks and ${m['orders'] ?? 0} orders` +
        (m['acos'] ? ` at ${m['acos']}% ACoS.` : '.')
      : '';
    const prior = this.prior.get(id);
    const note = prior && (prior.verdict === 'flat' || prior.verdict === 'worse')
      ? ` The change on ${prior.date} did not pay off, so the AI is trying again.`
      : '';
    const reason = `${p.display_change_text ?? (up ? 'Bid raised' : 'Bid lowered')}.${facts}${note}`;

    try {
      await this.pool.query(
        `INSERT INTO bid_decisions
           (check_id, marketplace_id, ad_type, entity_id, entity_label, match_type, campaign_id, campaign_name,
            action, old_bid, new_bid, reason, metrics, master_rule_id, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [this.id, this.marketplaceId, scope.adType, id, String(p.keyword_text ?? '').slice(0, 255),
         p.match_type ?? null, p.campaign_id ?? null, String(p.campaign_name ?? '').slice(0, 255),
         up ? 'raise' : 'lower', p.old_bid, p.new_bid, reason.slice(0, 500),
         m ? JSON.stringify(m) : null, scope.masterId, now()],
      );
    } catch (err) {
      logger.warn(`ai-check: could not record change for ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Writes the verdict on an earlier change, once. True when it was new. */
  async recordOutcome(scope: MasterScope, c: PriorChange, j: Judgement): Promise<boolean> {
    if (j.verdict === 'measuring') return false;
    try {
      const [res] = await this.pool.query<ResultSetHeader>(
        `INSERT IGNORE INTO bid_outcomes
           (marketplace_id, ad_type, entity_id, changed_on, master_rule_id, direction, old_bid, new_bid, verdict,
            acos_before, acos_after, sales_per_day_before, sales_per_day_after, reason, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [this.marketplaceId, scope.adType, c.entityId, c.date, c.masterId, c.direction, c.oldBid, c.newBid,
         j.verdict, j.acosBefore, j.acosAfter, j.salesPerDayBefore, j.salesPerDayAfter, j.reason.slice(0, 500), now()],
      );
      const fresh = res.affectedRows > 0;
      if (fresh) {
        if (j.verdict === 'worked') this.judgedWorked++;
        else if (j.verdict === 'flat') this.judgedFlat++;
        else this.judgedWorse++;
      }
      return fresh;
    } catch {
      return false;
    }
  }
}

/** The latest successful AI bid change per keyword/target, within the lookback. */
async function loadPriorChanges(pool: Pool, scope: MasterScope, scopeIds: string[]): Promise<PriorChange[]> {
  const check = scope.check;
  if (!check.aiMasterIds.length || !scopeIds.length) return [];
  const since = addDaysYmd(scope.windowEnd, -LOOKBACK_DAYS);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, keyword_text, match_type, campaign_id, campaign_name, master_rule_id, old_bid, new_bid,
            LEFT(display_change_text, 20) AS txt, DATE_FORMAT(date, '%Y-%m-%d') AS d
       FROM adv_applied_rule_logs
      WHERE marketplace_id = ? AND status = 'success' AND rule_type = 'bid' AND advertising_type = ?
        AND master_rule_id IN (${check.aiMasterIds.map(() => '?').join(',')})
        AND date >= ? AND keyword_id IS NOT NULL AND keyword_id <> ''
        AND campaign_id IN (${scopeIds.map(() => '?').join(',')})
      ORDER BY date ASC, id ASC`,
    [check.marketplaceId, AD_TYPE_NAME[scope.adType], ...check.aiMasterIds, since, ...scopeIds],
  );
  const last = new Map<string, PriorChange>();
  for (const r of rows) {
    const oldBid = Number(r['old_bid']);
    const newBid = Number(r['new_bid']);
    if (!Number.isFinite(oldBid) || !Number.isFinite(newBid) || oldBid === newBid) continue;
    const entityId = String(r['keyword_id']);
    last.set(entityId, {
      entityId, date: String(r['d']), direction: newBid > oldBid ? 'raise' : 'lower', oldBid, newBid,
      label: String(r['keyword_text'] ?? ''), matchType: String(r['match_type'] ?? ''),
      campaignId: String(r['campaign_id'] ?? ''), campaignName: String(r['campaign_name'] ?? ''),
      masterId: Number(r['master_rule_id']),
      rollback: String(r['txt'] ?? '').startsWith(ROLLBACK_PREFIX),
    });
  }
  return [...last.values()];
}

const EMPTY: WindowStats = { days: 0, clicks: 0, spend: 0, sales: 0, orders: 0 };

/** Most changed ids left out of the campaign-trend query (a NOT IN list). */
const PEER_EXCLUDE_MAX = 3000;

/** Before/after numbers for each change, one query per change date (runs are two days apart). */
async function loadWindows(
  pool: Pool,
  scope: MasterScope,
  changes: PriorChange[],
): Promise<Map<string, { before: WindowStats; after: WindowStats; peer?: PeerTrend }>> {
  const t = REPORT[scope.adType];
  const out = new Map<string, { before: WindowStats; after: WindowStats; peer?: PeerTrend }>();
  const byDate = new Map<string, string[]>();
  for (const c of changes) byDate.set(c.date, [...(byDate.get(c.date) ?? []), c.entityId]);
  const campaignOf = new Map(changes.map((c) => [c.entityId, c.campaignId]));
  // Peers leave out every keyword the AI changed in the lookback, so they show the campaign's
  // own trend. Past PEER_EXCLUDE_MAX ids the list is not sent (peers then include them: weaker).
  const changedIds = [...new Set(changes.map((c) => c.entityId))];
  const exclude = changedIds.length <= PEER_EXCLUDE_MAX ? changedIds : [];

  for (const [date, ids] of byDate) {
    const afterDays = Math.max(0, daysBetweenYmd(date, scope.windowEnd));
    const from = addDaysYmd(date, -COMPARE_WINDOW_DAYS);
    for (const part of chunk(ids, 500)) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT ${t.id} AS id,
                SUM(CASE WHEN report_date < ? THEN clicks ELSE 0 END)          AS b_clicks,
                SUM(CASE WHEN report_date < ? THEN cost ELSE 0 END)            AS b_spend,
                SUM(CASE WHEN report_date < ? THEN ${t.sales} ELSE 0 END)      AS b_sales,
                SUM(CASE WHEN report_date < ? THEN ${t.orders} ELSE 0 END)     AS b_orders,
                SUM(CASE WHEN report_date > ? THEN clicks ELSE 0 END)          AS a_clicks,
                SUM(CASE WHEN report_date > ? THEN cost ELSE 0 END)            AS a_spend,
                SUM(CASE WHEN report_date > ? THEN ${t.sales} ELSE 0 END)      AS a_sales,
                SUM(CASE WHEN report_date > ? THEN ${t.orders} ELSE 0 END)     AS a_orders
           FROM ${t.table}
          WHERE marketplace_id = ? AND ${t.id} IN (${part.map(() => '?').join(',')})
            AND report_date BETWEEN ? AND ?
          GROUP BY ${t.id}`,
        [date, date, date, date, date, date, date, date, scope.check.marketplaceId, ...part, from, scope.windowEnd],
      );
      for (const r of rows) {
        out.set(String(r['id']), {
          before: {
            days: COMPARE_WINDOW_DAYS, clicks: Number(r['b_clicks']) || 0, spend: Number(r['b_spend']) || 0,
            sales: Number(r['b_sales']) || 0, orders: Number(r['b_orders']) || 0,
          },
          after: {
            days: afterDays, clicks: Number(r['a_clicks']) || 0, spend: Number(r['a_spend']) || 0,
            sales: Number(r['a_sales']) || 0, orders: Number(r['a_orders']) || 0,
          },
        });
      }
    }

    // The same windows for the untouched keywords of each campaign, and of the whole account
    // as the fallback when a campaign has too few left (the AI often changes most of them).
    // Best-effort: no peers = no adjustment.
    const campaigns = [...new Set(ids.map((id) => campaignOf.get(id)).filter((c): c is string => !!c))];
    if (!campaigns.length) continue;
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT COALESCE(campaign_id, '') AS cid,
                SUM(CASE WHEN report_date < ? THEN clicks ELSE 0 END)          AS b_clicks,
                SUM(CASE WHEN report_date < ? THEN cost ELSE 0 END)            AS b_spend,
                SUM(CASE WHEN report_date < ? THEN ${t.sales} ELSE 0 END)      AS b_sales,
                SUM(CASE WHEN report_date > ? THEN clicks ELSE 0 END)          AS a_clicks,
                SUM(CASE WHEN report_date > ? THEN cost ELSE 0 END)            AS a_spend,
                SUM(CASE WHEN report_date > ? THEN ${t.sales} ELSE 0 END)      AS a_sales
           FROM ${t.table}
          WHERE marketplace_id = ?
            AND report_date BETWEEN ? AND ?
            ${exclude.length ? `AND (${t.id} IS NULL OR ${t.id} NOT IN (${exclude.map(() => '?').join(',')}))` : ''}
          GROUP BY campaign_id`,
        [date, date, date, date, date, date, scope.check.marketplaceId, from, scope.windowEnd, ...exclude],
      );
      const peers = new Map<string, PeerTrend>();
      const sum = { b: { ...EMPTY, days: COMPARE_WINDOW_DAYS }, a: { ...EMPTY, days: afterDays } };
      for (const r of rows) {
        const b: WindowStats = { days: COMPARE_WINDOW_DAYS, clicks: Number(r['b_clicks']) || 0, spend: Number(r['b_spend']) || 0, sales: Number(r['b_sales']) || 0, orders: 0 };
        const a: WindowStats = { days: afterDays, clicks: Number(r['a_clicks']) || 0, spend: Number(r['a_spend']) || 0, sales: Number(r['a_sales']) || 0, orders: 0 };
        peers.set(String(r['cid']), peerTrend(b, a));
        sum.b.clicks += b.clicks; sum.b.spend += b.spend; sum.b.sales += b.sales;
        sum.a.clicks += a.clicks; sum.a.spend += a.spend; sum.a.sales += a.sales;
      }
      const account: PeerTrend = { ...peerTrend(sum.b, sum.a), scope: 'account' };
      for (const id of ids) {
        const w = out.get(id);
        const own = peers.get(campaignOf.get(id) ?? '');
        const peer: PeerTrend = own && own.salesRatio != null ? { ...own, scope: 'campaign' } : account;
        if (w && (peer.salesRatio != null || peer.acosRatio != null || peer.clicksRatio != null)) w.peer = peer;
      }
    } catch (err) {
      logger.warn(`ai-check: could not read campaign trends for ${date}, judging without them: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}

/**
 * The keywords/targets this master must leave alone this check: changed by the AI recently
 * and either still being measured or already shown to work. Memoised per scope id list —
 * a strategy's tiers all ask the same question over the same campaigns.
 *
 * Fails open: on any error the set is empty and the engine behaves as it did before.
 */
export function aiHoldSet(pool: Pool, scope: MasterScope, scopeIds: string[]): Promise<Set<string>> {
  const key = [...scopeIds].sort().join(',');
  const cached = scope.holds.get(key);
  if (cached) return cached;
  const run = (async (): Promise<Set<string>> => {
    const holds = new Set<string>();
    try {
      scope.check.noteCampaigns(scopeIds);
      const changes = await loadPriorChanges(pool, scope, scopeIds);
      if (!changes.length) return holds;
      const windows = await loadWindows(pool, scope, changes);
      const recorded: Array<{ change: PriorChange; action: 'measuring' | 'kept'; reason: string }> = [];

      for (const c of changes) {
        const daysSince = Math.max(0, daysBetweenYmd(c.date, scope.windowEnd));
        const w = windows.get(c.entityId) ?? { before: EMPTY, after: { ...EMPTY, days: daysSince } };
        const j = judgeChange({
          direction: c.direction, daysSince, before: w.before, after: w.after, targetAcos: scope.targetAcos,
          peer: (w as { peer?: PeerTrend }).peer,
        });
        const plan = planFor(j, daysSince);
        scope.check.prior.set(c.entityId, { ...j, date: c.date, direction: c.direction, oldBid: c.oldBid, newBid: c.newBid, rollback: c.rollback });
        if (j.verdict !== 'measuring') await scope.check.recordOutcome(scope, c, j);
        if (plan.action === 'free') continue;
        // An AI raise that went above the seller's own lower bid is not held: the executor
        // takes it back to that bid (manualCapRestore).
        if (raiseBrokeCeiling(c, scope.check.manualCaps.get(c.entityId))) continue;
        holds.add(c.entityId);
        recorded.push({ change: c, action: plan.action, reason: plan.reason });
      }
      await scope.check.recordHolds(scope, recorded);
    } catch (err) {
      logger.warn(
        `ai-check: could not judge earlier changes for master=${scope.masterId}, acting as before: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
      return new Set<string>();
    }
    return holds;
  })();
  scope.holds.set(key, run);
  return run;
}

/**
 * When the account's last SCHEDULED AI check ran (unix seconds), or null. The one anchor of the
 * account-wide 48-hour cycle (aiCheckDueToday / nextAiCheckAt). Undefined when it cannot be
 * read, so the caller can fall back rather than run every day.
 */
export async function lastScheduledCheckAt(pool: Pool, marketplaceId: string): Promise<number | null | undefined> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND \`trigger\` = 'schedule' AND status = 'done'`,
      [marketplaceId],
    );
    const at = Number(rows[0]?.['at']);
    return at > 0 ? at : null;
  } catch {
    return undefined;
  }
}

/** Runs `load` once per scope and campaign list; fails open (logged). */
function onceFor(scope: MasterScope, kind: string, scopeIds: string[], load: () => Promise<void>): Promise<void> {
  const key = `${kind}|${[...scopeIds].sort().join(',')}`;
  let run = scope.loads.get(key);
  if (!run) {
    run = load().catch((err: unknown) => {
      logger.warn(`ai-check: ${kind} not loaded for master=${scope.masterId}, acting without it: ${err instanceof Error ? err.message : String(err)}`);
    });
    scope.loads.set(key, run);
  }
  return run;
}

/**
 * The seller's own lower bids in these campaigns (History, the last MANUAL_CAP_HOLD_DAYS), into
 * check.manualCaps: the AI never raises above them (utils/ai-raise.util.ts). One query.
 */
export function aiManualCaps(pool: Pool, scope: MasterScope, scopeIds: string[]): Promise<void> {
  if (!scopeIds.length) return Promise.resolve();
  return onceFor(scope, 'manual ceilings', scopeIds, async () => {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT entity_id, old_value, new_value, source, created_at FROM change_events
        WHERE marketplace_id = ? AND field = 'bid' AND created_at >= ?
          AND campaign_id IN (${scopeIds.map(() => '?').join(',')})
        ORDER BY created_at ASC, id ASC`,
      [scope.check.marketplaceId, now() - MANUAL_CAP_HOLD_DAYS * 86_400, ...scopeIds],
    );
    for (const [id, cap] of manualCeilings(rows ?? [])) scope.check.manualCaps.set(id, cap);
    for (const id of manuallyChanged(rows ?? [])) scope.check.manualChanged.add(id);
  });
}

/**
 * The last rollback per keyword in these campaigns (ROLLBACK_HALF_STEP_DAYS), into
 * check.rollbacks: the AI then does not move it the same way for a while (rollbackLimit). One query.
 */
export function aiRollbacks(pool: Pool, scope: MasterScope, scopeIds: string[]): Promise<void> {
  if (!scopeIds.length) return Promise.resolve();
  return onceFor(scope, 'rollbacks', scopeIds, async () => {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, DATE_FORMAT(date, '%Y-%m-%d') AS d, LEFT(display_change_text, 30) AS txt
         FROM adv_applied_rule_logs
        WHERE marketplace_id = ? AND status = 'success' AND rule_type = 'bid'
          AND display_change_text LIKE ? AND date >= ?
          AND keyword_id IS NOT NULL AND keyword_id <> ''
          AND campaign_id IN (${scopeIds.map(() => '?').join(',')})
        ORDER BY date ASC, id ASC`,
      [scope.check.marketplaceId, `${ROLLBACK_PREFIX}%`, addDaysYmd(scope.windowEnd, -ROLLBACK_HALF_STEP_DAYS), ...scopeIds],
    );
    const today = ymd(new Date());
    for (const r of rows ?? []) {
      const undid = String(r['txt'] ?? '').slice(ROLLBACK_PREFIX.length).startsWith('cut') ? 'lower' : 'raise';
      scope.check.rollbacks.set(String(r['keyword_id']), { undid, daysAgo: Math.max(0, daysBetweenYmd(String(r['d']), today)) });
    }
  });
}

/** Whether AI raises are stopped for this marketplace (check.raisesStopped). One query, fails open. */
export function aiRaisesStopped(pool: Pool, scope: MasterScope): Promise<void> {
  return onceFor(scope, 'raises stopped', [], async () => {
    scope.check.raisesStopped = await autopilotRepository.raisesStopped(pool, scope.check.marketplaceId);
  });
}

/** Days of sales and orders the expected order value is read from. */
export const ORDER_VALUE_DAYS = 60;

/**
 * Expected value of one order, for the allowed cost per order: the product's average selling
 * price when an SP ad group advertises one product (orders report), else the campaign's ad
 * sales per order, else the account's. Into scope.orderValue.
 */
export function aiOrderValues(pool: Pool, scope: MasterScope, scopeIds: string[]): Promise<void> {
  if (!scopeIds.length) return Promise.resolve();
  return onceFor(scope, 'order values', scopeIds, async () => {
    const t = REPORT[scope.adType];
    const mkt = scope.check.marketplaceId;
    const from = addDaysYmd(scope.windowEnd, -ORDER_VALUE_DAYS);
    const marks = scopeIds.map(() => '?').join(',');
    const [camp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, SUM(${t.sales}) AS s, SUM(${t.orders}) AS o FROM ${t.table}
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND campaign_id IN (${marks})
        GROUP BY campaign_id`,
      [mkt, from, scope.windowEnd, ...scopeIds],
    );
    for (const r of camp ?? []) {
      const o = Number(r['o']) || 0;
      if (o > 0) scope.orderValue.byCampaign.set(String(r['campaign_id']), (Number(r['s']) || 0) / o);
    }
    if (scope.orderValue.account == null) {
      const [acc] = await pool.query<RowDataPacket[]>(
        `SELECT SUM(${t.sales}) AS s, SUM(${t.orders}) AS o, SUM(clicks) AS c FROM ${t.table} WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`,
        [mkt, from, scope.windowEnd],
      );
      const o = Number(acc?.[0]?.['o']) || 0;
      const c = Number(acc?.[0]?.['c']) || 0;
      if (o > 0) scope.orderValue.account = (Number(acc?.[0]?.['s']) || 0) / o;
      if (c > 0) scope.cvr = o / c;
    }
    if (scope.adType !== 'SP') return;
    const [groups] = await pool.query<RowDataPacket[]>(
      `SELECT ad_group_id, COUNT(DISTINCT advertised_asin) AS n, MAX(advertised_asin) AS asin
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND campaign_id IN (${marks})
          AND advertised_asin IS NOT NULL AND advertised_asin <> ''
        GROUP BY ad_group_id`,
      [mkt, from, scope.windowEnd, ...scopeIds],
    );
    const single = (groups ?? []).filter((g) => Number(g['n']) === 1 && g['ad_group_id']);
    if (!single.length) return;
    const prices = await loadAveragePriceByAsin(pool, mkt, [...new Set(single.map((g) => String(g['asin']).toUpperCase()))], from, scope.windowEnd);
    for (const g of single) {
      const p = prices.get(String(g['asin']).toUpperCase());
      if (p != null && p > 0) scope.orderValue.byAdGroup.set(String(g['ad_group_id']), p);
    }
  });
}

/** The expected order value for one keyword (see aiOrderValues), or null. */
export function orderValueFor(scope: MasterScope, adGroupId: string | null | undefined, campaignId: string | null | undefined): number | null {
  const v = scope.orderValue;
  return (adGroupId ? v.byAdGroup.get(String(adGroupId)) : undefined)
    ?? (campaignId ? v.byCampaign.get(String(campaignId)) : undefined)
    ?? v.account;
}

/**
 * ai-activity.service.ts
 *
 * Read side of the AI's 48-hour check: what the seller-facing "AI is working" screens show.
 * Every figure comes from a row written by ai-check.service.ts; nothing is estimated or
 * invented, and a seller whose AI has not run yet gets an honest "not yet", never a number.
 */

import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { aiCheckSchemaService } from './user-db-migration.service.js';
import {
  CHECK_EVERY_DAYS, INCONCLUSIVE_SQL, LEGACY_ROW_BUCKETS_SQL, MIN_VERDICTS_FOR_RATE,
  bucketsOfRun, checkLine, nextAiCheckAt, resultsLine, successRate,
  type CheckBuckets, type LegacyRowBuckets,
} from '../utils/ai-check.util.js';
import { lastScheduledCheckAt, loadKeywordLocks } from './ai-check.service.js';
import { autopilotInsightsService } from './autopilot-insights.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { autopilotApprovalService } from './autopilot-approval.service.js';
import type { ApprovalWaiting } from '../utils/autopilot-approval.util.js';
import { autoSources, dayCountsOf, dayCountsSql, movedTermsLine } from '../utils/change-day-counts.util.js';
import { aiImpactService } from './ai-impact.service.js';
import { logger } from '../utils/logger.js';
import { nowSec } from '../utils/time.util.js';

const ready = new Map<string, Promise<void>>();

/** Creates the AI tables on this tenant once per process; never fails the caller. */
export function ensureAiTables(dbName: string): Promise<void> {
  let run = ready.get(dbName);
  if (!run) {
    run = aiCheckSchemaService.ensureForTenant(dbName).catch((err: unknown) => {
      ready.delete(dbName);
      logger.warn(`ai-activity: tables not ready for ${dbName} - ${(err as Error).message}`);
    });
    ready.set(dbName, run);
  }
  return run;
}

export interface CheckSummary {
  id: number;
  at: number;
  trigger: 'schedule' | 'manual';
  strategies: number;
  campaigns: number;
  /** Campaigns the checked strategies hold (0 on checks from before this was recorded). */
  campaigns_in_scope: number;
  /** In scope but not looked at, with the reason. */
  skipped_campaigns: Array<{ campaign_id: string; campaign_name: string | null; reason: string }>;
  seen: number;
  raised: number;
  lowered: number;
  measuring: number;
  kept: number;
  left_alone: number;
  /** Changes held back, with a reason row each (0 on checks from before this was recorded). */
  held: number;
  /** Spend and no sale yet, not acted on, with a reason row each. */
  watching: number;
  judged_worked: number;
  judged_flat: number;
  judged_worse: number;
  headline: string | null;
  /** Every checked keyword in exactly one group; `buckets.total` is the number checked. */
  buckets: CheckBuckets;
  /**
   * False for checks stored before the groups were recorded: their groups are rebuilt
   * (bucketsOfRun) and their headline uses the old, overlapping groups, so it is not shown.
   */
  groups_recorded: boolean;
}

export interface AiSummary {
  /** At least one AI strategy (or Autopilot) is switched on for this marketplace. */
  active: boolean;
  active_strategies: number;
  /** Autopilot is set up and running (Do it for me / Ask me first, not paused) for this marketplace. */
  autopilot_on: boolean;
  /** A check is running right now. */
  running: boolean;
  last_check: CheckSummary | null;
  /** Unix seconds of the next scheduled check; null when nothing is scheduled. */
  next_check_at: number | null;
  /** A scheduled check is more than a day late (none finished in CHECK_EVERY_DAYS + 1 days). */
  overdue: boolean;
  /** The newest check that did not finish, when it is newer than the last finished one. */
  last_failed_at: number | null;
  total_checks: number;
  /** Verdicts on earlier changes, all time. `worked` over the three is the seller's success rate. */
  outcomes: { worked: number; flat: number; worse: number };
  /** What an "Ask me first" seller has waiting for their OK (plan, monthly budget step); null = nothing. */
  approval: ApprovalWaiting | null;
}

export interface DecisionRow {
  id: number;
  action: 'raise' | 'lower' | 'measuring' | 'kept' | 'held' | 'watching' | 'not_applied';
  entity_id: string;
  label: string;
  match_type: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  old_bid: number | null;
  new_bid: number | null;
  reason: string | null;
}

const RUNNING_STALE_SECONDS = 2 * 3600;
const DAY = 86_400;

export interface TimelineItem {
  at: number;
  /** `moved`: selling search terms moved from automatic to manual campaigns (not waste). */
  kind: 'check' | 'results' | 'found' | 'blocked' | 'moved' | 'failed';
  title: string;
  check_id: number | null;
}

/**
 * What the AI has done across the whole account, for the screens a seller sees when they are
 * about to lose it: the trial banner, the locked screen, the cancel dialog and the emails.
 * `has_ai` is false until a real check has run, and every screen then says nothing about the AI.
 */
export interface Retention {
  has_ai: boolean;
  marketplace_id: string | null;
  currency: string;
  /** Keywords/targets in the most recent check of each marketplace, summed. */
  keywords_managed: number;
  checks: number;
  decisions: number;
  saved: { amount: number; terms: number };
  found: { count: number; sales_since: number };
  success: { worked: number; total: number; rate: number | null };
  since: number | null;
}

export interface Scoreboard {
  currency: string;
  /** Spend the blocked search terms had cost in the 30 days before they were blocked. */
  saved: { amount: number; terms: number };
  /** Keywords the AI added, and the sales they have made since. */
  found: { count: number; sales_since: number };
  /** Before/after totals around the day the AI first made a change; null until there is enough data. */
  performance: Awaited<ReturnType<typeof autopilotInsightsService.outcomes>>['performance'];
  checks: number;
  /** Bid changes the AI made across all checks. */
  decisions: number;
  /** `too_few`: changes with too few clicks to judge, left out of `total` and `rate`. */
  success: { worked: number; flat: number; worse: number; too_few: number; total: number; rate: number | null; min_needed: number };
  since: number | null;
}

/**
 * For a check stored before `ai_check_runs.buckets`: its keywords' groups from the rows, so a
 * keyword with two rows (two strategies) is counted once. Null when the row has its groups or
 * the read fails (bucketsOfRun then uses the columns as they are).
 */
async function legacyRowBuckets(pool: Pool, r: RowDataPacket | undefined): Promise<LegacyRowBuckets | null> {
  if (!r || r['buckets']) return null;
  try {
    const [rows] = await pool.query<RowDataPacket[]>(LEGACY_ROW_BUCKETS_SQL, [Number(r['id'])]);
    const by: Record<string, number> = {};
    for (const x of rows) by[String(x['bucket'])] = Number(x['n']) || 0;
    return { raised: by['raised'] ?? 0, lowered: by['lowered'] ?? 0, kept: by['kept'] ?? 0, measuring: by['measuring'] ?? 0, held: by['held'] ?? 0 };
  } catch {
    return null;
  }
}

/** Group of a bid_decisions action, in CHECK_BUCKET_ORDER (holdout rows are never shown). */
const ACTION_RANK: Record<string, number> = { raise: 0, lower: 1, kept: 2, measuring: 3, held: 6, watching: 7, not_applied: 8 };

/**
 * One row per keyword, the one of its group (CHECK_BUCKET_ORDER): a keyword measuring for one
 * strategy and raised by another is listed under Raised only, as it is counted.
 */
export function onePerKeyword(rows: DecisionRow[]): DecisionRow[] {
  const best = new Map<string, DecisionRow>();
  for (const d of rows) {
    const cur = best.get(d.entity_id);
    if (!cur || (ACTION_RANK[d.action] ?? 9) < (ACTION_RANK[cur.action] ?? 9)) best.set(d.entity_id, d);
  }
  return rows.filter((d) => best.get(d.entity_id) === d);
}

function toCheck(r: RowDataPacket, legacy?: LegacyRowBuckets | null): CheckSummary {
  const n = (k: string): number => Number(r[k]) || 0;
  return {
    id: n('id'), at: n('created_at'), trigger: r['trigger'] === 'manual' ? 'manual' : 'schedule',
    strategies: n('strategies'), campaigns: n('campaigns'),
    campaigns_in_scope: n('campaigns_in_scope'),
    skipped_campaigns: (() => {
      try { const v = JSON.parse(String(r['skipped_campaigns'] ?? '[]')); return Array.isArray(v) ? v : []; } catch { return []; }
    })(),
    seen: n('seen'), raised: n('raised'),
    lowered: n('lowered'), measuring: n('measuring'), kept: n('kept'), left_alone: n('left_alone'),
    held: n('held'), watching: n('watching'),
    judged_worked: n('judged_worked'), judged_flat: n('judged_flat'), judged_worse: n('judged_worse'),
    headline: r['headline'] ? String(r['headline']) : null,
    buckets: bucketsOfRun(r, legacy),
    groups_recorded: Boolean(r['buckets']),
  };
}

/**
 * Verdict counts for the success rate. A "flat" that only means too few clicks to tell (judgeChange:
 * "Only N clicks in ...") is counted apart as `too_few`: it says nothing about whether the AI was
 * right, and counting it as a failure pulled low-traffic accounts' rates down for no reason.
 */
const VERDICT_COUNTS_SQL =
  `SELECT CASE WHEN ${INCONCLUSIVE_SQL} THEN 'too_few' ELSE verdict END AS verdict_group,
          COUNT(*) AS n
     FROM bid_outcomes WHERE marketplace_id = ? GROUP BY verdict_group`;

export const aiActivityService = {
  /**
   * "Check now": every active AI strategy is checked right away and the result lands as a
   * normal AI Check Report (a manual check, which does not move the 48-hour cycle). The
   * Autopilot button used to only re-plan strategies, so the report kept its old date.
   */
  async checkNow(userId: string, dbName: string, marketplaceId: string): Promise<{ started: boolean; reason?: 'running' | 'none'; message: string }> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const [[active], [running]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM master_rule_data
          WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY' AND rule_status = 'ACTIVE' AND deleted_at IS NULL`, [marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs
          WHERE marketplace_id = ? AND status = 'running' AND created_at >= UNIX_TIMESTAMP() - ?`, [marketplaceId, RUNNING_STALE_SECONDS]),
    ]);
    if (!(Number(active[0]?.['n']) > 0)) return { started: false, reason: 'none', message: 'No AI strategy is switched on, so there is nothing to check.' };
    if (Number(running[0]?.['n']) > 0) return { started: false, reason: 'running', message: 'The AI is already checking your account. The report updates when it finishes.' };
    const { ruleEvaluationQueue } = await import('../lib/queue.js');
    // One per account per two minutes, so a double click does not run it twice.
    const slot = Math.floor(Date.now() / 120_000);
    await ruleEvaluationQueue.add('ai-check-now',
      { userId, dbName, marketplaceId, mode: 'live', aiCheckNow: true },
      { jobId: `ai-check-now-${userId}-${marketplaceId}-${slot}` });
    return { started: true, message: 'The AI is checking your account now. The AI Check Report updates in a few minutes.' };
  },

  async summary(dbName: string, marketplaceId: string): Promise<AiSummary> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const [masters, last, running, total, outcomes] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n
           FROM master_rule_data
          WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY' AND rule_status = 'ACTIVE' AND deleted_at IS NULL`,
        [marketplaceId]),
      // The report card shows the last REAL check: a scheduled one, or a manual one that
      // looked at something. Applying a strategy runs it once on its own campaigns, and for
      // brand-new campaigns that run sees nothing; it used to replace a full check of
      // 2,470 keywords on the card with four zeros (That Mouse, 28 Oct).
      pool.query<RowDataPacket[]>(
        `SELECT * FROM ai_check_runs
          WHERE marketplace_id = ? AND status = 'done' AND (\`trigger\` = 'schedule' OR seen > 0)
          ORDER BY id DESC LIMIT 1`,
        [marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs
          WHERE marketplace_id = ? AND status = 'running' AND created_at >= UNIX_TIMESTAMP() - ?`,
        [marketplaceId, RUNNING_STALE_SECONDS]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId]),
      pool.query<RowDataPacket[]>(
        VERDICT_COUNTS_SQL, [marketplaceId]),
    ]).catch((err: unknown) => {
      logger.warn(`ai-activity: summary read failed for ${dbName} - ${(err as Error).message}`);
      return [[[{ n: 0 }]], [[]], [[{ n: 0 }]], [[{ n: 0 }]], [[]]] as unknown as Array<[RowDataPacket[]]>;
    });

    const active = Number(masters[0][0]?.['n']) || 0;
    const lastRow = last[0][0];
    const lastCheck = lastRow ? toCheck(lastRow, await legacyRowBuckets(pool, lastRow)) : null;
    // The account's one cycle (nextAiCheckAt), the same date on every screen. It used to be the
    // earliest of the strategies' own due dates, so one stale strategy made the header say
    // "due now" while the Autopilot page named a day a week away.
    const anchor = await lastScheduledCheckAt(pool, marketplaceId);
    const nowS = Math.floor(Date.now() / 1000);
    const nextAt = nextAiCheckAt(anchor ?? null, nowS);
    // A missed or failed check must be visible, not a quiet gap (That Mouse, 26 Oct). The
    // cycle retries by itself: an unfinished check leaves the account due on the next daily run.
    // A full manual check (Check now, or one that looked at keywords) also proves the AI is
    // running: after a gated stretch the cycle anchor stays old until the next scheduled run,
    // and the header stayed amber although the AI had just checked (That Mouse, 21 Dec).
    const lastRanAt = Math.max(anchor ?? 0, lastCheck?.at ?? 0);
    const overdue = active > 0 && !!anchor && nowS - lastRanAt > (CHECK_EVERY_DAYS + 1) * 86_400;
    const [failedRows] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND status = 'failed'`, [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const failedAt = Number(failedRows[0]?.['at']) || null;
    const lastFailedAt = failedAt && (!lastCheck || failedAt > lastCheck.at) ? failedAt : null;

    const by: Record<string, number> = {};
    for (const r of outcomes[0]) by[String(r['verdict_group'])] = Number(r['n']) || 0;
    // The header pill names Autopilot as off in its tooltip (and says "inactive" only when no AI
    // strategy is on either); an unreadable setting reads as not set up.
    const ap = await autopilotRepository.getSettings(dbName, marketplaceId).catch(() => null);
    const autopilotOn = (ap?.mode === 'auto' || ap?.mode === 'suggest') && ap.paused_at == null;
    const approval = ap?.mode === 'suggest' ? await autopilotApprovalService.waiting(dbName, marketplaceId) : null;

    return {
      active: active > 0,
      active_strategies: active,
      autopilot_on: autopilotOn,
      running: (Number(running[0][0]?.['n']) || 0) > 0,
      last_check: lastCheck,
      next_check_at: active > 0 ? nextAt : null,
      overdue,
      last_failed_at: lastFailedAt,
      total_checks: Number(total[0][0]?.['n']) || 0,
      outcomes: { worked: by['worked'] ?? 0, flat: by['flat'] ?? 0, worse: by['worse'] ?? 0 },
      approval,
    };
  },

  async checks(dbName: string, marketplaceId: string, limit: number): Promise<CheckSummary[]> {
    await ensureAiTables(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT * FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done' ORDER BY id DESC LIMIT ?`,
      [marketplaceId, Math.min(Math.max(limit, 1), 60)],
    ).catch(() => [[] as RowDataPacket[]]);
    return rows.map((r) => toCheck(r));
  },

  async check(dbName: string, marketplaceId: string, id: number): Promise<{ check: CheckSummary; decisions: DecisionRow[] } | null> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const [runs] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM ai_check_runs WHERE id = ? AND marketplace_id = ?`, [id, marketplaceId],
    ).catch(() => [[] as RowDataPacket[]]);
    if (!runs[0]) return null;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, action, entity_id, entity_label, match_type, campaign_id, campaign_name, old_bid, new_bid, reason
         FROM bid_decisions WHERE check_id = ? AND action <> 'holdout' ORDER BY FIELD(action,'raise','lower','held','watching','kept','measuring','not_applied'), id LIMIT 2000`,
      [id],
    ).catch(() => [[] as RowDataPacket[]]);
    return { check: toCheck(runs[0], await legacyRowBuckets(pool, runs[0])), decisions: onePerKeyword(rows.map(toDecision)) };
  },

  /** The AI's diary, newest first: its checks, results coming in, and what it found or blocked. */
  async timeline(dbName: string, marketplaceId: string, limit: number): Promise<TimelineItem[]> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const lim = Math.min(Math.max(limit, 1), 100);
    const since = Math.floor(Date.now() / 1000) - 90 * DAY;
    const empty = [[] as RowDataPacket[]] as unknown as [RowDataPacket[]];
    const [checks, total, results, found, failed] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT * FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done' ORDER BY id DESC LIMIT ?`, [marketplaceId, lim]).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId]).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT DATE(FROM_UNIXTIME(created_at)) AS d, MAX(created_at) AS at,
                SUM(verdict = 'worked') AS worked, SUM(verdict = 'flat') AS flat, SUM(verdict = 'worse') AS worse
           FROM bid_outcomes WHERE marketplace_id = ? AND created_at >= ?
          GROUP BY DATE(FROM_UNIXTIME(created_at)) ORDER BY d DESC LIMIT ?`, [marketplaceId, since, lim]).catch(() => empty),
      // Each line carries the time of ITS rows (added_at / blocked_at / moved_at), not the day's
      // last change: a 06:21 block used to show at 12:21, the time of that day's bid check.
      pool.query<RowDataPacket[]>(
        `SELECT DATE(FROM_UNIXTIME(ce.created_at)) AS d, ${dayCountsSql('ce')}
           FROM change_events ce WHERE ce.marketplace_id = ? AND ${autoSources('ce')} AND ce.created_at >= ?
             AND ce.field = 'created'
          GROUP BY DATE(FROM_UNIXTIME(ce.created_at)) ORDER BY d DESC LIMIT ?`, [marketplaceId, since, lim]).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT created_at, \`trigger\` FROM ai_check_runs WHERE marketplace_id = ? AND status = 'failed' AND created_at >= ?
          ORDER BY id DESC LIMIT ?`, [marketplaceId, since, lim]).catch(() => empty),
    ]);

    const items: TimelineItem[] = [];
    for (const r of failed[0]) {
      items.push({
        at: Number(r['created_at']), kind: 'failed', check_id: null,
        title: r['trigger'] === 'manual'
          ? 'The check you started did not finish. Nothing was changed; press Check now to try again.'
          : 'The AI check did not finish. Nothing was changed; it runs again with the next daily run.',
      });
    }
    const n = Number(total[0][0]?.['n']) || 0;
    checks[0].forEach((r, i) => {
      const num = (k: string): number => Number(r[k]) || 0;
      items.push({
        at: num('created_at'), kind: 'check', check_id: num('id'),
        title: checkLine({
          n: n - i, seen: num('seen'), raised: num('raised'), lowered: num('lowered'),
          measuring: num('measuring'), kept: num('kept'), left_alone: num('left_alone'),
        }),
      });
    });
    for (const r of results[0]) {
      const o = { worked: Number(r['worked']) || 0, flat: Number(r['flat']) || 0, worse: Number(r['worse']) || 0 };
      if (o.worked + o.flat + o.worse > 0) items.push({ at: Number(r['at']), kind: 'results', check_id: null, title: resultsLine(o) });
    }
    for (const r of found[0]) {
      const c = dayCountsOf(r);
      const at = (k: string): number => Number(r[k]) || 0;
      if (c.added) items.push({ at: at('added_at'), kind: 'found', check_id: null, title: `Found ${c.added} new profitable keyword${c.added === 1 ? '' : 's'} and added ${c.added === 1 ? 'it' : 'them'} to your campaigns.` });
      if (c.moved) items.push({ at: at('moved_at'), kind: 'moved', check_id: null, title: movedTermsLine(c.moved) });
      if (c.blocked) items.push({ at: at('blocked_at'), kind: 'blocked', check_id: null, title: `Blocked ${c.blocked} search term${c.blocked === 1 ? '' : 's'} that kept spending without selling.` });
    }
    return items.sort((a, b) => b.at - a.at).slice(0, lim);
  },

  /** The money-and-results card: all figures from earlier checks, change history and reports. */
  async scoreboard(dbName: string, marketplaceId: string): Promise<Scoreboard> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const empty = [[] as RowDataPacket[]] as unknown as [RowDataPacket[]];
    const [outcomes, checks, decisions, verdicts] = await Promise.all([
      autopilotInsightsService.outcomes(dbName, marketplaceId),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n, MIN(created_at) AS first FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId]).catch(() => empty),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM bid_decisions WHERE marketplace_id = ? AND action IN ('raise','lower')`, [marketplaceId]).catch(() => empty),
      pool.query<RowDataPacket[]>(
        VERDICT_COUNTS_SQL, [marketplaceId]).catch(() => empty),
    ]);
    const by: Record<string, number> = {};
    for (const r of verdicts[0]) by[String(r['verdict_group'])] = Number(r['n']) || 0;
    const v = { worked: by['worked'] ?? 0, flat: by['flat'] ?? 0, worse: by['worse'] ?? 0 };
    const sr = successRate(v);
    const tooFew = by['too_few'] ?? 0;
    return {
      currency: outcomes.currency,
      saved: { amount: outcomes.wasted_spend_stopped.amount, terms: outcomes.wasted_spend_stopped.terms },
      found: { count: outcomes.keywords_found.count, sales_since: outcomes.keywords_found.sales_since },
      performance: outcomes.performance,
      checks: Number(checks[0][0]?.['n']) || 0,
      decisions: Number(decisions[0][0]?.['n']) || 0,
      success: { ...v, too_few: tooFew, total: sr.total, rate: sr.rate, min_needed: MIN_VERDICTS_FOR_RATE },
      since: Number(checks[0][0]?.['first']) || null,
    };
  },

  /** Whole-account AI results, read-only and cheap enough for a locked screen. */
  async retention(dbName: string): Promise<Retention> {
    await ensureAiTables(dbName);
    const none: Retention = {
      has_ai: false, marketplace_id: null, currency: '$', keywords_managed: 0, checks: 0, decisions: 0,
      saved: { amount: 0, terms: 0 }, found: { count: 0, sales_since: 0 },
      success: { worked: 0, total: 0, rate: null }, since: null,
    };
    try {
      const pool = getTenantPool(dbName);
      const [perMarket] = await pool.query<RowDataPacket[]>(
        `SELECT marketplace_id, COUNT(*) AS n, MIN(created_at) AS first, MAX(id) AS last_id
           FROM ai_check_runs WHERE status = 'done' GROUP BY marketplace_id`);
      if (!perMarket.length) return none;
      const top = [...perMarket].sort((a, b) => Number(b['n']) - Number(a['n']))[0]!;
      const lastIds = perMarket.map((r) => Number(r['last_id']));
      const [seen] = await pool.query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(seen), 0) AS n FROM ai_check_runs WHERE id IN (${lastIds.map(() => '?').join(',')})`, lastIds);
      const board = await this.scoreboard(dbName, String(top['marketplace_id']));
      return {
        has_ai: true,
        marketplace_id: String(top['marketplace_id']),
        currency: board.currency,
        keywords_managed: Number(seen[0]?.['n']) || 0,
        checks: perMarket.reduce((a, r) => a + Number(r['n']), 0),
        decisions: board.decisions,
        saved: board.saved,
        found: board.found,
        success: { worked: board.success.worked, total: board.success.total, rate: board.success.rate },
        since: Math.min(...perMarket.map((r) => Number(r['first']))) || null,
      };
    } catch (err) {
      logger.warn(`ai-activity: retention read failed for ${dbName} - ${(err as Error).message}`);
      return none;
    }
  },

  /** The latest decision per keyword/target, for the badge on the keyword tables. */
  async entities(dbName: string, marketplaceId: string, ids: string[]): Promise<{
    last_check_at: number | null;
    decisions: Record<string, Pick<DecisionRow, 'action' | 'old_bid' | 'new_bid' | 'reason'> & { at: number }>;
    /** Of the asked ids, the ones the seller locked. */
    locked: string[];
  }> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const clean = [...new Set(ids.map(String).filter(Boolean))].slice(0, 500);
    const [last] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]]);
    const decisions: Record<string, Pick<DecisionRow, 'action' | 'old_bid' | 'new_bid' | 'reason'> & { at: number }> = {};
    if (clean.length) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT d.entity_id, d.action, d.old_bid, d.new_bid, d.reason, d.created_at
           FROM bid_decisions d
           JOIN (SELECT entity_id, MAX(id) AS mid FROM bid_decisions
                  WHERE marketplace_id = ? AND entity_id IN (${clean.map(() => '?').join(',')}) AND action IN ('raise','lower','measuring','kept')
                  GROUP BY entity_id) x ON x.mid = d.id`,
        [marketplaceId, ...clean],
      ).catch(() => [[] as RowDataPacket[]]);
      for (const r of rows) {
        decisions[String(r['entity_id'])] = {
          action: r['action'] as DecisionRow['action'], old_bid: r['old_bid'] == null ? null : Number(r['old_bid']),
          new_bid: r['new_bid'] == null ? null : Number(r['new_bid']), reason: r['reason'] ? String(r['reason']) : null,
          at: Number(r['created_at']) || 0,
        };
      }
    }
    const locks = await loadKeywordLocks(pool, marketplaceId);
    return { last_check_at: Number(last[0]?.['at']) || null, decisions, locked: clean.filter((id) => locks.has(id)) };
  },

  /** Lock (or unlock) keywords/targets: a locked one is never changed by the AI. */
  async setLocks(dbName: string, marketplaceId: string, ids: string[], locked: boolean, userId: number, adType?: string | null): Promise<{ locked: string[] }> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const clean = [...new Set(ids.map(String).filter((v) => /^[A-Za-z0-9_-]{1,64}$/.test(v)))].slice(0, 500);
    if (clean.length) {
      if (locked) {
        const t = adType && ['SP', 'SB', 'SD'].includes(adType) ? adType : null;
        await pool.query(
          `INSERT IGNORE INTO ai_keyword_locks (marketplace_id, entity_id, ad_type, locked_by, created_at) VALUES ${clean.map(() => '(?, ?, ?, ?, ?)').join(',')}`,
          clean.flatMap((id) => [marketplaceId, id, t, userId, nowSec()]));
      } else {
        await pool.query(
          `DELETE FROM ai_keyword_locks WHERE marketplace_id = ? AND entity_id IN (${clean.map(() => '?').join(',')})`,
          [marketplaceId, ...clean]);
      }
    }
    const locks = await loadKeywordLocks(pool, marketplaceId);
    return { locked: clean.filter((id) => locks.has(id)) };
  },

  /** The account's AI switches (ai_settings): the comparison group on or off. */
  async settings(dbName: string, marketplaceId: string): Promise<{ holdout_enabled: boolean }> {
    await ensureAiTables(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      'SELECT holdout_off FROM ai_settings WHERE marketplace_id = ?', [marketplaceId]);
    return { holdout_enabled: Number(rows[0]?.['holdout_off']) !== 1 };
  },

  async saveSettings(dbName: string, marketplaceId: string, s: { holdout_enabled: boolean }): Promise<{ holdout_enabled: boolean }> {
    await ensureAiTables(dbName);
    await getTenantPool(dbName).query(
      `INSERT INTO ai_settings (marketplace_id, holdout_off, updated_at) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE holdout_off = VALUES(holdout_off), updated_at = VALUES(updated_at)`,
      [marketplaceId, s.holdout_enabled ? 0 : 1, nowSec()]);
    aiImpactService.forget(dbName, marketplaceId);
    return this.settings(dbName, marketplaceId);
  },
};

function toDecision(r: RowDataPacket): DecisionRow {
  return {
    id: Number(r['id']), action: r['action'] as DecisionRow['action'], entity_id: String(r['entity_id']),
    label: String(r['entity_label'] ?? ''), match_type: r['match_type'] ? String(r['match_type']) : null,
    campaign_id: r['campaign_id'] ? String(r['campaign_id']) : null,
    campaign_name: r['campaign_name'] ? String(r['campaign_name']) : null,
    old_bid: r['old_bid'] == null ? null : Number(r['old_bid']),
    new_bid: r['new_bid'] == null ? null : Number(r['new_bid']),
    reason: r['reason'] ? String(r['reason']) : null,
  };
}

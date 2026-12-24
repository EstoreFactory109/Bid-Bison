/**
 * autopilot-insights.service.ts
 *
 * Everything the Autopilot page READS to answer a seller's four questions:
 *
 *   status    "Is it on? Is it doing anything?"         → one sentence, one colour
 *   kpis      "How are my ads doing?"                   → five numbers with arrows
 *   outcomes  "What has it done for me?"                → wins, in money where we can
 *   timeline  "What was started, and what was done?"    → a diary, newest first
 *
 * Read-only. Nothing here changes an account.
 *
 * UNITS: money is the marketplace's own currency; ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { autopilotRepository, type AutopilotPlanRow } from '../repositories/autopilot.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { changeHistoryService } from './change-history.service.js';
import { flattenBuckets, sumKpi, NO_DATA_ERROR } from './autopilot.service.js';
import { budgetPacerService } from './budget-pacer.service.js';
import { planAwaitsApproval, whileWaitingText, type WhileWaiting } from '../utils/autopilot-approval.util.js';
import { autopilotApprovalService } from './autopilot-approval.service.js';
import { daysWithData, hasCoverage, latestReportDate } from './strategy-insights.service.js';
import { jitterDay, jitterMinute } from './scheduler.service.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { nextAiCheckAt } from '../utils/ai-check.util.js';
import { lastScheduledCheckAt } from './ai-check.service.js';
import { isBreakerPause, monthKeyOf, safetyClearsAt, safetyMarkOf } from '../utils/autopilot-guard.util.js';
import type { AutopilotSettings } from '../types/autopilot.types.js';
import { ymd } from '../utils/time.util.js';
import { round2 as r2 } from '../utils/number.util.js';
import { HARVEST_NO_DESTINATION_KIND, noDestinationMessage, exactTermSql, movedTermBlockSql } from '../utils/harvest-log.util.js';
import { autoSources, dayCountsOf, dayCountsSql, plural, type DayCounts } from '../utils/change-day-counts.util.js';

const DAY = 86_400;

// ─── status ───────────────────────────────────────────────────────────────────

export type AutopilotState =
  | 'not_available' | 'off' | 'paused' | 'starting' | 'waiting_data'
  | 'needs_approval' | 'running' | 'nothing_to_do' | 'failed';

export interface StatusInput {
  platformEnabled: boolean;
  settings: AutopilotSettings | null;
  latestPlan: Pick<AutopilotPlanRow, 'id' | 'status' | 'error' | 'created_at'> | null;
  activeStrategies: number;
  dataProgress: { done: number; total: number } | null;
  changesSoFar: number;
  /** The weekly strategy review (the planner). */
  nextCheckAt: number | null;
  /** The account's next 48-hour AI bid check (nextAiCheckAt). */
  nextAiCheckAt?: number | null;
  /** Ask me first: what Autopilot does while the plan waits (autopilotApprovalService.whileWaiting). */
  whileWaiting?: WhileWaiting | null;
  now: number;
}

export interface AutopilotStatus {
  state: AutopilotState;
  /** green | orange | blue | grey | red — the dot colour. */
  tone: 'green' | 'orange' | 'blue' | 'grey' | 'red';
  title: string;
  detail: string | null;
  plan_id: number | null;
  last_checked_at: number | null;
  next_check_at: number | null;
  changes_so_far: number;
  data_progress: { done: number; total: number } | null;
  started_at: number | null;
  /** Autopilot's safety check, while it holds raises back or keeps Autopilot paused (the page banner). */
  safety: SafetyBanner | null;
}

export interface SafetyBanner {
  /** raises_stopped: the AI raises no bid; paused: Autopilot itself is paused. */
  state: 'raises_stopped' | 'paused';
  /** spend: spend jumped with ACoS worse and above target; budget: 90% of the monthly budget spent. */
  reason: 'spend' | 'budget';
  since: number | null;
  /** The earliest it can end (unix seconds). */
  clears_earliest: number | null;
  spend_up_pct: number | null;
  acos: number | null;
  target_acos: number | null;
}

/**
 * The safety-check banner for the Autopilot page, from the settings row. The spend check wins
 * over the monthly budget (it may also pause). Pure, for the tests.
 */
export function safetyOf(s: AutopilotSettings | null, now: number): SafetyBanner | null {
  if (!s || s.mode === 'off') return null;
  const mark = safetyMarkOf(s);
  if (mark.state) {
    const d = s.safety_detail ?? null;
    return {
      state: mark.state, reason: 'spend', since: mark.since,
      clears_earliest: safetyClearsAt(mark, now),
      spend_up_pct: d?.spend_up_pct ?? null, acos: d?.acos ?? null, target_acos: d?.target_acos ?? s.target_acos,
    };
  }
  if (s.paused_at == null && s.budget_raises_month && s.budget_raises_month === monthKeyOf(now)) {
    const [y, m] = s.budget_raises_month.split('-').map(Number);
    return {
      state: 'raises_stopped', reason: 'budget', since: null,
      clears_earliest: Math.floor(Date.UTC(y!, m!, 1) / 1000),
      spend_up_pct: null, acos: null, target_acos: s.target_acos,
    };
  }
  return null;
}

const fmtDate = (unix: number): string =>
  new Date(unix * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/**
 * The one sentence at the top of the page. Pure, for the tests — every state a seller can
 * be in maps to exactly one line, and none of them is "pending".
 */
export function statusOf(i: StatusInput): AutopilotStatus {
  const base = {
    plan_id: i.latestPlan?.id ?? null,
    last_checked_at: i.latestPlan?.created_at ?? null,
    next_check_at: i.nextCheckAt,
    changes_so_far: i.changesSoFar,
    data_progress: i.dataProgress,
    started_at: i.settings?.created_at ?? null,
    safety: safetyOf(i.settings, i.now),
  };
  // Two schedules, named apart: the weekly strategy review, and the AI bid check every 48
  // hours. Both used to be called "check", next to an AI check badge with another date.
  // The bid check comes first: it is the one the AI Check Report below is about. The weekly
  // review is said in full, since "Next strategy review 4 Nov" alone read as the next check.
  const next = (i.nextAiCheckAt ? ` Bids are checked every 48 hours, next on ${fmtDate(i.nextAiCheckAt)}.` : '')
    + (i.nextCheckAt ? ` Which strategy each campaign runs is reviewed once a week, next on ${fmtDate(i.nextCheckAt)}.` : '');

  if (!i.platformEnabled) {
    return { ...base, state: 'not_available', tone: 'grey', title: 'Autopilot is not available on your account yet.', detail: null };
  }
  const s = i.settings;
  if (!s || s.mode === 'off') {
    return { ...base, state: 'off', tone: 'grey', title: 'Autopilot is off.', detail: 'Follow the 3 steps below to start it.' };
  }
  if (s.paused_at != null) {
    return {
      ...base, state: 'paused', tone: 'grey',
      title: `Autopilot is paused since ${fmtDate(s.paused_at)}.`,
      detail: isBreakerPause(s.paused_reason)
        // Said plainly, so a seller does not read the pause as Autopilot switching itself off for good.
        ? `Autopilot paused itself to protect your budget. ${String(s.paused_reason).replace(/^(Day-parting )?circuit breaker:\s*/i, '')} It checks every day and starts again by itself once spend and ACoS have been back within limits for 3 days, at the earliest 7 days after it paused. Your other strategies and rules keep running. Press Resume to start it now.`
        : s.paused_reason && s.paused_reason !== 'Paused by user' ? s.paused_reason : 'Press Resume to start it again.',
    };
  }
  const p = i.latestPlan;
  if (!p) {
    return { ...base, state: 'starting', tone: 'blue', title: 'Autopilot is on and getting ready.', detail: 'Its first check runs within the hour.' };
  }
  if (p.status === 'pending' && (p.error ?? '').startsWith(NO_DATA_ERROR.slice(0, 7))) {
    const prog = i.dataProgress && i.dataProgress.total > 0
      ? ` ${i.dataProgress.done} of ${i.dataProgress.total} reports are in.`
      : '';
    return {
      ...base, state: 'waiting_data', tone: 'blue',
      title: 'Autopilot is on and waiting for your Amazon data.',
      detail: `It tries again every few hours and starts by itself once the data is here.${prog}`,
    };
  }
  if (planAwaitsApproval(s, p)) {
    return { ...base, state: 'needs_approval', tone: 'orange', title: 'Your plan is ready. Approve it to start.', detail: whileWaitingText(i.whileWaiting ?? null) };
  }
  if (p.status === 'failed' && i.activeStrategies === 0) {
    return { ...base, state: 'failed', tone: 'red', title: 'Autopilot could not start its plan.', detail: p.error ?? 'Press "Check now" to try again.' };
  }
  if (i.activeStrategies > 0) {
    const changes = i.changesSoFar > 0 ? ` ${i.changesSoFar.toLocaleString('en-US')} changes so far.` : ' Bid changes begin with the next AI check.';
    return {
      ...base, state: 'running', tone: 'green',
      title: 'Autopilot is running.',
      detail: `Strategies reviewed ${p.created_at ? fmtDate(p.created_at) : '-'}.${next}${changes}`,
    };
  }
  return {
    ...base, state: 'nothing_to_do', tone: 'blue',
    title: `Autopilot checked your campaigns${p.created_at ? ` on ${fmtDate(p.created_at)}` : ''} and found nothing worth changing.`,
    detail: next.trim() || null,
  };
}

/** The next weekly planning slot, matching the scheduler's own hash. */
export function nextWeeklyCheck(userId: string, marketplaceId: string, now: number): number {
  const seed = `${userId}:${marketplaceId}`;
  const day = jitterDay(seed);
  const minute = jitterMinute(seed);
  const d = new Date(now * 1000);
  for (let add = 0; add <= 7; add++) {
    const c = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + add, 7, minute));
    if (c.getUTCDay() === day && c.getTime() / 1000 > now) return Math.floor(c.getTime() / 1000);
  }
  return now + 7 * DAY;
}

// ─── kpis ─────────────────────────────────────────────────────────────────────

export interface KpiBlock {
  currency: string;
  target_acos: number | null;
  monthly_budget_cap: number | null;
  this_month: { spend: number; sales: number; orders: number; acos: number | null; roas: number | null; from: string; to: string };
  last_30: KpiPeriod;
  /** Null when the account has too little history before the last 30 days to compare. */
  prev_30: KpiPeriod | null;
  data_through: string | null;
}
interface KpiPeriod { spend: number; sales: number; orders: number; acos: number | null; roas: number | null }

function period(k: { spend: number; sales: number; orders: number }): KpiPeriod {
  return {
    spend: r2(k.spend), sales: r2(k.sales), orders: Math.round(k.orders),
    acos: k.sales > 0 ? r2((k.spend / k.sales) * 100) : null,
    roas: k.spend > 0 ? r2(k.sales / k.spend) : null,
  };
}

// ─── outcomes ─────────────────────────────────────────────────────────────────

export interface Outcomes {
  currency: string;
  /**
   * `terms`: search terms Bid Bison blocked (negative keywords and negative ASINs).
   * `amount`: what they cost in the 30 days before each block, in the campaign where it was
   * blocked, counting only the campaigns where the term made no sale in that window.
   */
  wasted_spend_stopped: { amount: number; terms: number };
  /**
   * Keywords and product targets Bid Bison added, and the sales they have made since.
   * `blocked_reason`: set when, in the last week, winners had nowhere to be added (they sold
   * only in automatic campaigns), so the card can say why instead of "Nothing yet".
   */
  keywords_found: { count: number; sales_since: number; orders_since: number; blocked_reason?: string | null };
  bids: { lowered: number; raised: number; avg_cut_pct: number | null };
  performance: Awaited<ReturnType<typeof changeHistoryService.getPerformance>> | null;
}

const AUTO_SOURCES = autoSources();

/** Ad spend, sales and orders of every campaign (SP+SB+SD) over [from, to]; zeros when unreadable. */
export async function adTotals(dbName: string, marketplaceId: string, from: string, to: string): Promise<{ spend: number; sales: number; orders: number }> {
  if (to < from) return { spend: 0, sales: 0, orders: 0 };
  const buckets = await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, from, to)
    .catch(() => ({ sp: [], sb: [], sd: [] }));
  return sumKpi([...flattenBuckets(buckets as never).values()].map((v) => v.kpi));
}

/** A window for outcomes(): unix seconds, `to` exclusive. Default: the last 90 days (bids: 30). */
export interface OutcomeWindow { from?: number; to?: number; performance?: boolean }

export const autopilotInsightsService = {
  async status(userId: string, dbName: string, marketplaceId: string): Promise<AutopilotStatus> {
    const now = Math.floor(Date.now() / 1000);
    const [platformEnabled, settings, latestPlan, managed, progress] = await Promise.all([
      appSettingsRepository.getAutopilotEnabled(),
      autopilotRepository.getSettings(dbName, marketplaceId).catch(() => null),
      autopilotRepository.latestPlan(dbName, marketplaceId),
      autopilotRepository.listOwnMasterIds(dbName, marketplaceId),
      this.dataProgress(dbName),
    ]);
    const activeStrategies = await this.activeOwnStrategies(dbName, marketplaceId, [...managed]);
    const changesSoFar = settings?.created_at
      ? await this.automatedChangeCount(dbName, marketplaceId, settings.created_at)
      : 0;
    return statusOf({
      platformEnabled, settings, latestPlan, activeStrategies, dataProgress: progress, changesSoFar,
      nextCheckAt: settings && settings.mode !== 'off' && settings.paused_at == null
        ? nextWeeklyCheck(userId, marketplaceId, now) : null,
      nextAiCheckAt: settings && settings.mode !== 'off' && settings.paused_at == null && activeStrategies > 0
        ? nextAiCheckAt((await lastScheduledCheckAt(getTenantPool(dbName), marketplaceId)) ?? null, now) : null,
      whileWaiting: planAwaitsApproval(settings, latestPlan)
        ? await autopilotApprovalService.whileWaiting(dbName, marketplaceId).catch(() => null) : null,
      now,
    });
  },

  async activeOwnStrategies(dbName: string, marketplaceId: string, ids: number[]): Promise<number> {
    if (!ids.length) return 0;
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) n FROM master_rule_data
        WHERE marketplace_id = ? AND rule_status = 'ACTIVE' AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
      [marketplaceId, ...ids],
    ).catch(() => [[{ n: 0 }] as RowDataPacket[], null] as const);
    return Number((rows as RowDataPacket[])[0]?.['n'] ?? 0);
  },

  async automatedChangeCount(dbName: string, marketplaceId: string, since: number): Promise<number> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) n FROM change_events WHERE marketplace_id = ? AND created_at >= ? AND ${AUTO_SOURCES}`,
      [marketplaceId, since],
    ).catch(() => [[{ n: 0 }] as RowDataPacket[], null] as const);
    return Number((rows as RowDataPacket[])[0]?.['n'] ?? 0);
  },

  /** How many of the account's report downloads are finished — "x of y reports are in". */
  async dataProgress(dbName: string): Promise<{ done: number; total: number } | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(event_status IN ('DONE','NO_DATA')) AS done, COUNT(*) AS total FROM system_event_processes`,
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const r = (rows as RowDataPacket[])[0];
    if (!r || !Number(r['total'])) return null;
    return { done: Number(r['done'] ?? 0), total: Number(r['total']) };
  },

  async kpis(dbName: string, marketplaceId: string, today = new Date()): Promise<KpiBlock> {
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId).catch(() => null);
    const day = (n: number): string => ymd(new Date(today.getTime() - n * DAY * 1000));
    const monthStart = `${ymd(today).slice(0, 8)}01`;
    const yesterday = day(1);
    const totals = (from: string, to: string) => adTotals(dbName, marketplaceId, from, to);
    const [month, last30, prev30, prevDays, dataThrough] = await Promise.all([
      totals(monthStart, yesterday), totals(day(30), yesterday), totals(day(60), day(31)),
      daysWithData(dbName, marketplaceId, day(60), day(31)),
      latestReportDate(dbName, marketplaceId),
    ]);
    return {
      currency: currencySymbolFor(marketplaceId),
      target_acos: settings?.target_acos ?? null,
      monthly_budget_cap: settings?.monthly_budget_cap ?? null,
      this_month: { ...period(month), from: monthStart, to: yesterday },
      last_30: period(last30),
      prev_30: hasCoverage(prevDays, 30) ? period(prev30) : null,
      data_through: dataThrough,
    };
  },

  async outcomes(dbName: string, marketplaceId: string, win: OutcomeWindow = {}): Promise<Outcomes> {
    const pool = getTenantPool(dbName);
    const since = win.from ?? Math.floor(Date.now() / 1000) - 90 * DAY;
    const until = win.to ?? Math.floor(Date.now() / 1000) + DAY;

    // Search terms Bid Bison blocked in the last 90 days (negative keywords and negative
    // ASINs), one row per term AND campaign, each with the day it was blocked there. A term
    // blocked in one campaign is judged on that campaign only: it may sell in another.
    // Terms MOVED to a manual campaign (blocked in the automatic ad group they sold in) are
    // left out: they were selling, so blocking them stopped no waste. Terms are compared with
    // their accents (exactTermSql): "pokémon" and "pokemon" are two searches.
    const [negRows] = await pool.query<RowDataPacket[]>(
      `SELECT MIN(LOWER(ce.entity_label)) AS term, ce.campaign_id, MIN(ce.created_at) AS at FROM change_events ce
        WHERE ce.marketplace_id = ? AND ce.entity_type IN ('negative_keyword','negative_target') AND ce.field = 'created'
          AND ${autoSources('ce')} AND ce.created_at >= ? AND ce.created_at < ? AND ce.entity_label IS NOT NULL AND ce.campaign_id IS NOT NULL
          AND NOT ${movedTermBlockSql('ce')}
        GROUP BY ${exactTermSql('ce.entity_label')}, ce.campaign_id LIMIT 500`,
      [marketplaceId, since, until],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const negs = (negRows as RowDataPacket[]).map((r) => ({
      t: String(r['term']), c: String(r['campaign_id']), d: ymd(new Date(Number(r['at']) * 1000)),
    }));
    let wasted = 0;
    if (negs.length) {
      const derived = negs.map(() => 'SELECT ? AS t, ? AS c, ? AS d').join(' UNION ALL ');
      const [spent] = await pool.query<RowDataPacket[]>(
        `SELECT MIN(x.t) AS term, x.c AS campaign_id,
                COALESCE(SUM(s.cost), 0) AS spent, COALESCE(SUM(s.sales14d), 0) AS sold
           FROM (${derived}) x
           JOIN sp_search_term_report s
             ON s.marketplace_id = ? AND s.campaign_id = x.c AND ${exactTermSql('s.search_term')} = ${exactTermSql('x.t')}
            AND s.report_date >= DATE_SUB(x.d, INTERVAL 30 DAY) AND s.report_date < x.d
          GROUP BY ${exactTermSql('x.t')}, x.c`,
        [...negs.flatMap((x) => [x.t, x.c, x.d]), marketplaceId],
      ).catch(() => [[] as RowDataPacket[], null] as const);
      wasted = wastedSpend(spent as RowDataPacket[]);
    }

    // Keywords and product targets Bid Bison added, and what they have sold since. The SP
    // targeting report carries a product target's id in keyword_id, as it does a keyword's.
    const [kwRows] = await pool.query<RowDataPacket[]>(
      `SELECT entity_id, MIN(created_at) AS at FROM change_events
        WHERE marketplace_id = ? AND entity_type IN ('keyword','target') AND field = 'created'
          AND ${AUTO_SOURCES} AND created_at >= ? AND created_at < ? AND entity_id IS NOT NULL
        GROUP BY entity_id LIMIT 1000`,
      [marketplaceId, since, until],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const kws = kwRows as RowDataPacket[];
    let salesSince = 0, ordersSince = 0;
    if (kws.length) {
      const earliest = ymd(new Date(Math.min(...kws.map((r) => Number(r['at']))) * 1000));
      const [s] = await pool.query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(sales14d), 0) AS sales, COALESCE(SUM(purchases14d), 0) AS orders
           FROM sp_targeting_report
          WHERE marketplace_id = ? AND report_date >= ? AND keyword_id IN (${kws.map(() => '?').join(',')})`,
        [marketplaceId, earliest, ...kws.map((r) => String(r['entity_id']))],
      ).catch(() => [[{ sales: 0, orders: 0 }] as RowDataPacket[], null] as const);
      salesSince = Number((s as RowDataPacket[])[0]?.['sales'] ?? 0);
      ordersSince = Number((s as RowDataPacket[])[0]?.['orders'] ?? 0);
    }

    // Winners with nowhere to go (only automatic campaigns), noted by the harvest run.
    const noDestination = await autopilotRepository
      .lastEventOfKind(dbName, marketplaceId, [HARVEST_NO_DESTINATION_KIND])
      .catch(() => null);
    const noDestTerms = Number((noDestination?.detail as { terms?: unknown } | null)?.terms ?? 0);
    const blockedReason = noDestination && noDestTerms > 0
      && noDestination.created_at >= Math.floor(Date.now() / 1000) - 7 * DAY
      ? noDestinationMessage(noDestTerms)
      : null;

    // Bid moves in the last 30 days.
    const [bidRows] = await pool.query<RowDataPacket[]>(
      `SELECT SUM(CAST(new_value AS DECIMAL(12,2)) < CAST(old_value AS DECIMAL(12,2))) AS lowered,
              SUM(CAST(new_value AS DECIMAL(12,2)) > CAST(old_value AS DECIMAL(12,2))) AS raised,
              AVG(CASE WHEN CAST(new_value AS DECIMAL(12,2)) < CAST(old_value AS DECIMAL(12,2)) AND CAST(old_value AS DECIMAL(12,2)) > 0
                       THEN (CAST(old_value AS DECIMAL(12,2)) - CAST(new_value AS DECIMAL(12,2))) / CAST(old_value AS DECIMAL(12,2)) * 100 END) AS cut
         FROM change_events
        WHERE marketplace_id = ? AND field = 'bid' AND ${AUTO_SOURCES} AND old_value IS NOT NULL
          AND created_at >= ? AND created_at < ?`,
      [marketplaceId, win.from ?? Math.floor(Date.now() / 1000) - 30 * DAY, until],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const b = (bidRows as RowDataPacket[])[0] ?? {};

    const performance = win.performance === false
      ? null
      : await changeHistoryService.getPerformance(dbName, marketplaceId).catch(() => null);
    return {
      currency: currencySymbolFor(marketplaceId),
      wasted_spend_stopped: { amount: r2(wasted), terms: new Set(negs.map((n) => n.t)).size },
      keywords_found: {
        count: kws.length, sales_since: r2(salesSince), orders_since: Math.round(ordersSince),
        blocked_reason: blockedReason,
      },
      bids: {
        lowered: Number(b['lowered'] ?? 0),
        raised: Number(b['raised'] ?? 0),
        avg_cut_pct: b['cut'] == null ? null : Math.round(Number(b['cut'])),
      },
      performance,
    };
  },

  /**
   * The diary, newest first: Autopilot's own events, plus one line per day summing up what
   * Bid Bison changed that day.
   */
  async timeline(dbName: string, marketplaceId: string, limit = 60): Promise<Array<{
    at: number; kind: string; message: string; plan_id: number | null;
  }>> {
    const pool = getTenantPool(dbName);
    const [events, aiIds] = await Promise.all([
      autopilotRepository.listEvents(dbName, marketplaceId, limit),
      autopilotRepository.listAiMasterIds(dbName, marketplaceId),
    ]);
    const since = Math.floor(Date.now() / 1000) - 60 * DAY;
    const [days] = await pool.query<RowDataPacket[]>(
      `SELECT DATE(FROM_UNIXTIME(ce.created_at)) AS d, MAX(ce.created_at) AS at,
              ${dayCountsSql('ce', aiIds)}
         FROM change_events ce
        WHERE ce.marketplace_id = ? AND ${autoSources('ce')} AND ce.created_at >= ?
        GROUP BY DATE(FROM_UNIXTIME(ce.created_at))
        ORDER BY d DESC LIMIT ?`,
      [marketplaceId, since, limit],
    ).catch(() => [[] as RowDataPacket[], null] as const);

    const daily = (days as RowDataPacket[]).map((r) => {
      const day = dayCountsOf(r);
      return {
        at: Number(r['at']),
        kind: 'changes',
        plan_id: null,
        message: dailySummary(day),
      };
    }).filter((d) => d.message);

    return [...events.map((e) => ({ at: e.created_at, kind: e.kind, message: e.message, plan_id: e.plan_id })), ...daily]
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);
  },
};

/**
 * Wasted spend from per (term, campaign) sums of the 30 days before each block: only the
 * pairs that made no sale count, so a term that sold somewhere is never called waste. Pure.
 */
export function wastedSpend(rows: Array<Record<string, unknown>>): number {
  let total = 0;
  for (const r of rows) {
    const spent = Number(r['spent'] ?? 0);
    if (Number(r['sold'] ?? 0) > 0 || !Number.isFinite(spent)) continue;
    total += spent;
  }
  return total;
}

/**
 * The "Everything else" line of a day: only what the "AI checks" list above it does NOT show.
 * That list already has the check (raised / lowered), keywords found, terms moved and blocked,
 * so repeating them here showed the same thing twice (That Mouse, 8 Dec 2026). What remains:
 * the AI's low-impression raises (not in the check's count), Rule Book bids, budgets, pauses.
 * "AI raised 45 bids on keywords getting too few impressions. Bid Bison also paused 2 product
 * ads." Pure.
 */
export function dailySummary(c: DayCounts): string {
  const sentences: string[] = [];
  if (c.low_imp_up) {
    sentences.push(`AI raised ${plural(c.low_imp_up, 'bid', 'bids')} on keywords getting too few impressions.`);
  }
  const rule: string[] = [];
  if (c.rule_up) rule.push(`raised ${plural(c.rule_up, 'bid', 'bids')}`);
  if (c.rule_down) rule.push(`lowered ${plural(c.rule_down, 'bid', 'bids')}`);
  if (rule.length) sentences.push(`Rule Book rules ${rule.join(', ')}.`);
  const parts: string[] = [];
  if (c.budgets) parts.push(`changed ${plural(c.budgets, 'budget', 'budgets')}`);
  const p = c.paused;
  const pausedParts = [
    p.campaigns ? plural(p.campaigns, 'campaign', 'campaigns') : '',
    p.ad_groups ? plural(p.ad_groups, 'ad group', 'ad groups') : '',
    p.keywords ? plural(p.keywords, 'keyword', 'keywords') : '',
    p.product_ads ? plural(p.product_ads, 'product ad', 'product ads') : '',
    p.other ? plural(p.other, 'other item', 'other items') : '',
  ].filter(Boolean);
  if (pausedParts.length) parts.push(`paused ${pausedParts.join(', ')}`);
  if (c.resumed) parts.push(`switched ${c.resumed} back on`);
  if (parts.length) sentences.push(`Bid Bison ${sentences.length ? 'also ' : ''}${parts.join(', ')}.`);
  return sentences.join(' ');
}

// Re-exported for the controller, so it needs one import for everything on the page.
export { budgetPacerService };

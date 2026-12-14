/**
 * budget-pacer.service.ts
 *
 * The monthly budget cap: "spend at most £3,000 this month, spread evenly, never over".
 *
 * Once a day, for every marketplace with a cap:
 *
 *   1. Spent so far this month = the report spend of the campaigns Autopilot manages, from
 *      the 1st up to yesterday (reports lag about a day — see SAFETY_BUFFER_PCT).
 *   2. Allowed per day = (cap − spent − buffer) ÷ days left in the month, today included.
 *   3. That daily amount is shared across the managed campaigns, more to the ones that turn
 *      spend into sales best (splitBudget), and written to Amazon as each campaign's daily
 *      budget.
 *   4. 90% of the cap spent (BUDGET_TIGHT_PCT): the same even daily share of what is left, and
 *      the AI stops raising bids until the 1st (autopilot_settings.budget_raises_month, read by
 *      the rule engine through autopilotRepository.raisesStopped).
 *   5. Cap reached: with "Pause campaigns when the monthly cap is reached" on (pause_at_cap), the
 *      managed campaigns are PAUSED until the 1st; on the 1st the pacer switches back on exactly
 *      the campaigns it paused, never one the seller paused. Off (the default): every managed
 *      campaign's budget goes to Amazon's minimum (minDailyBudget) and the seller is emailed
 *      once that month.
 *   6. Cap removed (or Autopilot off / paused): every budget is handed back to what it was
 *      before the pacer first touched it, and its pauses are lifted.
 *
 * PRACTICE MODE. Until AUTOPILOT_BUDGET_PACER_LIVE=true, the pacer does every calculation
 * and writes a diary line saying what it WOULD do, but sends nothing to Amazon, stops no AI
 * raise and emails nobody. Budgets are
 * real money; the numbers get a week of comparison against actual spend before they act.
 *
 * Only campaigns Autopilot manages are counted and changed. A campaign the seller runs by
 * hand is theirs, and the cap is a promise about Autopilot's spending.
 *
 * UNITS: everything is the marketplace's own currency.
 */

import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { changeEventRepository } from '../repositories/change-event.repository.js';
import { changeEventService, acceptedIds, adTypeOf, type ChangeEventInput } from './change-event.service.js';
import { flattenBuckets } from './autopilot.service.js';
import { getBidLimits, minDailyBudget } from '../utils/bid-limits.util.js';
import { logger } from '../utils/logger.js';
import { ymd, addDays } from '../utils/time.util.js';
import { DATA_STALE_DAYS } from '../utils/ai-check.util.js';
import { round2 } from '../utils/number.util.js';
import { NEWEST_REPORT_DAY_SQL } from '../utils/report-day-sql.util.js';
import { queueAutopilotNotice } from '../queues/email-sequence.queue.js';
import { isBreakerPause } from '../utils/autopilot-guard.util.js';
import {
  planDay, planTopUps, stockFactorOf, TOPUP_RESERVE_PCT, TOPUP_LOCAL_HOURS,
  type DayCampaign, type TopUpCandidate,
} from '../utils/budget-split.util.js';
import { budgetPace } from '../utils/budget-pace.util.js';
import { TIMEZONE_BY_MARKETPLACE, currencySymbolFor } from '../utils/marketplace.data.js';
import { ymdInZone, zoneMidnightMs } from '../utils/zone-time.util.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { autopilotQueue } from '../lib/queue.js';
import { loadStockDaysByAsin } from '../repositories/inventory.repository.js';
import { maxBidRepository } from '../repositories/max-bid.repository.js';

/** Held back from the cap: reports arrive about a day late, so today's spend is unseen. */
export const SAFETY_BUFFER_PCT = 5;
/** Ahead of pace = spent share of the cap runs this far ahead of the month's elapsed share. */
const AHEAD_MARGIN_PCT = 10;
/** A budget change smaller than this is not worth an API call (or a History row). */
const MIN_CHANGE_PCT = 5;
/**
 * From this share of the cap spent, the AI stops raising bids for the rest of the month. The
 * daily share stays (cap - spent - buffer) / days left: the buffer already makes it a little
 * stricter than an even share of (cap - spent), and dropping it here would make the budget jump.
 */
export const BUDGET_TIGHT_PCT = 90;

export const isPacerLive = (): boolean => String(process.env['AUTOPILOT_BUDGET_PACER_LIVE'] ?? '').toLowerCase() === 'true';

export type PaceStatus = 'on_track' | 'ahead' | 'reached';

export interface MonthPace {
  cap: number;
  spent: number;
  remaining: number;
  /** Days left including today. */
  daysLeft: number;
  daysInMonth: number;
  allowedToday: number;
  status: PaceStatus;
  /** Share of the cap spent so far, percent. */
  spentPct: number;
  /** BUDGET_TIGHT_PCT or more spent (the cap reached included): AI raises stop this month. */
  tight: boolean;
  /** YYYY-MM */
  month: string;
}

/**
 * The month's arithmetic. Pure, for the tests.
 *
 * `today` is read in UTC — the same calendar the report dates use.
 */
export function paceMonth(cap: number, spent: number, today: Date, bufferPct = SAFETY_BUFFER_PCT, dataThrough?: string | null): MonthPace {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const day = today.getUTCDate();
  // `spent` covers only the days whose reports have arrived (through `dataThrough`). The days
  // after it were spent at their budgets but are not in yet: they still draw on what is left,
  // so the money is spread over them too, not only from today. (The pacer runs 08:xx UTC,
  // usually before the US report for yesterday lands; dividing by "today onwards" let it hand
  // out the unreported days' money a second time.)
  const monthKey = `${y}-${String(m + 1).padStart(2, '0')}`;
  // Not given: spend is taken as complete through yesterday (the old reading).
  const reportedDay = dataThrough === undefined ? day - 1
    : dataThrough && dataThrough.startsWith(monthKey) ? Number(dataThrough.slice(8, 10)) : 0;
  const firstUnreported = Math.min(day, reportedDay + 1);
  const daysLeft = daysInMonth - firstUnreported + 1;
  const usable = cap * (1 - bufferPct / 100);
  const remaining = Math.max(0, usable - spent);
  const allowedToday = remaining / daysLeft;

  const spentShare = cap > 0 ? (spent / cap) * 100 : 100;
  const elapsedShare = ((day - 1) / daysInMonth) * 100;
  const status: PaceStatus = remaining <= 0.0001
    ? 'reached'
    : spentShare > elapsedShare + AHEAD_MARGIN_PCT ? 'ahead' : 'on_track';

  return {
    cap, spent: round2(spent), remaining: round2(remaining), daysLeft, daysInMonth,
    allowedToday: round2(allowedToday), status,
    spentPct: round2(spentShare),
    tight: status === 'reached' || spentShare >= BUDGET_TIGHT_PCT,
    month: monthKey,
  };
}

export interface PaceCampaign {
  id: string;
  spend30: number;
  sales30: number;
}

/** The smallest daily budget Amazon takes: 1 in most currencies, 100 in yen. */
// minDailyBudget lives in utils/bid-limits.util.ts (pure, shared with Autopilot's levers).
export { minDailyBudget };

/**
 * What the pacer does today. Pure, for the tests: `pace` below BUDGET_TIGHT_PCT shares the
 * money as always; `tight` does the same and stops AI raises; at the cap it pauses (the seller's
 * pause_at_cap) or drops every managed budget to the minimum.
 */
export function capAction(pace: Pick<MonthPace, 'status' | 'tight'>, pauseAtCap: boolean): 'pace' | 'tight' | 'pause' | 'floor' {
  if (pace.status === 'reached') return pauseAtCap ? 'pause' : 'floor';
  return pace.tight ? 'tight' : 'pace';
}

/**
 * Reports too old to pace on: none at all, or the newest is more than DATA_STALE_DAYS behind
 * yesterday. The month's spend would then read as (near) zero while the campaigns keep spending
 * on Amazon, and the pacer would hand out money that is already gone (account 668, Dec 2026:
 * data fetch stopped on 30 Nov, "Spent $0.00 of $40000", 567 budgets about to change). Pure.
 */
export function reportsTooOld(newestDay: string | null, today: Date): boolean {
  if (!newestDay) return true;
  return newestDay < addDays(ymd(today), -1 - DATA_STALE_DAYS);
}

/** Newest report day across SP/SB/SD campaign reports (YYYY-MM-DD, formatted in SQL), or null. */
async function newestReportDay(dbName: string, marketplaceId: string): Promise<string | null> {
  const { getTenantPool } = await import('../lib/tenant-db.js');
  const [rows] = await getTenantPool(dbName).query<import('mysql2/promise').RowDataPacket[]>(
    NEWEST_REPORT_DAY_SQL,
    [marketplaceId, marketplaceId, marketplaceId],
  ).catch(() => [[] as import('mysql2/promise').RowDataPacket[]]);
  const d = String((rows as import('mysql2/promise').RowDataPacket[])[0]?.['d'] ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

export interface PacerStatus {
  enabled: boolean;
  live: boolean;
  cap: number | null;
  currency: string;
  pace: MonthPace | null;
  managed_campaigns: number;
  paused_by_pacer: number;
  last_run_at: number | null;
  last_message: string | null;
  /** "Ask me first": the pacer changes nothing on its own, the seller approves (approve()). */
  asks: boolean;
  /** Pause campaigns at the cap (on) or drop them to the minimum budget (off). */
  pause_at_cap: boolean;
  /** What the pacer is waiting to do this month, for the seller's OK (asks only). */
  waiting: { action: 'pace' | 'floor' | 'pause'; message: string } | null;
}

/**
 * Each campaign's own budget (the one it had before the pacer first changed it), from the
 * pacer's memory. A NULL or 0 there is unknown and left out, so the caller falls back to the
 * synced budget instead of reading it as 0.
 */
function ownBudgets(state: ReadonlyArray<{ campaign_id: string; original_budget: number | null }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const st of state) {
    const v = Number(st.original_budget);
    if (st.original_budget != null && Number.isFinite(v) && v > 0) out.set(String(st.campaign_id), v);
  }
  return out;
}

/**
 * The seller's max daily budget per ad type (Account limits on the Keyword Report), read for the
 * pacer: no budget it sends goes past it. Unreadable = no limit (the after-sync enforcement still
 * lowers anything above it).
 */
async function budgetLimits(dbName: string, marketplaceId: string): Promise<(adType: string | null) => number | null> {
  const l = await Promise.resolve().then(() => maxBidRepository.getLimits(dbName, marketplaceId)).catch(() => null);
  return (adType) => {
    const v = l?.max_daily_budget[adTypeOf(adType) as 'SP' | 'SB' | 'SD'] ?? null;
    return v != null && v > 0 ? v : null;
  };
}

export const budgetPacerService = {
  /** Month-to-date spend and 30-day metrics for the campaigns Autopilot manages. */
  async measure(dbName: string, marketplaceId: string, managed: string[], today: Date): Promise<{
    spentThisMonth: number; perCampaign: PaceCampaign[]; dataThrough: string | null;
    /** The newest report day as stored (null = none), before it is held at yesterday. */
    newestDay: string | null;
  }> {
    const set = new Set(managed);
    const monthStart = `${ymd(today).slice(0, 8)}01`;
    const yesterday = ymd(new Date(today.getTime() - 86_400_000));
    const dataThrough = await newestReportDay(dbName, marketplaceId);
    const from30 = ymd(new Date(today.getTime() - 30 * 86_400_000));

    const [mtd, d30] = await Promise.all([
      yesterday >= monthStart
        ? advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, monthStart, yesterday)
        : Promise.resolve({ sp: [], sb: [], sd: [] }),
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, from30, yesterday),
    ]);

    let spentThisMonth = 0;
    for (const [id, e] of flattenBuckets(mtd as never)) if (set.has(id)) spentThisMonth += e.kpi.spend;
    const per = new Map<string, PaceCampaign>();
    for (const id of managed) per.set(id, { id, spend30: 0, sales30: 0 });
    for (const [id, e] of flattenBuckets(d30 as never)) {
      if (!set.has(id)) continue;
      per.set(id, { id, spend30: e.kpi.spend, sales30: e.kpi.sales });
    }
    return {
      spentThisMonth, perCampaign: [...per.values()], newestDay: dataThrough,
      dataThrough: dataThrough && dataThrough < yesterday ? dataThrough : yesterday,
    };
  },

  /** What the pacer would say right now — for the page. Changes nothing. */
  async status(dbName: string, marketplaceId: string, today = new Date()): Promise<PacerStatus> {
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    const cap = settings?.monthly_budget_cap ?? null;
    const [managed, state, last] = await Promise.all([
      autopilotRepository.listManagedCampaignIds(dbName, marketplaceId),
      autopilotRepository.listBudgetState(dbName, marketplaceId),
      autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['budget_paced', 'budget_cap_reached', 'budget_restored', 'budget_waiting']),
    ]);
    const asks = isPacerLive() && settings?.mode === 'suggest';
    const lastDetail = (last?.detail ?? null) as { message?: string; asks?: boolean; action?: 'pace' | 'floor' | 'pause'; month?: string } | null;
    const month = paceMonth(cap ?? 0, 0, today).month;
    const base: PacerStatus = {
      enabled: cap != null, live: isPacerLive(), cap, currency: currencySymbolFor(marketplaceId),
      pace: null, managed_campaigns: managed.length,
      paused_by_pacer: state.filter((s) => s.paused_by_pacer).length,
      last_run_at: last?.created_at ?? null,
      last_message: lastDetail?.message ?? null,
      asks,
      pause_at_cap: settings?.pause_at_cap === true,
      waiting: asks && lastDetail?.asks && lastDetail.action && lastDetail.month === month
        ? { action: lastDetail.action, message: lastDetail.message ?? '' } : null,
    };
    if (cap == null || !managed.length) return base;
    const { spentThisMonth, dataThrough, newestDay } = await this.measure(dbName, marketplaceId, managed, today);
    // Stale reports: no pace to show (it would read as nothing spent); last_message says why.
    if (reportsTooOld(newestDay, today)) return base;
    return { ...base, pace: paceMonth(cap, spentThisMonth, today, SAFETY_BUFFER_PCT, dataThrough) };
  },

  /**
   * The daily run. Safe to call any number of times a day.
   *
   * "Ask me first" (mode suggest): the pacer never pauses a campaign or changes a budget on
   * its own. It works out what it would do, records it (event detail `asks`, `action`) and the
   * Autopilot page asks the seller; `opts.approved` (approve()) is the seller's OK for one run.
   * Giving budgets back (cap removed, a new month) still runs on its own: it only undoes
   * Autopilot's own changes.
   */
  async run(userId: string, dbName: string, marketplaceId: string, today = new Date(), opts: { approved?: boolean } = {}): Promise<string> {
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    const live = isPacerLive();
    const state = await autopilotRepository.listBudgetState(dbName, marketplaceId);
    const cur = currencySymbolFor(marketplaceId);
    const money = (n: number): string => `${cur}${n.toFixed(2)}`;
    const practice = live ? '' : 'Practice run, nothing was changed: ';
    const asks = live && settings?.mode === 'suggest' && !opts.approved;
    /** Changes budgets / pauses on Amazon in this run. */
    const act = live && !asks;
    const prefix = asks ? 'Waiting for your OK (Ask me first), nothing was changed yet: ' : practice;

    // A safety-check (breaker) pause keeps the cap: handing every budget back then would loosen
    // spending exactly when it is running away (review, Nov 2026). A seller's own pause does not.
    const capActive = settings?.monthly_budget_cap != null && settings.mode !== 'off'
      && (settings.paused_at == null || isBreakerPause(settings.paused_reason ?? null));

    // ── cap gone (or Autopilot off/paused): give everything back ──────────────
    if (!capActive) {
      if (settings?.budget_raises_month) await this.setRaisesMonth(dbName, marketplaceId, null);
      if (!state.length) return 'no cap';
      if (live) await this.restore(dbName, marketplaceId, state, 'all');
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_restored',
        detail: { campaigns: state.length, message: 'Budgets handed back.' },
        message: `${practice}The monthly budget is off, so ${state.length} campaign(s) got their own budgets back.`,
      });
      return 'restored';
    }

    const cap = settings!.monthly_budget_cap!;
    const pace0 = paceMonth(cap, 0, today);

    // ── a new month: switch back on what the pacer paused last month ──────────
    const stalePauses = state.filter((s) => s.paused_by_pacer && s.paused_month && s.paused_month !== pace0.month);
    if (stalePauses.length) {
      if (live) await this.restore(dbName, marketplaceId, stalePauses, 'unpause');
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_restored',
        detail: { campaigns: stalePauses.length, message: 'New month.' },
        message: `${practice}A new month started, so ${stalePauses.length} campaign(s) paused at last month's budget limit were switched back on.`,
      });
    }

    const managed = await autopilotRepository.listManagedCampaignIds(dbName, marketplaceId);
    if (!managed.length) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_waiting',
        detail: { message: 'Waiting for the first plan.' },
        message: 'The monthly budget will start working once Autopilot manages its first campaigns.',
      });
      return 'no managed campaigns';
    }

    const { spentThisMonth, perCampaign, dataThrough, newestDay } = await this.measure(dbName, marketplaceId, managed, today);
    // No fresh reports = the month's spend is unknown: change nothing, say why.
    if (reportsTooOld(newestDay, today)) {
      const msg = newestDay
        ? `The monthly budget is on hold: the newest ad report is from ${newestDay}, so this month's spend cannot be measured. Nothing was changed.`
        : 'The monthly budget is on hold: no ad reports have arrived yet, so this month\'s spend cannot be measured. Nothing was changed.';
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_waiting',
        detail: { message: msg, newest_report_day: newestDay }, message: msg,
      });
      logger.info(`budget-pacer: on hold, reports too old userId=${userId} mkt=${marketplaceId} newest=${newestDay ?? 'none'}`);
      return 'reports too old';
    }
    const pace = paceMonth(cap, spentThisMonth, today, SAFETY_BUFFER_PCT, dataThrough);
    const snaps = await changeEventRepository.campaigns(dbName, marketplaceId, managed);
    // Only campaigns that can spend share the day's money: a paused or archived one given a
    // share left the running ones short (unknown state counts as running).
    const running = perCampaign.filter((c) => {
      const st = String(snaps.get(c.id)?.state ?? 'ENABLED').toUpperCase();
      return st !== 'PAUSED' && st !== 'ARCHIVED';
    });

    // ── 90%+ of the cap spent: AI raises stop until the 1st (live only) ─────────
    const action = capAction(pace, settings!.pause_at_cap === true);
    await this.syncRaisesStop(dbName, marketplaceId, settings!.budget_raises_month ?? null, pace, live, practice, money);

    // ── cap reached, pause on: pause until the 1st ─────────────────────────────
    if (action === 'pause') {
      const toPause = managed.filter((id) => (snaps.get(id)?.state ?? 'ENABLED') === 'ENABLED');
      let paused = 0;
      if (act && toPause.length) {
        paused = await this.send(dbName, marketplaceId, toPause.map((id) => ({
          id, adType: snaps.get(id)?.ad_type ?? null, state: 'PAUSED' as const,
          before: { budget: snaps.get(id)?.budget ?? null, state: 'ENABLED' },
          name: snaps.get(id)?.name ?? null,
        })), pace.month);
      }
      const msg = asks
        ? `${prefix}You have spent ${money(pace.spent)} of your ${money(cap)} monthly budget. Autopilot would pause ${toPause.length} campaign(s) until the 1st.`
        : `${practice}You have spent ${money(pace.spent)} of your ${money(cap)} monthly budget, so Autopilot paused ${act ? paused : toPause.length} campaign(s) until the 1st.`;
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_cap_reached',
        // Nothing left to pause (already approved, or all paused) = nothing to ask.
        detail: { ...pace, asks: asks && toPause.length > 0, action: 'pause', message: msg }, message: msg,
      });
      if (asks && toPause.length) await this.askByEmail(userId, marketplaceId, pace, cap, money, 'pause', toPause.length, 0);
      return 'cap reached';
    }

    // Money is available again this month (the seller raised the cap), or the seller switched
    // the pause off: lift this month's pauses first.
    const pausedThisMonth = state.filter((s) => s.paused_by_pacer && s.paused_month === pace.month);
    // "Ask me first" moving from paused to the minimum budget: switching them back on must wait
    // for the same OK as the minimum budget, or they would spend past the cap meanwhile.
    if (pausedThisMonth.length && !(asks && action === 'floor')) {
      if (live) await this.restore(dbName, marketplaceId, pausedThisMonth, 'unpause');
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_restored',
        detail: { campaigns: pausedThisMonth.length, message: action === 'floor' ? 'Pause at cap off.' : 'Cap raised.' },
        message: action === 'floor'
          ? `${practice}${pausedThisMonth.length} campaign(s) paused at the monthly budget were switched back on, on the minimum budget instead.`
          : `${practice}There is budget left this month again, so ${pausedThisMonth.length} paused campaign(s) were switched back on.`,
      });
    }

    const decimals = getBidLimits(marketplaceId).decimals;
    const minBudget = minDailyBudget(marketplaceId);

    // ── cap reached, pause off: every managed campaign on the minimum budget ───
    if (action === 'floor') {
      const pausedIds = new Set(pausedThisMonth.map((p) => p.campaign_id));
      const onFloor = managed.filter((id) => pausedIds.has(id) || (snaps.get(id)?.state ?? 'ENABLED') === 'ENABLED');
      const changes = onFloor.filter((id) => snaps.get(id)?.budget == null || Number(snaps.get(id)?.budget) !== minBudget);
      let sent = 0;
      if (act && changes.length) {
        sent = await this.send(dbName, marketplaceId, changes.map((id) => ({
          id, adType: snaps.get(id)?.ad_type ?? null, budget: minBudget,
          before: { budget: snaps.get(id)?.budget ?? null, state: snaps.get(id)?.state ?? null },
          name: snaps.get(id)?.name ?? null,
        })), null);
      }
      // One email a month: an earlier run this month already set the minimum (and emailed).
      const prev = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['budget_cap_reached']);
      const prevDetail = (prev?.detail ?? null) as { month?: string; floor?: boolean } | null;
      const firstThisMonth = !(prevDetail?.floor && prevDetail.month === pace.month);
      const msg = asks
        ? `${prefix}You have spent ${money(pace.spent)} of your ${money(cap)} monthly budget. Autopilot would set ${changes.length} campaign budget(s) to the minimum of ${money(minBudget)} a day until the 1st.`
        : `${practice}You have spent ${money(pace.spent)} of your ${money(cap)} monthly budget, so Autopilot set ${act ? sent : changes.length} campaign budget(s) to the minimum of ${money(minBudget)} a day until the 1st.`;
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_cap_reached',
        detail: { ...pace, floor: !asks, asks: asks && changes.length > 0, action: 'floor', message: msg }, message: msg,
      });
      if (asks && changes.length) await this.askByEmail(userId, marketplaceId, pace, cap, money, 'floor', changes.length, minBudget);
      if (act && firstThisMonth) {
        await queueAutopilotNotice(userId, {
          logAs: 'Autopilot monthly budget reached',
          subject: 'Your monthly ad budget is used up',
          heading: 'Your monthly ad budget is used up',
          paragraphs: [
            `Autopilot's campaigns have spent ${money(pace.spent)} of your ${money(cap)} monthly budget.`,
            `To keep within it, every campaign Autopilot manages now runs on the minimum budget of ${money(minBudget)} a day until the 1st, so they keep a little visibility instead of stopping. The AI is not raising any bids until then.`,
            'On the 1st, the budgets are shared out again for the new month. To spend more this month, raise the monthly budget on the Autopilot page.',
          ],
        }, `autopilot-budget-floor-${userId}-${marketplaceId}-${pace.month}`);
      }
      logger.info(`budget-pacer: ${act ? 'live' : asks ? 'asking' : 'practice'} floor userId=${userId} mkt=${marketplaceId} spent=${pace.spent}/${cap} changes=${changes.length}`);
      return 'cap reached (minimum budgets)';
    }

    // ── on the way (90%+ included): share today's money ────────────────────────
    // utils/budget-split.util.ts planDay: no campaign gets more than it can use (about its usual
    // daily spend, never above its own budget), money follows sales per spend and the products'
    // stock, floors while they fit. Before 90%, TOPUP_RESERVE_PCT is kept back for the afternoon
    // top-ups of campaigns that sell well and run short (live and acting only).
    const own = ownBudgets(state);
    const stock = await this.stockFactors(dbName, marketplaceId, running.map((c) => c.id), today);
    // Top-ups run only in "Do it for me" (topUp() checks the same), so nothing is held back for
    // them in an approved "Ask me first" run; and the reserve never eats into the minimum budgets
    // (a tight day that barely covers them keeps all of it in the morning).
    const topUps = act && action === 'pace' && settings!.mode === 'auto';
    const dayMoney = topUps
      ? Math.max(pace.allowedToday * (1 - TOPUP_RESERVE_PCT / 100), Math.min(pace.allowedToday, running.length * minBudget))
      : pace.allowedToday;
    const budgets = planDay(dayMoney, running.map((c): DayCampaign => ({
      ...c,
      ownBudget: own.get(c.id) ?? snaps.get(c.id)?.budget ?? null,
      stockFactor: stock.get(c.id),
    })), minBudget, decimals, { floors: action !== 'tight' });
    const limitOf = await budgetLimits(dbName, marketplaceId);
    for (const [id, b] of budgets) {
      const lim = limitOf(snaps.get(id)?.ad_type ?? null);
      if (lim != null && b > lim) budgets.set(id, Math.max(minBudget, lim));
    }
    const lowStock = [...stock.values()].filter((f) => f < 1).length;
    const changes = [...budgets.entries()].filter(([id, b]) => {
      const now = snaps.get(id)?.budget ?? null;
      if (now == null || now <= 0) return true;
      return Math.abs(b - now) / now * 100 >= MIN_CHANGE_PCT;
    });
    let sent = 0;
    if (act && changes.length) {
      sent = await this.send(dbName, marketplaceId, changes.map(([id, b]) => ({
        id, adType: snaps.get(id)?.ad_type ?? null, budget: b,
        before: { budget: snaps.get(id)?.budget ?? null, state: snaps.get(id)?.state ?? null },
        name: snaps.get(id)?.name ?? null,
      })), null);
    }
    const pacing = action === 'tight'
      ? `${Math.round(pace.spentPct)}% of the budget is spent, so the rest is shared evenly over the days left and the AI is not raising bids until the 1st.`
      : pace.status === 'ahead' ? 'Spending is ahead of plan, so today is tighter.' : 'On track.';
    const stockNote = lowStock ? ` ${lowStock} campaign(s) get less because products they sell are low on or out of stock.` : '';
    const reserveNote = topUps && pace.allowedToday - dayMoney >= 0.01 ? ` ${money(pace.allowedToday - dayMoney)} is kept back to top up campaigns that sell well if they run short later today.` : '';
    const msg = `${asks && changes.length ? prefix : practice}Spent ${money(pace.spent)} of ${money(cap)} this month. ${pacing} Today's budget is ${money(pace.allowedToday)}, shared across ${budgets.size} campaign(s)${changes.length ? ` (${act ? sent : changes.length} budget(s) ${asks ? 'to change' : 'changed'})` : ''}.${stockNote}${reserveNote}`;
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'budget_paced',
      detail: {
        ...pace, changed: act ? sent : changes.length, asks: asks && changes.length > 0, action: 'pace', message: msg,
        // Read by topUp(): the day's money and whether top-ups were planned for it.
        top_ups: topUps && pace.allowedToday - dayMoney >= 0.01, low_stock: lowStock,
      }, message: msg,
    });
    if (topUps && pace.allowedToday - dayMoney >= 0.01) await this.scheduleTopUps(userId, dbName, marketplaceId, today);
    logger.info(`budget-pacer: ${act ? 'live' : asks ? 'asking' : 'practice'} userId=${userId} mkt=${marketplaceId} spent=${pace.spent}/${cap} today=${pace.allowedToday} changes=${changes.length}`);
    return 'paced';
  },

  /**
   * How much of each campaign's selling is in stock (utils/budget-split.util.ts stockFactorOf),
   * from its Sponsored Products ad sales per ASIN in the last 30 days and the stock rule's days of
   * stock. Campaigns with no product data (SB / SD, or nothing sold) are left out = 1. Best-effort:
   * a failed read means no stock adjustment, never a cut.
   */
  async stockFactors(dbName: string, marketplaceId: string, campaignIds: string[], today: Date): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!campaignIds.length) return out;
    try {
      const end = addDays(ymd(today), -1);
      const start = addDays(end, -29);
      const byCampaign = await autopilotRepository.spSalesByCampaignAsin(dbName, marketplaceId, campaignIds, start, end);
      const asins = [...new Set([...byCampaign.values()].flat().filter((r) => r.sales > 0).map((r) => r.asin))];
      if (!asins.length) return out;
      const days = await loadStockDaysByAsin(getTenantPool(dbName), marketplaceId, asins, start, end);
      for (const [id, rows] of byCampaign) out.set(id, stockFactorOf(rows, days));
    } catch (err) {
      logger.warn(`budget-pacer: stock read failed in ${dbName} mkt=${marketplaceId}, no stock adjustment: ${(err as Error).message}`);
    }
    return out;
  },

  /**
   * Queues today's top-up checks (TOPUP_LOCAL_HOURS in the marketplace's own day) that are still
   * ahead. One job id per account, marketplace, local day and hour, so a second pacer run the same
   * day adds nothing. Best-effort.
   */
  async scheduleTopUps(userId: string, dbName: string, marketplaceId: string, now: Date): Promise<void> {
    const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? 'UTC';
    const day = ymdInZone(now.getTime(), tz);
    const midnight = zoneMidnightMs(day, tz);
    for (const h of TOPUP_LOCAL_HOURS) {
      const delay = midnight + h * 3_600_000 - now.getTime();
      if (delay < 5 * 60_000) continue;
      await autopilotQueue.add(
        'budget-topup',
        { userId, dbName, marketplaceId, trigger: 'manual', task: 'topup' },
        { jobId: `autopilot_topup_${userId}_${marketplaceId}_${day}_${h}`, delay, removeOnComplete: { age: 2 * 86_400 }, removeOnFail: { age: 7 * 86_400 } },
      ).catch((err: Error) => logger.warn(`budget-pacer: top-up not queued userId=${userId} mkt=${marketplaceId}: ${err.message}`));
    }
  },

  /**
   * The afternoon top-up (senior's brief, Dec 2026): campaigns that sell well and have used most
   * of today's budget get more now, from today's money not handed out yet (the morning keeps
   * TOPUP_RESERVE_PCT back, and campaigns that cannot use their share leave some too). Runs only
   * when the morning run of today acted live and planned top-ups, so it never acts in practice
   * mode, in "Ask me first", from 90% of the cap, or while Autopilot is paused. Never past the
   * day's money; the next morning run sets every budget again.
   */
  async topUp(userId: string, dbName: string, marketplaceId: string, now = new Date()): Promise<string> {
    if (!isPacerLive()) return 'practice';
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    if (!settings?.monthly_budget_cap || settings.mode !== 'auto' || settings.paused_at != null) return 'not acting';
    const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['budget_paced', 'budget_cap_reached', 'budget_restored', 'budget_waiting']);
    const detail = (last?.detail ?? null) as { top_ups?: boolean; allowedToday?: number; month?: string } | null;
    // Today's morning run, and it planned top-ups (pace, not tight, acted live).
    if (last?.kind !== 'budget_paced' || !detail?.top_ups || !(Number(detail.allowedToday) > 0)
      || now.getTime() / 1000 - last.created_at > 20 * 3600) return 'no top-ups today';

    const managed = await autopilotRepository.listManagedCampaignIds(dbName, marketplaceId);
    if (!managed.length) return 'no managed campaigns';
    const snaps = await changeEventRepository.campaigns(dbName, marketplaceId, managed);
    const running = managed.filter((id) => {
      const st = String(snaps.get(id)?.state ?? 'ENABLED').toUpperCase();
      return st !== 'PAUSED' && st !== 'ARCHIVED';
    });
    if (!running.length) return 'nothing running';

    // Amazon's live budget usage, per ad type.
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const usage = new Map<string, { budget: number; usedPct: number }>();
    for (const t of ['SP', 'SB', 'SD'] as const) {
      const ids = running.filter((id) => adTypeOf(snaps.get(id)?.ad_type ?? null) === t);
      if (!ids.length) continue;
      try {
        const r = await client.getBudgetUsage(t, ids);
        for (const u of r.usage) {
          // No budget in Amazon's answer: the stored one, so the day's room is never overstated.
          const budget = u.budget > 0 ? u.budget : Number(snaps.get(u.campaignId)?.budget ?? 0);
          usage.set(u.campaignId, { budget, usedPct: u.usedPct });
        }
      } catch (err) {
        logger.warn(`budget-pacer: top-up ${t} usage read failed in ${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      }
    }
    if (!usage.size) return 'no usage';

    // Room = today's money minus every running campaign's budget now (unread = its stored budget).
    const handedOut = running.reduce((a, id) => a + (usage.get(id)?.budget ?? Number(snaps.get(id)?.budget ?? 0)), 0);
    const room = Number(detail.allowedToday) - handedOut;
    if (room <= 0) return 'no room';

    const { perCampaign } = await this.measure(dbName, marketplaceId, managed, now);
    const per = new Map(perCampaign.map((c) => [c.id, c]));
    const spend = perCampaign.reduce((a, c) => a + c.spend30, 0);
    const avgRoas = spend > 0 ? perCampaign.reduce((a, c) => a + c.sales30, 0) / spend : 0;
    const state = await autopilotRepository.listBudgetState(dbName, marketplaceId);
    const own = ownBudgets(state);
    const stock = await this.stockFactors(dbName, marketplaceId, running, now);

    const limitOf = await budgetLimits(dbName, marketplaceId);
    const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? 'UTC';
    const day = ymdInZone(now.getTime(), tz);
    const dayStart = zoneMidnightMs(day, tz);
    const dayEnd = zoneMidnightMs(addDays(day, 1), tz);
    const candidates: TopUpCandidate[] = running.flatMap((id) => {
      const u = usage.get(id);
      if (!u) return [];
      const p = budgetPace(u.budget, u.usedPct, now.getTime(), dayStart, dayEnd);
      return [{
        id, budget: u.budget, usedPct: u.usedPct, level: p.level,
        spend30: per.get(id)?.spend30 ?? 0, sales30: per.get(id)?.sales30 ?? 0,
        ownBudget: own.get(id) ?? snaps.get(id)?.budget ?? null, stockFactor: stock.get(id),
        maxBudget: limitOf(snaps.get(id)?.ad_type ?? null),
      }];
    });
    const plan = planTopUps(room, candidates, avgRoas, settings.target_acos ?? null, getBidLimits(marketplaceId).decimals);
    if (!plan.length) return 'nobody to top up';

    const sent = await this.send(dbName, marketplaceId, plan.map((p) => ({
      id: p.id, adType: snaps.get(p.id)?.ad_type ?? null, budget: p.budget,
      before: { budget: usage.get(p.id)?.budget ?? snaps.get(p.id)?.budget ?? null, state: snaps.get(p.id)?.state ?? null },
      name: snaps.get(p.id)?.name ?? null,
    })), null);
    if (!sent) return 'refused';
    const cur = currencySymbolFor(marketplaceId);
    const extra = plan.reduce((a, p) => a + p.extra, 0);
    const msg = `${sent} campaign(s) selling well were close to running out of budget, so Autopilot gave them ${cur}${extra.toFixed(2)} more for today, within today's share of the monthly budget.`;
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'budget_topup',
      detail: { message: msg, month: detail.month, room: round2(room), topped: plan.map((p) => ({ id: p.id, budget: p.budget, extra: p.extra })) },
      message: msg,
    });
    logger.info(`budget-pacer: top-up userId=${userId} mkt=${marketplaceId} room=${round2(room)} campaigns=${sent} extra=${round2(extra)}`);
    return 'topped up';
  },

  /** The seller's OK in "Ask me first": runs today's pacing once, changes included. */
  async approve(userId: string, dbName: string, marketplaceId: string): Promise<{ result: string; status: PacerStatus }> {
    const result = await this.run(userId, dbName, marketplaceId, new Date(), { approved: true });
    return { result, status: await this.status(dbName, marketplaceId) };
  },

  /**
   * "Ask me first" at the cap: one email a month asking the seller to approve on the Autopilot
   * page (the job id keeps it to one per month). Best-effort.
   */
  async askByEmail(
    userId: string, marketplaceId: string, pace: MonthPace, cap: number, money: (n: number) => string,
    action: 'floor' | 'pause', campaigns: number, minBudget: number,
  ): Promise<void> {
    const what = action === 'pause'
      ? `pause the ${campaigns} campaign(s) it manages until the 1st`
      : `set the ${campaigns} campaign(s) it manages to the minimum budget of ${money(minBudget)} a day until the 1st`;
    await queueAutopilotNotice(userId, {
      logAs: 'Autopilot monthly budget, approval needed',
      subject: 'Your monthly ad budget is used up: approve the next step',
      heading: 'Your monthly ad budget is used up',
      paragraphs: [
        `Autopilot's campaigns have spent ${money(pace.spent)} of your ${money(cap)} monthly budget.`,
        `You chose "Ask me first", so Autopilot has not changed anything. To stay within the budget it would ${what}.`,
        'Approve it on the Autopilot page, or raise the monthly budget there to keep spending.',
      ],
    }, `autopilot-budget-ask-${userId}-${marketplaceId}-${pace.month}`).catch((err: unknown) =>
      logger.warn(`budget-pacer: ask email failed userId=${userId} mkt=${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`));
  },

  /**
   * Keeps autopilot_settings.budget_raises_month in step with the month's spend: set (with a
   * diary line) the first day 90% of the cap is spent, cleared when the cap is raised back
   * under it. A new month needs nothing: the stored month no longer matches. Practice mode
   * stops no raise; it says it would, once a month.
   */
  async syncRaisesStop(
    dbName: string, marketplaceId: string, stored: string | null, pace: MonthPace, live: boolean,
    practice: string, money: (n: number) => string,
  ): Promise<void> {
    const onThisMonth = stored === pace.month;
    if (pace.tight && !onThisMonth) {
      if (live) await this.setRaisesMonth(dbName, marketplaceId, pace.month);
      else {
        // Practice: say it once a month, not every day.
        const prev = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['safety_raises_stopped']);
        if ((prev?.detail as { month?: string } | null)?.month === pace.month) return;
      }
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'safety_raises_stopped',
        detail: { month: pace.month, spent: pace.spent, cap: pace.cap, reason: 'budget' },
        message: `${practice}${Math.round(pace.spentPct)}% of the ${money(pace.cap)} monthly budget is spent, so the AI stopped raising bids until the 1st. Cuts and everything else carry on.`,
      });
    } else if (!pace.tight && onThisMonth) {
      await this.setRaisesMonth(dbName, marketplaceId, null);
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'safety_cleared',
        detail: { month: pace.month, reason: 'budget' },
        message: 'The monthly budget has room again, so the AI may raise bids again.',
      });
    }
  },

  /** Best-effort: a tenant not migrated yet has no column, and pacing must not stop for it. */
  async setRaisesMonth(dbName: string, marketplaceId: string, month: string | null): Promise<void> {
    await autopilotRepository.setBudgetRaisesMonth(dbName, marketplaceId, month)
      .catch((err: Error) => logger.warn(`budget-pacer: raises stop not stored in ${dbName} mkt=${marketplaceId}: ${err.message}`));
  },

  /**
   * Sends budget or state changes to Amazon, grouped by ad type; records what was accepted
   * in History (source "autopilot") and in the pacer's memory. Returns how many landed.
   */
  async send(
    dbName: string,
    marketplaceId: string,
    items: Array<{ id: string; adType: string | null; budget?: number; state?: 'PAUSED' | 'ENABLED';
      before: { budget: number | null; state: string | null }; name: string | null }>,
    pauseMonth: string | null,
  ): Promise<number> {
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const byType = new Map<string, typeof items>();
    for (const it of items) {
      const t = adTypeOf(it.adType);
      byType.set(t, [...(byType.get(t) ?? []), it]);
    }

    const ok = new Set<string>();
    for (const [t, list] of byType) {
      const payload = list.map((it) => ({
        campaignId: it.id,
        ...(it.budget !== undefined ? { budget: { budgetType: 'DAILY', budget: it.budget } } : {}),
        ...(it.state ? { state: it.state } : {}),
      }));
      try {
        const resp = t === 'SB' ? await client.bulkUpdateSBCampaigns(payload)
          : t === 'SD' ? await client.bulkUpdateSDCampaigns(payload)
          : await client.bulkUpdateSPCampaigns(payload);
        for (const id of acceptedIds(resp)) ok.add(id);
      } catch (err) {
        logger.warn(`budget-pacer: ${t} update failed for ${list.length} campaign(s) in ${dbName}: ${(err as Error).message}`);
      }
    }

    const landed = items.filter((it) => ok.has(it.id));
    const history: ChangeEventInput[] = landed.map((it) => ({
      marketplace_id: marketplaceId, ad_type: adTypeOf(it.adType),
      entity_type: 'campaign', entity_id: it.id, entity_label: it.name,
      campaign_id: it.id, campaign_name: it.name,
      field: it.state ? 'state' : 'budget',
      old_value: it.state ? (it.before.state ?? 'ENABLED') : it.before.budget,
      new_value: it.state ?? it.budget ?? null,
      source: 'autopilot', source_name: 'Monthly budget',
    }));
    await changeEventService.record(dbName, history);
    await autopilotRepository.storeCampaignBudgets(dbName, marketplaceId, landed
      .filter((it) => it.budget !== undefined).map((it) => ({ campaign_id: it.id, budget: it.budget! })));
    await autopilotRepository.saveBudgetState(dbName, marketplaceId, landed.map((it) => ({
      campaign_id: it.id, ad_type: it.adType, original_budget: it.before.budget,
      last_budget: it.budget ?? it.before.budget,
      paused_by_pacer: it.state === 'PAUSED',
      paused_month: it.state === 'PAUSED' ? pauseMonth : null,
    })));
    return landed.length;
  },

  /**
   * Hands campaigns back: their original daily budget, and — only for the ones the pacer
   * paused — switched back on. `unpause` only lifts the pauses and keeps pacing the budgets.
   */
  async restore(
    dbName: string,
    marketplaceId: string,
    rows: Awaited<ReturnType<typeof autopilotRepository.listBudgetState>>,
    what: 'all' | 'unpause',
  ): Promise<void> {
    const snaps = await changeEventRepository.campaigns(dbName, marketplaceId, rows.map((r) => r.campaign_id));
    const items = rows
      .map((r) => {
        const snap = snaps.get(r.campaign_id);
        return {
          id: r.campaign_id, adType: r.ad_type, name: snap?.name ?? null,
          ...(what === 'all' && r.original_budget != null ? { budget: r.original_budget } : {}),
          ...(r.paused_by_pacer ? { state: 'ENABLED' as const } : {}),
          before: { budget: snap?.budget ?? r.last_budget, state: r.paused_by_pacer ? 'PAUSED' : (snap?.state ?? null) },
        };
      })
      .filter((it) => it.budget !== undefined || it.state !== undefined);

    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const ok = new Set<string>();
    for (const t of ['SP', 'SB', 'SD'] as const) {
      const list = items.filter((it) => adTypeOf(it.adType) === t);
      if (!list.length) continue;
      const payload = list.map((it) => ({
        campaignId: it.id,
        ...(it.budget !== undefined ? { budget: { budgetType: 'DAILY', budget: it.budget } } : {}),
        ...(it.state ? { state: it.state } : {}),
      }));
      try {
        const resp = t === 'SB' ? await client.bulkUpdateSBCampaigns(payload)
          : t === 'SD' ? await client.bulkUpdateSDCampaigns(payload)
          : await client.bulkUpdateSPCampaigns(payload);
        for (const id of acceptedIds(resp)) ok.add(id);
      } catch (err) {
        logger.warn(`budget-pacer: restore ${t} failed in ${dbName}: ${(err as Error).message}`);
      }
    }

    const landed = items.filter((it) => ok.has(it.id));
    await changeEventService.record(dbName, landed.flatMap((it): ChangeEventInput[] => {
      const base = {
        marketplace_id: marketplaceId, ad_type: adTypeOf(it.adType), entity_type: 'campaign' as const,
        entity_id: it.id, entity_label: it.name, campaign_id: it.id, campaign_name: it.name,
        source: 'autopilot' as const, source_name: 'Monthly budget',
      };
      return [
        ...(it.budget !== undefined ? [{ ...base, field: 'budget' as const, old_value: it.before.budget, new_value: it.budget }] : []),
        ...(it.state ? [{ ...base, field: 'state' as const, old_value: 'PAUSED', new_value: 'ENABLED' }] : []),
      ];
    }));

    await autopilotRepository.storeCampaignBudgets(dbName, marketplaceId, landed
      .filter((it) => it.budget !== undefined && it.budget !== null).map((it) => ({ campaign_id: it.id, budget: Number(it.budget) })));
    if (what === 'all') {
      await autopilotRepository.clearBudgetState(dbName, marketplaceId, landed.map((it) => it.id));
    } else {
      await autopilotRepository.saveBudgetState(dbName, marketplaceId, rows
        .filter((r) => ok.has(r.campaign_id))
        .map((r) => ({ ...r, paused_by_pacer: false, paused_month: null })));
    }
  },
};

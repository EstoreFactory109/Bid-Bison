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
 *   4. Cap reached: the managed campaigns are PAUSED until the 1st. On the 1st, the pacer
 *      switches back on exactly the campaigns it paused — never one the seller paused.
 *   5. Cap removed (or Autopilot off / paused): every budget is handed back to what it was
 *      before the pacer first touched it, and its pauses are lifted.
 *
 * PRACTICE MODE. Until AUTOPILOT_BUDGET_PACER_LIVE=true, the pacer does every calculation
 * and writes a diary line saying what it WOULD do, but sends nothing to Amazon. Budgets are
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
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';

/** Held back from the cap: reports arrive about a day late, so today's spend is unseen. */
export const SAFETY_BUFFER_PCT = 5;
/** Ahead of pace = spent share of the cap runs this far ahead of the month's elapsed share. */
const AHEAD_MARGIN_PCT = 10;
/** A budget change smaller than this is not worth an API call (or a History row). */
const MIN_CHANGE_PCT = 5;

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
  // so the money is spread over them too, not only from today. (The pacer runs about 03:00
  // UTC, before the US/UK reports for yesterday land; dividing by "today onwards" let it hand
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

  const round2 = (n: number): number => Math.round(n * 100) / 100;
  return {
    cap, spent: round2(spent), remaining: round2(remaining), daysLeft, daysInMonth,
    allowedToday: round2(allowedToday), status,
    month: monthKey,
  };
}

export interface PaceCampaign {
  id: string;
  spend30: number;
  sales30: number;
}

/**
 * Shares one day's money across campaigns. Pure, for the tests.
 *
 * Each campaign starts from its share of the last 30 days' spend (where the money already
 * goes), nudged by how well it turns spend into sales against the group (ROAS relative to
 * the average, held between ×0.5 and ×2). A campaign with no recent spend gets a small,
 * equal starter share so it is not starved to zero. Nobody goes below `minBudget`.
 */
export function splitBudget(
  allowed: number,
  campaigns: PaceCampaign[],
  minBudget: number,
  decimals = 2,
): Map<string, number> {
  const out = new Map<string, number>();
  if (!campaigns.length) return out;

  const totalSpend = campaigns.reduce((a, c) => a + Math.max(0, c.spend30), 0);
  const totalSales = campaigns.reduce((a, c) => a + Math.max(0, c.sales30), 0);
  const avgRoas = totalSpend > 0 ? totalSales / totalSpend : 0;
  const starter = totalSpend > 0 ? totalSpend * 0.02 : 1;

  const weights = campaigns.map((c) => {
    const base = c.spend30 > 0 ? c.spend30 : starter;
    const roas = c.spend30 > 0 ? c.sales30 / c.spend30 : avgRoas;
    const factor = avgRoas > 0 ? Math.min(2, Math.max(0.5, roas / avgRoas)) : 1;
    return base * factor;
  });
  const sum = weights.reduce((a, w) => a + w, 0) || 1;

  const f = 10 ** decimals;
  campaigns.forEach((c, i) => {
    const share = (allowed * weights[i]!) / sum;
    out.set(c.id, Math.max(minBudget, Math.floor(share * f) / f));
  });
  return out;
}

/** The smallest daily budget Amazon takes: 1 in most currencies, 100 in yen. */
export function minDailyBudget(marketplaceId: string): number {
  return getBidLimits(marketplaceId).decimals === 0 ? 100 : 1;
}

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/** Newest report day across SP/SB/SD campaign reports (YYYY-MM-DD, formatted in SQL), or null. */
async function newestReportDay(dbName: string, marketplaceId: string): Promise<string | null> {
  const { getTenantPool } = await import('../lib/tenant-db.js');
  const [rows] = await getTenantPool(dbName).query<import('mysql2/promise').RowDataPacket[]>(
    `SELECT GREATEST(
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sp_targeting_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sb_campaigns_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sd_campaigns_report WHERE marketplace_id = ?), '')
     ) AS d`,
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
}

export const budgetPacerService = {
  /** Month-to-date spend and 30-day metrics for the campaigns Autopilot manages. */
  async measure(dbName: string, marketplaceId: string, managed: string[], today: Date): Promise<{
    spentThisMonth: number; perCampaign: PaceCampaign[]; dataThrough: string | null;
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
    return { spentThisMonth, perCampaign: [...per.values()], dataThrough: dataThrough && dataThrough < yesterday ? dataThrough : yesterday };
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
    const base: PacerStatus = {
      enabled: cap != null, live: isPacerLive(), cap, currency: currencySymbolFor(marketplaceId),
      pace: null, managed_campaigns: managed.length,
      paused_by_pacer: state.filter((s) => s.paused_by_pacer).length,
      last_run_at: last?.created_at ?? null,
      last_message: (last?.detail as { message?: string } | null)?.message ?? null,
    };
    if (cap == null || !managed.length) return base;
    const { spentThisMonth, dataThrough } = await this.measure(dbName, marketplaceId, managed, today);
    return { ...base, pace: paceMonth(cap, spentThisMonth, today, SAFETY_BUFFER_PCT, dataThrough) };
  },

  /** The daily run. Safe to call any number of times a day. */
  async run(userId: string, dbName: string, marketplaceId: string, today = new Date()): Promise<string> {
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    const live = isPacerLive();
    const state = await autopilotRepository.listBudgetState(dbName, marketplaceId);
    const cur = currencySymbolFor(marketplaceId);
    const money = (n: number): string => `${cur}${n.toFixed(2)}`;
    const practice = live ? '' : 'Practice run, nothing was changed: ';

    const capActive = settings?.monthly_budget_cap != null && settings.mode !== 'off' && settings.paused_at == null;

    // ── cap gone (or Autopilot off/paused): give everything back ──────────────
    if (!capActive) {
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

    const { spentThisMonth, perCampaign, dataThrough } = await this.measure(dbName, marketplaceId, managed, today);
    const pace = paceMonth(cap, spentThisMonth, today, SAFETY_BUFFER_PCT, dataThrough);
    const snaps = await changeEventRepository.campaigns(dbName, marketplaceId, managed);
    // Only campaigns that can spend share the day's money: a paused or archived one given a
    // share left the running ones short (unknown state counts as running).
    const running = perCampaign.filter((c) => {
      const st = String(snaps.get(c.id)?.state ?? 'ENABLED').toUpperCase();
      return st !== 'PAUSED' && st !== 'ARCHIVED';
    });

    // ── cap reached: pause until the 1st ───────────────────────────────────────
    if (pace.status === 'reached') {
      const toPause = managed.filter((id) => (snaps.get(id)?.state ?? 'ENABLED') === 'ENABLED');
      let paused = 0;
      if (live && toPause.length) {
        paused = await this.send(dbName, marketplaceId, toPause.map((id) => ({
          id, adType: snaps.get(id)?.ad_type ?? null, state: 'PAUSED' as const,
          before: { budget: snaps.get(id)?.budget ?? null, state: 'ENABLED' },
          name: snaps.get(id)?.name ?? null,
        })), pace.month);
      }
      const msg = `${practice}You have spent ${money(pace.spent)} of your ${money(cap)} monthly budget, so Autopilot paused ${live ? paused : toPause.length} campaign(s) until the 1st.`;
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_cap_reached',
        detail: { ...pace, message: msg }, message: msg,
      });
      return 'cap reached';
    }

    // ── on the way: share today's money ────────────────────────────────────────
    // Money is available again this month (the seller raised the cap): lift this month's
    // pauses before sharing it out.
    const pausedThisMonth = state.filter((s) => s.paused_by_pacer && s.paused_month === pace.month);
    if (pausedThisMonth.length) {
      if (live) await this.restore(dbName, marketplaceId, pausedThisMonth, 'unpause');
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_restored',
        detail: { campaigns: pausedThisMonth.length, message: 'Cap raised.' },
        message: `${practice}There is budget left this month again, so ${pausedThisMonth.length} paused campaign(s) were switched back on.`,
      });
    }

    const decimals = getBidLimits(marketplaceId).decimals;
    const budgets = splitBudget(pace.allowedToday, running, minDailyBudget(marketplaceId), decimals);
    const changes = [...budgets.entries()].filter(([id, b]) => {
      const now = snaps.get(id)?.budget ?? null;
      if (now == null || now <= 0) return true;
      return Math.abs(b - now) / now * 100 >= MIN_CHANGE_PCT;
    });
    let sent = 0;
    if (live && changes.length) {
      sent = await this.send(dbName, marketplaceId, changes.map(([id, b]) => ({
        id, adType: snaps.get(id)?.ad_type ?? null, budget: b,
        before: { budget: snaps.get(id)?.budget ?? null, state: snaps.get(id)?.state ?? null },
        name: snaps.get(id)?.name ?? null,
      })), null);
    }
    const pacing = pace.status === 'ahead' ? 'Spending is ahead of plan, so today is tighter.' : 'On track.';
    const msg = `${practice}Spent ${money(pace.spent)} of ${money(cap)} this month. ${pacing} Today's budget is ${money(pace.allowedToday)}, shared across ${budgets.size} campaign(s)${changes.length ? ` (${live ? sent : changes.length} budget(s) changed)` : ''}.`;
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: 'budget_paced',
      detail: { ...pace, changed: live ? sent : changes.length, message: msg }, message: msg,
    });
    logger.info(`budget-pacer: ${live ? 'live' : 'practice'} userId=${userId} mkt=${marketplaceId} spent=${pace.spent}/${cap} today=${pace.allowedToday} changes=${changes.length}`);
    return 'paced';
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

    if (what === 'all') {
      await autopilotRepository.clearBudgetState(dbName, marketplaceId, landed.map((it) => it.id));
    } else {
      await autopilotRepository.saveBudgetState(dbName, marketplaceId, rows
        .filter((r) => ok.has(r.campaign_id))
        .map((r) => ({ ...r, paused_by_pacer: false, paused_month: null })));
    }
  },
};

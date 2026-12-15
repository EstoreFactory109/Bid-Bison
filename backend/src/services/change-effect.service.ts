/**
 * change-effect.service.ts
 *
 * "What did this change do?" — the short line under each change on the History page.
 *
 *   bid on a keyword / target   14 days before the change against the days after it (up to
 *                               the next change of the same bid), judged with the SAME rules
 *                               the AI check uses (judgeChange), so the two never disagree
 *   keyword / target added      what it has done since it was added
 *   search term blocked         what it cost in the 30 days before it was blocked, in the
 *                               campaign it was blocked in (and whether it was moved)
 *   campaign budget / on-off    the campaign's numbers before and after
 *
 * Read-only and best-effort: a change whose numbers cannot be read simply has no line.
 * The days after a change are counted only up to the newest day Amazon's report has arrived
 * for (never past yesterday): a day with no report yet is not "a day with 0 clicks".
 *
 * UNITS: money is the marketplace's own currency; ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { acosOf, judgeChange, COMPARE_WINDOW_DAYS, type Verdict, type WindowStats } from '../utils/ai-check.util.js';
import type { ChangeEventRow } from '../repositories/change-event.repository.js';
import { ymd, daysBetween } from '../utils/time.util.js';
import { TARGETING_REPORT, type TargetingReportCols } from '../utils/targeting-report.util.js';
import { exactTermSql, movedPairSql } from '../utils/harvest-log.util.js';

const DAY = 86_400;
const BLOCKED_LOOKBACK_DAYS = 30;
const CACHE_MS = 5 * 60 * 1000;
const CONCURRENCY = 6;

export interface Stats { days: number; clicks: number; spend: number; sales: number; orders: number; acos: number | null }

export interface ChangeEffect {
  kind: 'bid' | 'added' | 'blocked' | 'campaign';
  /** Days of data after the change that the numbers cover. */
  days: number;
  before: Stats | null;
  after: Stats | null;
  /** Bid changes only: the AI check's verdict. */
  verdict: Verdict | null;
  /** One plain sentence about the verdict, from judgeChange. */
  reason: string | null;
  /** True when there are no reported days after the change yet (made today, or the report is late). */
  too_soon: boolean;
  /** Blocked terms: whose numbers `before` holds, the campaign it was blocked in or the whole account. */
  scope?: 'campaign' | 'account';
  /** Blocked terms: set when the term was MOVED to a manual campaign (added there, blocked here). */
  moved_to?: { campaign_name: string | null; as: 'keyword' | 'target' } | null;
}

const dayOf = (unix: number): string => ymd(new Date(unix * 1000));
export const addDays = (s: string, n: number): string => ymd(new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY * 1000));
export { daysBetween };

/** Where a keyword's numbers live, per ad type. Same tables the AI check reads. */
const TARGET_REPORT: Record<string, TargetingReportCols> = TARGETING_REPORT;

function stats(days: number, r: RowDataPacket | undefined): Stats {
  const s = {
    days,
    clicks: Number(r?.['clicks'] ?? 0),
    spend: Math.round(Number(r?.['spend'] ?? 0) * 100) / 100,
    sales: Math.round(Number(r?.['sales'] ?? 0) * 100) / 100,
    orders: Number(r?.['orders'] ?? 0),
  };
  const acos = acosOf(s);
  return { ...s, acos: acos == null ? null : Math.round(acos * 100) / 100 };
}

/**
 * The window a change is measured over: from the day after it, to the day before the next
 * change of the same thing (so a later change's effect is never credited to this one), never
 * past yesterday and never past `dataThrough`, the newest day the report holds (null = not
 * known, yesterday). Reports land a day or more late, and the days not in yet used to count
 * as days with no clicks. Pure, for the tests.
 */
export function afterWindow(
  changedAt: number, nextChangeAt: number | null, today: Date, dataThrough: string | null = null,
): { from: string; to: string; days: number } {
  const from = addDays(dayOf(changedAt), 1);
  let to = addDays(ymd(today), -1);
  if (nextChangeAt) { const cap = addDays(dayOf(nextChangeAt), -1); if (cap < to) to = cap; }
  if (dataThrough && dataThrough < to) to = dataThrough;
  return { from, to, days: Math.max(0, daysBetween(from, to) + 1) };
}

/** Newest report day (YYYY-MM-DD) of one ad type's keyword report, or null when unreadable. */
async function newestKeywordReportDay(dbName: string, mkt: string, adType: string): Promise<string | null> {
  const t = TARGET_REPORT[adType] ?? TARGET_REPORT['SP']!;
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') AS d FROM ${t.table} WHERE marketplace_id = ?`, [mkt],
  ).catch(() => [[] as RowDataPacket[]] as const);
  const d = String((rows as RowDataPacket[])[0]?.['d'] ?? '');
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

const cache = new Map<string, { at: number; effect: ChangeEffect | null }>();

function groupBy<T>(list: T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  return m;
}

export const changeEffectService = {
  /**
   * Effects for several changes at once. `nextChangeAt` maps a change id to when the same
   * thing changed next (null = it is still the latest).
   */
  async effectsFor(
    dbName: string,
    marketplaceId: string,
    rows: ChangeEventRow[],
    nextChangeAt: Map<number, number | null> = new Map(),
    today = new Date(),
  ): Promise<Map<number, ChangeEffect | null>> {
    const out = new Map<number, ChangeEffect | null>();
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId).catch(() => null);
    const target = settings?.target_acos ?? null;
    // The newest reported day per ad type, read once per call.
    const throughOf = new Map<string, Promise<string | null>>();
    const through = (adType: string | null): Promise<string | null> => {
      const k = adType && TARGET_REPORT[adType] ? adType : 'SP';
      if (!throughOf.has(k)) throughOf.set(k, newestKeywordReportDay(dbName, marketplaceId, k));
      return throughOf.get(k)!;
    };

    // Keyword and target changes (most of any page) are read in ONE query per ad type: each
    // keyword's daily numbers over the span every row needs, summed per window in memory.
    // The report table has no keyword index, so a query per row scanned the same days 50 times.
    const isKw = (r: ChangeEventRow): boolean =>
      !!r.entity_id && (r.entity_type === 'keyword' || r.entity_type === 'target') && (r.field === 'bid' || r.field === 'created');
    const kwRows = rows.filter((r) => {
      if (!isKw(r)) return false;
      const key = `${dbName}|${r.id}|${nextChangeAt.get(r.id) ?? '-'}|${ymd(today)}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_MS) { out.set(r.id, hit.effect); return false; }
      return true;
    });
    for (const [adType, list] of groupBy(kwRows, (r) => r.ad_type ?? 'SP')) {
      const dataThrough = await through(adType);
      const daily = await this.dailyStats(dbName, marketplaceId, adType, list, nextChangeAt, today, dataThrough).catch(() => null);
      for (const r of list) {
        const effect = daily ? this.fromDaily(r, daily.get(String(r.entity_id)) ?? new Map(), nextChangeAt.get(r.id) ?? null, target, today, dataThrough) : null;
        cache.set(`${dbName}|${r.id}|${nextChangeAt.get(r.id) ?? '-'}|${ymd(today)}`, { at: Date.now(), effect });
        out.set(r.id, effect);
      }
    }

    const queue = rows.filter((r) => !isKw(r));
    const work = async (): Promise<void> => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const next = nextChangeAt.get(r.id) ?? null;
        const key = `${dbName}|${r.id}|${next ?? '-'}|${ymd(today)}`;
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_MS) { out.set(r.id, hit.effect); continue; }
        const effect = await through(r.ad_type)
          .then((dataThrough) => this.one(dbName, marketplaceId, r, next, target, today, dataThrough))
          .catch(() => null);
        cache.set(key, { at: Date.now(), effect });
        out.set(r.id, effect);
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, work));
    if (cache.size > 5000) cache.clear();
    return out;
  },

  /** keyword id → day → numbers, for every row in `list`, in one query. */
  async dailyStats(
    dbName: string, mkt: string, adType: string, list: ChangeEventRow[],
    nextChangeAt: Map<number, number | null>, today: Date, dataThrough: string | null = null,
  ): Promise<Map<string, Map<string, { clicks: number; spend: number; sales: number; orders: number }>>> {
    const t = TARGET_REPORT[adType] ?? TARGET_REPORT['SP']!;
    let from = '9999-12-31', to = '0000-01-01';
    for (const r of list) {
      const b = addDays(dayOf(r.created_at), -COMPARE_WINDOW_DAYS);
      const w = afterWindow(r.created_at, nextChangeAt.get(r.id) ?? null, today, dataThrough);
      if (b < from) from = b;
      if (w.to > to) to = w.to;
    }
    const ids = [...new Set(list.map((r) => String(r.entity_id)))];
    const out = new Map<string, Map<string, { clicks: number; spend: number; sales: number; orders: number }>>();
    const pool = getTenantPool(dbName);
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT ${t.id} AS id, DATE_FORMAT(report_date, '%Y-%m-%d') AS d,
                SUM(clicks) AS clicks, SUM(cost) AS spend, SUM(${t.sales}) AS sales, SUM(${t.orders}) AS orders
           FROM ${t.table}
          WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND ${t.id} IN (${part.map(() => '?').join(',')})
          GROUP BY ${t.id}, report_date`,
        [mkt, from, to, ...part],
      );
      for (const x of rows as RowDataPacket[]) {
        const id = String(x['id']);
        const m = out.get(id) ?? new Map();
        m.set(String(x['d']), {
          clicks: Number(x['clicks'] ?? 0), spend: Number(x['spend'] ?? 0),
          sales: Number(x['sales'] ?? 0), orders: Number(x['orders'] ?? 0),
        });
        out.set(id, m);
      }
    }
    return out;
  },

  /** One keyword change's effect from its preloaded daily numbers. Pure, for the tests. */
  fromDaily(
    r: ChangeEventRow,
    days: Map<string, { clicks: number; spend: number; sales: number; orders: number }>,
    nextChangeAt: number | null,
    targetAcos: number | null,
    today: Date,
    dataThrough: string | null = null,
  ): ChangeEffect {
    const sum = (from: string, to: string, n: number): Stats => {
      const acc = { clicks: 0, spend: 0, sales: 0, orders: 0 };
      for (const [d, v] of days) {
        if (d < from || d > to) continue;
        acc.clicks += v.clicks; acc.spend += v.spend; acc.sales += v.sales; acc.orders += v.orders;
      }
      return stats(n, acc as unknown as RowDataPacket);
    };
    const changeDay = dayOf(r.created_at);
    const win = afterWindow(r.created_at, nextChangeAt, today, dataThrough);
    const tooSoon = win.days <= 0;
    const after = tooSoon ? null : sum(win.from, win.to, win.days);
    if (r.field === 'created') {
      return { kind: 'added', days: win.days, before: null, after, verdict: null, reason: null, too_soon: tooSoon };
    }
    const before = sum(addDays(changeDay, -COMPARE_WINDOW_DAYS), addDays(changeDay, -1), COMPARE_WINDOW_DAYS);
    if (tooSoon || !after) {
      return { kind: 'bid', days: 0, before, after: null, verdict: 'measuring', reason: null, too_soon: true };
    }
    const j = judgeChange({
      direction: Number(r.new_value) > Number(r.old_value) ? 'raise' : 'lower',
      daysSince: win.days,
      before: before as WindowStats,
      after: after as WindowStats,
      targetAcos,
    });
    return { kind: 'bid', days: win.days, before, after, verdict: j.verdict, reason: j.reason, too_soon: false };
  },

  /**
   * A blocked search term: what it cost IN THE CAMPAIGN (and ad group) it was blocked in, over
   * the 30 days before the block. The same term in other campaigns is not this block's money:
   * That Mouse (Dec 2026) saw "£2,152 for 710 orders" for a term that cost £34 there, summed
   * over 185 campaigns and both spellings ("pokémon" / "pokemon", accent-insensitive match).
   * A row with no campaign (none are written today) falls back to the whole account and says so.
   * Also says when the block was the second half of a MOVE (`moved_to`): Autopilot added the
   * selling term to a manual campaign and blocked it here so the two do not compete.
   */
  async blocked(dbName: string, mkt: string, r: ChangeEventRow): Promise<ChangeEffect> {
    const day = dayOf(r.created_at);
    const pool = getTenantPool(dbName);
    const where = ['marketplace_id = ?', `${exactTermSql('search_term')} = ${exactTermSql('?')}`, 'report_date BETWEEN ? AND ?'];
    const params: unknown[] = [mkt, r.entity_label, addDays(day, -BLOCKED_LOOKBACK_DAYS), addDays(day, -1)];
    if (r.campaign_id) { where.push('campaign_id = ?'); params.push(r.campaign_id); }
    if (r.ad_group_id) { where.push('ad_group_id = ?'); params.push(r.ad_group_id); }
    const [[rows], [moved]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT SUM(clicks) AS clicks, SUM(cost) AS spend, SUM(sales14d) AS sales, SUM(purchases14d) AS orders
           FROM sp_search_term_report WHERE ${where.join(' AND ')}`,
        params,
      ),
      pool.query<RowDataPacket[]>(
        `SELECT mv.campaign_name, mv.entity_type FROM change_events a
           JOIN change_events mv ON ${movedPairSql('a', 'mv')}
          WHERE a.id = ? LIMIT 1`,
        [r.id],
      ).catch(() => [[] as RowDataPacket[]] as const),
    ]);
    const m = (moved as RowDataPacket[])[0];
    return {
      kind: 'blocked', days: 0, before: stats(BLOCKED_LOOKBACK_DAYS, (rows as RowDataPacket[])[0]), after: null,
      verdict: null, reason: null, too_soon: false,
      scope: r.campaign_id ? 'campaign' : 'account',
      moved_to: m ? { campaign_name: m['campaign_name'] == null ? null : String(m['campaign_name']), as: m['entity_type'] === 'target' ? 'target' : 'keyword' } : null,
    };
  },

  async one(
    dbName: string, mkt: string, r: ChangeEventRow, nextChangeAt: number | null, targetAcos: number | null, today: Date,
    dataThrough: string | null = null,
  ): Promise<ChangeEffect | null> {
    if (!r.entity_id) return null;
    const isTarget = r.entity_type === 'keyword' || r.entity_type === 'target';

    if (isTarget && (r.field === 'bid' || r.field === 'created')) {
      const t = TARGET_REPORT[r.ad_type ?? 'SP'] ?? TARGET_REPORT['SP']!;
      const win = afterWindow(r.created_at, nextChangeAt, today, dataThrough);
      const tooSoon = win.days <= 0;
      const changeDay = dayOf(r.created_at);
      const beforeFrom = addDays(changeDay, -COMPARE_WINDOW_DAYS);
      const beforeTo = addDays(changeDay, -1);
      const pool = getTenantPool(dbName);
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN clicks ELSE 0 END) AS b_clicks,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN cost ELSE 0 END) AS b_spend,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN ${t.sales} ELSE 0 END) AS b_sales,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN ${t.orders} ELSE 0 END) AS b_orders,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN clicks ELSE 0 END) AS a_clicks,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN cost ELSE 0 END) AS a_spend,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN ${t.sales} ELSE 0 END) AS a_sales,
           SUM(CASE WHEN report_date BETWEEN ? AND ? THEN ${t.orders} ELSE 0 END) AS a_orders
         FROM ${t.table}
        WHERE marketplace_id = ? AND ${t.id} = ? AND report_date BETWEEN ? AND ?`,
        [
          beforeFrom, beforeTo, beforeFrom, beforeTo, beforeFrom, beforeTo, beforeFrom, beforeTo,
          win.from, win.to, win.from, win.to, win.from, win.to, win.from, win.to,
          mkt, r.entity_id, beforeFrom, tooSoon ? beforeTo : win.to,
        ],
      );
      const x = (rows as RowDataPacket[])[0] ?? {};
      const pick = (p: string) => ({ clicks: x[`${p}_clicks`], spend: x[`${p}_spend`], sales: x[`${p}_sales`], orders: x[`${p}_orders`] }) as RowDataPacket;
      const after = tooSoon ? null : stats(win.days, pick('a'));

      if (r.field === 'created') {
        return { kind: 'added', days: win.days, before: null, after, verdict: null, reason: null, too_soon: tooSoon };
      }
      const before = stats(COMPARE_WINDOW_DAYS, pick('b'));
      if (tooSoon || !after) {
        return { kind: 'bid', days: 0, before, after: null, verdict: 'measuring', reason: null, too_soon: true };
      }
      const up = Number(r.new_value) > Number(r.old_value);
      const j = judgeChange({
        direction: up ? 'raise' : 'lower',
        daysSince: win.days,
        before: before as WindowStats,
        after: after as WindowStats,
        targetAcos,
      });
      return { kind: 'bid', days: win.days, before, after, verdict: j.verdict, reason: j.reason, too_soon: false };
    }

    if ((r.entity_type === 'negative_keyword' || r.entity_type === 'negative_target') && r.field === 'created' && r.entity_label) {
      return this.blocked(dbName, mkt, r);
    }

    if (r.entity_type === 'campaign' && (r.field === 'budget' || r.field === 'state')) {
      const win = afterWindow(r.created_at, nextChangeAt, today, dataThrough);
      const changeDay = dayOf(r.created_at);
      const snap = async (from: string, to: string): Promise<Stats> => {
        const b = await advertisingRepository.getCampaignMetricsSnapshot(dbName, mkt, from, to, String(r.entity_id));
        const row = [...b.sp, ...b.sb, ...b.sd][0];
        const days = daysBetween(from, to) + 1;
        return stats(days, row ? ({ clicks: row['clicks'], spend: row['spend'], sales: row['sales'], orders: row['orders'] } as RowDataPacket) : undefined);
      };
      const before = await snap(addDays(changeDay, -COMPARE_WINDOW_DAYS), addDays(changeDay, -1));
      const after = win.days > 0 ? await snap(win.from, win.to) : null;
      return { kind: 'campaign', days: win.days, before, after, verdict: null, reason: null, too_soon: win.days <= 0 };
    }

    return null;
  },
};

/**
 * strategy-insights.service.ts
 *
 * "How is this AI strategy doing?" — for one applied strategy on the AI Strategies page:
 *
 *   kpis      the strategy's campaigns together, last 30 days, against the 30 before
 *   compare   the same number of days before and after it was applied (7–90 days)
 *   changes   what it actually changed: bids up / down, pauses, keywords — and the latest few
 *   products  the products advertised in its campaigns, with their names
 *
 * Read-only. Numbers are scoped to the strategy's own campaign_list, using the same metrics
 * snapshot every other screen reads, so a campaign's spend here matches the dashboard.
 *
 * UNITS: money is the marketplace's own currency; ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { flattenBuckets, sumKpi } from './autopilot.service.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { noEmDash } from '../utils/plain-text.util.js';

const DAY = 86_400;
const MIN_COMPARE_DAYS = 7;
const MAX_COMPARE_DAYS = 90;
const MAX_PRODUCTS = 100;
/**
 * Short on purpose: the page should show the latest numbers. This only stops one seller
 * opening and closing the same row from re-running the same queries within a minute.
 */
const CACHE_MS = 60 * 1000;
/**
 * A comparison window counts only when report data exists for at least this share of its
 * days. A brand-new account has a few weeks of history; comparing 30 full days against the
 * 5 days that happen to exist before them produced "+585%" arrows that meant nothing.
 */
export const MIN_COVERAGE = 0.9;

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number): string => ymd(new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY * 1000));

export interface Totals { spend: number; sales: number; orders: number; clicks: number; acos: number | null; roas: number | null }

export interface CompareWindows {
  available: boolean;
  days: number;
  before: { start: string; end: string } | null;
  after: { start: string; end: string } | null;
  /** When the comparison will have its 7 days, while it does not yet. */
  available_on: string | null;
  applied_on: string;
}

/**
 * Equal windows either side of the day the strategy was applied. Pure, for the tests.
 * Report data ends yesterday, so "after" can run at most to yesterday.
 */
export function compareWindows(appliedAtSec: number, today: Date): CompareWindows {
  const appliedOn = ymd(new Date(appliedAtSec * 1000));
  const yesterday = ymd(new Date(today.getTime() - DAY * 1000));
  const daysAfter = Math.floor((Date.parse(`${yesterday}T00:00:00Z`) - Date.parse(`${appliedOn}T00:00:00Z`)) / (DAY * 1000)) + 1;
  if (daysAfter < MIN_COMPARE_DAYS) {
    return {
      available: false, days: Math.max(0, daysAfter), before: null, after: null, applied_on: appliedOn,
      available_on: addDays(appliedOn, MIN_COMPARE_DAYS + 1),
    };
  }
  const n = Math.min(MAX_COMPARE_DAYS, daysAfter);
  return {
    available: true, days: n, applied_on: appliedOn, available_on: null,
    before: { start: addDays(appliedOn, -n), end: addDays(appliedOn, -1) },
    after: { start: appliedOn, end: addDays(appliedOn, n - 1) },
  };
}

/** Sums only the campaigns in `ids`. Pure over the snapshot buckets, for the tests. */
export function totalsForCampaigns(
  buckets: { sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] },
  ids: Set<string>,
): Totals {
  const kpis = [...flattenBuckets(buckets).entries()].filter(([id]) => ids.has(id)).map(([, e]) => e.kpi);
  const t = sumKpi(kpis);
  const r2 = (n: number): number => Math.round(n * 100) / 100;
  return {
    spend: r2(t.spend), sales: r2(t.sales), orders: Math.round(t.orders), clicks: Math.round(t.clicks),
    acos: t.sales > 0 ? r2((t.spend / t.sales) * 100) : null,
    roas: t.spend > 0 ? r2(t.sales / t.spend) : null,
  };
}

/** Days in [start, end] that have any advertising report data at all, for the marketplace. */
export async function daysWithData(dbName: string, marketplaceId: string, start: string, end: string): Promise<number> {
  const pool = getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(DISTINCT d) AS n FROM (
       SELECT report_date AS d FROM sp_campaigns_report WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?
       UNION SELECT report_date FROM sb_campaigns_report WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?
       UNION SELECT report_date FROM sd_campaigns_report WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?
     ) x`,
    [marketplaceId, start, end, marketplaceId, start, end, marketplaceId, start, end],
  ).catch(() => [[{ n: 0 }] as RowDataPacket[], null] as const);
  return Number((rows as RowDataPacket[])[0]?.['n'] ?? 0);
}

/** The newest day any advertising report has for the marketplace — "data up to". */
export async function latestReportDate(dbName: string, marketplaceId: string): Promise<string | null> {
  const pool = getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT GREATEST(
       COALESCE((SELECT MAX(report_date) FROM sp_campaigns_report WHERE marketplace_id = ?), '1970-01-01'),
       COALESCE((SELECT MAX(report_date) FROM sb_campaigns_report WHERE marketplace_id = ?), '1970-01-01'),
       COALESCE((SELECT MAX(report_date) FROM sd_campaigns_report WHERE marketplace_id = ?), '1970-01-01')
     ) AS d`,
    [marketplaceId, marketplaceId, marketplaceId],
  ).catch(() => [[] as RowDataPacket[], null] as const);
  const d = (rows as RowDataPacket[])[0]?.['d'];
  if (!d) return null;
  const s = d instanceof Date ? ymd(d) : String(d).slice(0, 10);
  return s === '1970-01-01' ? null : s;
}

/** Whether a window has enough days of data to be compared against. Pure, for the tests. */
export function hasCoverage(daysWithDataIn: number, windowDays: number): boolean {
  return windowDays > 0 && daysWithDataIn / windowDays >= MIN_COVERAGE;
}

export interface StrategyInsights {
  currency: string;
  campaigns: number;
  target_acos: number | null;
  /** The newest day of report data — Amazon's reports run about a day behind. */
  data_through: string | null;
  /** prev_30 is null when there are not enough days of history before the last 30 to compare. */
  kpis: { last_30: Totals; prev_30: Totals | null };
  /** `not_enough_history`: the strategy is old enough, but the account's data does not reach back far enough before it. */
  compare: CompareWindows & { before_totals: Totals | null; after_totals: Totals | null; not_enough_history: boolean };
  changes: {
    total: number;
    bids_raised: number; bids_lowered: number;
    avg_raise_pct: number | null; avg_cut_pct: number | null;
    budgets: number; paused: number; resumed: number; keywords_added: number; terms_blocked: number;
    first_at: number | null; last_at: number | null;
    /** The newest few, in the History page's own row shape. */
    recent: Array<Record<string, unknown>>;
    /** True when counted from the 60-day rule log because History has nothing for it yet. */
    from_old_log: boolean;
  };
  products: { total: number; items: Array<{ asin: string; title: string | null; image_url: string | null }> };
}

const cache = new Map<string, { at: number; data: StrategyInsights }>();

export const strategyInsightsService = {
  async forStrategy(
    dbName: string,
    master: { id: number; marketplace_id: string; campaign_list: Record<string, string>; created_at: number; target_acos: number | null },
    today = new Date(),
  ): Promise<StrategyInsights> {
    const key = `${dbName}|${master.id}|${master.marketplace_id}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;

    const ids = new Set(Object.keys(master.campaign_list ?? {}));
    const mkt = master.marketplace_id;
    const yesterday = ymd(new Date(today.getTime() - DAY * 1000));
    const windowTotals = async (start: string, end: string): Promise<Totals> => {
      const buckets = await advertisingRepository.getCampaignMetricsSnapshot(dbName, mkt, start, end)
        .catch(() => ({ sp: [], sb: [], sd: [] }));
      return totalsForCampaigns(buckets as never, ids);
    };

    let cmp = compareWindows(master.created_at, today);
    const prevStart = addDays(yesterday, -59);
    const prevEnd = addDays(yesterday, -30);
    const [last30, prev30, prevDays, beforeDays, before, after, changes, products, dataThrough] = await Promise.all([
      windowTotals(addDays(yesterday, -29), yesterday),
      windowTotals(prevStart, prevEnd),
      daysWithData(dbName, mkt, prevStart, prevEnd),
      cmp.before ? daysWithData(dbName, mkt, cmp.before.start, cmp.before.end) : Promise.resolve(0),
      cmp.before ? windowTotals(cmp.before.start, cmp.before.end) : Promise.resolve(null),
      cmp.after ? windowTotals(cmp.after.start, cmp.after.end) : Promise.resolve(null),
      this.changes(dbName, mkt, master.id),
      this.products(dbName, mkt, [...ids]),
      latestReportDate(dbName, mkt),
    ]);

    // Before/after is only fair when the "before" days actually have data.
    const beforeOk = cmp.available && hasCoverage(beforeDays, cmp.days);
    if (cmp.available && !beforeOk) {
      cmp = { ...cmp, available: false, available_on: null };
    }

    const data: StrategyInsights = {
      currency: currencySymbolFor(mkt),
      campaigns: ids.size,
      target_acos: master.target_acos,
      data_through: dataThrough,
      kpis: { last_30: last30, prev_30: hasCoverage(prevDays, 30) ? prev30 : null },
      compare: {
        ...cmp,
        before_totals: beforeOk ? before : null,
        after_totals: beforeOk ? after : null,
        not_enough_history: cmp.before != null && !beforeOk,
      },
      changes,
      products,
    };
    cache.set(key, { at: Date.now(), data });
    if (cache.size > 2000) cache.clear();
    return data;
  },

  /** What the strategy changed: from History (kept forever), else from the 60-day rule log. */
  async changes(dbName: string, marketplaceId: string, masterId: number): Promise<StrategyInsights['changes']> {
    const pool = getTenantPool(dbName);
    const num = `CAST(new_value AS DECIMAL(12,2))`;
    const old = `CAST(old_value AS DECIMAL(12,2))`;
    const [agg] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total,
              SUM(field = 'bid' AND ${num} > ${old}) AS up,
              SUM(field = 'bid' AND ${num} < ${old}) AS down,
              AVG(CASE WHEN field = 'bid' AND ${num} > ${old} AND ${old} > 0 THEN (${num} - ${old}) / ${old} * 100 END) AS up_pct,
              AVG(CASE WHEN field = 'bid' AND ${num} < ${old} AND ${old} > 0 THEN (${old} - ${num}) / ${old} * 100 END) AS down_pct,
              SUM(field = 'budget') AS budgets,
              SUM(field = 'state' AND new_value = 'PAUSED') AS paused,
              SUM(field = 'state' AND new_value = 'ENABLED') AS resumed,
              SUM(field = 'created' AND entity_type IN ('keyword','target')) AS added,
              SUM(field = 'created' AND entity_type LIKE 'negative%') AS blocked,
              MIN(created_at) AS first_at, MAX(created_at) AS last_at
         FROM change_events
        WHERE marketplace_id = ? AND source_id = ? AND source <> 'you'`,
      [marketplaceId, masterId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const a = (agg as RowDataPacket[])[0] ?? {};
    const n = (k: string): number => Number(a[k] ?? 0);
    const pct = (k: string): number | null => (a[k] == null ? null : Math.round(Number(a[k])));

    if (n('total') > 0) {
      const [recent] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM change_events WHERE marketplace_id = ? AND source_id = ? AND source <> 'you'
          ORDER BY created_at DESC, id DESC LIMIT 5`,
        [marketplaceId, masterId],
      ).catch(() => [[] as RowDataPacket[], null] as const);
      return {
        total: n('total'), bids_raised: n('up'), bids_lowered: n('down'),
        avg_raise_pct: pct('up_pct'), avg_cut_pct: pct('down_pct'),
        budgets: n('budgets'), paused: n('paused'), resumed: n('resumed'),
        keywords_added: n('added'), terms_blocked: n('blocked'),
        first_at: a['first_at'] == null ? null : Number(a['first_at']),
        last_at: a['last_at'] == null ? null : Number(a['last_at']),
        recent: (recent as RowDataPacket[]).map((r) => ({
          ...r,
          source_name: noEmDash(r['source_name'] == null ? null : String(r['source_name'])),
          ...(r['entity_type'] === 'strategy'
            ? { entity_label: noEmDash(r['entity_label'] ?? null), old_value: noEmDash(r['old_value'] ?? null), new_value: noEmDash(r['new_value'] ?? null) }
            : {}),
          can_undo: false, cant_undo_reason: null,
        })),
        from_old_log: false,
      };
    }

    // Older than History: the rule log still has the last 60 days.
    const [logs] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total,
              SUM(old_bid IS NOT NULL AND new_bid IS NOT NULL AND new_bid > old_bid) AS up,
              SUM(old_bid IS NOT NULL AND new_bid IS NOT NULL AND new_bid < old_bid) AS down,
              AVG(CASE WHEN new_bid > old_bid AND old_bid > 0 THEN (new_bid - old_bid) / old_bid * 100 END) AS up_pct,
              AVG(CASE WHEN new_bid < old_bid AND old_bid > 0 THEN (old_bid - new_bid) / old_bid * 100 END) AS down_pct,
              SUM(new_budget IS NOT NULL) AS budgets,
              SUM(display_change_text LIKE 'Pause%') AS paused,
              MIN(date) AS first_d, MAX(date) AS last_d
         FROM adv_applied_rule_logs
        WHERE marketplace_id = ? AND master_rule_id = ? AND status = 'success'`,
      [marketplaceId, masterId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const l = (logs as RowDataPacket[])[0] ?? {};
    const ln = (k: string): number => Number(l[k] ?? 0);
    const toSec = (d: unknown): number | null => (d ? Math.floor(new Date(String(d)).getTime() / 1000) : null);
    return {
      total: ln('total'), bids_raised: ln('up'), bids_lowered: ln('down'),
      avg_raise_pct: l['up_pct'] == null ? null : Math.round(Number(l['up_pct'])),
      avg_cut_pct: l['down_pct'] == null ? null : Math.round(Number(l['down_pct'])),
      budgets: ln('budgets'), paused: ln('paused'), resumed: 0, keywords_added: 0, terms_blocked: 0,
      first_at: toSec(l['first_d']), last_at: toSec(l['last_d']),
      recent: [], from_old_log: ln('total') > 0,
    };
  },

  /** Products advertised in these campaigns (SP + SD), with names where the listing report has them. */
  async products(dbName: string, marketplaceId: string, campaignIds: string[]): Promise<StrategyInsights['products']> {
    if (!campaignIds.length) return { total: 0, items: [] };
    const pool = getTenantPool(dbName);
    const marks = campaignIds.map(() => '?').join(',');
    const params = [marketplaceId, ...campaignIds];
    const asins = new Set<string>();
    const collect = async (sql: string): Promise<void> => {
      const [rows] = await pool.query<RowDataPacket[]>(sql, params).catch(() => [[] as RowDataPacket[], null] as const);
      for (const r of rows as RowDataPacket[]) {
        const a = String(r['asin'] ?? '').trim().toUpperCase();
        if (a) asins.add(a);
      }
    };
    const sdAsin = `COALESCE(NULLIF(asin, ''), NULLIF(promoted_asin, '0'))`;
    await Promise.all([
      collect(`SELECT DISTINCT asin FROM advertising_product_ads WHERE marketplace_id = ? AND campaign_id IN (${marks}) AND asin IS NOT NULL AND asin <> ''`),
      collect(`SELECT DISTINCT advertised_asin AS asin FROM sp_advertised_product_report WHERE marketplace_id = ? AND campaign_id IN (${marks}) AND advertised_asin IS NOT NULL AND advertised_asin <> ''`),
      collect(`SELECT DISTINCT ${sdAsin} AS asin FROM sd_product_ads_report WHERE marketplace_id = ? AND campaign_id IN (${marks}) AND ${sdAsin} IS NOT NULL AND ${sdAsin} <> ''`),
    ]);

    const list = [...asins].sort();
    const shown = list.slice(0, MAX_PRODUCTS);
    const info = new Map<string, { title: string | null; image_url: string | null }>();
    if (shown.length) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT asin1 AS asin, MAX(item_name) AS title, MAX(image_url) AS image_url
           FROM product_report_data
          WHERE marketplace_id = ? AND asin1 IN (${shown.map(() => '?').join(',')})
          GROUP BY asin1`,
        [marketplaceId, ...shown],
      ).catch(() => [[] as RowDataPacket[], null] as const);
      for (const r of rows as RowDataPacket[]) {
        info.set(String(r['asin']).toUpperCase(), {
          title: r['title'] ? String(r['title']) : null,
          image_url: r['image_url'] ? String(r['image_url']) : null,
        });
      }
    }
    // Named products first: they are the ones a seller recognises.
    const items = shown
      .map((asin) => ({ asin, title: info.get(asin)?.title ?? null, image_url: info.get(asin)?.image_url ?? null }))
      .sort((x, y) => Number(!x.title) - Number(!y.title));
    return { total: list.length, items };
  },
};

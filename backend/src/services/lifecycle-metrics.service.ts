/**
 * "What BidBison did, and what changed" for a date window — the numbers flow 3
 * email 03 (the first week) and the weekly report quote.
 *
 *   actions      bids raised / lowered, keywords paused, search terms harvested,
 *                from adv_applied_rule_logs (successful changes only)
 *   performance  spend, sales and ACoS from the campaign reports
 *   saved        wasted spend cut — only once the business has chosen how
 *                "saved" is measured (LIFECYCLE_SAVED_FORMULA); until then null,
 *                which holds every email that quotes it
 *
 * Windows are inclusive YYYY-MM-DD report dates, as the reports use.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { wastedSpend, type DateWindow } from './lifecycle-audit.service.js';

export type { DateWindow };

const DAY_SECONDS = 86_400;

/** The UTC calendar date of a Unix-seconds instant, shifted by `days`. */
export function isoDate(unix: number, days = 0): string {
  return new Date((unix + days * DAY_SECONDS) * 1000).toISOString().slice(0, 10);
}

export function windowDays(w: DateWindow): number {
  return Math.round((Date.parse(`${w.end}T00:00:00Z`) - Date.parse(`${w.start}T00:00:00Z`)) / 86_400_000) + 1;
}

export interface ActionCounts {
  raised: number;
  lowered: number;
  paused: number;
  harvested: number;
}

/**
 * BidBison's successful changes in the window. Bid changes are rows with both
 * an old and a new bid; pauses are logged as rule_type 'bid' with "Pause…" text;
 * harvests are 'search_term' rows ("Harvest …", or a manual harvest). Negations
 * and dry runs are not counted. Day-parting toggles live in their own table and
 * would swamp these numbers, so they are deliberately left out.
 */
export async function actionCounts(dbName: string, marketplaceId: string, w: DateWindow): Promise<ActionCounts> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT
        COALESCE(SUM(rule_type = 'bid' AND old_bid IS NOT NULL AND new_bid IS NOT NULL AND new_bid > old_bid), 0) AS raised,
        COALESCE(SUM(rule_type = 'bid' AND old_bid IS NOT NULL AND new_bid IS NOT NULL AND new_bid < old_bid), 0) AS lowered,
        COALESCE(SUM(rule_type = 'bid' AND display_change_text LIKE 'Pause%'), 0) AS paused,
        COALESCE(SUM(rule_type = 'search_term'
                     AND (display_change_text LIKE 'Harvest%' OR display_change_text LIKE 'Manual: harvest%')), 0) AS harvested
       FROM adv_applied_rule_logs
      WHERE marketplace_id = ? AND status = 'success' AND date BETWEEN ? AND ?`,
    [marketplaceId, w.start, w.end],
  );
  const r = rows[0] ?? {};
  return {
    raised: Number(r['raised'] ?? 0),
    lowered: Number(r['lowered'] ?? 0),
    paused: Number(r['paused'] ?? 0),
    harvested: Number(r['harvested'] ?? 0),
  };
}

export interface Performance {
  spend: number;
  sales: number;
  clicks: number;
  /** Percent; null with no sales (ACoS is undefined, not infinite, for the copy). */
  acos: number | null;
}

export interface CampaignPerformance {
  name: string;
  spend: number;
  sales: number;
  clicks: number;
}

export async function campaignRows(dbName: string, marketplaceId: string, w: DateWindow): Promise<CampaignPerformance[]> {
  const snap = await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, w.start, w.end);
  return [...snap.sp, ...snap.sb, ...snap.sd].map((c) => ({
    name: String(c['campaign_name'] ?? c['campaign_id'] ?? ''),
    spend: Number(c['spend']) || 0,
    sales: Number(c['sales']) || 0,
    clicks: Number(c['clicks']) || 0,
  }));
}

export async function performance(dbName: string, marketplaceId: string, w: DateWindow): Promise<Performance> {
  const rows = await campaignRows(dbName, marketplaceId, w);
  let spend = 0;
  let sales = 0;
  let clicks = 0;
  for (const c of rows) {
    spend += c.spend;
    sales += c.sales;
    clicks += c.clicks;
  }
  return { spend, sales, clicks, acos: sales > 0 ? (spend / sales) * 100 : null };
}

/** Whether the reports have landed through `date` — "week 1 data exists". */
export async function hasReportDataThrough(dbName: string, marketplaceId: string, date: string): Promise<boolean> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    'SELECT MAX(report_date) AS latest FROM sp_targeting_report WHERE marketplace_id = ?',
    [marketplaceId],
  );
  const latest = rows[0]?.['latest'];
  if (!latest) return false;
  const day = latest instanceof Date ? latest.toISOString().slice(0, 10) : String(latest).slice(0, 10);
  return day >= date;
}

/**
 * Wasted spend cut in `w`, relative to the account before BidBison started
 * (`startedAt`, the card_added time).
 *
 * The spec leaves "wasted spend cut" undefined; the business chose "baseline",
 * the default (LIFECYCLE_SAVED_FORMULA=off switches it off):
 *   baseline — the zero-sale spend rate of the 30 days before BidBison started,
 *              projected over the window, minus the zero-sale spend that actually
 *              happened in it. Never below zero.
 * Returns null when switched off — every email that quotes it is then held.
 */
export async function savedSpend(
  dbName: string,
  marketplaceId: string,
  startedAt: number,
  w: DateWindow,
): Promise<number | null> {
  const formula = (process.env['LIFECYCLE_SAVED_FORMULA'] ?? 'baseline').trim().toLowerCase() || 'baseline';
  if (formula !== 'baseline') return null;

  const before = { start: isoDate(startedAt, -30), end: isoDate(startedAt, -1) };
  const [baseline, actual] = await Promise.all([
    wastedSpend(dbName, marketplaceId, before),
    wastedSpend(dbName, marketplaceId, w),
  ]);
  return Math.max(0, (baseline / 30) * windowDays(w) - actual);
}

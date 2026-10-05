/**
 * The first audit (spec flow 2): what BidBison found in a newly connected
 * account's last 30 days of Sponsored Ads data, for one marketplace.
 *
 *   wasted_spend         spend on keywords AND targets with 0 orders (SP+SB+SD)
 *   zero_sale_keywords   keywords (not product/auto targets) with spend and 0 orders
 *   worst_keyword        the zero-sale keyword with the most spend, + its spend/clicks
 *   high_acos_campaigns  campaigns with spend whose ACoS is above target (no sales = above)
 *   missed_terms         converting search terms not yet added as a keyword
 *   monthly_ad_spend     total ad spend over the 30 days
 *
 * Per-entity sources are the targeting reports — sp_targeting_report holds SP
 * keywords and targets together (match_type tells them apart), sb/sd_targeting_report
 * the rest. sb_keywords_report is deliberately not used: its sales columns are
 * never populated by the pipeline, so every SB keyword would look zero-sale.
 *
 * Computed once, at audit_ready, and stored on the flow, so all seven flow 2
 * emails quote the same numbers.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { logger } from '../utils/logger.js';

export interface AuditSnapshot {
  marketplace_id: string;
  currency: string | null;
  wasted_spend: number;
  zero_sale_keywords: number;
  worst_keyword: string | null;
  worst_keyword_spend: number | null;
  worst_keyword_clicks: number | null;
  /** null when the seller has no target ACoS to compare against. */
  high_acos_campaigns: number | null;
  target_acos: number | null;
  missed_terms: number;
  monthly_ad_spend: number;
  computed_at: number;
}

/** Inclusive report-date range, YYYY-MM-DD. */
export interface DateWindow {
  start: string;
  end: string;
}

const IN_WINDOW = 'report_date BETWEEN ? AND ?';

interface WasteRow {
  label: string | null;
  is_keyword: boolean;
  spend: number;
  clicks: number;
}

function toWasteRows(rows: RowDataPacket[]): WasteRow[] {
  return rows.map((r) => ({
    label: r['label'] ? String(r['label']).trim() || null : null,
    is_keyword: Number(r['is_keyword']) === 1,
    spend: Number(r['spend']) || 0,
    clicks: Number(r['clicks']) || 0,
  }));
}

/** Zero-order keywords and targets with spend, across SP, SB and SD, within `w`. */
async function zeroSaleEntities(dbName: string, marketplaceId: string, w: DateWindow): Promise<WasteRow[]> {
  const pool = getTenantPool(dbName);
  const [sp] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(COALESCE(NULLIF(targeting, ''), NULLIF(keyword, ''))) AS label,
            MAX(UPPER(match_type) IN ('EXACT', 'PHRASE', 'BROAD')) AS is_keyword,
            SUM(cost) AS spend, SUM(clicks) AS clicks
       FROM sp_targeting_report
      WHERE marketplace_id = ? AND ${IN_WINDOW} AND keyword_id IS NOT NULL AND keyword_id <> ''
      GROUP BY keyword_id
     HAVING SUM(cost) > 0 AND COALESCE(SUM(purchases14d), 0) = 0`,
    [marketplaceId, w.start, w.end],
  );
  const [sb] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(COALESCE(NULLIF(keyword_text, ''), NULLIF(targeting_text, ''), NULLIF(targeting_expression, ''))) AS label,
            MAX(keyword_id IS NOT NULL AND keyword_id <> '') AS is_keyword,
            SUM(cost) AS spend, SUM(clicks) AS clicks
       FROM sb_targeting_report
      WHERE marketplace_id = ? AND ${IN_WINDOW}
        AND COALESCE(NULLIF(keyword_id, ''), NULLIF(targeting_id, '')) IS NOT NULL
      GROUP BY COALESCE(NULLIF(keyword_id, ''), NULLIF(targeting_id, ''))
     HAVING SUM(cost) > 0 AND COALESCE(SUM(purchases), 0) = 0`,
    [marketplaceId, w.start, w.end],
  );
  const [sd] = await pool.query<RowDataPacket[]>(
    `SELECT MAX(COALESCE(NULLIF(targeting_text, ''), NULLIF(targeting_expression, ''))) AS label,
            0 AS is_keyword,
            SUM(cost) AS spend, SUM(clicks) AS clicks
       FROM sd_targeting_report
      WHERE marketplace_id = ? AND ${IN_WINDOW} AND targeting_id IS NOT NULL AND targeting_id <> ''
      GROUP BY targeting_id
     HAVING SUM(cost) > 0 AND COALESCE(SUM(purchases), 0) = 0`,
    [marketplaceId, w.start, w.end],
  );
  return [...toWasteRows(sp), ...toWasteRows(sb), ...toWasteRows(sd)];
}

/**
 * Converting search terms (at least one order) that are not an existing keyword
 * in any match type. ASINs (product-targeting "search terms") are excluded —
 * they cannot be added as keywords.
 */
async function missedTerms(dbName: string, marketplaceId: string, w: DateWindow): Promise<number> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n FROM (
        SELECT LOWER(TRIM(search_term)) AS term FROM sp_search_term_report
         WHERE marketplace_id = ? AND ${IN_WINDOW}
         GROUP BY LOWER(TRIM(search_term)) HAVING SUM(purchases14d) > 0
        UNION
        SELECT LOWER(TRIM(search_term)) AS term FROM sb_search_term_report
         WHERE marketplace_id = ? AND ${IN_WINDOW}
         GROUP BY LOWER(TRIM(search_term)) HAVING SUM(purchases) > 0
     ) t
     WHERE t.term IS NOT NULL AND t.term <> '' AND t.term NOT REGEXP '^b0[a-z0-9]{8}$'
       AND NOT EXISTS (
         SELECT 1 FROM all_targeting_list a
          WHERE a.marketplace_id = ?
            AND UPPER(a.match_type) IN ('EXACT', 'PHRASE', 'BROAD')
            AND LOWER(TRIM(COALESCE(NULLIF(a.keyword, ''), a.targeting))) = t.term
       )`,
    [marketplaceId, w.start, w.end, marketplaceId, w.start, w.end, marketplaceId],
  );
  return Number(rows[0]?.['n'] ?? 0);
}

function isoDay(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** The audit's own window: the last 30 days, today included. */
export const last30Days = (): DateWindow => ({ start: isoDay(-30), end: isoDay(0) });

/**
 * Spend on zero-order keywords and targets within `w` — the audit's "wasted
 * spend" measure, for any window (flow 3 compares weeks against a baseline).
 */
export async function wastedSpend(dbName: string, marketplaceId: string, w: DateWindow): Promise<number> {
  const entities = await zeroSaleEntities(dbName, marketplaceId, w);
  return entities.reduce((sum, e) => sum + e.spend, 0);
}

/** Campaign-level totals: overall spend and how many campaigns run above target. */
async function campaignTotals(
  dbName: string,
  marketplaceId: string,
  target: number | null,
  w: DateWindow,
): Promise<{ spend: number; aboveTarget: number | null }> {
  const snap = await advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, w.start, w.end);
  const campaigns = [...snap.sp, ...snap.sb, ...snap.sd];
  let spend = 0;
  let above = 0;
  for (const c of campaigns) {
    const s = Number(c['spend']) || 0;
    const sales = Number(c['sales']) || 0;
    spend += s;
    if (target !== null && s > 0 && (sales <= 0 || (s / sales) * 100 > target)) above++;
  }
  return { spend, aboveTarget: target === null ? null : above };
}

/** The audit for one marketplace, or null when the tenant DB cannot be read. */
export async function computeAudit(
  dbName: string,
  marketplaceId: string,
  opts: { currency: string | null; targetAcos: number | null },
): Promise<AuditSnapshot | null> {
  try {
    const w = last30Days();
    const [entities, missed, totals] = await Promise.all([
      zeroSaleEntities(dbName, marketplaceId, w),
      missedTerms(dbName, marketplaceId, w),
      campaignTotals(dbName, marketplaceId, opts.targetAcos, w),
    ]);

    const keywords = entities.filter((e) => e.is_keyword);
    const worst = keywords
      .filter((e) => e.label)
      .reduce<WasteRow | null>((best, e) => (!best || e.spend > best.spend ? e : best), null);

    return {
      marketplace_id: marketplaceId,
      currency: opts.currency,
      wasted_spend: entities.reduce((sum, e) => sum + e.spend, 0),
      zero_sale_keywords: keywords.length,
      worst_keyword: worst?.label ?? null,
      worst_keyword_spend: worst?.spend ?? null,
      worst_keyword_clicks: worst?.clicks ?? null,
      high_acos_campaigns: totals.aboveTarget,
      target_acos: opts.targetAcos,
      missed_terms: missed,
      monthly_ad_spend: totals.spend,
      computed_at: Math.floor(Date.now() / 1000),
    };
  } catch (err) {
    logger.warn(`lifecycle: audit failed for ${dbName}/${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

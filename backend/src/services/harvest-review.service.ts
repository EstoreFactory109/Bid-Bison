/**
 * The harvesting review sheet (B Mate `export_report` harvest_review): the Sponsored Products
 * search terms that sold in the period, whether a keyword for each already exists, and what to
 * do. Reads only. The file is built from the same figures as `list_search_terms`, so the two
 * never disagree. Kept 10 minutes per account, marketplace and period (the card reads it once
 * to count rows and the download reads it again).
 */
import XLSX from 'xlsx';
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { normalizedSql } from '../repositories/keyword-entity.repository.js';
import { SEARCH_TERM_REPORT } from '../utils/targeting-report.util.js';
import { spCols } from '../utils/attribution-window.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { searchTermTargeting, type TermTargeting } from './search-term-targeting.service.js';
import { HARVEST_MAX_ROWS, HARVEST_MIN_ORDERS, suggestHarvest, type HarvestSuggestion } from '../utils/harvest-review.util.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { round2 } from '../utils/number.util.js';

export interface HarvestRow extends HarvestSuggestion {
  term: string;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  campaigns: number;
  /** Where it sold best. */
  campaign_id: string | null;
  ad_group_id: string | null;
  campaign_name: string | null;
  targeted_in: string;
}

export interface HarvestReview {
  period: { from: string; to: string };
  account_acos: number | null;
  /** Terms with orders in the period, before the row cap. */
  converting_terms: number;
  rows: HarvestRow[];
}

const cache = new TtlCache<HarvestReview>({ ttlMs: 10 * 60 * 1000, maxEntries: 100 });
const marks = (n: number): string => new Array(n).fill('?').join(',');

async function build(dbName: string, marketplaceId: string, per: { from: string; to: string }): Promise<HarvestReview> {
  const pool = getTenantPool(dbName);
  const sp = spCols();
  const R = { ...SEARCH_TERM_REPORT.SP, sales: sp.sales, orders: sp.orders };
  const term = normalizedSql('search_term');
  const where = `marketplace_id = ? AND report_date BETWEEN ? AND ? AND search_term IS NOT NULL AND search_term <> ''`;
  const params = [marketplaceId, per.from, per.to];
  const [[all], [rows]] = await Promise.all([
    pool.query<RowDataPacket[]>(`SELECT SUM(cost) AS spend, SUM(${R.sales}) AS sales FROM ${R.table} WHERE ${where}`, params),
    pool.query<RowDataPacket[]>(
      `SELECT ${term} AS term, SUM(cost) AS spend, SUM(${R.sales}) AS sales, SUM(${R.orders}) AS orders, SUM(clicks) AS clicks
         FROM ${R.table} WHERE ${where} GROUP BY ${term} HAVING SUM(${R.orders}) >= ?
        ORDER BY SUM(${R.sales}) DESC, term ASC LIMIT ?`,
      [...params, HARVEST_MIN_ORDERS, HARVEST_MAX_ROWS + 1],
    ),
  ]);
  const spend = Number(all[0]?.['spend'] ?? 0), sales = Number(all[0]?.['sales'] ?? 0);
  const accountAcos = sales > 0 ? round2((spend / sales) * 100) : null;
  const list = (rows as RowDataPacket[]).slice(0, HARVEST_MAX_ROWS);
  const converting = (rows as RowDataPacket[]).length > HARVEST_MAX_ROWS ? HARVEST_MAX_ROWS : list.length;

  const sources = new Map<string, Array<{ campaign_id: string; ad_group_id: string; sales: number; spend: number }>>();
  if (list.length) {
    const terms = list.map((r) => String(r['term']));
    const [src] = await pool.query<RowDataPacket[]>(
      `SELECT ${term} AS term, campaign_id, ad_group_id, SUM(${R.sales}) AS sales, SUM(cost) AS spend
         FROM ${R.table} WHERE ${where} AND ${term} IN (${marks(terms.length)}) GROUP BY ${term}, campaign_id, ad_group_id`,
      [...params, ...terms],
    );
    for (const r of src as RowDataPacket[]) {
      const k = String(r['term']);
      sources.set(k, [...(sources.get(k) ?? []), { campaign_id: String(r['campaign_id'] ?? ''), ad_group_id: String(r['ad_group_id'] ?? ''), sales: Number(r['sales'] ?? 0), spend: Number(r['spend'] ?? 0) }]);
    }
    for (const v of sources.values()) v.sort((x, y) => y.sales - x.sales || y.spend - x.spend || x.campaign_id.localeCompare(y.campaign_id));
  }
  const targeting = list.length
    ? await searchTermTargeting.check(dbName, marketplaceId, 'SP', list.map((r) => ({ term: String(r['term']), sources: sources.get(String(r['term'])) ?? [] })))
    : new Map<string, TermTargeting>();
  const campaignIds = [...new Set([...sources.values()].map((v) => v[0]?.campaign_id).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (campaignIds.length) {
    const [n] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, MAX(campaign_name) AS name FROM all_campaign_list WHERE marketplace_id = ? AND campaign_id IN (${marks(campaignIds.length)}) GROUP BY campaign_id`,
      [marketplaceId, ...campaignIds],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    for (const r of n as RowDataPacket[]) names.set(String(r['campaign_id']), String(r['name'] ?? ''));
  }
  const out: HarvestRow[] = list.map((r) => {
    const t = String(r['term']);
    const tg = targeting.get(t) ?? null;
    const src = sources.get(t) ?? [];
    const base = { term: t, spend: round2(Number(r['spend'] ?? 0)), sales: round2(Number(r['sales'] ?? 0)), orders: Number(r['orders'] ?? 0), clicks: Number(r['clicks'] ?? 0) };
    return {
      ...base, ...suggestHarvest({ ...base, targeting: tg?.status ?? null }, accountAcos),
      campaigns: new Set(src.map((x) => x.campaign_id)).size,
      campaign_id: src[0]?.campaign_id ?? null, ad_group_id: src[0]?.ad_group_id ?? null,
      campaign_name: src[0] ? names.get(src[0].campaign_id) ?? null : null,
      targeted_in: (tg?.targeted_in ?? []).map((x) => `${x.match_type} in campaign ${names.get(x.campaign_id) ?? x.campaign_id}`).join('; '),
    };
  });
  return { period: per, account_acos: accountAcos, converting_terms: converting, rows: out };
}

export const harvestReviewService = {
  /** The review for a period; cached per account, marketplace and period. */
  review(dbName: string, marketplaceId: string, per: { from: string; to: string }): Promise<HarvestReview> {
    return cache.getOrLoad(`${dbName}:${marketplaceId}:${per.from}:${per.to}`, () => build(dbName, marketplaceId, per));
  },

  /** The Excel file, or null when no term sold twice in the period. */
  async xlsxForUser(userId: string, marketplaceId: string, per: { from: string; to: string }): Promise<Buffer | null> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) return null;
    const r = await this.review(user.db_name, marketplaceId, per);
    if (!r.rows.length) return null;
    const sheet = r.rows.map((x) => ({
      'Search term': x.term, 'What to do': x.action_text, 'Suggested match type': x.match_type ?? '', 'Suggested bid (the term\'s own average CPC)': x.bid ?? '',
      'Orders': x.orders, 'Sales': x.sales, 'Spend': x.spend, 'Clicks': x.clicks, 'ACoS %': x.acos ?? '', 'Conversion rate %': x.cvr ?? '',
      'Sold best in campaign': x.campaign_name ?? x.campaign_id ?? '', 'Campaign id': x.campaign_id ?? '', 'Ad group id': x.ad_group_id ?? '',
      'Campaigns it ran in': x.campaigns, 'Already targeted in': x.targeted_in,
    }));
    const notes = [
      { Note: `Period: ${r.period.from} to ${r.period.to}. Sponsored Products search terms with at least ${HARVEST_MIN_ORDERS} orders, best sales first (at most ${HARVEST_MAX_ROWS}).` },
      { Note: `Account ACoS in the period: ${r.account_acos ?? 'not available'}%. "Add" = ACoS at or under it; "Add and watch" = above it.` },
      { Note: '"Already targeted" means a live keyword with exactly this text exists. "Check first" means the keyword list is missing or too old to prove the term is not targeted.' },
      { Note: 'The suggested bid is the average cost per click the term had in the period. It is not checked against your account max bid or your target ACoS.' },
      { Note: 'Sales and orders use the 7-day attribution window. Days from the last week may still rise as Amazon credits late orders.' },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet), 'Harvest review');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(notes), 'How to read');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
  },
};

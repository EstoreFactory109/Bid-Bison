import XLSX from 'xlsx';
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { LATEST_LISTING_EVENT_SQL } from '../utils/product-alert.util.js';

// Maps URL slug → DB table name
const SLUG_TO_TABLE: Record<string, string> = {
  'sp-campaigns-report-export':           'sp_campaigns_report',
  'sp-advertised-product-report-export':  'sp_advertised_product_report',
  'sp-ad-group-report-export':            'sp_ad_group_report',
  'sp-keywords-report-export':            'sp_keywords_report',
  'sp-search-term-report-export':         'sp_search_term_report',
  'sp-targeting-report-export':           'sp_targeting_report',
  'sp-campaign-placement-report-export':  'sp_campaign_placement_report',
  'sp-purchased-product-report-export':   'sp_purchased_product_report',
  'sb-campaigns-report-export':           'sb_campaigns_report',
  'sb-ad-group-report-export':            'sb_ad_group_report',
  'sb-keywords-report-export':            'sb_keywords_report',
  'sb-purchased-product-report-export':   'sb_purchased_product_report',
  'sd-campaigns-report-export':           'sd_campaigns_report',
  'sd-ad-group-report-export':            'sd_ad_group_report',
  'sd-targeting-report-export':           'sd_targets_report',
  'sd-advertised-product-report-export':  'sd_asins_report',
  'st-campaigns-report-export':           'st_campaigns_report',
  'st-targeting-report-export':           'st_targeting_report',
  'product-report-export':                'product_report_data',
};

// Columns excluded from Excel output (internal DB fields)
const EXCLUDE_COLS = new Set(['id', 'system_event_process_id', 'brand_id', 'created_at', 'updated_at', 'created_by', 'updated_by']);

/** The download stops here (an Excel file past it is too big to open comfortably). */
const EXPORT_MAX_ROWS = 50000;

/** Rows the Advertisement Report page shows on screen before a download. */
export const PREVIEW_ROWS = 100;

export function isReportSlug(slug: string): boolean {
  return Object.prototype.hasOwnProperty.call(SLUG_TO_TABLE, slug);
}

interface ReportQuery {
  userId: string;
  slug: string;
  startDate: string;
  endDate: string;
  marketplaceId: string;
  profileId?: string;
}

/**
 * The WHERE clause both the download and the preview read, so the preview shows exactly the
 * rows the file holds. The product report reads the newest listings snapshot only: every
 * listings fetch stores a whole copy of the catalogue, so "all rows" repeated each product
 * once per stored copy.
 */
function whereOf(q: ReportQuery): { table: string; where: string; params: unknown[]; dated: boolean } | null {
  const table = SLUG_TO_TABLE[q.slug];
  if (!table) return null;
  const params: unknown[] = [q.marketplaceId];
  let where = 'marketplace_id = ?';
  const dated = q.slug !== 'product-report-export';
  if (dated) {
    where += ' AND report_date BETWEEN ? AND ?';
    params.push(q.startDate, q.endDate);
  } else {
    // The newest listings snapshot only (each product once), as the app reads it everywhere.
    where += ` AND system_event_process_id = ${LATEST_LISTING_EVENT_SQL}`;
    params.push(q.marketplaceId);
  }
  if (q.profileId) {
    where += ' AND profile_id = ?';
    params.push(q.profileId);
  }
  return { table, where, params, dated };
}

/** Internal columns removed in place (keeps the remaining column order). */
function stripInternal(rows: RowDataPacket[]): void {
  for (const row of rows) {
    for (const col of EXCLUDE_COLS) delete (row as Record<string, unknown>)[col];
  }
}

/**
 * A DATE column comes back from mysql2 as local midnight; toISOString() on a server that is not
 * on UTC reads it as the day before. Shown as the day it holds (the file keeps real dates).
 */
function showDates(rows: RowDataPacket[]): void {
  const pad = (n: number) => String(n).padStart(2, '0');
  for (const row of rows) {
    const r = row as Record<string, unknown>;
    for (const [k, v] of Object.entries(r)) {
      if (!(v instanceof Date) || Number.isNaN(v.getTime())) continue;
      const day = `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
      r[k] = v.getHours() || v.getMinutes() || v.getSeconds()
        ? `${day} ${pad(v.getHours())}:${pad(v.getMinutes())}`
        : day;
    }
  }
}

async function poolFor(userId: string) {
  const user = await userRepository.findById(userId);
  return user?.db_name ? getTenantPool(user.db_name) : null;
}

export const reportExportService = {
  async exportReport(
    userId: string,
    slug: string,
    startDate: string,
    endDate: string,
    marketplaceId: string,
    profileId?: string,
  ): Promise<Buffer | null> {
    const pool = await poolFor(userId);
    const q = whereOf({ userId, slug, startDate, endDate, marketplaceId, profileId });
    if (!pool || !q) return null;

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM \`${q.table}\` WHERE ${q.where} LIMIT ${EXPORT_MAX_ROWS}`,
      q.params,
    ).catch(() => [[] as RowDataPacket[]]);
    if (!rows.length) return null;
    stripInternal(rows);

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Report');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
  },

  /**
   * The first PREVIEW_ROWS rows of a report (newest day first) and how many the download holds.
   * Null when the account or report type is unknown. A read error throws, so the page can say
   * the preview failed instead of "no data".
   */
  async previewReport(
    userId: string,
    slug: string,
    startDate: string,
    endDate: string,
    marketplaceId: string,
    profileId?: string,
  ): Promise<{ columns: string[]; rows: RowDataPacket[]; total: number; capped: boolean } | null> {
    const pool = await poolFor(userId);
    const q = whereOf({ userId, slug, startDate, endDate, marketplaceId, profileId });
    if (!pool || !q) return null;

    const order = q.dated ? ' ORDER BY report_date DESC' : '';
    const [[rows], [countRows]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${q.table}\` WHERE ${q.where}${order} LIMIT ${PREVIEW_ROWS}`,
        q.params,
      ),
      // Counted only up to just past the download's 50,000-row limit: a large account's
      // full count read every row of the period and held the preview back.
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM (SELECT 1 FROM \`${q.table}\` WHERE ${q.where} LIMIT ${EXPORT_MAX_ROWS + 1}) x`,
        q.params,
      ),
    ]);
    stripInternal(rows);
    showDates(rows);
    const total = Number(countRows[0]?.['n']) || 0;
    const columns = rows.length ? Object.keys(rows[0] as object) : [];
    // The download stops at 50,000 rows; say so rather than promise more.
    return { columns, rows, total: Math.min(total, EXPORT_MAX_ROWS), capped: total > EXPORT_MAX_ROWS };
  },
};

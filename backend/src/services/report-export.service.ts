import XLSX from 'xlsx';
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';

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

export const reportExportService = {
  async exportReport(
    userId: string,
    slug: string,
    startDate: string,
    endDate: string,
    marketplaceId: string,
    profileId?: string,
  ): Promise<Buffer | null> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) return null;

    const table = SLUG_TO_TABLE[slug];
    if (!table) return null;

    const pool = getTenantPool(user.db_name);

    const isInventory = slug === 'product-report-export';
    const profCond = profileId ? ' AND profile_id = ?' : '';
    let rows: RowDataPacket[];

    if (isInventory) {
      [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${table}\` WHERE marketplace_id = ?${profCond} LIMIT 50000`,
        profileId ? [marketplaceId, profileId] : [marketplaceId],
      ).catch(() => [[] as RowDataPacket[]]);
    } else {
      [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${table}\` WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?${profCond} LIMIT 50000`,
        profileId ? [marketplaceId, startDate, endDate, profileId] : [marketplaceId, startDate, endDate],
      ).catch(() => [[] as RowDataPacket[]]);
    }

    if (!rows.length) return null;

    // Strip internal columns in place — avoids allocating a second full-size array of new
    // objects purely to drop a handful of known keys. delete() removes a key from a plain
    // object's enumeration order without reordering the keys that remain, so column order
    // in the exported sheet is unchanged.
    for (const row of rows) {
      for (const col of EXCLUDE_COLS) delete (row as Record<string, unknown>)[col];
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    XLSX.utils.book_append_sheet(wb, ws, 'Report');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
  },
};

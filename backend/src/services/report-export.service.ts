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
  'sd-advertised-product-report-export':  'sd_product_ads_report',
  'product-report-export':                'product_report_data',
};

// Columns excluded from Excel output (internal DB fields)
const EXCLUDE_COLS = new Set(['id', 'system_event_process_id', 'brand_id', 'created_at', 'updated_at', 'created_by', 'updated_by']);

export const reportExportService = {
  resolveUserId(encodedId: string): string {
    try {
      return Buffer.from(encodedId, 'base64').toString('utf8');
    } catch {
      return encodedId;
    }
  },

  async exportReport(
    encodedId: string,
    slug: string,
    startDate: string,
    endDate: string,
    marketplaceId: string,
  ): Promise<Buffer | null> {
    const userId = this.resolveUserId(encodedId);
    const user = await userRepository.findById(userId);
    if (!user?.db_name) return null;

    const table = SLUG_TO_TABLE[slug];
    if (!table) return null;

    const pool = getTenantPool(user.db_name);

    const isInventory = slug === 'product-report-export';
    let rows: RowDataPacket[];

    if (isInventory) {
      [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${table}\` WHERE marketplace_id = ? LIMIT 50000`,
        [marketplaceId],
      ).catch(() => [[] as RowDataPacket[]]);
    } else {
      [rows] = await pool.query<RowDataPacket[]>(
        `SELECT * FROM \`${table}\` WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? LIMIT 50000`,
        [marketplaceId, startDate, endDate],
      ).catch(() => [[] as RowDataPacket[]]);
    }

    if (!rows.length) return null;

    // Strip internal columns
    const cleaned = rows.map(row => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (!EXCLUDE_COLS.has(k)) out[k] = v;
      }
      return out;
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(cleaned);
    XLSX.utils.book_append_sheet(wb, ws, 'Report');
    return XLSX.write(wb, { bookType: 'xlsx', type: 'buffer' }) as Buffer;
  },
};

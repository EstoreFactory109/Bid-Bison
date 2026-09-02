import mysql from 'mysql2/promise';
import { logger } from '../utils/logger';

// ─── Key mapping (mirrors helper.py key_mapping) ─────────────────────────────

const KEY_MAP: Record<string, string> = {
  date:                              'report_date',
  keywordText:                       'keyword',
  bid:                               'keyword_bid',
  eCPAddToCart:                      'e_cp_add_to_cart',
  eCPBrandSearch:                    'e_cp_brand_search',
  newToBrandECPDetailPageView:       'new_to_brand_ecp_detail_page_view',
  attributedSales1dSameSKU:          'attributed_sales_1d_same_sku',
  attributedSales7dSameSKU:          'attributed_sales_7d_same_sku',
  attributedSales14dSameSKU:         'attributed_sales_14d_same_sku',
  attributedSales30dSameSKU:         'attributed_sales_30d_same_sku',
  attributedConversions1dSameSKU:    'attributed_conversions_1d_same_sku',
  attributedConversions7dSameSKU:    'attributed_conversions_7d_same_sku',
  attributedConversions14dSameSKU:   'attributed_conversions_14d_same_sku',
  attributedConversions30dSameSKU:   'attributed_conversions_30d_same_sku',
  attributedUnitsOrdered1dOtherSKU:  'attributed_units_ordered1d_other_sku',
  attributedUnitsOrdered7dOtherSKU:  'attributed_units_ordered7d_other_sku',
  attributedUnitsOrdered14dOtherSKU: 'attributed_units_ordered14d_other_sku',
  attributedUnitsOrdered30dOtherSKU: 'attributed_units_ordered30d_other_sku',
};

export function camelToSnake(s: string): string {
  return s.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase();
}

export function toColumnName(key: string): string {
  return KEY_MAP[key] ?? camelToSnake(key);
}

// ─── Table + delete-key config per (adProduct, recordType/reportTypeId) ───────

type SqlValue = string | number | boolean | null | Date | Buffer;

export function toSql(v: unknown): SqlValue {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string')  return v;
  if (typeof v === 'number')  return v;
  if (typeof v === 'boolean') return v;
  if (v instanceof Date)   return v;
  if (v instanceof Buffer) return v;
  return String(v);
}

interface TableConfig {
  table:      string;
  deleteKeys: string[];
}

const AD_PRODUCT_MAP: Record<string, string> = {
  sponsoredProducts:    'SPONSORED_PRODUCTS',
  SPONSORED_PRODUCTS:   'SPONSORED_PRODUCTS',
  sponsoredBrands:      'SPONSORED_BRANDS',
  SPONSORED_BRANDS:     'SPONSORED_BRANDS',
  sponsoredBrandsVideo: 'SPONSORED_BRANDS_VIDEO',
  sponsoredDisplay:     'SPONSORED_DISPLAY',
  SPONSORED_DISPLAY:    'SPONSORED_DISPLAY',
  sponsoredTelevision:  'SPONSORED_TV',
  SPONSORED_TV:         'SPONSORED_TV',
  SPONSORED_TELEVISION: 'SPONSORED_TV',
};

export function getTableConfig(campaignType: string, recordType: string): TableConfig | null {
  const adProduct = AD_PRODUCT_MAP[campaignType];
  if (!adProduct) return null;

  const key = `${adProduct}/${recordType}`;

  const configs: { [k: string]: TableConfig } = {
    // Sponsored Products
    'SPONSORED_PRODUCTS/spCampaigns':          { table: 'sp_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/campaigns':            { table: 'sp_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/adGroups':             { table: 'sp_ad_group_report',            deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/keywords':             { table: 'sp_keywords_report',            deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/spSearchTerm':         { table: 'sp_search_term_report',         deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/search_term':          { table: 'sp_search_term_report',         deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/spTargeting':          { table: 'sp_targeting_report',           deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/targets':              { table: 'sp_targeting_report',           deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/spAdvertisedProduct':  { table: 'sp_advertised_product_report',  deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/product_ads':          { table: 'sp_advertised_product_report',  deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/asins':                { table: 'sp_advertised_product_report',  deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_PRODUCTS/campaignPlacement':    { table: 'sp_campaign_placement_report',  deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    // Sponsored Brands
    'SPONSORED_BRANDS/sbCampaigns':            { table: 'sb_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_BRANDS/campaigns':              { table: 'sb_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_BRANDS/sbAdGroup':              { table: 'sb_ad_group_report',            deleteKeys: ['report_date', 'campaign_id', 'ad_group_id'] },
    'SPONSORED_BRANDS/asins':                  { table: 'sb_ad_group_report',            deleteKeys: ['report_date', 'campaign_id', 'ad_group_id'] },
    'SPONSORED_BRANDS/keywords':               { table: 'sb_keywords_report',            deleteKeys: ['report_date'] },
    'SPONSORED_BRANDS/sbSearchTerm':           { table: 'sb_search_term_report',         deleteKeys: ['report_date'] },
    'SPONSORED_BRANDS/search_term':            { table: 'sb_search_term_report',         deleteKeys: ['report_date'] },
    'SPONSORED_BRANDS/sbTargeting':            { table: 'sb_targeting_report',           deleteKeys: ['report_date', 'campaign_id'] },
    'SPONSORED_BRANDS/sbCampaignPlacement':    { table: 'sb_campaign_placement_report',  deleteKeys: ['report_date', 'campaign_id'] },
    'SPONSORED_BRANDS/sbPurchasedProduct':     { table: 'sb_purchased_product_report',   deleteKeys: ['report_date', 'campaign_name', 'ad_group_name'] },
    // Sponsored Brands Video
    'SPONSORED_BRANDS_VIDEO/campaigns':        { table: 'sbv_campaigns_report',          deleteKeys: ['report_date', 'campaign_id'] },
    // Sponsored Display
    'SPONSORED_DISPLAY/sdCampaigns':           { table: 'sd_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/campaigns':             { table: 'sd_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/sdAdGroup':             { table: 'sd_ad_group_report',            deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/sdAdvertisedProduct':   { table: 'sd_asins_report',               deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/asins':                 { table: 'sd_asins_report',               deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    // sdTargeting carries the rich v3 columns (ad_keyword_status, detail_page_views, sales,
    // purchases, new_to_brand_purchases) the SD rule engine reads → route to sd_targeting_report.
    // The minimal 'targets' variant still lands in sd_targets_report (used by report-export).
    'SPONSORED_DISPLAY/sdTargeting':           { table: 'sd_targeting_report',           deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/targets':               { table: 'sd_targets_report',             deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_DISPLAY/sdPurchasedProduct':    { table: 'sd_purchased_product_report',   deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    // Sponsored TV
    'SPONSORED_TV/stCampaigns':                { table: 'st_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_TV/campaigns':                  { table: 'st_campaigns_report',           deleteKeys: ['report_date', 'campaign_id', 'marketplace_id', 'profile_id'] },
    'SPONSORED_TV/stTargeting':                { table: 'st_targeting_report',           deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
    'SPONSORED_TV/targets':                    { table: 'st_targeting_report',           deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] },
  };

  return configs[key] ?? null;
}

// ─── Transform a single raw Amazon record into a DB row ───────────────────────

export function transformRecord(
  raw: Record<string, unknown>,
  eventId: number,
  marketplaceName: string,
  marketplaceId: string,
  profileId: string,
): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  const row: Record<string, unknown> = {
    system_event_process_id: eventId,
    brand_id:                0,
    marketplace_id:          marketplaceId,
    marketplace:             marketplaceName,
    profile_id:              profileId,
    created_at:              now,
    updated_at:              now,
  };

  for (const [k, v] of Object.entries(raw)) {
    const col = toColumnName(k);
    row[col] = v ?? null;
  }

  return row;
}

// ─── Bulk delete + insert in one transaction ──────────────────────────────────

async function getTableColumns(conn: mysql.Connection, table: string): Promise<Set<string>> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table],
  );
  return new Set(rows.map(r => r.COLUMN_NAME as string));
}

async function bulkUpsert(
  conn: mysql.Connection,
  table: string,
  rows: Record<string, unknown>[],
  deleteKeys: string[],
): Promise<void> {
  if (!rows.length) return;

  // Only insert columns that actually exist in the table — avoids "Unknown column" errors
  // Build column set from ALL rows (not just rows[0]) to avoid data loss for sparse records
  const tableColumns = await getTableColumns(conn, table);
  const allKeys = new Set(rows.flatMap(r => Object.keys(r)));
  const cols = [...allKeys].filter(c => tableColumns.has(c));
  if (!cols.length) {
    logger.warn('No matching columns between data and table', { table });
    return;
  }

  // Collect unique delete key combos
  const deleteSets = new Map<string, unknown[]>();
  for (const row of rows) {
    const vals = deleteKeys.map(k => row[k] ?? null);
    deleteSets.set(JSON.stringify(vals), vals);
  }

  await conn.beginTransaction();
  try {
    // DELETE existing rows for each unique key combo
    const whereCols = deleteKeys.map(k => `\`${k}\` = ?`).join(' AND ');
    for (const vals of deleteSets.values()) {
      await conn.execute(`DELETE FROM \`${table}\` WHERE ${whereCols}`, vals.map(toSql));
    }

    // INSERT only columns that exist in the table
    const placeholders = `(${cols.map(() => '?').join(', ')})`;
    const sql = `INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${placeholders}`;

    for (const row of rows) {
      await conn.execute(sql, cols.map(c => toSql(row[c])));
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  }
}

// ─── Public entry point ───────────────────────────────────────────────────────

export async function saveAdvData(
  conn: mysql.Connection,
  campaignType: string,
  recordType: string,
  data: Record<string, unknown>[],
  eventId: number,
  marketplaceName: string,
  marketplaceId: string,
  profileId: string,
): Promise<boolean> {
  const adProduct = AD_PRODUCT_MAP[campaignType];
  if (!adProduct) {
    logger.warn('Unknown campaign_type', { action: 'adv_save', campaignType });
    return false;
  }

  const config = getTableConfig(campaignType, recordType);
  if (!config) {
    logger.warn('No table config for ADV report', { action: 'adv_save', adProduct, recordType });
    return false;
  }

  if (!data.length) return false;

  const rows = data.map(raw =>
    transformRecord(
      raw as Record<string, unknown>,
      eventId,
      marketplaceName,
      marketplaceId,
      profileId,
    ),
  );

  await bulkUpsert(conn, config.table, rows, config.deleteKeys);

  logger.info('ADV data saved', {
    action: 'adv_save',
    table:  config.table,
    rows:   rows.length,
    eventId,
  });

  return true;
}

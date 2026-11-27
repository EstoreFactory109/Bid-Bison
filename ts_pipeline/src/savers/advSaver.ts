import mysql from 'mysql2/promise';
import { logger } from '../utils/logger';
import { toSql, getTableColumns, safeRollback } from '../utils/sql';
import { multiDayLog } from '../utils/advMultiDay';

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

export { toSql };

interface TableConfig {
  table:      string;
  deleteKeys: string[];
  /**
   * Also replace rows whose marketplace_id / profile_id is NULL. Only for the tables
   * whose delete used to be by report_date alone (so it already removed those rows);
   * every other table keeps its exact old `col = ?` delete.
   */
  replaceNullScope?: boolean;
}

const AD_PRODUCT_MAP: Record<string, string> = {
  sponsoredProducts:    'SPONSORED_PRODUCTS',
  SPONSORED_PRODUCTS:   'SPONSORED_PRODUCTS',
  sponsoredBrands:      'SPONSORED_BRANDS',
  SPONSORED_BRANDS:     'SPONSORED_BRANDS',
  sponsoredBrandsVideo: 'SPONSORED_BRANDS_VIDEO',
  // The requester (api/advApi.ts) accepts this spelling too; without it a
  // requested SBV report was downloaded and then thrown away as NO_DATA.
  SPONSORED_BRANDS_VIDEO: 'SPONSORED_BRANDS_VIDEO',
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
    // Scoped to the profile: on report_date alone, saving one profile's day wiped
    // every other profile's (and marketplace's) rows for that day.
    'SPONSORED_BRANDS/keywords':               { table: 'sb_keywords_report',            deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] , replaceNullScope: true },
    'SPONSORED_BRANDS/sbSearchTerm':           { table: 'sb_search_term_report',         deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] , replaceNullScope: true },
    'SPONSORED_BRANDS/search_term':            { table: 'sb_search_term_report',         deleteKeys: ['report_date', 'marketplace_id', 'profile_id'] , replaceNullScope: true },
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

/**
 * Scope columns a row written before they were filled carries as NULL. Such a
 * row belongs to no profile, so a save for the same day also replaces it
 * (`col = ? OR col IS NULL`); a plain `col = ?` never matches NULL and left it
 * behind beside the fresh copy.
 */
const NULLABLE_SCOPE_KEYS = new Set(['marketplace_id', 'profile_id']);

/** The WHERE clause and its values that select the rows one save replaces. */
export function deleteWhere(
  deleteKeys: string[],
  vals: unknown[],
  replaceNullScope = false,
): { where: string; params: ReturnType<typeof toSql>[] } {
  const parts: string[] = [];
  const params: ReturnType<typeof toSql>[] = [];
  deleteKeys.forEach((k, i) => {
    const v = toSql(vals[i]);
    if (!replaceNullScope) {
      parts.push(`\`${k}\` = ?`);
      params.push(v);
    } else if (NULLABLE_SCOPE_KEYS.has(k) && v === null) {
      parts.push(`\`${k}\` IS NULL`);
    } else if (NULLABLE_SCOPE_KEYS.has(k)) {
      parts.push(`(\`${k}\` = ? OR \`${k}\` IS NULL)`);
      params.push(v);
    } else {
      parts.push(`\`${k}\` = ?`);
      params.push(v);
    }
  });
  return { where: parts.join(' AND '), params };
}

async function bulkUpsert(
  conn: mysql.Connection,
  table: string,
  rows: Record<string, unknown>[],
  deleteKeys: string[],
  replaceNullScope = false,
): Promise<void> {
  if (!rows.length) return;

  // Only insert columns that actually exist in the table — avoids "Unknown column" errors
  // Build column set from ALL rows (not just rows[0]) to avoid data loss for sparse records
  const tableColumns = await getTableColumns(conn, table, 'throw');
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
    for (const vals of deleteSets.values()) {
      const { where, params } = deleteWhere(deleteKeys, vals, replaceNullScope);
      await conn.execute(`DELETE FROM \`${table}\` WHERE ${where}`, params);
    }

    // INSERT only columns that exist in the table
    const placeholders = `(${cols.map(() => '?').join(', ')})`;
    const sql = `INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${placeholders}`;

    for (const row of rows) {
      await conn.execute(sql, cols.map(c => toSql(row[c])));
    }

    await conn.commit();
  } catch (err) {
    await safeRollback(conn);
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

  await bulkUpsert(conn, config.table, rows, config.deleteKeys, config.replaceNullScope === true);

  logger.info('ADV data saved', {
    action: 'adv_save',
    table:  config.table,
    rows:   rows.length,
    eventId,
  });

  return true;
}

// ─── Multi-day reports: streamed rows, staged, replaced day by day ────────────

/** Rows per INSERT into the staging table. */
const STAGE_BATCH = 500;

export interface StreamSaveResult {
  /** Rows saved. */
  rows: number;
  /** The days (YYYY-MM-DD) that had rows and were replaced. */
  days: Set<string>;
  /** Rows without a readable date: not saved (Amazon always sends one; counted to be seen). */
  skippedNoDate: number;
}

/**
 * Saves a report's rows as they stream in, for a report of any size and any number of days
 * (utils/advMultiDay.ts). Rows go in batches into a TEMPORARY copy of the target table (this
 * connection only, dropped at the end), then each day is replaced in its own transaction: that
 * day's rows are deleted with the table's usual delete keys (the same rows saveAdvData's
 * bulkUpsert deletes, NULL scope included) and the staged rows are copied in by the database.
 * A day either fully replaces or stays as it was, as with one report per day. Each row's
 * system_event_process_id is its own day's event (`eventIdForDay`).
 * Returns null for a report type with no table (handled as no data, like saveAdvData).
 */
export async function saveAdvRowStream(
  conn: mysql.Connection,
  campaignType: string,
  recordType: string,
  source: AsyncIterable<Record<string, unknown>>,
  ctx: { eventIdForDay: (day: string) => number; marketplaceName: string; marketplaceId: string; profileId: string },
): Promise<StreamSaveResult | null> {
  const config = getTableConfig(campaignType, recordType);
  if (!config) {
    logger.warn('No table config for ADV report', { action: 'adv_save', campaignType, recordType });
    return null;
  }
  const tableColumns = await getTableColumns(conn, config.table, 'throw');
  const stage = `tmp_adv_${process.pid}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`;
  const result: StreamSaveResult = { rows: 0, days: new Set(), skippedNoDate: 0 };
  const usedCols = new Set<string>();
  const startedAt = Date.now();

  await conn.query(`CREATE TEMPORARY TABLE \`${stage}\` LIKE \`${config.table}\``);
  try {
    let batch: Record<string, unknown>[] = [];
    const flush = async (): Promise<void> => {
      if (!batch.length) return;
      const cols = [...new Set(batch.flatMap((r) => Object.keys(r)))].filter((c) => tableColumns.has(c));
      cols.forEach((c) => usedCols.add(c));
      await conn.query(
        `INSERT INTO \`${stage}\` (${cols.map((c) => `\`${c}\``).join(', ')}) VALUES ?`,
        [batch.map((r) => cols.map((c) => toSql(r[c])))],
      );
      batch = [];
    };

    for await (const raw of source) {
      const day = String(raw['date'] ?? '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { result.skippedNoDate++; continue; }
      batch.push(transformRecord(raw, ctx.eventIdForDay(day), ctx.marketplaceName, ctx.marketplaceId, ctx.profileId));
      result.rows++;
      if (batch.length >= STAGE_BATCH) await flush();
    }
    await flush();
    if (!result.rows) return result;

    const [dayRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT DISTINCT DATE_FORMAT(report_date, '%Y-%m-%d') AS d FROM \`${stage}\` ORDER BY d`,
    );
    const cols = [...usedCols].map((c) => `\`${c}\``).join(', ');
    const keys = config.deleteKeys.map((k) => `\`${k}\``).join(', ');
    // The same match as deleteWhere: `=` per key (NULL matches nothing), and with
    // replaceNullScope a NULL marketplace/profile row is replaced too.
    const on = config.deleteKeys.map((k) => (config.replaceNullScope === true && NULLABLE_SCOPE_KEYS.has(k)
      ? `(t.\`${k}\` = s.\`${k}\` OR t.\`${k}\` IS NULL)`
      : `t.\`${k}\` = s.\`${k}\``)).join(' AND ');

    for (const r of dayRows) {
      const day = String(r['d']);
      await conn.beginTransaction();
      try {
        await conn.query(
          `DELETE t FROM \`${config.table}\` t
             JOIN (SELECT DISTINCT ${keys} FROM \`${stage}\` WHERE report_date = ?) s ON ${on}`,
          [day],
        );
        await conn.query(
          `INSERT INTO \`${config.table}\` (${cols}) SELECT ${cols} FROM \`${stage}\` WHERE report_date = ?`,
          [day],
        );
        await conn.commit();
      } catch (err) {
        await safeRollback(conn);
        throw err;
      }
      result.days.add(day);
    }
  } finally {
    await conn.query(`DROP TEMPORARY TABLE IF EXISTS \`${stage}\``).catch((err: unknown) => {
      logger.warn('Could not drop the staging table', { table: stage, error: err instanceof Error ? err.message : String(err) });
    });
  }

  logger.info('Multi-day report rows saved by day', {
    ...multiDayLog('save'), action: 'adv_save', ms: Date.now() - startedAt, table: config.table, rows: result.rows, days: result.days.size, skippedNoDate: result.skippedNoDate,
  });
  return result;
}

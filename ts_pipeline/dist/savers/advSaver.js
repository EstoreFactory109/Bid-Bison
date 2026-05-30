"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveAdvData = saveAdvData;
const logger_1 = require("../utils/logger");
// ─── Key mapping (mirrors helper.py key_mapping) ─────────────────────────────
const KEY_MAP = {
    date: 'report_date',
    eCPAddToCart: 'e_cp_add_to_cart',
    eCPBrandSearch: 'e_cp_brand_search',
    newToBrandECPDetailPageView: 'new_to_brand_ecp_detail_page_view',
    attributedSales1dSameSKU: 'attributed_sales_1d_same_sku',
    attributedSales7dSameSKU: 'attributed_sales_7d_same_sku',
    attributedSales14dSameSKU: 'attributed_sales_14d_same_sku',
    attributedSales30dSameSKU: 'attributed_sales_30d_same_sku',
    attributedConversions1dSameSKU: 'attributed_conversions_1d_same_sku',
    attributedConversions7dSameSKU: 'attributed_conversions_7d_same_sku',
    attributedConversions14dSameSKU: 'attributed_conversions_14d_same_sku',
    attributedConversions30dSameSKU: 'attributed_conversions_30d_same_sku',
    attributedUnitsOrdered1dOtherSKU: 'attributed_units_ordered1d_other_sku',
    attributedUnitsOrdered7dOtherSKU: 'attributed_units_ordered7d_other_sku',
    attributedUnitsOrdered14dOtherSKU: 'attributed_units_ordered14d_other_sku',
    attributedUnitsOrdered30dOtherSKU: 'attributed_units_ordered30d_other_sku',
};
function camelToSnake(s) {
    return s.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase();
}
function toColumnName(key) {
    return KEY_MAP[key] ?? camelToSnake(key);
}
function toSql(v) {
    if (v === null || v === undefined)
        return null;
    if (typeof v === 'string')
        return v;
    if (typeof v === 'number')
        return v;
    if (typeof v === 'boolean')
        return v;
    if (v instanceof Date)
        return v;
    if (v instanceof Buffer)
        return v;
    return String(v);
}
const AD_PRODUCT_MAP = {
    sponsoredProducts: 'SPONSORED_PRODUCTS',
    SPONSORED_PRODUCTS: 'SPONSORED_PRODUCTS',
    sponsoredBrands: 'SPONSORED_BRANDS',
    SPONSORED_BRANDS: 'SPONSORED_BRANDS',
    sponsoredBrandsVideo: 'SPONSORED_BRANDS_VIDEO',
    sponsoredDisplay: 'SPONSORED_DISPLAY',
    SPONSORED_DISPLAY: 'SPONSORED_DISPLAY',
};
function getTableConfig(campaignType, recordType) {
    const adProduct = AD_PRODUCT_MAP[campaignType];
    if (!adProduct)
        return null;
    const key = `${adProduct}/${recordType}`;
    const configs = {
        // Sponsored Products
        'SPONSORED_PRODUCTS/spCampaigns': { table: 'sp_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_PRODUCTS/campaigns': { table: 'sp_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_PRODUCTS/adGroups': { table: 'sp_ad_group_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/keywords': { table: 'sp_keywords_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/spSearchTerm': { table: 'sp_search_term_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/search_term': { table: 'sp_search_term_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/spTargeting': { table: 'sp_targeting_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/targets': { table: 'sp_targeting_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/spAdvertisedProduct': { table: 'sp_advertised_product_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/product_ads': { table: 'sp_advertised_product_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/asins': { table: 'sp_advertised_product_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_PRODUCTS/campaignPlacement': { table: 'sp_campaign_placement_report', deleteKeys: ['report_date', 'marketplace_id'] },
        // Sponsored Brands
        'SPONSORED_BRANDS/sbCampaigns': { table: 'sb_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_BRANDS/campaigns': { table: 'sb_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_BRANDS/sbAdGroup': { table: 'sb_ad_group_report', deleteKeys: ['report_date', 'campaign_id', 'ad_group_id'] },
        'SPONSORED_BRANDS/asins': { table: 'sb_ad_group_report', deleteKeys: ['report_date', 'campaign_id', 'ad_group_id'] },
        'SPONSORED_BRANDS/keywords': { table: 'sb_keywords_report', deleteKeys: ['report_date'] },
        'SPONSORED_BRANDS/sbSearchTerm': { table: 'sb_search_term_report', deleteKeys: ['report_date'] },
        'SPONSORED_BRANDS/search_term': { table: 'sb_search_term_report', deleteKeys: ['report_date'] },
        'SPONSORED_BRANDS/sbTargeting': { table: 'sb_targeting_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_BRANDS/sbCampaignPlacement': { table: 'sb_campaign_placement_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_BRANDS/sbPurchasedProduct': { table: 'sb_purchased_product_report', deleteKeys: ['report_date', 'campaign_name', 'ad_group_name'] },
        // Sponsored Brands Video
        'SPONSORED_BRANDS_VIDEO/campaigns': { table: 'sbv_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        // Sponsored Display
        'SPONSORED_DISPLAY/sdCampaigns': { table: 'sd_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_DISPLAY/campaigns': { table: 'sd_campaigns_report', deleteKeys: ['report_date', 'campaign_id'] },
        'SPONSORED_DISPLAY/sdAdGroup': { table: 'sd_ad_group_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_DISPLAY/sdAdvertisedProduct': { table: 'sd_asins_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_DISPLAY/asins': { table: 'sd_asins_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_DISPLAY/sdTargeting': { table: 'sd_targets_report', deleteKeys: ['report_date', 'marketplace_id'] },
        'SPONSORED_DISPLAY/targets': { table: 'sd_targets_report', deleteKeys: ['report_date', 'marketplace_id'] },
    };
    return configs[key] ?? null;
}
// ─── Transform a single raw Amazon record into a DB row ───────────────────────
function transformRecord(raw, eventId, marketplaceName, marketplaceId, profileId) {
    const now = Math.floor(Date.now() / 1000);
    const row = {
        system_event_process_id: eventId,
        brand_id: 0,
        marketplace_id: marketplaceId,
        marketplace: marketplaceName,
        profile_id: profileId,
        created_at: now,
        updated_at: now,
    };
    for (const [k, v] of Object.entries(raw)) {
        const col = toColumnName(k);
        row[col] = v ?? '';
    }
    return row;
}
// ─── Bulk delete + insert in one transaction ──────────────────────────────────
async function bulkUpsert(conn, table, rows, deleteKeys) {
    if (!rows.length)
        return;
    // Collect unique delete key combos
    const deleteSets = new Map();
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
        // INSERT new rows
        const cols = Object.keys(rows[0]);
        const placeholders = `(${cols.map(() => '?').join(', ')})`;
        const sql = `INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${placeholders}`;
        for (const row of rows) {
            await conn.execute(sql, cols.map(c => toSql(row[c])));
        }
        await conn.commit();
    }
    catch (err) {
        await conn.rollback();
        throw err;
    }
}
// ─── Public entry point ───────────────────────────────────────────────────────
async function saveAdvData(conn, campaignType, recordType, data, eventId, marketplaceName, marketplaceId, profileId) {
    const adProduct = AD_PRODUCT_MAP[campaignType];
    if (!adProduct) {
        logger_1.logger.warn('Unknown campaign_type', { action: 'adv_save', campaignType });
        return false;
    }
    const config = getTableConfig(campaignType, recordType);
    if (!config) {
        logger_1.logger.warn('No table config for ADV report', { action: 'adv_save', adProduct, recordType });
        return false;
    }
    if (!data.length)
        return false;
    const rows = data.map(raw => transformRecord(raw, eventId, marketplaceName, marketplaceId, profileId));
    await bulkUpsert(conn, config.table, rows, config.deleteKeys);
    logger_1.logger.info('ADV data saved', {
        action: 'adv_save',
        table: config.table,
        rows: rows.length,
        eventId,
    });
    return true;
}

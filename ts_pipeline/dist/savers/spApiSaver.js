"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveSpApiReport = saveSpApiReport;
const logger_1 = require("../utils/logger");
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
// ─── report_name (lowercase) → table mapping ─────────────────────────────────
const SP_TABLE_MAP = {
    get_flat_file_all_orders_data_by_order_date_general: 'order_report_data',
    get_flat_file_all_orders_data_by_last_update_general: 'get_flat_file_all_orders_data_by_last_update_general',
    get_fba_myi_all_inventory_data: 'get_fba_myi_all_inventory_data',
    get_fba_myi_unsuppressed_inventory_data: 'get_fba_myi_unsuppressed_inventory_data',
    get_merchant_listings_all_data: 'product_report_data',
    get_merchant_listings_data: 'get_merchant_listings_data',
    get_sales_and_traffic_report: 'fba_sales_and_traffic_report',
    get_afn_inventory_data: 'fba_fulfilled_inventory',
    get_afn_inventory_data_by_country: 'get_afn_inventory_data_by_country',
    get_reserved_inventory_data: 'get_reserved_inventory_data',
    get_fba_reimbursements_data: 'get_fba_reimbursements_data',
    get_fba_storage_fee_charges_data: 'fba_storage_fees_charges',
    get_fba_estimated_fba_fees_txt_data: 'fba_fees_report_preview',
    get_fba_fulfillment_customer_returns_data: 'get_fba_fulfillment_customer_returns_data',
    get_fba_fulfillment_customer_shipment_promotion_data: 'fba_promotions_report',
    get_date_range_financial_transaction_data: 'transaction_report_data',
    get_v2_settlement_report_data_flat_file: 'settlement_report_data',
    get_ledger_detail_view_data: 'get_ledger_detail_view_data',
    get_ledger_summary_view_data: 'get_ledger_summary_view_data',
    get_stranded_inventory_ui_data: 'fba_stranded_inventory_report',
    get_restock_inventory_recommendations_report: 'fba_restock_data',
    get_excess_inventory_data: 'get_excess_inventory_data',
    get_amazon_fulfilled_shipments_data_general: 'get_amazon_fulfilled_shipments_data_general',
    get_fba_fulfillment_inventory_adjustments_data: 'get_fba_fulfillment_inventory_adjustments_data',
    get_fba_fulfillment_inventory_health_data: 'get_fba_fulfillment_inventory_health_data',
    get_fba_fulfillment_inventory_receipts_data: 'get_fba_fulfillment_inventory_receipts_data',
    get_fba_fulfillment_inventory_summary_data: 'get_fba_fulfillment_inventory_summary_data',
    get_fba_fulfillment_removal_order_detail_data: 'get_fba_fulfillment_removal_order_detail_data',
    get_fba_fulfillment_removal_shipment_detail_data: 'get_fba_fulfillment_removal_shipment_detail_data',
    get_fba_inventory_aged_data: 'get_fba_inventory_aged_data',
    get_fba_recommended_removal_data: 'get_fba_recommended_removal_data',
    get_fba_uno_inventory_data: 'get_fba_uno_inventory_data',
    get_merchant_cancelled_listings_data: 'get_merchant_cancelled_listings_data',
    get_merchant_listings_inactive_data: 'get_merchant_listings_inactive_data',
    get_merchant_listings_data_back_compat: 'get_merchant_listings_data_back_compat',
    get_merchant_listings_defect_data: 'get_merchant_listings_defect_data',
    get_merchant_listings_data_lite: 'get_merchant_listings_data_lite',
    get_merchant_listings_data_liter: 'get_merchant_listings_data_liter',
    get_referral_fee_preview_report: 'get_referral_fee_preview_report',
    get_open_listings_data: 'get_flat_file_open_listings_data',
    get_flat_file_open_listings_data: 'get_flat_file_open_listings_data',
    get_stranded_inventory_loader_data: 'get_stranded_inventory_loader_data',
};
// ─── TSV parser ───────────────────────────────────────────────────────────────
function parseTsv(content) {
    const lines = content.split('\n').filter(l => l.trim() !== '');
    if (lines.length < 2)
        return [];
    const headers = lines[0].split('\t').map(h => h.trim().replace(/-/g, '_').toLowerCase());
    const results = [];
    for (let i = 1; i < lines.length; i++) {
        const values = lines[i].split('\t');
        const row = {};
        headers.forEach((h, idx) => {
            row[h] = (values[idx] ?? '').trim();
        });
        results.push(row);
    }
    return results;
}
// ─── Generic TSV save ─────────────────────────────────────────────────────────
async function saveTsv(conn, table, rows, eventId, marketplaceId, region) {
    if (!rows.length)
        return;
    const now = Math.floor(Date.now() / 1000);
    const enriched = rows.map(r => ({
        ...r,
        system_event_process_id: eventId,
        marketplace_id: marketplaceId,
        region,
        created_at: now,
        updated_at: now,
    }));
    // Delete existing data for this event_id + marketplace before inserting
    await conn.beginTransaction();
    try {
        await conn.execute(`DELETE FROM \`${table}\` WHERE system_event_process_id = ?`, [eventId]);
        const cols = Object.keys(enriched[0]);
        const placeholders = `(${cols.map(() => '?').join(', ')})`;
        const sql = `INSERT IGNORE INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES ${placeholders}`;
        for (const row of enriched) {
            await conn.execute(sql, cols.map(c => toSql(row[c])));
        }
        await conn.commit();
    }
    catch (err) {
        await conn.rollback();
        throw err;
    }
}
// ─── Sales & Traffic JSON parser ──────────────────────────────────────────────
async function saveSalesTrafficReport(conn, raw, eventId, marketplaceId) {
    const parsed = JSON.parse(raw.toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    const source = parsed.salesAndTrafficByAsin ??
        parsed.salesAndTrafficByDate ??
        [];
    if (!source.length)
        return;
    await conn.beginTransaction();
    try {
        await conn.execute('DELETE FROM `fba_sales_and_traffic_report` WHERE system_event_process_id = ?', [eventId]);
        for (const item of source) {
            const traffic = (item.trafficByAsin ?? item.trafficByDate ?? item);
            const sales = (item.salesByAsin ?? item.salesByDate ?? item);
            const ops = sales.orderedProductSales;
            const orderedProductSalesAmount = ops !== null && typeof ops === 'object' && 'amount' in ops
                ? Number(ops.amount ?? 0)
                : 0;
            await conn.execute(`INSERT IGNORE INTO fba_sales_and_traffic_report
          (system_event_process_id, marketplace_id, date, parent_asin, child_asin,
           title, listing_sku, sessions, session_percentage, page_views,
           page_view_percentage, buy_box_percentage, units_ordered, units_ordered_b2b,
           unit_session_percentage, ordered_product_sales, total_order_items,
           browser_sessions, mobile_app_sessions, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
                eventId, marketplaceId,
                toSql(item.date),
                toSql(item.parentAsin), toSql(item.childAsin), toSql(item.title),
                toSql(item.sku),
                toSql(traffic.sessions), toSql(traffic.sessionPercentage),
                toSql(traffic.pageViews), toSql(traffic.pageViewPercentage),
                toSql(traffic.buyBoxPercentage),
                toSql(sales.unitsOrdered), toSql(sales.unitsOrderedB2B),
                toSql(traffic.unitSessionPercentage),
                orderedProductSalesAmount,
                toSql(sales.totalOrderItems),
                toSql(traffic.browserSessions), toSql(traffic.mobileAppSessions),
                now, now,
            ]);
        }
        await conn.commit();
    }
    catch (err) {
        await conn.rollback();
        throw err;
    }
}
// ─── Public entry point ───────────────────────────────────────────────────────
async function saveSpApiReport(conn, reportName, raw, eventId, marketplaceId, region) {
    const key = reportName.toLowerCase();
    const table = SP_TABLE_MAP[key];
    if (!table) {
        logger_1.logger.warn('No table mapping for SP API report', { action: 'sp_save', reportName });
        return false;
    }
    if (key === 'get_sales_and_traffic_report') {
        await saveSalesTrafficReport(conn, raw, eventId, marketplaceId);
        logger_1.logger.info('SP sales+traffic report saved', { action: 'sp_save', eventId });
        return true;
    }
    const content = raw.toString('utf8');
    const rows = parseTsv(content);
    if (!rows.length) {
        logger_1.logger.info('SP report returned no rows (NO_DATA)', { action: 'sp_save', reportName, eventId });
        return false;
    }
    await saveTsv(conn, table, rows, eventId, marketplaceId, region);
    logger_1.logger.info('SP API report saved', { action: 'sp_save', table, rows: rows.length, eventId });
    return true;
}

/**
 * Minimal schemas for SP API report tables that use the generic saveTsv()
 * path in spApiSaver.ts. saveTsv() now filters to existing columns only, so
 * these base schemas (id + event + marketplace + region + timestamps) are
 * enough — new Amazon report columns are silently ignored until we add them.
 */
import { bigint, index, int, mysqlTable, varchar } from 'drizzle-orm/mysql-core';

function baseTable(name: string) {
  return mysqlTable(
    name,
    {
      id:                      int('id').primaryKey().autoincrement(),
      system_event_process_id: int('system_event_process_id'),
      marketplace_id:          varchar('marketplace_id', { length: 100 }),
      region:                  varchar('region',         { length: 50 }),
      created_at:              bigint('created_at', { mode: 'number' }),
      updated_at:              bigint('updated_at', { mode: 'number' }),
    },
    (table) => [
      index(`idx_${name}_event`).on(table.system_event_process_id),
      index(`idx_${name}_mp`).on(table.marketplace_id),
    ],
  );
}

export const settlementReportData                        = baseTable('settlement_report_data');
export const transactionReportData                       = baseTable('transaction_report_data');
export const fbaStorageFeesCharges                       = baseTable('fba_storage_fees_charges');
export const fbaFeesReportPreview                        = baseTable('fba_fees_report_preview');
export const fbaPromotionsReport                         = baseTable('fba_promotions_report');
export const fbaStrandedInventoryReport                  = baseTable('fba_stranded_inventory_report');
export const fbaRestockData                              = baseTable('fba_restock_data');
export const getFbaMYIUnsuppressedInventoryData          = baseTable('get_fba_myi_unsuppressed_inventory_data');
export const getReservedInventoryData                    = baseTable('get_reserved_inventory_data');
export const getFlatFileOpenListingsData                 = baseTable('get_flat_file_open_listings_data');
export const getLedgerDetailViewData                     = baseTable('get_ledger_detail_view_data');
export const getLedgerSummaryViewData                    = baseTable('get_ledger_summary_view_data');
export const getAfnInventoryDataByCountry                = baseTable('get_afn_inventory_data_by_country');
export const getExcessInventoryData                      = baseTable('get_excess_inventory_data');
export const getFbaReimbursementsData                    = baseTable('get_fba_reimbursements_data');
export const getFbaInventoryAgedData                     = baseTable('get_fba_inventory_aged_data');
export const getFbaRecommendedRemovalData                = baseTable('get_fba_recommended_removal_data');
export const getFbaUnoInventoryData                      = baseTable('get_fba_uno_inventory_data');
export const getFbaFulfillmentCustomerReturnsData        = baseTable('get_fba_fulfillment_customer_returns_data');
export const getFbaFulfillmentInventoryAdjustmentsData   = baseTable('get_fba_fulfillment_inventory_adjustments_data');
export const getFbaFulfillmentInventoryHealthData        = baseTable('get_fba_fulfillment_inventory_health_data');
export const getFbaFulfillmentInventoryReceiptsData      = baseTable('get_fba_fulfillment_inventory_receipts_data');
export const getFbaFulfillmentInventorySummaryData       = baseTable('get_fba_fulfillment_inventory_summary_data');
export const getFbaFulfillmentRemovalOrderDetailData     = baseTable('get_fba_fulfillment_removal_order_detail_data');
export const getFbaFulfillmentRemovalShipmentDetailData  = baseTable('get_fba_fulfillment_removal_shipment_detail_data');
export const getAmazonFulfilledShipmentsDataGeneral      = baseTable('get_amazon_fulfilled_shipments_data_general');
export const getFlatFileAllOrdersByLastUpdate            = baseTable('get_flat_file_all_orders_data_by_last_update_general');
export const getMerchantCancelledListingsData            = baseTable('get_merchant_cancelled_listings_data');
export const getMerchantListingsData                     = baseTable('get_merchant_listings_data');
export const getMerchantListingsInactiveData             = baseTable('get_merchant_listings_inactive_data');
export const getMerchantListingsDataBackCompat           = baseTable('get_merchant_listings_data_back_compat');
export const getMerchantListingsDefectData               = baseTable('get_merchant_listings_defect_data');
export const getMerchantListingsDataLite                 = baseTable('get_merchant_listings_data_lite');
export const getMerchantListingsDataLiter                = baseTable('get_merchant_listings_data_liter');
export const getReferralFeePreviewReport                 = baseTable('get_referral_fee_preview_report');
export const getStrandedInventoryLoaderData              = baseTable('get_stranded_inventory_loader_data');

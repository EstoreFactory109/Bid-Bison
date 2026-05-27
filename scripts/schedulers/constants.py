# lambda functions
SP_REPORT_DOWNLOAD_LAMBDA = 'report_download_sp'
SP_REPORT_REQUEST_LAMBDA  = 'report_request'        # Phase 1: request SP report ID from Amazon
ADVERTISING_REPORT_DOWNLOAD_LAMBDA = 'report_download_adv'
FINANCIAL_REPORT_DOWNLOAD_LAMBDA = 'report_download_financial'

# table names
SP_REPORT = 'SP API Report'
SP_CREDENTIALS = 'SP-API'
SNAPSHOT_REPORT = 'Snapshots'
SNAPSHOT_CREDENTIALS = 'Advertising-API'
ADVERTISING_REPORT = 'Advertising Report'
ADVERTISING_CREDENTIALS = 'Advertising-API'
FINANCIAL_REPORT = 'Financial API'
FINANCIAL_CREDENTIALS = 'SP-API'
CATALOG_REPORT = 'Catalog API'
EVENT_FETCH_LIMIT = 1
USERS_FETCH_LIMIT = 5
EVENT_REQUEST_LIMIT_CRON = 50
EVENT_FETCH_LIMIT_CRON = 50
USERS_FETCH_LIMIT_CRON = 5
SD_CAMPAIGN = 'sponsoredDisplay'
SB_CAMPAIGN = 'sponsoredBrands'
SBV_CAMPAIGN = 'sponsoredBrandsVideo'
SP_CAMPAIGN = 'sponsoredProducts'
RETRY_COUNT = 3
CHUNK_SIZE = 2000

SD_REPORT_TABLES = {
    'campaigns': 'advertising_display_campaigns_report',
    'asins': 'advertising_display_asins_report',
    'targets': 'advertising_display_targets_report',
    'productads': 'advertising_display_product_report',
    'adgroups': 'advertising_display_ad_group_report'
}
SB_REPORT_TABLES = {
    'campaigns': 'advertising_brands_campaigns_report',
    'adgroups': 'advertising_brands_ad_group_report',
    'keywords': 'advertising_brands_keywords_report'
}
SBV_REPORT_TABLES = {
    'campaigns': 'advertising_brands_video_campaigns_report',
    'adgroups': 'advertising_brands_ad_group_video_report',
    'keywords': 'advertising_brands_keywords_video_report'
}
SP_REPORT_TABLES = {
    'campaigns': 'advertising_campaigns_report',
    'adgroups': 'advertising_ad_group_report',
    'keywords': 'advertising_keywords_report',
    'productads': 'advertising_product_report',
    'targets': 'advertising_targets_report',
    'asins': 'advertising_product_asin_report',
    'search_term': 'advertising_search_term_report'
}
SP_API_REPORT_TABLES = {
    'get_afn_inventory_data': 'fba_fulfilled_inventory',
    'get_sales_and_traffic_report': 'fba_sales_and_traffic_report',
    'get_afn_inventory_data_by_country': 'get_afn_inventory_data_by_country',
    'get_amazon_fulfilled_shipments_data_general': 'get_amazon_fulfilled_shipments_data_general',
    'get_date_range_financial_transaction_data': 'transaction_report_data',
    'get_excess_inventory_data': 'get_excess_inventory_data',
    'get_fba_estimated_fba_fees_txt_data': 'fba_fees_report_preview',
    'get_fba_fulfillment_current_inventory_data': 'get_fba_fulfillment_current_inventory_data',
    'get_fba_fulfillment_customer_returns_data': 'fba_customer_return_data',
    'get_fba_fulfillment_customer_shipment_promotion_data': 'fba_promotions_report',
    'get_fba_fulfillment_customer_shipment_sales_data': 'get_fba_fulfillment_customer_shipment_sales_data',
    'get_fba_fulfillment_inventory_adjustments_data': 'get_fba_fulfillment_inventory_adjustments_data',
    'get_fba_fulfillment_inventory_health_data': 'get_fba_fulfillment_inventory_health_data',
    'get_fba_fulfillment_inventory_receipts_data': 'get_fba_fulfillment_inventory_receipts_data',
    'get_fba_fulfillment_inventory_summary_data': 'get_fba_fulfillment_inventory_summary_data',
    'get_fba_fulfillment_removal_order_detail_data': 'get_fba_fulfillment_removal_order_detail_data',
    'get_fba_fulfillment_removal_shipment_detail_data': 'get_fba_fulfillment_removal_shipment_detail_data',
    'get_fba_inventory_aged_data': 'get_fba_inventory_aged_data',
    'get_fba_myi_all_inventory_data': 'fba_manage_inventory',
    'get_fba_myi_unsuppressed_inventory_data': 'get_fba_myi_unsuppressed_inventory_data',
    'get_fba_recommended_removal_data': 'get_fba_recommended_removal_data',
    'get_fba_reimbursements_data': 'get_fba_reimbursements_data',
    'get_fba_storage_fee_charges_data': 'fba_storage_fees_charges',
    'get_fba_uno_inventory_data': 'get_fba_uno_inventory_data',
    'get_flat_file_all_orders_data_by_last_update_general': 'get_flat_file_all_orders_data_by_last_update_general',
    'get_flat_file_all_orders_data_by_order_date_general': 'fba_all_order_report_data',
    'get_flat_file_open_listings_data': 'get_flat_file_open_listings_data',
    'get_ledger_detail_view_data': 'get_ledger_detail_view_data',
    'get_ledger_summary_view_data': 'get_ledger_summary_view_data',
    'get_merchant_cancelled_listings_data': 'get_merchant_cancelled_listings_data',
    'get_merchant_listings_all_data': 'fba_all_listing_data',
    'get_merchant_listings_data': 'get_merchant_listings_data',
    'get_merchant_listings_data_back_compat': 'get_merchant_listings_data_back_compat',
    'get_merchant_listings_defect_data': 'get_merchant_listings_defect_data',
    'get_merchant_listings_data_lite': 'get_merchant_listings_data_lite',
    'get_merchant_listings_data_liter': 'get_merchant_listings_data_liter',
    'get_merchant_listings_inactive_data': 'get_merchant_listings_inactive_data',
    'get_referral_fee_preview_report': 'get_referral_fee_preview_report',
    'get_reserved_inventory_data': 'fba_reserved_inventory',
    'get_restock_inventory_recommendations_report': 'fba_restock_data',
    'get_stranded_inventory_loader_data': 'get_stranded_inventory_loader_data',
    'get_stranded_inventory_ui_data': 'fba_stranded_inventory_report',
    'get_v2_settlement_report_data_flat_file': 'settlement_report_data',
    'get_xml_all_orders_data_by_last_update_general': 'get_xml_all_orders_data_by_last_update_general',
    'get_xml_all_orders_data_by_order_date_general': 'get_xml_all_orders_data_by_order_date_general'
}

<?php


namespace app\components;


use yii\base\Component;
use yii\helpers\ArrayHelper;

class ReportHelper extends Component
{
    public static function  getReportTypeList()
    {
        $data = [
            [
                'name' => 'GET_FLAT_FILE_OPEN_LISTINGS_DATA',
                'label' => 'Inventory report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_DATA',
                'label' => 'Active Listings Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_ALL_DATA',
                'label' => 'All Listings Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_EXCESS_INVENTORY_DATA',
                'label' => 'FBA Manage Excess Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_CANCELLED_LISTINGS_DATA',
                'label' => 'Canceled Listings Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_DEFECT_DATA',
                'label' => 'Listing Quality and Suppressed Listing Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_REFERRAL_FEE_PREVIEW_REPORT',
                'label' => 'Referral Fee Preview Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_FLAT_FILE_RETURNS_DATA_BY_RETURN_DATE',
                'label' => 'Flat File Returns Report by Return Date',
                'type' => 'Returns reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_INACTIVE_DATA',
                'label' => 'Inactive Listings Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_DATA_LITE',
                'label' => 'Open Listings Report Lite',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_DATA_LITER',
                'label' => 'Open Listings Report Liter',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_FLAT_FILE_ACTIONABLE_ORDER_DATA_SHIPPING',
                'label' => 'Unshipped Orders Report',
                'type' => 'Order Reports',
            ],
            [
                'name' => 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL',
                'label' => 'Flat File All Orders Report by Last Update',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
                'label' => 'Flat File All Orders Report by Order Date',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA',
                'label' => 'FBA Removal Order Detail Report',
                'type' => 'FBA Removals Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_REMOVAL_SHIPMENT_DETAIL_DATA',
                'label' => 'FBA Removal Shipment Detail Report',
                'type' => 'FBA Removals Reports',
            ],
            [
                'name' => 'GET_FBA_RECOMMENDED_REMOVAL_DATA',
                'label' => 'FBA Recommended Removal Report',
                'type' => 'FBA Removals Reports',
            ],
            [
                'name' => 'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL',
                'label' => 'FBA Amazon Fulfilled Shipments Report',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA',
                'label' => 'FBA Customer Shipment Sales Report',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_PROMOTION_DATA',
                'label' => 'FBA Promotions Report',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_XML_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL',
                'label' => 'XML Orders By Last Update Report',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_XML_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
                'label' => 'XML Orders By Order Date Report',
                'type' => 'FBA Sales Reports',
            ],
            [
                'name' => 'GET_AFN_INVENTORY_DATA',
                'label' => 'FBA Amazon Fulfilled Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_AFN_INVENTORY_DATA_BY_COUNTRY',
                'label' => 'FBA Multi-Country Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_INVENTORY_RECEIPTS_DATA',
                'label' => 'FBA Received Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_RESERVED_INVENTORY_DATA',
                'label' => 'FBA Reserved Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_LEDGER_DETAIL_VIEW_DATA',
                'label' => 'Inventory Ledger Report - Detailed View',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_MONTHLY_INVENTORY_DATA',
                'label' => 'FBA Monthly Inventory History Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_INVENTORY_HEALTH_DATA',
                'label' => 'FBA Inventory Health Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_INVENTORY_AGED_DATA',
                'label' => 'FBA Inventory Age Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT',
                'label' => 'Restock Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_STRANDED_INVENTORY_LOADER_DATA',
                'label' => 'FBA Bulk Fix Stranded Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_INBOUND_NONCOMPLIANCE_DATA',
                'label' => 'FBA Inbound Performance Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA',
                'label' => 'FBA Manage Inventory',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_MYI_ALL_INVENTORY_DATA',
                'label' => 'FBA Manage Inventory - Archived',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_UNO_INVENTORY_DATA',
                'label' => 'Small & Light Inventory Report',
                'type' => 'FBA Small and Light Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_INVENTORY_ADJUSTMENTS_DATA',
                'label' => 'FBA Inventory Adjustments Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_STRANDED_INVENTORY_UI_DATA',
                'label' => 'FBA Stranded Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_INVENTORY_PLANNING_DATA',
                'label' => 'FBA Manage Inventory Health Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CURRENT_INVENTORY_DATA',
                'label' => 'FBA Daily Inventory History Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_INVENTORY_SUMMARY_DATA',
                'label' => 'FBA Inventory Event Detail Report',
                'type' => 'FBA Inventory Reports',
            ],
            /*[
                'name' => 'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA',
                'label' => 'FBA Fee Preview Report',
                'type' => 'FBA Payments Reports',
            ],*/

            [
                'name' => 'GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE',
                'label' => 'Flat File Settlement Report',
                'type' => 'Settlement reports',
            ],
            [
                'name' => 'GET_FBA_REIMBURSEMENTS_DATA',
                'label' => 'FBA Reimbursements Report',
                'type' => 'FBA Payments Reports',
            ],

            [
                'name' => 'GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT',
                'label' => 'Amazon Search Terms Report',
                'type' => 'Brand Analytics reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA',
                'label' => 'FBA Returns Report',
                'type' => 'FBA Customer Concessions Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_REPLACEMENT_DATA',
                'label' => 'FBA Replacements Report',
                'type' => 'FBA Customer Concessions Reports',
            ],
            [
                'name' => 'GET_SELLER_FEEDBACK_DATA',
                'label' => 'Flat File Feedback Report',
                'type' => 'Performance Reports',
            ],
            [
                'name' => 'GET_V2_SELLER_PERFORMANCE_REPORT',
                'label' => 'Seller Performance Report',
                'type' => 'Performance Reports',
            ],
            [
                'name' => 'GET_DATE_RANGE_FINANCIAL_TRANSACTION_DATA',
                'label' => 'FBA Date Range Financial Transaction Report',
                'type' => 'FBA Payments Reports',
            ],
            [
                'name' => 'GET_SALES_AND_TRAFFIC_REPORT',
                'label' => 'Sales and Traffic Business Report',
                'type' => 'Seller Retail Analytics Reports',
            ]
        ];
        return $data;
    }

    public static function getReportTypeGroup($group)
    {
        $reports = self::getReportTypeList();
        return ArrayHelper::map($reports, 'name', 'label', $group);
    }

    public function getReportByLabel($label)
    {
        $reportTypeList = $this->getReportTypeList();
        $reportTypeKey = array_search($label, array_column($reportTypeList, 'label'));
        if ($reportTypeKey !== false) {
            return $reportTypeList[$reportTypeKey];
        } else {
            return null;
        }
    }

    public function getReportByName($name)
    {
        $reportTypeList = $this->getReportTypeList();
        $reportTypeKey = array_search($name, array_column($reportTypeList, 'name'));
        if ($reportTypeKey !== false) {
            return $reportTypeList[$reportTypeKey];
        } else {
            return null;
        }
    }


    public function getMigrationByReportName($reportName)
    {
        $reoprtMigrations = $this->getSpReportsMigrations();
        $migrationName = isset($reoprtMigrations[$reportName]) ? $reoprtMigrations[$reportName] : null;
        return $migrationName;

    }


    protected function getSpReportsMigrations()
    {

        $migrations = [
            'GET_AFN_INVENTORY_DATA_BY_COUNTRY' => 'm210801_114352_create_get_afn_inventory_data_by_country_table',
            'GET_AFN_INVENTORY_DATA' => 'm210802_114651_create_get_afn_inventory_data_table',
            'GET_AMAZON_FULFILLED_SHIPMENTS_DATA_GENERAL' => 'm210807_115239_create_get_amazon_fulfilled_shipments_data_general_table',
            'GET_EXCESS_INVENTORY_DATA' => 'm210807_125445_create_get_excess_inventory_data_table',
            'GET_FBA_ESTIMATED_FBA_FEES_TXT_DATA' => 'm210809_052127_create_get_fba_estimated_fba_fees_txt_data_table',
            'GET_FBA_FULFILLMENT_CURRENT_INVENTORY_DATA' => 'm210809_052740_create_get_fba_fulfillment_current_inventory_data_table',

            'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_PROMOTION_DATA' => 'm210809_053612_create_get_fba_fulfillment_customer_shipment_promotion_data_table',
            'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA' => 'm210809_055820_create_get_fba_fulfillment_customer_shipment_sales_data_table',
            'GET_FBA_FULFILLMENT_INVENTORY_ADJUSTMENTS_DATA' => 'm210809_062140_create_get_fba_fulfillment_inventory_adjustments_data_table',
            'GET_FBA_FULFILLMENT_INVENTORY_HEALTH_DATA' => 'm210909_084356_create_get_fba_fulfillment_inventory_health_data_table',
            'GET_FBA_FULFILLMENT_INVENTORY_RECEIPTS_DATA' => 'm210909_091424_create_get_fba_fulfillment_inventory_receipts_data_table',
            'GET_FBA_FULFILLMENT_INVENTORY_SUMMARY_DATA' => 'm210909_092322_create_get_fba_fulfillment_inventory_summary_data_table',

            'GET_FBA_FULFILLMENT_REMOVAL_ORDER_DETAIL_DATA' => 'm210909_092542_create_get_fba_fulfillment_removal_order_detail_data_table',
            'GET_FBA_FULFILLMENT_REMOVAL_SHIPMENT_DETAIL_DATA' => 'm210909_094555_create_get_fba_fulfillment_removal_shipment_detail_data_table',
            'GET_FBA_INVENTORY_AGED_DATA' => 'm210909_095441_create_get_fba_inventory_aged_data_table',
            'GET_FBA_MYI_UNSUPPRESSED_INVENTORY_DATA' => 'm210909_100530_create_get_fba_myi_unsuppressed_inventory_data_table',
            'GET_FBA_RECOMMENDED_REMOVAL_DATA' => 'm210909_101359_create_get_fba_recommended_removal_data_table',
            'GET_FBA_REIMBURSEMENTS_DATA' => 'm210909_102015_create_get_fba_reimbursements_data_table',

            'GET_FBA_UNO_INVENTORY_DATA' => 'm210201_102850_create_get_fba_uno_inventory_data_table',
            'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL' => 'm210909_110117_create_get_flat_file_all_orders_data_by_last_update_general_table',
            'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL' => 'm210909_115656_create_get_flat_file_all_orders_data_by_order_date_general_table',
            'GET_FLAT_FILE_OPEN_LISTINGS_DATA' => 'm210909_120433_create_get_flat_file_open_listings_data_table',
            'GET_LEDGER_DETAIL_VIEW_DATA' => 'm210909_124500_create_get_ledger_detail_view_data_table',
            'GET_MERCHANT_CANCELLED_LISTINGS_DATA' => 'm210909_130224_create_get_merchant_cancelled_listings_data_table',

            'GET_MERCHANT_LISTINGS_ALL_DATA' => 'm210909_132132_create_get_merchant_listings_all_data_table',
            'GET_MERCHANT_LISTINGS_DATA_BACK_COMPAT' => 'm210910_034435_create_get_merchant_listings_data_back_compat_table',
            'GET_MERCHANT_LISTINGS_DATA_LITE' => 'm210910_034847_create_get_merchant_listings_data_lite_table',
            'GET_MERCHANT_LISTINGS_DATA_LITER' => 'm210910_035054_create_get_merchant_listings_data_liter_table',
            'GET_MERCHANT_LISTINGS_DATA' => 'm210910_035303_create_get_merchant_listings_data_table',
            'GET_MERCHANT_LISTINGS_DEFECT_DATA' => 'm210910_035920_create_get_merchant_listings_defect_data_table',

            'GET_MERCHANT_LISTINGS_INACTIVE_DATA' => 'm210910_040136_create_get_merchant_listings_inactive_data_table',
            'GET_REFERRAL_FEE_PREVIEW_REPORT' => 'm210910_040606_create_get_referral_fee_preview_report_table',
            'GET_RESERVED_INVENTORY_DATA' => 'm210910_040927_create_get_reserved_inventory_data_table',
            'GET_RESTOCK_INVENTORY_RECOMMENDATIONS_REPORT' => 'm210910_041156_create_get_restock_inventory_recommendations_report_table',
            'GET_STRANDED_INVENTORY_LOADER_DATA' => 'm210910_041535_create_get_stranded_inventory_loader_data_table',
            'GET_STRANDED_INVENTORY_UI_DATA' => 'm210910_043230_create_get_stranded_inventory_ui_data_table',

            'GET_XML_ALL_ORDERS_DATA_BY_LAST_UPDATE_GENERAL' => 'm210910_043745_create_get_xml_all_orders_data_by_last_update_general_table',
            'GET_XML_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL' => 'm210910_044137_create_get_xml_all_orders_data_by_order_date_general_table',
        ];
        return $migrations;
    }

    public function getSystemCreatedReports()
    {

        $reports = [
            [
                'name' => 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
                'label' => 'Flat File All Orders Report by Order Date',
                'type' => 'Fulfillment by Amazon (FBA) reports',
            ],
            [
                'name' => 'GET_MERCHANT_LISTINGS_ALL_DATA',
                'label' => 'All Listings Report',
                'type' => 'Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_MYI_ALL_INVENTORY_DATA',
                'label' => 'FBA Manage Inventory - Archived',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_RESERVED_INVENTORY_DATA',
                'label' => 'FBA Reserved Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_FBA_FULFILLMENT_CUSTOMER_RETURNS_DATA',
                'label' => 'FBA Returns Report',
                'type' => 'FBA Customer Concessions Reports',
            ],
            [
                'name' => 'GET_FBA_REIMBURSEMENTS_DATA',
                'label' => 'FBA Reimbursements Report',
                'type' => 'FBA Payments Reports',
            ],
            [
                'name' => 'GET_BRAND_ANALYTICS_SEARCH_TERMS_REPORT',
                'label' => 'Amazon Search Terms Report',
                'type' => 'Brand Analytics reports',
            ],
            [
                'name' => 'GET_FBA_INVENTORY_PLANNING_DATA',
                'label' => 'FBA Manage Inventory Health Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'GET_STRANDED_INVENTORY_UI_DATA',
                'label' => 'FBA Stranded Inventory Report',
                'type' => 'FBA Inventory Reports',
            ],
            [
                'name' => 'Financial Data',
                'label' => 'Financial API',
                'type' => 'Financial API',
            ]
        ];
        return $reports;
    }

    public function getAdvertisingReportList()
    {

        $reports = [
            [
                'name' => 'productAds',
                'label' => 'Advertising Product Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'campaigns',
                'label' => 'Advertising Campaigns Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'adGroups',
                'label' => 'Advertising Ad Groups Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'keywords',
                'label' => 'Advertising Keywords Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'search_term',
                'label' => 'Advertising Search Term Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'targets',
                'label' => 'Advertising Targets Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'asins',
                'label' => 'Advertising ASINs Report',
                'type' => 'sponsoredProducts',
            ],
            [
                'name' => 'campaigns',
                'label' => 'Advertising Brands Campaigns Report',
                'type' => 'sponsoredBrands',
            ],
            [
                'name' => 'adGroups',
                'label' => 'Advertising Brands Ad Groups Report',
                'type' => 'sponsoredBrands',
            ],
            [
                'name' => 'keywords',
                'label' => 'Advertising Brands Keywords Report',
                'type' => 'sponsoredBrands',
            ],
            [
                'name' => 'campaigns',
                'label' => 'Advertising Brands Video Campaigns Report',
                'type' => 'sponsoredBrandsVideo',
            ],
            [
                'name' => 'productAds',
                'label' => 'Advertising Display Product Report',
                'type' => 'sponsoredDisplay',
            ],
            [
                'name' => 'campaigns',
                'label' => 'Advertising Display Campaigns Report',
                'type' => 'sponsoredDisplay',
            ],
            [
                'name' => 'adGroups',
                'label' => 'Advertising Display Ad Groups Report',
                'type' => 'sponsoredDisplay',
            ],
            [
                'name' => 'targets',
                'label' => 'Advertising Display Targets Report',
                'type' => 'sponsoredDisplay',
            ],
            [
                'name' => 'asins',
                'label' => 'Advertising Display ASINs Report',
                'type' => 'sponsoredDisplay',
            ]
        ];
        return $reports;
    }

    public static function getAdReportTypeGroup()
    {
        $adReports = self::getAdvertisingReportList();
        $notCampaignsReports =[];
        foreach ($adReports as $report){
            if($report['name'] != 'campaigns'){
                $notCampaignsReports[] = $report;
            }
        }
        return ArrayHelper::map($notCampaignsReports, 'name', 'label', 'type');
    }
    public function getAdReportByLabel($label)
    {
        $reportTypeList = $this->getAdvertisingReportList();
        $reportTypeKey = array_search($label, array_column($reportTypeList, 'label'));
        if ($reportTypeKey !== false) {
            return $reportTypeList[$reportTypeKey];
        } else {
            return null;
        }
    }


}
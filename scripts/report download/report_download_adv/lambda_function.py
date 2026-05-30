import os
os.environ['AWS_ENV']="PRODUCTION"
import re
import json
import time
import traceback
import gzip
import traceback
import requests
from ad_api.base import Marketplaces
from collections import defaultdict
from constants import SD_CAMPAIGN, SB_CAMPAIGN, SBV_CAMPAIGN, \
    SP_CAMPAIGN, AA_CAMPAIGN, ST_CAMPAIGN, IN_CAMPAIGN
from helper import ad_country_to_marketplace, campaign_report_mapping,\
    PERFORMANCE_MATRIC, PRODUCT_MATRIC, sponsor_event, key_mapping,\
    connect_to_db, create_session, update_system_event_table,\
    log_errors, update_pending_reports_count, get_pending_reports
from datetime import datetime, timedelta
from models import *
from sqlalchemy import text, exists, tuple_

def update_last_used_datetime(marketplace_id, user_session):
    query = text("""
        SELECT id, last_used_datetime 
        FROM user_credentials 
        WHERE credential_type = :credential_type AND marketplace_id = :marketplace_id
    """)
    
    result = user_session.execute(query, {"credential_type": "Advertising-API", "marketplace_id": marketplace_id}).fetchone()
    
    if not result:
        return  # No record found, exit early
    
    cred_id, last_used_timestamp = result

    if last_used_timestamp:
        last_used_datetime = datetime.fromtimestamp(last_used_timestamp)
        if last_used_datetime + timedelta(minutes=2) >= datetime.now():
            return  # Avoid sleeping; just exit early
    
    update_query = text("""
        UPDATE user_credentials 
        SET last_used_datetime = :timestamp 
        WHERE id = :cred_id
    """)
    
    user_session.execute(update_query, {"timestamp": int(datetime.now().timestamp()), "cred_id": cred_id})
    user_session.commit()


def get_ad_list_data(user_session):
    data_dict = []
    try:

        data = user_session.execute(text(
            'SELECT CONCAT(ad_group_id, "-", campaign_id) AS ad_key, ad_type, landing_page_type, landing_page_url FROM ads_list WHERE ad_group_id <> "" AND campaign_id <> ""'))
        column_names = [desc[0] for desc in data.cursor.description]

        rows = data.fetchall()
        for row in rows:
            result_dict = {}
            for i, value in enumerate(row):
                result_dict[column_names[i]] = value
            data_dict.append(result_dict)
    except Exception as e:
        data_dict = []
    return data_dict


def set_targeting_type(data):
    if not data:
        return "Keyword"  # Default case
    
    data = str(data).strip().lower()

    if data[:13] == "asin-expanded":
        return "Product - Extended"
    elif data[:5] == "asin=":
        return "Product - Exact"
    elif data[:9] == "category=":
        return "Category"
    elif data[:6] == "views=":
        return "Views"
    else:
        return "Keyword"


def get_adv_report_status(
    marketplace_id, start_date, end_date, user_session, report_obj, event_id, event_name,
    report_id, report_name, retry_count, event_date="", invoices_date=()
):
    """
    This function checks the status of the report data using the given report ID.

    @param user_session: sqlalchemy database object
    @param report_obj: Ad API report object
    @param event_id: event id
    @param event_name: event name
    @param report_id: report id
    @param report_name: report name
    @param retry_count: retry count of the log
    @return: dict
    """
    try:
        print("Inside get_adv_report_status function")

        report_status, tries = {}, 1
        max_retries = 3

        while tries <= max_retries:
            print(f"Attempt {tries}: Checking report status for {report_id}")

            # Select appropriate method to fetch report
            if event_name in sponsor_event or report_name in {"sbPurchasedProduct", "sdPurchasedProduct", "spPurchasedProduct"}:
                report_status = report_obj.get_report(report_id)

            elif event_name == "AmazonAttribution":
                d_data = {
                    "reportType": report_name,
                    "startDate": start_date or event_date,
                    "endDate": end_date or event_date,
                    "metrics": PERFORMANCE_MATRIC if report_name == "PERFORMANCE" else PRODUCT_MATRIC,
                    "count": 10000,
                }
                if report_name == "PERFORMANCE":
                    d_data['groupBy'] = "CAMPAIGN"
                report_status = report_obj.post_report(body=d_data)

            elif event_name == "Invoices":
                start_inv_date, end_inv_date = invoices_date
                report_status = report_obj.list_invoices(
                    count=100,
                    startDate=start_inv_date.replace("-", ""),
                    endDate=end_inv_date.replace("-", "")
                )

            elif event_name == "GET_ALL_CAMPAIGN_LIST":
                report_status = report_obj.get_export(exportId=report_id, typeExport="campaigns")

            else:
                report_status = report_obj.get_report(reportId=report_id)

            print("Report Status Response:", report_status)

            update_last_used_datetime(marketplace_id, user_session)

            payload = report_status.payload if report_status else {}

            # Check report status
            report_state = payload.get('status', "").upper()
            if report_state in {"PENDING", "PROCESSING"}:
                return {"status": True, "location": "PENDING"}

            elif report_state in {"COMPLETED", "SUCCESS"}:
                location = payload.get('location') or payload.get('url')
                return {"status": True, "location": location}

            elif report_name in {"PERFORMANCE", "PRODUCTS"} and payload:
                return {"status": True, "location": payload}

            tries += 1
            time.sleep(min(5 * tries, 15))  # Exponential backoff

        return {"status": False, "location": ""}

    except Exception as e:
        traceback_str = traceback.format_exc()
        print("Exception in get_adv_report_status:", e)
        log_errors(user_session, event_id, event_name, str(e))

        update_system_event_table(user_session, 
                                  {'event_status': 'PENDING', 'retry_count': retry_count + 1, 
                                   'updated_at': int(datetime.now().timestamp())}, 
                                  {'id': event_id})

        query = text(f"UPDATE system_event_processes SET note=:error_details WHERE id=:event_id")
        user_session.execute(query, {"error_details": traceback_str, "event_id": event_id})

        return {"status": False, "location": ""}

def camel_to_snake(name):
    return re.sub(r'(?<!^)(?=[A-Z])', '_', name).lower()


_AD_PRODUCT_MAP = {
    'sponsoredProducts': 'SPONSORED_PRODUCTS',
    'SPONSORED_PRODUCTS': 'SPONSORED_PRODUCTS',
    'sponsoredBrands': 'SPONSORED_BRANDS',
    'SPONSORED_BRANDS': 'SPONSORED_BRANDS',
    'sponsoredBrandsVideo': 'SPONSORED_BRANDS_VIDEO',
    'sponsoredDisplay': 'SPONSORED_DISPLAY',
    'SPONSORED_DISPLAY': 'SPONSORED_DISPLAY',
    'SPONSORED_TELEVISION': 'SPONSORED_TELEVISION',
}

_SP_METRICS = [
    'impressions', 'clicks', 'cost', 'costPerClick', 'clickThroughRate',
    'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d',
    'purchasesSameSku1d', 'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d',
    'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
    'sales1d', 'sales7d', 'sales14d', 'sales30d',
    'attributedSalesSameSku1d', 'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d',
    'unitsSoldSameSku1d', 'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
    'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d',
]

# Base campaign dims valid for ALL SP report types
_SP_CAMP_DIMS_BASIC = [
    'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
    'campaignBudgetType', 'campaignBudgetCurrencyCode',
]
# Extended dims only valid for spCampaigns (campaign-level groupBy)
_SP_CAMP_DIMS = _SP_CAMP_DIMS_BASIC + [
    'campaignRuleBasedBudgetAmount', 'campaignApplicableBudgetRuleId',
    'campaignApplicableBudgetRuleName', 'campaignBiddingStrategy',
]

_REPORT_CONFIGS = {
    ('SPONSORED_PRODUCTS', 'spCampaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'spCampaigns',
        'columns': _SP_CAMP_DIMS + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'adGroups'): {
        'groupBy': ['adGroup'], 'reportTypeId': 'spAdGroups',
        'columns': _SP_CAMP_DIMS_BASIC + ['adGroupName', 'adGroupId', 'adStatus'] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'campaignPlacement'): {
        'groupBy': ['campaign', 'placement'], 'reportTypeId': 'spCampaignPlacement',
        'columns': _SP_CAMP_DIMS_BASIC + ['topOfSearchImpressionShare'] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'spAdvertisedProduct'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'spAdvertisedProduct',
        'columns': _SP_CAMP_DIMS_BASIC + ['adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku'] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'spTargeting'): {
        'groupBy': ['targeting'], 'reportTypeId': 'spTargeting',
        'columns': _SP_CAMP_DIMS_BASIC + [
            'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid',
            'keywordType', 'matchType', 'targeting', 'topOfSearchImpressionShare', 'adKeywordStatus',
        ] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'spPurchasedProduct'): {
        'groupBy': ['purchasedProduct'], 'reportTypeId': 'spPurchasedProduct',
        'columns': _SP_CAMP_DIMS_BASIC + [
            'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordType', 'matchType',
            'advertisedAsin', 'purchasedAsin', 'advertisedSku',
            'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d',
            'sales1d', 'sales7d', 'sales14d', 'sales30d',
            'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
            'purchasesOtherSku1d', 'purchasesOtherSku7d', 'purchasesOtherSku14d', 'purchasesOtherSku30d',
            'salesOtherSku7d', 'unitsSoldOtherSku7d', 'unitsSoldOtherSku1d', 'unitsSoldOtherSku14d', 'unitsSoldOtherSku30d',
        ],
    },
    ('SPONSORED_PRODUCTS', 'keywords'): {
        'groupBy': ['adGroup'], 'reportTypeId': 'spKeywords',
        'columns': ['date', 'campaignBudgetCurrencyCode', 'keywordId', 'keyword', 'keywordText',
                    'matchType', 'topOfSearchImpressionShare',
                    'impressions', 'clicks', 'cost', 'currency',
                    'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d',
                    'purchasesSameSku1d', 'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d',
                    'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
                    'sales1d', 'sales7d', 'sales14d', 'sales30d',
                    'attributedSalesSameSku1d', 'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d',
                    'unitsSoldSameSku1d', 'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
                    'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d'],
    },
    ('SPONSORED_PRODUCTS', 'spSearchTerm'): {
        'groupBy': ['searchTerm'], 'reportTypeId': 'spSearchTerm',
        'columns': _SP_CAMP_DIMS_BASIC + [
            'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid',
            'keywordType', 'matchType', 'searchTerm', 'adKeywordStatus',
        ] + _SP_METRICS,
    },
    ('SPONSORED_BRANDS', 'sbCampaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'sbCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks',
            'sales', 'salesClicks', 'topOfSearchImpressionShare',
            'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandPurchasesPercentage',
            'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks',
            'video5SecondViewRate', 'video5SecondViews', 'videoCompleteViews',
        ],
    },
    ('SPONSORED_BRANDS', 'sbAdGroup'): {
        'groupBy': ['adGroup'], 'reportTypeId': 'sbAdGroup',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName', 'adStatus',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold',
        ],
    },
    ('SPONSORED_BRANDS', 'sbPurchasedProduct'): {
        'groupBy': ['purchasedProduct'], 'reportTypeId': 'sbPurchasedProduct',
        'columns': [
            'date', 'campaignName', 'adGroupName', 'purchasedAsin', 'attributionType',
            'orders14d', 'sales14d', 'newToBrandOrders14d', 'newToBrandSales14d',
            'newToBrandUnitsSold14d', 'newToBrandPurchases14d',
            'newToBrandSalesPercentage14d', 'newToBrandOrdersPercentage14d', 'newToBrandPurchasesPercentage14d',
        ],
    },
    ('SPONSORED_BRANDS', 'sbTargeting'): {
        'groupBy': ['targeting'], 'reportTypeId': 'sbTargeting',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName',
            'keywordId', 'keywordText', 'keywordBid', 'adKeywordStatus', 'matchType',
            'targetingExpression', 'targetingId', 'targetingType',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'newToBrandPurchases', 'newToBrandSales', 'unitsSold',
        ],
    },
    ('SPONSORED_BRANDS', 'sbCampaignPlacement'): {
        'groupBy': ['campaign', 'placement'], 'reportTypeId': 'sbCampaignPlacement',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'clicks', 'impressions',
            'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'placementClassification',
        ],
    },
    ('SPONSORED_BRANDS', 'keywords'): {
        'groupBy': ['keyword'], 'reportTypeId': 'sbKeyword',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId',
            'keywordText', 'keywordBid', 'matchType', 'impressions', 'clicks', 'cost', 'purchases', 'sales',
        ],
    },
    ('SPONSORED_BRANDS', 'sbSearchTerm'): {
        'groupBy': ['searchTerm'], 'reportTypeId': 'sbSearchTerm',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId',
            'keywordText', 'matchType', 'searchTerm', 'impressions', 'clicks', 'cost',
            'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'unitsSold', 'adKeywordStatus',
        ],
    },
    ('SPONSORED_BRANDS', 'campaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'sbCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks',
            'sales', 'salesClicks', 'topOfSearchImpressionShare',
            'newToBrandPurchases', 'newToBrandPurchasesClicks',
            'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandUnitsSold',
            'unitsSold', 'unitsSoldClicks',
        ],
    },
    ('SPONSORED_BRANDS_VIDEO', 'campaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'sbvCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode',
            'clicks', 'impressions', 'cost', 'purchases', 'purchasesClicks',
            'sales', 'salesClicks', 'unitsSold', 'unitsSoldClicks',
            'video5SecondViewRate', 'video5SecondViews', 'videoCompleteViews',
        ],
    },
    ('SPONSORED_DISPLAY', 'sdCampaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'sdCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'detailPageViews', 'detailPageViewsClicks',
            'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandSalesClicks',
            'newToBrandUnitsSold', 'newToBrandUnitsSoldClicks', 'unitsSold', 'unitsSoldClicks',
        ],
    },
    ('SPONSORED_DISPLAY', 'sdAdGroup'): {
        'groupBy': ['adGroup'], 'reportTypeId': 'sdAdGroup',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'bidOptimization',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'detailPageViews', 'detailPageViewsClicks',
            'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks',
        ],
    },
    ('SPONSORED_DISPLAY', 'sdAdvertisedProduct'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'sdAdvertisedProduct',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adId',
            'promotedAsin', 'promotedSku', 'bidOptimization',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'detailPageViews', 'detailPageViewsClicks',
            'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandUnitsSold',
        ],
    },
    ('SPONSORED_DISPLAY', 'sdPurchasedProduct'): {
        'groupBy': ['purchasedAsin'], 'reportTypeId': 'sdPurchasedProduct',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName',
            'promotedAsin', 'promotedSku', 'asinBrandHalo',
            'conversionsBrandHalo', 'conversionsBrandHaloClicks',
            'salesBrandHalo', 'salesBrandHaloClicks',
            'unitsSoldBrandHalo', 'unitsSoldBrandHaloClicks',
        ],
    },
    ('SPONSORED_DISPLAY', 'sdTargeting'): {
        'groupBy': ['targeting'], 'reportTypeId': 'sdTargeting',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName',
            'targetingExpression', 'targetingId', 'targetingText', 'adKeywordStatus',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'detailPageViews', 'detailPageViewsClicks',
            'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold', 'unitsSold',
        ],
    },
    ('SPONSORED_DISPLAY', 'targets'): {
        'groupBy': ['targeting'], 'reportTypeId': 'sdTargeting',
        'columns': [
            'date', 'campaignId', 'campaignName', 'targetId', 'targetingExpression', 'targetingText', 'targetingType',
            'impressions', 'clicks', 'cost',
        ],
    },
    ('SPONSORED_DISPLAY', 'asins'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'sdAdvertisedProduct',
        'columns': ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'promotedAsin', 'promotedSku'],
    },
    ('SPONSORED_TELEVISION', 'stCampaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'stCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode', 'clicks', 'cost', 'impressions',
            'addToCart', 'addToCartClicks', 'addToCartViews', 'brandedSearches', 'brandedSearchesClicks',
            'brandedSearchesViews', 'clickThroughRate', 'costPerThousandImpressions', 'detailPageViews',
            'detailPageViewsClicks', 'detailPageViewsViews', 'newToBrandDetailPageViewsClicks',
            'newToBrandDetailPageViews', 'newToBrandDetailPageViewViews', 'newToBrandPurchases',
            'newToBrandPurchasesClicks', 'newToBrandPurchasesViews', 'newToBrandSales', 'newToBrandSalesClicks',
            'newToBrandSalesViews', 'portfolioId', 'purchases', 'purchasesClicks', 'purchasesViews',
            'roas', 'sales', 'salesClicks', 'salesViews', 'unitsSold', 'unitsSoldClicks', 'unitsSoldViews',
            'videoCompleteViews', 'videoFirstQuartileViews', 'videoMidpointViews', 'videoThirdQuartileViews',
        ],
    },
    # ── Seeder aliases: record_type values from event-seeder ──────────────────
    # SP aliases
    ('SPONSORED_PRODUCTS', 'campaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'spCampaigns',
        'columns': _SP_CAMP_DIMS + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'search_term'): {
        'groupBy': ['searchTerm'], 'reportTypeId': 'spSearchTerm',
        'columns': _SP_CAMP_DIMS_BASIC + [
            'adGroupName', 'adGroupId', 'keywordId', 'keyword',
            'keywordType', 'matchType', 'searchTerm', 'adKeywordStatus',
        ] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'targets'): {
        'groupBy': ['targeting'], 'reportTypeId': 'spTargeting',
        'columns': _SP_CAMP_DIMS_BASIC + [
            'adGroupName', 'adGroupId', 'keywordId', 'keyword',
            'keywordType', 'matchType', 'targeting', 'topOfSearchImpressionShare', 'adKeywordStatus',
        ] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'product_ads'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'spAdvertisedProduct',
        'columns': _SP_CAMP_DIMS_BASIC + ['adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku'] + _SP_METRICS,
    },
    ('SPONSORED_PRODUCTS', 'asins'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'spAdvertisedProduct',
        'columns': _SP_CAMP_DIMS_BASIC + ['adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku'] + _SP_METRICS,
    },
    # SB aliases
    ('SPONSORED_BRANDS', 'search_term'): {
        'groupBy': ['searchTerm'], 'reportTypeId': 'sbSearchTerm',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId',
            'keywordText', 'matchType', 'searchTerm', 'impressions', 'clicks', 'cost',
            'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'unitsSold', 'adKeywordStatus',
        ],
    },
    ('SPONSORED_BRANDS', 'asins'): {
        'groupBy': ['advertiser'], 'reportTypeId': 'sbAdGroup',
        'columns': [
            'date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adStatus',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold',
        ],
    },
    # SD aliases
    ('SPONSORED_DISPLAY', 'campaigns'): {
        'groupBy': ['campaign'], 'reportTypeId': 'sdCampaigns',
        'columns': [
            'date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount',
            'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType',
            'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks',
            'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks',
        ],
    },
    ('SPONSORED_TELEVISION', 'stTargeting'): {
        'groupBy': ['targeting'], 'reportTypeId': 'stTargeting',
        'columns': [
            'date', 'campaignId', 'adGroupId', 'keyword', 'keywordBid', 'keywordId', 'keywordType',
            'matchType', 'targetingText', 'adKeywordStatus',
            'addToCart', 'addToCartClicks', 'addToCartViews', 'brandedSearches', 'brandedSearchesClicks',
            'brandedSearchesViews', 'clicks', 'clickThroughRate', 'cost', 'costPerThousandImpressions',
            'detailPageViews', 'detailPageViewsClicks', 'detailPageViewsViews', 'impressions',
            'newToBrandDetailPageViewsClicks', 'newToBrandDetailPageViews', 'newToBrandDetailPageViewViews',
            'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandPurchasesViews',
            'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandSalesViews', 'portfolioId',
            'purchases', 'purchasesClicks', 'purchasesViews', 'roas', 'sales', 'salesClicks', 'salesViews',
            'unitsSold', 'unitsSoldClicks', 'unitsSoldViews', 'videoCompleteViews', 'videoFirstQuartileViews',
            'videoMidpointViews', 'videoThirdQuartileViews',
        ],
    },
}


def build_report_request_body(campaign_type, report_name, event_date):
    """Build Amazon Advertising API v3 report creation body for the given campaign/report type."""
    ad_product = _AD_PRODUCT_MAP.get(campaign_type)
    if not ad_product:
        print(f"build_report_request_body: unknown campaign_type={campaign_type}")
        return None
    config = _REPORT_CONFIGS.get((ad_product, report_name))
    if not config:
        print(f"build_report_request_body: no config for ({ad_product}, {report_name})")
        return None
    raw = str(event_date)[:8]  # YYYYMMDD (dashes already stripped by caller)
    api_date = f"{raw[:4]}-{raw[4:6]}-{raw[6:8]}"  # YYYY-MM-DD required by v3 API
    return {
        "name": f"{ad_product}-{report_name}-{raw}",
        "startDate": api_date,
        "endDate": api_date,
        "configuration": {
            "adProduct": ad_product,
            "groupBy": config['groupBy'],
            "columns": config['columns'],
            "reportTypeId": config['reportTypeId'],
            "timeUnit": "DAILY",
            "format": "GZIP_JSON",
        }
    }

def add_data_into_db(
        user_session, campaign_type, report_name, data, event_id,
        marketplace_name, marketplace_id, profile_id,
        start_from_id = None
):
    no_data = True
    values_list = []
    table_name = ''
    error_str = ""
    timestamp_now = datetime.now().timestamp()
    print("add_data_into_db ")

    try:
            
        if campaign_type in [SP_CAMPAIGN, "sponsoredProducts"]:
            print('Its SP report')
            if report_name == 'spCampaigns':
                print("record type is spCampaigns")
                table_name = SPCampaigns

                batch_delete_ids = set()
                values_list = []
                
                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    # values_list.append({
                    #     'system_event_process_id': event_id,
                    #     'brand_id': 0,
                    #     'marketplace_id': marketplace_id,
                    #     'marketplace': marketplace_name,
                    #     'profile_id': profile_id,
                    #     'created_at': timestamp_now,
                    #     'updated_at': timestamp_now,
                    #     **{
                    #         key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                    #         for k in [
                    #             'date', 'campaignName', 'campaignId', 'campaignStatus', 'campaignBudgetAmount',
                    #             'campaignBudgetType', 'campaignRuleBasedBudgetAmount', 'campaignApplicableBudgetRuleId',
                    #             'campaignApplicableBudgetRuleName', 'campaignBudgetCurrencyCode', 'impressions', 'clicks',
                    #             'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchasesSameSku1d',
                    #             'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d', 'unitsSoldClicks1d',
                    #             'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d', 'sales1d', 'sales7d',
                    #             'sales14d', 'sales30d', 'attributedSalesSameSku1d', 'attributedSalesSameSku7d',
                    #             'attributedSalesSameSku14d', 'attributedSalesSameSku30d', 'unitsSoldSameSku1d',
                    #             'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
                    #             'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d',
                    #             'topOfSearchImpressionShare', 'campaignBiddingStrategy', 'costPerClick',
                    #             'clickThroughRate', 'spend'
                    #         ]
                    #     }
                    # })
                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                'date', 'campaignName', 'campaignId', 'campaignStatus', 'campaignBudgetAmount',
                                'campaignBudgetType', 'campaignRuleBasedBudgetAmount', 'campaignApplicableBudgetRuleId',
                                'campaignApplicableBudgetRuleName', 'campaignBudgetCurrencyCode', 'impressions', 'clicks',
                                'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchasesSameSku1d',
                                'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d', 'unitsSoldClicks1d',
                                'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d', 'sales1d', 'sales7d',
                                'sales14d', 'sales30d', 'attributedSalesSameSku1d', 'attributedSalesSameSku7d',
                                'attributedSalesSameSku14d', 'attributedSalesSameSku30d', 'unitsSoldSameSku1d',
                                'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
                                'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d',
                                'campaignBiddingStrategy', 'costPerClick',
                                'clickThroughRate', 'spend'
                            ]
                        }
                    })

                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                        tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'adGroups':
                print("record type is adGroup")
                table_name = SPCampaignAdGroup

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'date', 'brandId', 'campaignName', 'campaignId', 'campaignStatus', 'campaignBudgetAmount',
                                    'campaignBudgetType', 'campaignApplicableBudgetRuleId',
                                    'campaignApplicableBudgetRuleName', 'campaignBudgetCurrencyCode', 'impressions', 'adGroupName',
                                    'adGroupId', 'adStatus', 'clicks', 'cost', 'purchases1d', 'purchases7d', 'purchases14d',
                                    'purchases30d', 'purchasesSameSku1d', 'purchasesSameSku7d', 'purchasesSameSku14d',
                                    'purchasesSameSku30d', 'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d',
                                    'unitsSoldClicks30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'attributedSalesSameSku1d',
                                    'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d', 'unitsSoldSameSku1d',
                                    'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d', 'kindleEditionNormalizedPagesRead14d',
                                    'kindleEditionNormalizedPagesRoyalties14d', 'campaignBiddingStrategy', 'costPerClick', 'clickThroughRate',
                                    'spend'
                                ]
                            }
                        })
                
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'campaignPlacement':
                print("record type is campaignPlacement")
                table_name = SPCampaignPlacement

                batch_delete_ids = set()
                values_list = []
                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'date', 'campaignName', 'campaignId', 'campaignStatus', 'campaignBudgetAmount',
                                    'campaignBudgetType', 'campaignApplicableBudgetRuleName', 'campaignBudgetCurrencyCode', 'impressions', 'clicks',
                                    'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchasesSameSku1d',
                                    'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d', 'unitsSoldClicks1d',
                                    'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d', 'sales1d', 'sales7d',
                                    'sales14d', 'sales30d', 'attributedSalesSameSku1d', 'attributedSalesSameSku7d',
                                    'attributedSalesSameSku14d', 'attributedSalesSameSku30d', 'unitsSoldSameSku1d',
                                    'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
                                    'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d',
                                    'topOfSearchImpressionShare', 'campaignBiddingStrategy', 'costPerClick',
                                    'clickThroughRate', 'spend'
                                ]
                            }
                        })

                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                        tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'spAdvertisedProduct':
                print("record type is spAdvertisedProduct")
                table_name = SPAdvertisedProduct

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)


                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "spend",
                                    "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d",
                                    "purchasesSameSku7d", "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d",
                                    "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d",
                                    "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d",
                                    "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d",
                                    "unitsSoldSameSku7d", "unitsSoldSameSku14d", "unitsSoldSameSku30d",
                                    "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d",
                                    "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d", "acosClicks14d", "roasClicks7d",
                                    "roasClicks14d", "campaignBudgetCurrencyCode", "portfolioId", "campaignName", "campaignId",
                                    "campaignStatus", "campaignBudgetAmount", "campaignBudgetType", "adGroupName", "adGroupId",
                                    "adId", "advertisedAsin", "advertisedSku"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'spTargeting':
                print("record type is spTargeting")
                table_name = SPTargeting

                if len(data) <= 0:
                    return no_data
                
                ad_list_data = get_ad_list_data(user_session)

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d",
                                    "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d",
                                    "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d",
                                    "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d", "sales30d",
                                    "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d",
                                    "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d", "unitsSoldSameSku14d",
                                    "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d",
                                    "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d", "acosClicks14d", "roasClicks7d", "roasClicks14d",
                                    "keywordId", "keyword", "campaignBudgetCurrencyCode", "portfolioId", "campaignName", "campaignId",
                                    "campaignStatus", "campaignBudgetAmount", "campaignBudgetType", "keywordBid", "adGroupName", "adGroupId",
                                    "keywordType", "matchType", "targeting", "topOfSearchImpressionShare", "adKeywordStatus"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'spPurchasedProduct':
                print("record type is spPurchasedProduct")
                table_name = SPPurchasedProduct

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                'date', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'sales1d',
                                'sales7d', 'sales14d', 'sales30d', 'kindleEditionNormalizedPagesRead14d',
                                'kindleEditionNormalizedPagesRoyalties14d', 'salesOtherSku7d', 'unitsSoldOtherSku7d',
                                'keywordId', 'keyword', 'campaignBudgetCurrencyCode', 'portfolioId', 'campaignName',
                                'campaignId', 'adGroupName', 'adGroupId', 'keywordType', 'matchType', 'advertisedAsin',
                                'purchasedAsin', 'advertisedSku', 'unitsSoldOtherSku1d', 'unitsSoldOtherSku14d',
                                'unitsSoldOtherSku30d', 'salesOtherSku1d', 'salesOtherSku14d', 'salesOtherSku30d',
                                'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
                                'purchasesOtherSku1d', 'purchasesOtherSku7d', 'purchasesOtherSku14d', 'purchasesOtherSku30d'
                            ]
                        }
                    })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()
                    
            elif report_name == 'keywords':
                print("record type is keywords")
                table_name = SPKeywords

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False
                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d", "purchases7d",
                                    "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d", "purchasesSameSku14d",
                                    "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d",
                                    "sales1d", "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d",
                                    "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d",
                                    "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d",
                                    "kindleEditionNormalizedPagesRoyalties14d", "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d",
                                    "acosClicks14d", "roasClicks7d", "roasClicks14d", "keywordId", "keyword", "campaignBudgetCurrencyCode",
                                    "portfolioId", "campaignName", "campaignId", "campaignStatus", "campaignBudgetAmount", "campaignBudgetType",
                                    "keywordBid", "adGroupName", "adGroupId", "keywordType", "matchType", "targeting"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'spSearchTerm':
                print("record type is spSearchTerm")
                table_name = SPSearchTerm

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d", "purchases7d",
                                    "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d", "purchasesSameSku14d",
                                    "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d",
                                    "sales1d", "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d",
                                    "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d",
                                    "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d",
                                    "kindleEditionNormalizedPagesRoyalties14d", "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d",
                                    "acosClicks14d", "roasClicks7d", "roasClicks14d", "keywordId", "keyword", "campaignBudgetCurrencyCode",
                                    "portfolioId", "searchTerm", "campaignName", "campaignId", "campaignStatus", "campaignBudgetAmount",
                                    "campaignBudgetType", "keywordBid", "adGroupName", "adGroupId", "keywordType", "matchType", "targeting",
                                    "adKeywordStatus"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], marketplace_id))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.marketplace_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            # ── Seeder aliases: map new record_type names to existing handlers ──
            elif report_name in ('targets', 'search_term'):
                # Redirect to their canonical handlers
                if report_name == 'targets':
                    report_name = 'spTargeting'
                elif report_name == 'search_term':
                    report_name = 'spSearchTerm'
                return add_data_into_db(user_session, campaign_type, report_name, data, event_id,
                                        marketplace_name, marketplace_id, profile_id, start_from_id)

            elif report_name in ('product_ads', 'asins'):
                if report_name == 'product_ads':
                    report_name = 'spAdvertisedProduct'
                elif report_name == 'asins':
                    report_name = 'spAdvertisedProduct'
                return add_data_into_db(user_session, campaign_type, report_name, data, event_id,
                                        marketplace_name, marketplace_id, profile_id, start_from_id)

            elif report_name == 'campaigns':
                report_name = 'spCampaigns'
                return add_data_into_db(user_session, campaign_type, report_name, data, event_id,
                                        marketplace_name, marketplace_id, profile_id, start_from_id)

        elif campaign_type == SB_CAMPAIGN:
            print('Its SP report')
            if report_name == 'sbCampaigns':
                print("record type is campaign")
                table_name = SBCampaign

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                "date", "addToCart", "addToCartClicks", "addToCartRate", "brandedSearches", "brandedSearchesClicks",
                                "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId", "campaignName",
                                "campaignStatus", "clicks", "cost", "costType", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
                                "impressions", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks",
                                "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks",
                                "newToBrandPurchasesPercentage", "newToBrandPurchasesRate", "newToBrandSales", "newToBrandSalesClicks",
                                "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage",
                                "purchases", "purchasesClicks", "purchasesPromoted", "sales", "salesClicks", "salesPromoted",
                                "topOfSearchImpressionShare", "unitsSold", "unitsSoldClicks", "video5SecondViewRate", "video5SecondViews",
                                "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes",
                                "viewabilityRate", "viewableImpressions", "viewClickThroughRate"
                            ]
                        }
                    })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sbAdGroup':
                print("record type is sbAdGroup")
                table_name = AdvertisingBrandsAdGroups

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "addToCart", "addToCartClicks", "addToCartRate", "adGroupName", "adGroupId", "adStatus",
                                    "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount", "campaignBudgetCurrencyCode",
                                    "campaignBudgetType", "campaignId", "campaignName", "campaignStatus", "clicks", "cost", "costType",
                                    "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "impressions", "newToBrandDetailPageViewRate",
                                    "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks", "newToBrandECPDetailPageView",
                                    "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage",
                                    "newToBrandPurchasesRate", "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesPercentage",
                                    "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage", "purchases",
                                    "purchasesClicks", "purchasesPromoted", "sales", "salesClicks", "salesPromoted", "unitsSold",
                                    "unitsSoldClicks", "video5SecondViewRate", "video5SecondViews", "videoCompleteViews",
                                    "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes",
                                    "viewabilityRate"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id'], entry['ad_group_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id, table_name.ad_group_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sbPurchasedProduct':
                print("record type is sbPurchasedProduct")
                table_name = SBPurchasedProduct

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['purchasedAsin']:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'date', 'budgetCurrency', 'attributionType', 'purchasedAsin', 'productName', 'productCategory',
                                    'orders14d', 'unitsSold14d', 'newToBrandSales14d', 'newToBrandOrders14d', 'newToBrandPurchases14d',
                                    'newToBrandUnitsSold14d', 'newToBrandSalesPercentage14d', 'newToBrandOrdersPercentage14d',
                                    'newToBrandPurchasesPercentage14d', 'newToBrandUnitsSoldPercentage14d', 'sales14d',
                                    'campaignBudgetCurrencyCode', 'campaignName', 'adGroupName'
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_name'], entry['ad_group_name']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_name, table_name.ad_group_name).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sbTargeting':
                print("record type is SBTargeting")
                table_name = SBTargeting

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['campaignId']:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'brandId', 'date', 'addToCart', 'addToCartClicks', 'addToCartRate', 'adGroupId', 'adGroupName',
                                    'brandedSearches', 'brandedSearchesClicks', 'campaignBudgetAmount', 'campaignBudgetCurrencyCode',
                                    'campaignBudgetType', 'campaignId', 'campaignName', 'clicks', 'campaignStatus', 'unitsSold', 'cost',
                                    'costType', 'detailPageViews', 'detailPageViewsClicks', 'eCpAddToCart', 'impressions', 'keywordBid',
                                    'keywordId', 'adKeywordStatus', 'keywordText', 'keywordType', 'matchType', 'newToBrandDetailPageViewRate',
                                    'newToBrandDetailPageViews', 'newToBrandDetailPageViewsClicks', 'newToBrandPurchases',
                                    'newToBrandPurchasesClicks', 'newToBrandEcpDetailPageView', 'newToBrandPurchasesPercentage',
                                    'newToBrandPurchasesRate', 'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandSalesPercentage',
                                    'newToBrandUnitsSold', 'newToBrandUnitsSoldClicks', 'newToBrandUnitsSoldPercentage', 'purchases',
                                    'purchasesClicks', 'purchasesPromoted', 'sales', 'salesClicks', 'salesPromoted', 'targetingExpression',
                                    'targetingId', 'targetingText', 'targetingType', 'topOfSearchImpressionShare'
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sbCampaignPlacement':
                print("record type is sbCampaignPlacement")
                table_name = SBCampaignPlacement

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['campaignId']:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "addToCart", "addToCartClicks", "addToCartRate", "brandedSearches", "brandedSearchesClicks",
                                    "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId", "campaignName",
                                    "campaignStatus", "clicks", "cost", "costType", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
                                    "impressions", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks",
                                    "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks",
                                    "newToBrandPurchasesPercentage", "newToBrandPurchasesRate", "newToBrandSales", "newToBrandSalesClicks",
                                    "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage",
                                    "purchases", "purchasesClicks", "purchasesPromoted", "sales", "salesClicks", "salesPromoted", "unitsSold",
                                    "unitsSoldClicks", "video5SecondViewRate", "video5SecondViews", "videoCompleteViews", "videoFirstQuartileViews",
                                    "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewableImpressions",
                                    "viewClickThroughRate", "placementClassification"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'keywords':
                print("record type is keywords")
                table_name = AdvertisingBrandsKeywords

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "campaignName", "campaignId", "campaignStatus", "campaignBudget", "campaignBudgetType",
                                    "adGroupId", "adGroupName", "keywordId", "keywordText", "keywordStatus", "keywordBid",
                                    "matchType", "clicks", "impressions", "cost", "searchTermImpressionRank", "targetingExpression",
                                    "targetingText", "targetingType", "attributedDetailPageViewsClicks14d", "attributedSales14d",
                                    "attributedSales14dSameSKU", "attributedConversions14d", "attributedConversions14dSameSKU",
                                    "attributedOrdersNewToBrand14d", "attributedOrdersNewToBrandPercentage14d", 
                                    "attributedOrderRateNewToBrand14d", "attributedSalesNewToBrand14d",
                                    "attributedSalesNewToBrandPercentage14d", "attributedUnitsOrderedNewToBrand14d",
                                    "attributedUnitsOrderedNewToBrandPercentage14d", "unitsSold14d", "dpv_14d"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'],))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sbSearchTerm':
                print("record type is sbSearchTerm")
                table_name = SBSearchTremReport

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "adGroupName", "adGroupId", "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId",
                                    "campaignName", "campaignStatus", "clicks", "cost", "costType", "impressions", "keywordBid", "keywordId", "keywordText",
                                    "matchType", "purchases", "purchasesClicks", "sales", "salesClicks", "searchTerm", "unitsSold", "video5SecondViewRate",
                                    "video5SecondViews", "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews",
                                    "videoUnmutes", "viewabilityRate", "viewableImpressions", "viewClickThroughRate", "adKeywordStatus", "marketplaceId",
                                    "marketplace", "region", "profileId"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], ))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

        elif campaign_type == SBV_CAMPAIGN:
            print('Its SBV report')
            if report_name == 'campaigns':
                print("record type is campaign")
                table_name = AdvertisingBrandsVideoCampaigns

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'date', 'campaignName', 'campaignId', 'campaignStatus', 'campaignBudget', 'campaignBudgetType', 'clicks', 'impressions', 
                                    'cost', 'attributedSales14d', 'attributedSales14dSameSKU', 'attributedConversions14d', 'attributedConversions14dSameSKU'
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

        elif campaign_type == SD_CAMPAIGN:
            print('Its SD report')

            if report_name == 'sdCampaigns':
                print("record type is campaigns")
                table_name = AdvertisingDisplayCampaigns

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                'addToCart', 'addToCartClicks', 'addToCartRate', 'addToCartViews',
                                'brandedSearches', 'brandedSearchesClicks', 'brandedSearchesViews',
                                'brandedSearchRate', 'campaignBudgetCurrencyCode', 'detailPageViews',
                                'eCPAddToCart', 'eCPBrandSearch', 'impressionsViews', 'newToBrandPurchases',
                                'newToBrandPurchasesClicks', 'newToBrandSalesClicks', 'newToBrandUnitsSold',
                                'newToBrandUnitsSoldClicks', 'purchases', 'purchasesClicks', 'purchasesPromotedClicks',
                                'videoCompleteViews', 'videoFirstQuartileViews', 'videoMidpointViews',
                                'videoThirdQuartileViews', 'videoUnmutes', 'viewabilityRate', 'viewClickThroughRate',
                                'campaignName', 'campaignStatus', 'clicks', 'cost', 'impressions', 'sales', 'date',
                                'salesClicks', 'salesPromotedClicks', 'unitsSold', 'units_sold_clicks', 'campaignId',
                                'newToBrandDetailPageViewClicks', 'impressionsFrequencyAverage', 'newToBrandSales',
                                'newToBrandDetailPageViews', 'cumulativeReach', 'newToBrandDetailPageViewRate',
                                'campaignBudgetAmount', 'detailPageViewsClicks', 'newToBrandECPDetailPageView',
                                'newToBrandDetailPageViewViews', 'unitsSoldClicks', 'costType'
                            ]
                        }
                    })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sdAdGroup':
                print("record type is sdAdGroup")
                table_name = SDAdGroupReport

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "addToCart", "addToCartClicks", "addToCartRate", "addToCartViews", "adGroupId", "adGroupName", "bidOptimization",
                                    "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews", "brandedSearchRate", "campaignBudgetCurrencyCode",
                                    "campaignId", "campaignName", "clicks", "cost", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "eCPBrandSearch",
                                    "impressions", "impressionsViews", "leadFormOpens", "leads", "linkOuts", "newToBrandPurchases", "newToBrandPurchasesClicks",
                                    "newToBrandSales", "newToBrandSalesClicks", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "purchases",
                                    "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks", "unitsSold", "unitsSoldClicks",
                                    "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes",
                                    "viewabilityRate", "viewClickThroughRate"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sdPurchasedProduct':
                print("record type is adGroups")
                table_name = SdPurchasedProduct

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                'date', 'adGroupName', 'adGroupId', 'asinBrandHalo', 'campaignBudgetCurrencyCode', 'campaignName', 'campaignId', 'conversionsBrandHalo', 'conversionsBrandHaloClicks', 'promotedAsin', 'promotedSku', 'salesBrandHalo', 'salesBrandHaloClicks', 'unitsSoldBrandHalo', 'unitsSoldBrandHaloClicks'
                            ]
                        }
                    })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sdAdvertisedProduct':
                print("record type is productAds")
                table_name = AdvertisingDisplayProductAds

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "addToCart", "addToCartRate", "addToCartViews", "addToCartClicks", "adGroupId", "adGroupName", "adId", "addToList", "addToListFromClicks", "qualifiedBorrows",
                                    "royaltyQualifiedBorrows", "addToListFromViews", "qualifiedBorrowsFromClicks", "qualifiedBorrowsFromViews", "royaltyQualifiedBorrowsFromClicks",
                                    "royaltyQualifiedBorrowsFromViews", "bidOptimization", "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews", "brandedSearchRate",
                                    "campaignBudgetCurrencyCode", "campaignId", "campaignName", "clicks", "cost", "cumulativeReach", "date", "detailPageViews", "detailPageViewsClicks",
                                    "eCPAddToCart", "eCPBrandSearch", "endDate", "impressions", "impressionsFrequencyAverage", "impressionsViews", "newToBrandDetailPageViewClicks",
                                    "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewViews", "newToBrandECPDetailPageView", "newToBrandPurchases",
                                    "newToBrandPurchasesClicks", "newToBrandSales", "newToBrandSalesClicks", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "promotedAsin", "promotedSku",
                                    "purchases", "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks", "startDate", "unitsSold", "unitsSoldClicks",
                                    "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewClickThroughRate"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'asins':
                print("record type is asins")
                table_name = AdvertisingDisplayAsins

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    if res['asin']:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "campaignName", "campaignId", "adGroupId", "adGroupName", "currency", "sku", "asin", "otherAsin",
                                    "attributedUnitsOrdered1dOtherSKU", "attributedUnitsOrdered7dOtherSKU", "attributedUnitsOrdered14dOtherSKU",
                                    "attributedUnitsOrdered30dOtherSKU", "attributedSales1dOtherSKU", "attributedSales7dOtherSKU", "attributedSales14dOtherSKU",
                                    "attributedSales30dOtherSKU"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'targets':
                print("record type is targets")
                table_name = AdvertisingDisplayTargets

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    "date", "campaignName", "campaignId", "targetId", "targetingExpression", "targetingText", "targetingType", "impressions",
                                    "clicks", "cost", "attributedConversions1d", "attributedConversions7d", "attributedConversions14d",
                                    "attributedConversions30d", "attributedConversions1dSameSKU", "attributedConversions7dSameSKU",
                                    "attributedConversions14dSameSKU", "attributedConversions30dSameSKU", "attributedUnitsOrdered1d", "attributedUnitsOrdered7d",
                                    "attributedUnitsOrdered14d", "attributedUnitsOrdered30d", "attributedSales1d", "attributedSales7d", "attributedSales14d",
                                    "attributedSales30d", "attributedSales1dSameSKU", "attributedSales7dSameSKU", "attributedSales14dSameSKU",
                                    "attributedSales30dSameSKU"
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'sdTargeting':
                print("record type is sdTargeting")
                table_name = SDTargeting

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    if res['impressions'] and int(res['impressions']) > 0:
                        no_data = False

                        values_list.append({
                            'system_event_process_id': event_id,
                            'brand_id': 0,
                            'marketplace_id': marketplace_id,
                            'marketplace': marketplace_name,
                            'profile_id': profile_id,
                            'created_at': timestamp_now,
                            'updated_at': timestamp_now,
                            **{
                                key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                                for k in [
                                    'date', 'addToCart', 'addToCartClicks', 'addToCartRate', 'addToCartViews', 'adGroupId',
                                    'adGroupName', 'brandedSearches', 'brandedSearchesClicks', 'brandedSearchesViews',
                                    'brandedSearchRate', 'campaignBudgetCurrencyCode', 'campaignId', 'campaignName',
                                    'clicks', 'cost', 'detailPageViews', 'detailPageViewsClicks', 'eCPAddToCart',
                                    'eCPBrandSearch', 'impressions', 'impressionsViews', 'newToBrandPurchases',
                                    'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandSalesClicks',
                                    'newToBrandUnitsSold', 'newToBrandUnitsSoldClicks', 'purchases', 'purchasesClicks',
                                    'purchasesPromotedClicks', 'sales', 'salesClicks', 'salesPromotedClicks', 'targetingExpression',
                                    'targetingId', 'targetingText', 'unitsSold', 'unitsSoldClicks', 'videoCompleteViews', 'adKeywordStatus',
                                    'newToBrandDetailPageViews', 'newToBrandECPDetailPageView', 'newToBrandDetailPageViewRate',
                                    'newToBrandDetailPageViewViews', 'newToBrandDetailPageViewClicks'
                                ]
                            }
                        })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

        elif campaign_type == ST_CAMPAIGN:
            print('Its ST report')

            if report_name == 'stCampaigns':
                print("record type is stCampaigns")
                table_name = STCampaignsReport

                batch_delete_ids = set()
                values_list = []

                for index, field in enumerate(data):
                    res = defaultdict(str, field)
                    no_data = False

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                'date', 'addToCart', 'addToCartClicks', 'addToCartViews', 'brandedSearches', 'brandedSearchesClicks', 'brandedSearchesViews', 'clicks', 'cost', 'clickThroughRate', 'costPerThousandImpressions', 'detailPageViews', 'detailPageViewsClicks', 'detailPageViewsViews', 'impressions', 'newToBrandDetailPageViewsClicks', 'newToBrandDetailPageViews', 'newToBrandDetailPageViewViews', 'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandPurchasesViews', 'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandSalesViews', 'portfolioId', 'purchases', 'purchasesClicks', 'purchasesViews', 'roas', 'sales', 'salesClicks', 'salesViews', 'unitsSold', 'unitsSoldClicks', 'unitsSoldViews', 'videoCompleteViews', 'videoFirstQuartileViews', 'videoMidpointViews', 'videoThirdQuartileViews', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode'
                            ]
                        }
                    })
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date'], entry['campaign_id']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date, table_name.campaign_id).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

            elif report_name == 'stTargeting':
                print("record type is stCampaigns")
                table_name = STTargeting

                batch_delete_ids = set()
                values_list = []
                ad_list_data = get_ad_list_data(user_session)

                for index, field in enumerate(data):
                    res = defaultdict(str, field)

                    no_data = False

                    sip_medium = ''
                    sip_destination = ''
                    for x in ad_list_data:
                        if x.get('ad_key', '') == str(res.get("adGroupId", "")) + "-" + str(res.get("campaignId", "")):
                            sip_medium = x.get('ad_type', '')
                            sip_destination = x.get('landing_page_type', '')
                            break

                    values_list.append({
                        'system_event_process_id': event_id,
                        'brand_id': 0,
                        'marketplace_id': marketplace_id,
                        'marketplace': marketplace_name,
                        'profile_id': profile_id,
                        'created_at': timestamp_now,
                        'updated_at': timestamp_now,
                        **{
                            key_mapping.get(k, camel_to_snake(k)): res.get(k, "")
                            for k in [
                                "addToCart", "addToCartClicks", "brandId", "addToCartViews", "brandedSearches",
                                "brandedSearchesClicks", "brandedSearchesViews", "clicks", "clickThroughRate",
                                "cost", "costPerThousandImpressions", "detailPageViews", "detailPageViewsClicks",
                                "detailPageViewsViews", "impressions", "keyword", "keywordBid", "keywordId",
                                "keywordType", "matchType", "newToBrandDetailPageViewsClicks",
                                "newToBrandDetailPageViews", "newToBrandDetailPageViewViews", "newToBrandPurchases",
                                "newToBrandPurchasesClicks", "newToBrandPurchasesViews", "newToBrandSales",
                                "newToBrandSalesClicks", "newToBrandSalesViews", "portfolioId", "purchases",
                                "purchasesClicks", "purchasesViews", "roas", "sales", "salesClicks", "salesViews",
                                "targetingText", "unitsSold", "unitsSoldClicks", "unitsSoldViews", "videoCompleteViews",
                                "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews",
                                "adKeywordStatus", "date"
                            ]
                        }
                    })

                    values_list[-1]['sip_targeting_type'] = set_targeting_type(res.get("targetingText", ""))
                    values_list[-1]['sip_medium'] = sip_medium
                    values_list[-1]['sip_destination'] = sip_destination
                
                for entry in values_list:
                    batch_delete_ids.add((entry['report_date']))
                
                batch_delete_ids = list(batch_delete_ids)

                user_session.query(table_name).filter(
                    tuple_(table_name.report_date).in_(batch_delete_ids)
                ).delete(synchronize_session=False)

                # Single atomic commit — delete + insert in one transaction.
                # If the insert fails, rollback() in the except block undoes the delete too.
                user_session.bulk_insert_mappings(table_name, values_list)
                user_session.commit()

        elif report_name == "GET_ALL_CAMPAIGN_LIST":
            print('Its GET_ALL_CAMPAIGN_LIST/Export report')

            print("record type is GET_ALL_CAMPAIGN_LIST")
            table_name = AllCampaignList

            batch_delete_ids = set()
            values_list = []

            for index, field in enumerate(data):
                res = defaultdict(str, field)

                no_data = False

                budget_caps = res.get("budgetCaps", {})  # Reduce redundant dictionary lookups
                budget_value = budget_caps.get("budgetValue", {})
                monetary_budget = budget_value.get("monetaryBudget", {})

                optimization = res.get("optimization", {}) 

                values_list.append({
                    'ad_type': res.get("adProduct"),
                    'campaign_id': res.get("campaignId"),
                    'portfolio_id': res.get("portfolioId"),
                    'campaign_name': res.get("name"),
                    'start_date': res.get("startDate"),
                    'end_date': res.get("endDate"),
                    'state': res.get("state"),
                    'delivery_status': res.get("deliveryStatus"),
                    'bid_strategy': optimization.get("bidStrategy"),
                    'placement_bid_adjustments': json.dumps(optimization["placementBidAdjustments"])
                        if "placementBidAdjustments" in optimization else None,
                    'recurrence_time_period': budget_caps.get("recurrenceTimePeriod"),
                    'budget_currency': monetary_budget.get("currencyCode"),
                    'budget_amount': monetary_budget.get("amount"),
                    'budget_type': budget_caps.get("budgetType"),
                    'targeting_settings': res.get("targetingSettings"),
                    'creation_date_time': res.get("creationDateTime"),
                    'last_updated_date_time': res.get("lastUpdatedDateTime"),
                    'action': res.get("action"),
                    'action_value': res.get("actionValue"),
                    'status': res.get("status"),
                    'marketplace_id': marketplace_id,
                    'marketplace': marketplace_name,
                    'profile_id': profile_id,
                    'created_at': timestamp_now,
                    'updated_at': timestamp_now
                })
            for entry in values_list:
                batch_delete_ids.add((entry['campaign_id'],))
                
            batch_delete_ids = list(batch_delete_ids)

            user_session.query(table_name).filter(
                tuple_(table_name.campaign_id).in_(batch_delete_ids)
            ).delete(synchronize_session=False)

            user_session.commit()

            user_session.bulk_insert_mappings(table_name, values_list)
            user_session.commit()

        no_data = "DONE" if not no_data else "NO_DATA"
    except Exception as error:
        traceback.print_exc()
        error_str = traceback.format_exc()
        no_data = "FAILED"
        # Rollback any uncommitted changes so the session is clean for
        # subsequent operations and status updates don't see a broken state.
        try:
            user_session.rollback()
        except Exception:
            pass

    return no_data, error_str


def lambda_handler(event, context):
    
    update_count, start_time = 0, datetime.now()
    user_id = event.get('user_id')
    event_id = event.get('system_event_id')
    username = event.get('username')
    password = event.get('password')
    host = event.get('host')
    port = event.get('port')
    db_name = event.get('db_name')
    marketplace_id = event.get('marketplace_id')
    marketplace_name = event.get('marketplace_name')
    event_name = event.get('event_name')
    credentials = {
        'refresh_token': event.get('refresh_token'),
        'client_id': event.get('client_id'),
        'client_secret': event.get('client_secret'),
        'profile_id': str(event.get('profile_id')),
    }
    retry_count = event.get('retry_count')
    profile_id = event.get('profile_id')
    campaign_type = event.get('campaign_type')
    report_name = event.get('report_name')
    report_id = event.get('report_id')
    event_date = event.get('event_date')
    start_from_id = event.get('start_from_id')
    start_date = event.get('event_details', {}).get("start_date")
    end_date = event.get('event_details', {}).get("end_date")
    invoice_date = (start_date, end_date)
    flag = "FAILED"

    print('user_id: ', user_id)
    print('event_id: ', event_id)
    print('start_from_id: ', start_from_id)

    with connect_to_db(username, password, host, port, db_name) as user_engine:
        with create_session(user_engine) as user_session:
            try:
                
                marketplace_obj = ad_country_to_marketplace.get(marketplace_id, Marketplaces.US)
                print("marketplace object created.")

                update_last_used_datetime(marketplace_id, user_session)
                print("Updated last_used_datetime of adv credentials.")
                print(campaign_report_mapping)
                print("\n\n\n\n", campaign_type)
                if func := campaign_report_mapping.get(campaign_type):
                    report_obj = func(credentials=credentials, marketplace=marketplace_obj)
                    print("ADV object created.")

                    event_date = str(event_date).replace("-", '')
                    print(f"event_date: {event_date}")

                    # If no report_id yet, create the report first and set back to PENDING
                    if not report_id and (event_name in sponsor_event or campaign_type in sponsor_event):
                        print(f"report_id is empty for event_id={event_id}, creating report first")
                        body = build_report_request_body(campaign_type, report_name, event_date)
                        if body:
                            try:
                                create_response = report_obj.post_report(body=body)
                                new_report_id = ''
                                if create_response and create_response.payload:
                                    new_report_id = create_response.payload.get('reportId', '')
                                if new_report_id:
                                    new_event_details = event.get('event_details') or {}
                                    if not isinstance(new_event_details, dict):
                                        new_event_details = {}
                                    new_event_details['report_id'] = new_report_id
                                    update_system_event_table(user_session, {
                                        'event_details': json.dumps(new_event_details),
                                        'event_status': 'PENDING',
                                        'updated_at': int(datetime.now().timestamp())
                                    }, {'id': event_id})
                                    print(f"Report created: {new_report_id}, event {event_id} set back to PENDING")
                                    return
                                else:
                                    print(f"Report creation response had no reportId: {create_response.payload if create_response else None}")
                            except Exception as create_err:
                                err_str = str(create_err)
                                print(f"Failed to create report for event_id={event_id}: {create_err}")
                                # 425 Duplicate — reuse the existing report_id Amazon already generated
                                if '425' in err_str and 'duplicate' in err_str.lower():
                                    import re as _re
                                    dup_match = _re.search(r'duplicate of\s*:\s*([a-f0-9\-]{36})', err_str, _re.IGNORECASE)
                                    if dup_match:
                                        dup_report_id = dup_match.group(1)
                                        new_event_details = event.get('event_details') or {}
                                        if not isinstance(new_event_details, dict):
                                            new_event_details = {}
                                        new_event_details['report_id'] = dup_report_id
                                        update_system_event_table(user_session, {
                                            'event_details': json.dumps(new_event_details),
                                            'event_status': 'PENDING',
                                            'updated_at': int(datetime.now().timestamp())
                                        }, {'id': event_id})
                                        print(f"Reusing duplicate report_id={dup_report_id} for event {event_id}")
                                        return
                                # Permanent Amazon errors — stop retrying
                                _PERM_ERRORS = (
                                    'Profile not found', 'profile not found',
                                    'not authorized', 'Not authorized',
                                    'invalid_client', 'Invalid credentials',
                                    'invalid_grant', 'token has been revoked',
                                    'reportTypeId is unknown or invalid',
                                    'configuration reportTypeId',
                                )
                                if any(e in err_str for e in _PERM_ERRORS):
                                    update_system_event_table(user_session, {
                                        'event_status': 'FAILED',
                                        'retry_count': retry_count + 1,
                                        'updated_at': int(datetime.now().timestamp())
                                    }, {'id': event_id})
                                else:
                                    # Transient error — set back to PENDING, don't burn a retry
                                    update_system_event_table(user_session, {
                                        'event_status': 'PENDING',
                                        'updated_at': int(datetime.now().timestamp())
                                    }, {'id': event_id})
                                return
                        else:
                            print(f"No report body config for event_name={event_name}, report_name={report_name}")
                            # Missing config — mark FAILED so it doesn't loop forever
                            update_system_event_table(user_session, {
                                'event_status': 'FAILED',
                                'retry_count': retry_count + 1,
                                'updated_at': int(datetime.now().timestamp())
                            }, {'id': event_id})
                        return

                    response = get_adv_report_status(
                        marketplace_id, start_date, end_date, user_session, report_obj, event_id, event_name,
                        report_id, report_name, retry_count, event_date, invoice_date
                    )

                    if response.get('status'):
                        print("Report status is True")
                        location = response.get('location')

                        if location == "PENDING":
                            # Report is still processing — reset to PENDING for the scheduler to retry
                            print(f"Report {report_id} still processing, setting event {event_id} back to PENDING")
                            update_system_event_table(user_session, {
                                'event_status': 'PENDING',
                                'updated_at': int(datetime.now().timestamp())
                            }, {'id': event_id})

                        elif location:
                            data = None

                            if event_name in sponsor_event or report_name == 'sbPurchasedProduct' or report_name == 'GET_ALL_CAMPAIGN_LIST':
                                response_data = requests.get(location)
                                if response_data.status_code == 200:
                                    file_content = gzip.decompress(response_data.content)
                                    print("file_content len:", len(file_content))
                                    data = json.loads(file_content)

                            elif event_name == 'AmazonAttribution':
                                data = location.get('reports', [])

                            elif event_name == 'Invoices':
                                data = location.get('invoiceSummaries', [])

                            else:
                                data = report_obj.download_report(url=location, format='data')
                                update_last_used_datetime(marketplace_id, user_session)
                                if data.payload:
                                    data = data.payload
                            
                            if data:
                                print("Processing data...")
                                no_data, error_str = add_data_into_db(
                                    user_session, campaign_type, report_name, data, event_id, 
                                    marketplace_name, marketplace_id, profile_id, 
                                    start_from_id=start_from_id
                                )
                                update_system_event_table(
                                    user_session, 
                                    {
                                        'event_status': no_data,
                                        'retry_count': retry_count,
                                        'note': error_str,
                                        'updated_at': int(datetime.now().timestamp())},
                                    {'id': event_id}
                                )
                            else:
                                print("No data received")
                                flag = "NO_DATA"
                                update_system_event_table(
                                user_session, 
                                    {
                                        'event_status': flag,
                                        'retry_count': retry_count,
                                        'updated_at': int(datetime.now().timestamp())},
                                    {'id': event_id}
                                )

                        else:
                            print("Data is blank")
                            flag = "NO_DATA"
                            update_system_event_table(
                                user_session, 
                                {
                                    'event_status': flag,
                                    'retry_count': retry_count,
                                    'updated_at': int(datetime.now().timestamp())},
                                {'id': event_id}
                            )

                    else:
                        print("Report status is False — setting back to PENDING for retry")
                        update_system_event_table(
                            user_session,
                            {'event_status': 'PENDING', 'retry_count': retry_count + 1, 'updated_at': int(datetime.now().timestamp())},
                            {'id': event_id}
                        )


                else:
                    print('Failed to initialise report object')

                update_system_event_table(
                    user_session, 
                    {
                        'execution_time': (datetime.now() - start_time).total_seconds(),
                        'download_time': datetime.now().timestamp()
                    },
                    {'id': event_id}
                )
                try:
                    admin_engine = connect_to_db()
                    if admin_engine:
                        with create_session(admin_engine) as admin_session:
                            update_count = get_pending_reports(user_session)
                            update_pending_reports_count(admin_session, user_id, update_count)
                except Exception as count_err:
                    print(f"Non-critical: failed to update pending reports count: {count_err}")

            except Exception as error:
                traceback.print_exc()
                error_str = traceback.format_exc()
                update_system_event_table(
                    user_session, 
                    {
                        'event_status': flag,
                        'retry_count': retry_count + 1,
                        'note': error_str,
                        'updated_at': int(datetime.now().timestamp())},
                    {'id': event_id}
                )
    print(datetime.now() - start_time)
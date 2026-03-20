from ad_api.base.exceptions import *

EXCEPTION_CLASS_TUPLE = (
    AdvertisingApiException,  AdvertisingTypeException,  AdvertisingApiBadRequestException,  AdvertisingApiUnauthorizedException,
    AdvertisingApiForbiddenException,  AdvertisingApiNotFoundException,  AdvertisingApiUnprocessableEntityException,
    AdvertisingApiTooManyRequestsException,  AdvertisingApiInternalServerErrorException,  AdvertisingApiTemporarilyUnavailableException,
    AdvertisingApiInvalidParameterValueException
)

REPORT_REQUEST_MAPPING = [

    # SP

    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spCampaigns",
        "report_type_id": "spCampaigns",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d",
            "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d",
            "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d",
            "unitsSoldSameSku7d", "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d", "topOfSearchImpressionShare",
            "date", "campaignBiddingStrategy", "costPerClick", "clickThroughRate", "spend", "campaignName", "campaignId", "campaignStatus", "campaignBudgetType",
            "campaignBudgetAmount", "campaignRuleBasedBudgetAmount", "campaignApplicableBudgetRuleId", "campaignApplicableBudgetRuleName", "campaignBudgetCurrencyCode"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "adGroups",
        "report_type_id": "spCampaigns",
        "group_by": ["campaign", "adGroup"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d", "purchasesSameSku14d",
            "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d",
            "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d",
            "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d", "date", "campaignBiddingStrategy", "costPerClick",
            "clickThroughRate", "spend", "campaignName", "campaignId", "campaignStatus", "campaignBudgetType", "campaignBudgetAmount", "campaignRuleBasedBudgetAmount",
            "campaignApplicableBudgetRuleId", "campaignApplicableBudgetRuleName", "campaignBudgetCurrencyCode", "adGroupName", "adGroupId", "adStatus"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "campaignPlacement",
        "report_type_id": "spCampaigns",
        "group_by": ["campaign", "campaignPlacement"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d", "purchasesSameSku14d",
            "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d",
            "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d",
            "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d", "date", "campaignBiddingStrategy", "costPerClick",
            "clickThroughRate", "spend", "campaignName", "campaignId", "campaignStatus", "campaignBudgetType", "campaignBudgetAmount", "campaignRuleBasedBudgetAmount", "campaignApplicableBudgetRuleId",
            "campaignApplicableBudgetRuleName", "campaignBudgetCurrencyCode", "placementClassification"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spAdvertisedProduct",
        "report_type_id": "spAdvertisedProduct",
        "group_by": ["advertiser"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "date", "campaignName", "campaignId", "adGroupName", "adGroupId", "adId", "portfolioId", "impressions", "clicks", "costPerClick", "clickThroughRate", "cost",
            "spend", "campaignBudgetCurrencyCode", "campaignBudgetAmount", "campaignBudgetType", "campaignStatus", "advertisedAsin", "advertisedSku", "purchases1d",
            "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d", "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d",
            "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d",
            "attributedSalesSameSku14d", "attributedSalesSameSku30d", "salesOtherSku7d", "unitsSoldSameSku1d", "unitsSoldSameSku7d", "unitsSoldSameSku14d", "unitsSoldSameSku30d",
            "unitsSoldOtherSku7d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d", "acosClicks7d", "acosClicks14d", "roasClicks7d",
            "roasClicks14d"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spTargeting",
        "report_type_id": "spTargeting",
        "group_by": ["targeting"],
        "filters": [
            {
                "field": "keywordType",
                "values": ["BROAD", "PHRASE", "EXACT", "TARGETING_EXPRESSION", "TARGETING_EXPRESSION_PREDEFINED"]
            }
        ],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d",
            "purchasesSameSku7d", "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d",
            "sales1d", "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d",
            "unitsSoldSameSku1d", "unitsSoldSameSku7d", "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d",
            "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d", "acosClicks14d", "roasClicks7d", "roasClicks14d", "keywordId", "keyword", "campaignBudgetCurrencyCode",
            "topOfSearchImpressionShare", "date", "portfolioId", "campaignName", "campaignId", "campaignBudgetType", "campaignBudgetAmount", "campaignStatus", "keywordBid", "adGroupName",
            "adGroupId", "keywordType", "matchType", "targeting", "adKeywordStatus"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "keywords",
        "report_type_id": "spTargeting",
        "group_by": ["targeting"],
        "filters": [
            {
                "field": "keywordType",
                "values": ["BROAD", "PHRASE", "EXACT"]
            }
        ],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d",
            "purchasesSameSku7d", "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d",
            "sales1d", "sales7d", "sales14d", "sales30d", "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d",
            "unitsSoldSameSku1d", "unitsSoldSameSku7d", "unitsSoldSameSku14d", "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d",
            "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d", "acosClicks14d", "roasClicks7d", "roasClicks14d", "keywordId", "keyword", "campaignBudgetCurrencyCode",
            "topOfSearchImpressionShare", "date", "portfolioId", "campaignName", "campaignId", "campaignBudgetType", "campaignBudgetAmount", "campaignStatus", "keywordBid", "adGroupName",
            "adGroupId", "keywordType", "matchType", "targeting", "adKeywordStatus"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spSearchTerm",
        "report_type_id": "spSearchTerm",
        "group_by": ["searchTerm"],
        "filters": [
            {
                "field": "keywordType",
                "values": [
                    "BROAD", "PHRASE", "EXACT",
                    "TARGETING_EXPRESSION", "TARGETING_EXPRESSION_PREDEFINED"
                ]
            }
        ],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "impressions", "clicks", "costPerClick", "clickThroughRate", "cost", "purchases1d", "purchases7d", "purchases14d", "purchases30d", "purchasesSameSku1d", "purchasesSameSku7d",
            "purchasesSameSku14d", "purchasesSameSku30d", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d", "sales30d",
            "attributedSalesSameSku1d", "attributedSalesSameSku7d", "attributedSalesSameSku14d", "attributedSalesSameSku30d", "unitsSoldSameSku1d", "unitsSoldSameSku7d", "unitsSoldSameSku14d",
            "unitsSoldSameSku30d", "kindleEditionNormalizedPagesRead14d", "kindleEditionNormalizedPagesRoyalties14d", "salesOtherSku7d", "unitsSoldOtherSku7d", "acosClicks7d", "acosClicks14d",
            "roasClicks7d", "roasClicks14d", "keywordId", "date", "keyword", "campaignBudgetCurrencyCode", "portfolioId", "searchTerm", "campaignName", "campaignId", "campaignBudgetType",
            "campaignBudgetAmount", "campaignStatus", "keywordBid", "adGroupName", "adGroupId", "keywordType", "matchType", "targeting", "adKeywordStatus"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spPurchasedProduct",
        "report_type_id": "spPurchasedProduct",
        "group_by": ["asin"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "date", "portfolioId", "campaignName", "campaignId", "adGroupName", "adGroupId", "keywordId", "keyword", "keywordType", "advertisedAsin", "purchasedAsin", "advertisedSku",
            "campaignBudgetCurrencyCode", "matchType", "unitsSoldClicks1d", "unitsSoldClicks7d", "unitsSoldClicks14d", "unitsSoldClicks30d", "sales1d", "sales7d", "sales14d", "sales30d",
            "purchases1d", "purchases7d", "purchases14d", "purchases30d", "unitsSoldOtherSku1d", "unitsSoldOtherSku7d", "unitsSoldOtherSku14d", "unitsSoldOtherSku30d", "salesOtherSku1d",
            "salesOtherSku7d", "salesOtherSku14d", "salesOtherSku30d", "purchasesOtherSku1d", "purchasesOtherSku7d", "purchasesOtherSku14d", "purchasesOtherSku30d", "kindleEditionNormalizedPagesRead14d",
            "kindleEditionNormalizedPagesRoyalties14d"
        ],
    },
    {
        "report_name": "SPONSORED_PRODUCTS",
        "report_type": "spGrossAndInvalids",
        "report_type_id": "spGrossAndInvalids",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "campaignName", "campaignStatus", "clicks", "date", "grossClickThroughs", "grossImpressions",
            "impressions", "invalidClickThroughRate", "invalidClickThroughs", "invalidImpressionRate", "invalidImpressions"
        ],
    },

    # SB

    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbCampaigns",
        "report_type_id": "sbCampaigns",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId",
            "campaignName", "campaignStatus", "clicks", "cost", "costType", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "impressions", "newToBrandDetailPageViewRate",
            "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks", "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage",
            "newToBrandPurchasesRate", "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage",
            "purchases", "purchasesClicks", "purchasesPromoted", "sales", "salesClicks", "salesPromoted", "topOfSearchImpressionShare", "unitsSold", "unitsSoldClicks", "viewabilityRate", 
            "video5SecondViewRate", "video5SecondViews", "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewableImpressions", 
            "viewClickThroughRate"
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbTargeting",
        "report_type_id": "sbTargeting",
        "group_by": ["targeting"],
        "filters": [
            {
                "field": "keywordType",
                "values": ["BROAD", "PHRASE", "EXACT", "TARGETING_EXPRESSION", "TARGETING_EXPRESSION_PREDEFINED"]
            },
            {
                "field": "adKeywordStatus",
                "values": ["ENABLED", "PAUSED", "ARCHIVED"]
            }
        ],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "adGroupId", "adGroupName", "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount", "campaignBudgetCurrencyCode",
            "campaignBudgetType", "campaignId", "campaignName", "campaignStatus", "clicks", "cost", "costType", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
            "impressions", "keywordBid", "keywordId", "adKeywordStatus", "keywordText", "keywordType", "matchType", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews",
            "newToBrandDetailPageViewsClicks", "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage", "newToBrandPurchasesRate",
            "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage", "purchases",
            "purchasesClicks", "purchasesPromoted", "unitsSold", "sales", "salesClicks", "salesPromoted", "targetingExpression", "targetingId", "targetingText",
            "targetingType", "topOfSearchImpressionShare"
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": 'keywords',
        "report_type_id": 'sbTargeting',
        "group_by": ["targeting"],
        "filters": [
            {
                "field": "keywordType",
                "values": ["BROAD", "PHRASE", "EXACT"]
            }
        ],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "adGroupId", "adGroupName", "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount", "campaignBudgetCurrencyCode",
            "campaignBudgetType", "campaignId", "campaignName", "campaignStatus", "clicks", "cost", "costType", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
            "impressions", "keywordBid", "keywordId", "adKeywordStatus", "keywordText", "keywordType", "matchType", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews",
            "newToBrandDetailPageViewsClicks", "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage", "newToBrandPurchasesRate",
            "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage", "purchases",
            "purchasesClicks", "purchasesPromoted", "unitsSold", "sales", "salesClicks", "salesPromoted", "targetingExpression", "targetingId", "targetingText",
            "targetingType", "topOfSearchImpressionShare"
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbPurchasedProduct",
        "report_type_id": "sbPurchasedProduct",
        "group_by": ["purchasedAsin"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "adGroupId", "date", "campaignBudgetCurrencyCode", "campaignName", "campaignPriceTypeCode", "adGroupName", "attributionType", "purchasedAsin", "ordersClicks14d",
            "productName", "productCategory", "sales14d", "salesClicks14d", "orders14d", "unitsSold14d", "newToBrandSales14d", "newToBrandPurchases14d", "newToBrandUnitsSold14d",
            "newToBrandSalesPercentage14d", "newToBrandPurchasesPercentage14d", "campaignId"
            #"newToBrandUnitsSoldPercentage14d",
            #"unitsSoldClicks14d",
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbCampaignPlacement",
        "report_type_id": "sbCampaignPlacement",
        "group_by": ["campaignPlacement"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType",
            "campaignId", "campaignName", "campaignStatus", "clicks", "cost", "costType", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
            "impressions", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks", "newToBrandECPDetailPageView", "newToBrandPurchases",
            "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage", "newToBrandPurchasesRate", "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesPercentage",
            "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage", "purchases", "purchasesClicks", "purchasesPromoted", "sales",
            "salesClicks", "salesPromoted", "unitsSold", "unitsSoldClicks", "video5SecondViewRate", "video5SecondViews", "videoCompleteViews", "videoFirstQuartileViews",
            "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewableImpressions", "viewClickThroughRate", "placementClassification"
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbAdGroup",
        "report_type_id": "sbAdGroup",
        "group_by": ["adGroup"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "adGroupId", "adGroupName", "adStatus", "brandedSearches", "brandedSearchesClicks", "campaignBudgetAmount",
            "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId", "campaignName", "campaignStatus", "clicks", "cost", "costType", "date",
            "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "impressions", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewsClicks",
            "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesPercentage", "newToBrandPurchasesRate", "newToBrandSales",
            "newToBrandSalesClicks", "newToBrandSalesPercentage", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "newToBrandUnitsSoldPercentage", "purchases",
            "purchasesClicks", "purchasesPromoted", "sales", "salesClicks", "salesPromoted", "unitsSold", "unitsSoldClicks", "video5SecondViewRate", "video5SecondViews",
            "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate"
            # "endDate", "startDate", 
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbSearchTerm",
        "report_type_id": "sbSearchTerm",
        "group_by": ["searchTerm"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "adGroupId", "adGroupName", "campaignBudgetAmount", "campaignBudgetCurrencyCode", "campaignBudgetType", "campaignId", "campaignName", "campaignStatus",
            "clicks", "cost", "costType", "date", "impressions", "keywordBid", "keywordId", "keywordText", "matchType", "purchases", "purchasesClicks", "sales",
            "salesClicks", "searchTerm", "unitsSold", "video5SecondViewRate", "video5SecondViews", "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews",
            "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewableImpressions", "viewClickThroughRate"
        ],
    },
    {
        "report_name": "SPONSORED_BRANDS",
        "report_type": "sbGrossAndInvalids",
        "report_type_id": "sbGrossAndInvalids",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "campaignName", "campaignStatus", "clicks", "date", "grossClickThroughs", "grossImpressions", "impressions", "invalidClickThroughRate", "invalidClickThroughs",
            "invalidImpressionRate", "invalidImpressions"
        ],
    },

    # SD

    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdCampaigns",
        "report_type_id": "sdCampaigns",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "newToBrandECPDetailPageView", "newToBrandSales",
            "addToCartClicks", "addToCartRate", "addToCartViews", "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews", "brandedSearchRate", "campaignBudgetCurrencyCode",
            "campaignId", "campaignName", "clicks", "cost", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "eCPBrandSearch", "impressions",
            "impressionsViews", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandSalesClicks", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "purchases",
            "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks", "unitsSold", "unitsSoldClicks", "videoCompleteViews", "videoFirstQuartileViews",
            "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewClickThroughRate", "campaignBudgetAmount", "campaignStatus",
            "costType", "cumulativeReach", "impressionsFrequencyAverage", "newToBrandDetailPageViewClicks", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewViews"
        ],
    },
    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdTargeting",
        "report_type_id": "sdTargeting",
        "group_by": ["targeting"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "addToCart", "addToCartClicks", "addToCartRate", "addToCartViews", "adGroupId", "adGroupName", "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews",
            "brandedSearchRate", "campaignBudgetCurrencyCode", "campaignId", "campaignName", "clicks", "cost", "date", "detailPageViews", "detailPageViewsClicks", "eCPAddToCart",
            "eCPBrandSearch", "impressions", "impressionsViews", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandSales", "newToBrandSalesClicks", "newToBrandUnitsSold",
            "newToBrandUnitsSoldClicks", "purchases", "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks", "targetingExpression",
            "targetingId", "targetingText", "unitsSold", "unitsSoldClicks", "videoCompleteViews", "adKeywordStatus", "newToBrandDetailPageViewClicks", "newToBrandDetailPageViewRate",
            "newToBrandDetailPageViews", "newToBrandDetailPageViewViews", "newToBrandECPDetailPageView"
        ],
    },
    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdPurchasedProduct",
        "report_type_id": "sdPurchasedProduct",
        "group_by": ["asin"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
            "adGroupId", "adGroupName", "asinBrandHalo", "campaignBudgetCurrencyCode", "campaignId", "campaignName", "conversionsBrandHalo", "conversionsBrandHaloClicks", "date",
            "promotedAsin", "promotedSku", "salesBrandHalo", "salesBrandHaloClicks", "unitsSoldBrandHalo", "unitsSoldBrandHaloClicks"
        ],
    },
    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdAdGroup",
        "report_type_id": "sdAdGroup",
        "group_by": ["adGroup"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
                "addToCart", "addToCartClicks", "addToCartRate", "addToCartViews", "adGroupId", "adGroupName", "bidOptimization", "brandedSearches", "brandedSearchesClicks",
                "brandedSearchesViews", "brandedSearchRate", "campaignBudgetCurrencyCode", "campaignId", "campaignName", "clicks", "cost", "date", "detailPageViews",
                "detailPageViewsClicks", "eCPAddToCart", "eCPBrandSearch", "impressions", "impressionsViews", "leadFormOpens", "leads", "linkOuts",
                "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandSales", "newToBrandSalesClicks", "newToBrandUnitsSold", "newToBrandUnitsSoldClicks", "purchases",
                "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks", "unitsSold", "unitsSoldClicks", "videoCompleteViews",
                "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes", "viewabilityRate", "viewClickThroughRate"
                # "endDate", "startDate", 
            ],
    },
    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdAdvertisedProduct",
        "report_type_id": "sdAdvertisedProduct",
        "group_by": ["advertiser"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
                "addToCart", "addToCartClicks", "addToCartRate", "addToCartViews", "adGroupId", "adGroupName", "adId", "bidOptimization", "brandedSearches", "brandedSearchesClicks",
                "brandedSearchesViews", "brandedSearchRate", "campaignBudgetCurrencyCode", "campaignId", "campaignName", "clicks", "cost", "cumulativeReach", "date",
                "detailPageViews", "detailPageViewsClicks", "eCPAddToCart", "eCPBrandSearch", "impressions", "impressionsFrequencyAverage", "impressionsViews",
                "leadFormOpens", "leads", "linkOuts", "newToBrandDetailPageViewClicks", "newToBrandDetailPageViewRate", "newToBrandDetailPageViews", "newToBrandDetailPageViewViews",
                "newToBrandECPDetailPageView", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandSales", "newToBrandSalesClicks", "newToBrandUnitsSold",
                "newToBrandUnitsSoldClicks", "promotedAsin", "promotedSku", "purchases", "purchasesClicks", "purchasesPromotedClicks", "sales", "salesClicks", "salesPromotedClicks",
                "unitsSold", "unitsSoldClicks", "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "videoUnmutes",
                "viewabilityRate", "viewClickThroughRate"
                # "startDate", //"endDate", 
            ],
    },
    {
        "report_name": "SPONSORED_DISPLAY",
        "report_type": "sdGrossAndInvalids",
        "report_type_id": "sdGrossAndInvalids",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
                "campaignName", "campaignStatus", "clicks", "date", "grossClickThroughs", "grossImpressions",
                "impressions", "invalidClickThroughRate", "invalidClickThroughs", "invalidImpressionRate", "invalidImpressions"
                # "startDate", //"endDate", 
            ],
    },

    # ST

    {
        "report_name": "SPONSORED_TELEVISION",
        "report_type": "stCampaigns",
        "report_type_id": "stCampaigns",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
                "addToCartClicks", "addToCartViews", "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews", "clicks", "clickThroughRate", "cost",
                "costPerThousandImpressions", "date", "detailPageViews", "detailPageViewsClicks", "detailPageViewsViews", "impressions", "newToBrandDetailPageViewClicks", "newToBrandDetailPageViews",
                "newToBrandDetailPageViewViews", "newToBrandPurchases", "newToBrandPurchasesClicks", "newToBrandPurchasesViews", "newToBrandSales", "newToBrandSalesClicks",
                "newToBrandSalesViews", "portfolioId", "purchases", "purchasesClicks", "purchasesViews", "roas", "sales", "salesClicks", "salesViews", "unitsSold",
                "unitsSoldClicks", "unitsSoldViews", "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews", "campaignName",
                "campaignId", "campaignStatus", "campaignBudgetAmount", "campaignBudgetType", "campaignBudgetCurrencyCode", "addToCart"
            ],
    },
    {
        "report_name": "SPONSORED_TELEVISION",
        "report_type": "stTargeting",
        "report_type_id": "stTargeting",
        "group_by": ["campaign"],
        "filters": [],
        "format": "GZIP_JSON",
        "time_unit": "DAILY",
        "columns": [
                "addToCart", "addToCartClicks", "addToCartViews", "brandedSearches", "brandedSearchesClicks", "brandedSearchesViews", "clicks", "clickThroughRate", "cost",
                "costPerThousandImpressions", "date", "detailPageViews", "detailPageViewsClicks", "detailPageViewsViews", "impressions", "keyword",
                "keywordBid", "keywordId", "keywordType", "matchType", "newToBrandDetailPageViewClicks", "newToBrandDetailPageViews", "newToBrandDetailPageViewViews", "newToBrandPurchases",
                "newToBrandPurchasesClicks", "newToBrandPurchasesViews", "newToBrandSales", "newToBrandSalesClicks", "newToBrandSalesViews", "portfolioId", "purchases",
                "purchasesClicks", "purchasesViews", "roas", "sales", "salesClicks", "salesViews", "targetingText", "unitsSold", "unitsSoldClicks", "unitsSoldViews",
                "videoCompleteViews", "videoFirstQuartileViews", "videoMidpointViews", "videoThirdQuartileViews"
                # "endDate", "startDate",
            ],
    },

    # ANONYMOUS

    {
        "report_name": "All Campaign List",
        "report_type": "GET_ALL_CAMPAIGN_LIST",
        "report_type_id": "GET_ALL_CAMPAIGN_LIST",
        "group_by": [],
        "filters": {
            "stateFilter": [
                "ENABLED",
                "PAUSED",
                "ARCHIVED"
            ],
            "adProductFilter": [
                "SPONSORED_PRODUCTS",
                "SPONSORED_BRANDS",
                "SPONSORED_DISPLAY"
            ]
        },
        "format": "",
        "time_unit": "",
        "columns": [],
    }

]

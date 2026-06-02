"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildAdvReportBody = buildAdvReportBody;
exports.createAdvReport = createAdvReport;
exports.getAdvReportStatus = getAdvReportStatus;
exports.downloadAdvReport = downloadAdvReport;
const axios_1 = __importDefault(require("axios"));
const zlib_1 = __importDefault(require("zlib"));
const util_1 = require("util");
const lwaAuth_1 = require("./lwaAuth");
const logger_1 = require("../utils/logger");
const gunzip = (0, util_1.promisify)(zlib_1.default.gunzip);
// ─── Region base URLs ────────────────────────────────────────────────────────
const ADV_BASE = {
    NA: 'https://advertising-api.amazon.com',
    EU: 'https://advertising-api-eu.amazon.com',
    FE: 'https://advertising-api-fe.amazon.com',
};
function getBase(region) {
    return ADV_BASE[region.toUpperCase()] ?? ADV_BASE.NA;
}
// ─── Report config (mirrors _REPORT_CONFIGS in report_download_adv lambda) ───
const SP_METRICS = [
    'impressions', 'clicks', 'cost', 'costPerClick', 'clickThroughRate',
    'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d',
    'purchasesSameSku1d', 'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d',
    'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
    'sales1d', 'sales7d', 'sales14d', 'sales30d',
    'attributedSalesSameSku1d', 'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d',
    'unitsSoldSameSku1d', 'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d',
    'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d',
];
const SP_DIMS_BASIC = ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode'];
const SP_DIMS = [...SP_DIMS_BASIC, 'campaignRuleBasedBudgetAmount', 'campaignApplicableBudgetRuleId', 'campaignApplicableBudgetRuleName', 'campaignBiddingStrategy'];
const AD_PRODUCT_MAP = {
    sponsoredProducts: 'SPONSORED_PRODUCTS',
    SPONSORED_PRODUCTS: 'SPONSORED_PRODUCTS',
    sponsoredBrands: 'SPONSORED_BRANDS',
    SPONSORED_BRANDS: 'SPONSORED_BRANDS',
    sponsoredBrandsVideo: 'SPONSORED_BRANDS_VIDEO',
    sponsoredDisplay: 'SPONSORED_DISPLAY',
    SPONSORED_DISPLAY: 'SPONSORED_DISPLAY',
};
const REPORT_CONFIGS = {
    'SPONSORED_PRODUCTS/spCampaigns': { groupBy: ['campaign'], reportTypeId: 'spCampaigns', columns: [...SP_DIMS, ...SP_METRICS] },
    'SPONSORED_PRODUCTS/campaigns': { groupBy: ['campaign'], reportTypeId: 'spCampaigns', columns: [...SP_DIMS, ...SP_METRICS] },
    'SPONSORED_PRODUCTS/adGroups': { groupBy: ['adGroup'], reportTypeId: 'spAdGroups', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'adStatus', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/keywords': { groupBy: ['adGroup'], reportTypeId: 'spKeywords', columns: ['date', 'campaignBudgetCurrencyCode', 'keywordId', 'keyword', 'keywordText', 'matchType', 'topOfSearchImpressionShare', 'impressions', 'clicks', 'cost', 'currency', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchasesSameSku1d', 'purchasesSameSku7d', 'purchasesSameSku14d', 'purchasesSameSku30d', 'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'attributedSalesSameSku1d', 'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d', 'unitsSoldSameSku1d', 'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d', 'kindleEditionNormalizedPagesRead14d', 'kindleEditionNormalizedPagesRoyalties14d'] },
    'SPONSORED_PRODUCTS/spSearchTerm': { groupBy: ['searchTerm'], reportTypeId: 'spSearchTerm', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid', 'keywordType', 'matchType', 'searchTerm', 'adKeywordStatus', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/search_term': { groupBy: ['searchTerm'], reportTypeId: 'spSearchTerm', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid', 'keywordType', 'matchType', 'searchTerm', 'adKeywordStatus', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/spTargeting': { groupBy: ['targeting'], reportTypeId: 'spTargeting', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid', 'keywordType', 'matchType', 'targeting', 'topOfSearchImpressionShare', 'adKeywordStatus', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/targets': { groupBy: ['targeting'], reportTypeId: 'spTargeting', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'keywordId', 'keyword', 'keywordBid', 'keywordType', 'matchType', 'targeting', 'topOfSearchImpressionShare', 'adKeywordStatus', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/spAdvertisedProduct': { groupBy: ['advertiser'], reportTypeId: 'spAdvertisedProduct', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/product_ads': { groupBy: ['advertiser'], reportTypeId: 'spAdvertisedProduct', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/asins': { groupBy: ['advertiser'], reportTypeId: 'spAdvertisedProduct', columns: [...SP_DIMS_BASIC, 'adGroupName', 'adGroupId', 'adId', 'advertisedAsin', 'advertisedSku', ...SP_METRICS] },
    'SPONSORED_PRODUCTS/campaignPlacement': { groupBy: ['campaign', 'placement'], reportTypeId: 'spCampaignPlacement', columns: [...SP_DIMS_BASIC, 'topOfSearchImpressionShare', ...SP_METRICS] },
    'SPONSORED_BRANDS/sbCampaigns': { groupBy: ['campaign'], reportTypeId: 'sbCampaigns', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'topOfSearchImpressionShare', 'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandPurchasesPercentage', 'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks', 'video5SecondViewRate', 'video5SecondViews', 'videoCompleteViews'] },
    'SPONSORED_BRANDS/campaigns': { groupBy: ['campaign'], reportTypeId: 'sbCampaigns', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'topOfSearchImpressionShare', 'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks'] },
    'SPONSORED_BRANDS/sbAdGroup': { groupBy: ['adGroup'], reportTypeId: 'sbAdGroup', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName', 'adStatus', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold'] },
    'SPONSORED_BRANDS/asins': { groupBy: ['advertiser'], reportTypeId: 'sbAdGroup', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName', 'adStatus', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold'] },
    'SPONSORED_BRANDS/keywords': { groupBy: ['keyword'], reportTypeId: 'sbKeyword', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId', 'keywordText', 'keywordBid', 'matchType', 'impressions', 'clicks', 'cost', 'purchases', 'sales'] },
    'SPONSORED_BRANDS/sbSearchTerm': { groupBy: ['searchTerm'], reportTypeId: 'sbSearchTerm', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId', 'keywordText', 'matchType', 'searchTerm', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'unitsSold', 'adKeywordStatus'] },
    'SPONSORED_BRANDS/search_term': { groupBy: ['searchTerm'], reportTypeId: 'sbSearchTerm', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'keywordId', 'keywordText', 'matchType', 'searchTerm', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'unitsSold', 'adKeywordStatus'] },
    'SPONSORED_BRANDS/sbTargeting': { groupBy: ['targeting'], reportTypeId: 'sbTargeting', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName', 'keywordId', 'keywordText', 'keywordBid', 'adKeywordStatus', 'matchType', 'targetingExpression', 'targetingId', 'targetingType', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'newToBrandPurchases', 'newToBrandSales', 'unitsSold'] },
    'SPONSORED_BRANDS/sbCampaignPlacement': { groupBy: ['campaign', 'placement'], reportTypeId: 'sbCampaignPlacement', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'clicks', 'impressions', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'placementClassification'] },
    'SPONSORED_BRANDS_VIDEO/campaigns': { groupBy: ['campaign'], reportTypeId: 'sbvCampaigns', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode', 'clicks', 'impressions', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'unitsSold', 'unitsSoldClicks', 'video5SecondViewRate', 'video5SecondViews', 'videoCompleteViews'] },
    'SPONSORED_DISPLAY/sdCampaigns': { groupBy: ['campaign'], reportTypeId: 'sdCampaigns', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'detailPageViews', 'detailPageViewsClicks', 'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandSalesClicks', 'newToBrandUnitsSold', 'newToBrandUnitsSoldClicks', 'unitsSold', 'unitsSoldClicks'] },
    'SPONSORED_DISPLAY/campaigns': { groupBy: ['campaign'], reportTypeId: 'sdCampaigns', columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'campaignBudgetAmount', 'campaignBudgetType', 'campaignBudgetCurrencyCode', 'costType', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold', 'unitsSold', 'unitsSoldClicks'] },
    'SPONSORED_DISPLAY/sdAdvertisedProduct': { groupBy: ['advertiser'], reportTypeId: 'sdAdvertisedProduct', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'adId', 'promotedAsin', 'promotedSku', 'bidOptimization', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'detailPageViews', 'detailPageViewsClicks', 'newToBrandPurchases', 'newToBrandPurchasesClicks', 'newToBrandSales', 'newToBrandUnitsSold'] },
    'SPONSORED_DISPLAY/asins': { groupBy: ['advertiser'], reportTypeId: 'sdAdvertisedProduct', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'promotedAsin', 'promotedSku'] },
    'SPONSORED_DISPLAY/sdTargeting': { groupBy: ['targeting'], reportTypeId: 'sdTargeting', columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'targetingExpression', 'targetingId', 'targetingText', 'adKeywordStatus', 'impressions', 'clicks', 'cost', 'purchases', 'purchasesClicks', 'sales', 'salesClicks', 'detailPageViews', 'detailPageViewsClicks', 'newToBrandPurchases', 'newToBrandSales', 'newToBrandUnitsSold', 'unitsSold'] },
    'SPONSORED_DISPLAY/targets': { groupBy: ['targeting'], reportTypeId: 'sdTargeting', columns: ['date', 'campaignId', 'campaignName', 'targetId', 'targetingExpression', 'targetingText', 'targetingType', 'impressions', 'clicks', 'cost'] },
};
function buildAdvReportBody(campaignType, recordType, startDate, endDate) {
    const adProduct = AD_PRODUCT_MAP[campaignType];
    if (!adProduct)
        return null;
    const key = `${adProduct}/${recordType}`;
    const config = REPORT_CONFIGS[key];
    if (!config) {
        logger_1.logger.warn('No ADV report config found', { action: 'adv_config', key });
        return null;
    }
    const rawDate = startDate.replace(/-/g, '').substring(0, 8);
    return {
        name: `${adProduct}-${recordType}-${rawDate}`,
        startDate,
        endDate,
        configuration: {
            adProduct: adProduct,
            groupBy: config.groupBy,
            columns: config.columns,
            reportTypeId: config.reportTypeId,
            timeUnit: 'DAILY',
            format: 'GZIP_JSON',
        },
    };
}
// ─── ADV API calls ───────────────────────────────────────────────────────────
async function advRequest(method, path, creds, body) {
    const base = getBase(creds.region);
    const lwaToken = await (0, lwaAuth_1.getLwaToken)(creds.client_id, creds.client_secret, creds.refresh_token);
    const response = await (0, axios_1.default)({
        method,
        url: `${base}${path}`,
        headers: {
            'Amazon-Advertising-API-ClientId': creds.client_id,
            'Amazon-Advertising-API-Scope': creds.profile_id,
            'Authorization': `Bearer ${lwaToken}`,
            'Content-Type': 'application/json',
        },
        data: body,
        timeout: 30000,
    });
    return response.data;
}
async function createAdvReport(creds, body) {
    const resp = await advRequest('POST', '/reporting/reports', creds, body);
    return resp.reportId;
}
async function getAdvReportStatus(creds, reportId) {
    return advRequest('GET', `/reporting/reports/${encodeURIComponent(reportId)}`, creds);
}
async function downloadAdvReport(downloadUrl) {
    const resp = await axios_1.default.get(downloadUrl, { responseType: 'arraybuffer', timeout: 120000 });
    const raw = Buffer.from(resp.data);
    const decompressed = await (0, util_1.promisify)(zlib_1.default.gunzip)(raw);
    return JSON.parse(decompressed.toString('utf8'));
}

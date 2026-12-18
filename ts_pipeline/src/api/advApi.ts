import axios from 'axios';
import zlib from 'zlib';
import { promisify } from 'util';
import { getLwaToken } from './lwaAuth';
import { AdvCredentials } from '../types';
import { logger } from '../utils/logger';
import { readJsonArray } from '../utils/jsonArrayStream';
import type { Readable } from 'stream';

const gunzip = promisify(zlib.gunzip);

// ─── Region base URLs ────────────────────────────────────────────────────────

const ADV_BASE: Record<string, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

function getBase(region: string): string {
  return ADV_BASE[region.toUpperCase()] ?? ADV_BASE.NA;
}

// ─── Report config (mirrors _REPORT_CONFIGS in report_download_adv lambda) ───

const SP_METRICS = [
  'impressions','clicks','cost','costPerClick','clickThroughRate',
  'purchases1d','purchases7d','purchases14d','purchases30d',
  'purchasesSameSku1d','purchasesSameSku7d','purchasesSameSku14d','purchasesSameSku30d',
  'unitsSoldClicks1d','unitsSoldClicks7d','unitsSoldClicks14d','unitsSoldClicks30d',
  'sales1d','sales7d','sales14d','sales30d',
  'attributedSalesSameSku1d','attributedSalesSameSku7d','attributedSalesSameSku14d','attributedSalesSameSku30d',
  'unitsSoldSameSku1d','unitsSoldSameSku7d','unitsSoldSameSku14d','unitsSoldSameSku30d',
  'kindleEditionNormalizedPagesRead14d','kindleEditionNormalizedPagesRoyalties14d',
];
const SP_DIMS_BASIC = ['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode'];
const SP_DIMS = [...SP_DIMS_BASIC,'campaignRuleBasedBudgetAmount','campaignApplicableBudgetRuleId','campaignApplicableBudgetRuleName','campaignBiddingStrategy'];
// The spKeywords reportTypeId rejects costPerClick / clickThroughRate (valid for other SP
// report types, but not this one) with a 400 "columns includes invalid values". Use the
// metric set without those two for the keywords report only.
const SP_METRICS_NO_RATES = SP_METRICS.filter(m => m !== 'costPerClick' && m !== 'clickThroughRate');

// Columns eStore Factory (SellerQI) reads from the campaign reports it takes from Bid Bison (central fetch, step 4,
// backend utils/esf-shared-ads.util.ts). Extra columns only: Bid Bison's savers ignore what they do not map.
const SB_SHARED_EXTRA = ['detailPageViews', 'brandedSearches'];
const SD_SHARED_EXTRA = ['unitsSoldClicks'];
const SP_KEYWORDS_SHARED_EXTRA = ['campaignId', 'campaignName', 'adGroupId', 'adGroupName'];

interface ReportConfig { groupBy: string[]; reportTypeId: string; columns: string[] }

const AD_PRODUCT_MAP: Record<string, string> = {
  sponsoredProducts:      'SPONSORED_PRODUCTS',
  SPONSORED_PRODUCTS:     'SPONSORED_PRODUCTS',
  sponsoredBrands:        'SPONSORED_BRANDS',
  SPONSORED_BRANDS:       'SPONSORED_BRANDS',
  sponsoredBrandsVideo:   'SPONSORED_BRANDS_VIDEO',
  SPONSORED_BRANDS_VIDEO: 'SPONSORED_BRANDS_VIDEO',
  sponsoredDisplay:       'SPONSORED_DISPLAY',
  SPONSORED_DISPLAY:      'SPONSORED_DISPLAY',
  sponsoredTelevision:    'SPONSORED_TELEVISION',
  SPONSORED_TV:           'SPONSORED_TELEVISION',
  SPONSORED_TELEVISION:   'SPONSORED_TELEVISION',
};

const REPORT_CONFIGS: Record<string, ReportConfig> = {
  'SPONSORED_PRODUCTS/spCampaigns':          { groupBy:['campaign'],       reportTypeId:'spCampaigns',         columns:[...SP_DIMS,...SP_METRICS] },
  'SPONSORED_PRODUCTS/campaigns':            { groupBy:['campaign'],       reportTypeId:'spCampaigns',         columns:[...SP_DIMS,...SP_METRICS] },
  'SPONSORED_PRODUCTS/adGroups':             { groupBy:['adGroup'],        reportTypeId:'spAdGroups',          columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','adStatus',...SP_METRICS] },
  'SPONSORED_PRODUCTS/keywords':             { groupBy:['adGroup'],        reportTypeId:'spKeywords',          columns:['date','keywordId','keyword','matchType','keywordBid','adKeywordStatus',...SP_KEYWORDS_SHARED_EXTRA,...SP_METRICS_NO_RATES] },
  'SPONSORED_PRODUCTS/spSearchTerm':         { groupBy:['searchTerm'],     reportTypeId:'spSearchTerm',        columns:[...SP_DIMS_BASIC,'portfolioId','adGroupName','adGroupId','keywordId','keyword','matchType','keywordType','searchTerm','adKeywordStatus',...SP_METRICS] },
  'SPONSORED_PRODUCTS/search_term':          { groupBy:['searchTerm'],     reportTypeId:'spSearchTerm',        columns:[...SP_DIMS_BASIC,'portfolioId','adGroupName','adGroupId','keywordId','keyword','matchType','keywordType','searchTerm','adKeywordStatus',...SP_METRICS] },
  'SPONSORED_PRODUCTS/spTargeting':          { groupBy:['targeting'],      reportTypeId:'spTargeting',         columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','keywordId','keywordType','matchType','targeting','topOfSearchImpressionShare','adKeywordStatus',...SP_METRICS] },
  'SPONSORED_PRODUCTS/targets':              { groupBy:['targeting'],      reportTypeId:'spTargeting',         columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','keywordId','keywordType','matchType','targeting','topOfSearchImpressionShare','adKeywordStatus',...SP_METRICS] },
  'SPONSORED_PRODUCTS/spAdvertisedProduct':  { groupBy:['advertiser'],     reportTypeId:'spAdvertisedProduct', columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','adId','advertisedAsin','advertisedSku',...SP_METRICS] },
  'SPONSORED_PRODUCTS/product_ads':          { groupBy:['advertiser'],     reportTypeId:'spAdvertisedProduct', columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','adId','advertisedAsin','advertisedSku',...SP_METRICS] },
  'SPONSORED_PRODUCTS/asins':                { groupBy:['advertiser'],     reportTypeId:'spAdvertisedProduct', columns:[...SP_DIMS_BASIC,'adGroupName','adGroupId','adId','advertisedAsin','advertisedSku',...SP_METRICS] },
  'SPONSORED_PRODUCTS/campaignPlacement':    { groupBy:['campaignPlacement'],   reportTypeId:'spCampaigns',         columns:[...SP_DIMS_BASIC,'placementClassification','topOfSearchImpressionShare',...SP_METRICS] },
  'SPONSORED_BRANDS/sbCampaigns':            { groupBy:['campaign'],       reportTypeId:'sbCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','topOfSearchImpressionShare','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold','unitsSold','unitsSoldClicks',...SB_SHARED_EXTRA] },
  'SPONSORED_BRANDS/campaigns':              { groupBy:['campaign'],       reportTypeId:'sbCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','topOfSearchImpressionShare','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold','unitsSold','unitsSoldClicks',...SB_SHARED_EXTRA] },
  'SPONSORED_BRANDS/sbAdGroup':              { groupBy:['adGroup'],        reportTypeId:'sbAdGroup',           columns:['date','campaignId','campaignName','campaignStatus','adGroupId','adGroupName','adStatus','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold'] },
  'SPONSORED_BRANDS/asins':                  { groupBy:['adGroup'],        reportTypeId:'sbAdGroup',           columns:['date','campaignId','campaignName','campaignStatus','adGroupId','adGroupName','adStatus','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold'] },
  'SPONSORED_BRANDS/keywords':               { groupBy:['targeting'],      reportTypeId:'sbTargeting',         columns:['date','campaignId','campaignName','adGroupId','adGroupName','keywordId','keywordText','adKeywordStatus','matchType','targetingExpression','targetingId','targetingType','impressions','clicks','cost','purchases','sales'] },
  'SPONSORED_BRANDS/sbSearchTerm':           { groupBy:['searchTerm'],     reportTypeId:'sbSearchTerm',        columns:['date','campaignId','campaignName','adGroupId','adGroupName','keywordId','keywordText','matchType','searchTerm','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','unitsSold','adKeywordStatus'] },
  'SPONSORED_BRANDS/search_term':            { groupBy:['searchTerm'],     reportTypeId:'sbSearchTerm',        columns:['date','campaignId','campaignName','adGroupId','adGroupName','keywordId','keywordText','matchType','searchTerm','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','unitsSold','adKeywordStatus'] },
  'SPONSORED_BRANDS/sbTargeting':            { groupBy:['targeting'],      reportTypeId:'sbTargeting',         columns:['date','campaignId','campaignName','campaignStatus','adGroupId','adGroupName','keywordId','keywordText','adKeywordStatus','matchType','targetingExpression','targetingId','targetingType','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','newToBrandPurchases','newToBrandSales','unitsSold'] },
  'SPONSORED_BRANDS/sbCampaignPlacement':    { groupBy:['campaign','placement'], reportTypeId:'sbCampaignPlacement', columns:['date','campaignId','campaignName','campaignStatus','clicks','impressions','cost','purchases','purchasesClicks','sales','salesClicks','placementClassification'] },
  'SPONSORED_BRANDS_VIDEO/campaigns':        { groupBy:['campaign'],       reportTypeId:'sbCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode','clicks','impressions','cost','purchases','purchasesClicks','sales','salesClicks','unitsSold','unitsSoldClicks','video5SecondViewRate','video5SecondViews','videoCompleteViews'] },
  'SPONSORED_DISPLAY/sdCampaigns':           { groupBy:['campaign'],       reportTypeId:'sdCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','detailPageViews','detailPageViewsClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold',...SD_SHARED_EXTRA] },
  'SPONSORED_DISPLAY/campaigns':             { groupBy:['campaign'],       reportTypeId:'sdCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','detailPageViews','detailPageViewsClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold',...SD_SHARED_EXTRA] },
  'SPONSORED_DISPLAY/sdAdGroup':             { groupBy:['adGroup'],        reportTypeId:'sdAdGroup',           columns:['date','campaignId','campaignName','adGroupId','adGroupName','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','detailPageViews','detailPageViewsClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold'] },
  'SPONSORED_DISPLAY/sdAdvertisedProduct':   { groupBy:['advertiser'],     reportTypeId:'sdAdvertisedProduct', columns:['date','campaignId','campaignName','adGroupId','adGroupName','adId','promotedAsin','promotedSku','bidOptimization','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','detailPageViews','detailPageViewsClicks','newToBrandPurchases','newToBrandPurchasesClicks','newToBrandSales','newToBrandUnitsSold'] },
  // asins also carries the per-product metrics eStore Factory (SellerQI) shows (the columns SellerQI's own sdAdvertisedProduct request uses daily)
  'SPONSORED_DISPLAY/asins':                 { groupBy:['advertiser'],     reportTypeId:'sdAdvertisedProduct', columns:['date','campaignId','campaignName','adGroupId','adGroupName','promotedAsin','promotedSku','impressions','clicks','cost','sales','purchases','unitsSoldClicks'] },
  'SPONSORED_DISPLAY/sdTargeting':           { groupBy:['targeting'],      reportTypeId:'sdTargeting',         columns:['date','campaignId','campaignName','adGroupId','adGroupName','targetingExpression','targetingId','adKeywordStatus','impressions','clicks','cost','purchases','purchasesClicks','sales','salesClicks','detailPageViews','detailPageViewsClicks','newToBrandPurchases','newToBrandSales','newToBrandUnitsSold'] },
  'SPONSORED_DISPLAY/targets':               { groupBy:['targeting'],      reportTypeId:'sdTargeting',         columns:['date','campaignId','campaignName','targetingId','targetingExpression','impressions','clicks','cost'] },
  'SPONSORED_DISPLAY/sdPurchasedProduct':    { groupBy:['asin'],            reportTypeId:'sdPurchasedProduct', columns:['date','campaignId','campaignName','adGroupId','adGroupName','promotedAsin','promotedSku','asinBrandHalo','conversionsBrandHalo','conversionsBrandHaloClicks','salesBrandHalo','salesBrandHaloClicks','unitsSoldBrandHalo','unitsSoldBrandHaloClicks'] },
  // Sponsored TV
  'SPONSORED_TELEVISION/stCampaigns':        { groupBy:['campaign'],       reportTypeId:'stCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode','impressions','clicks','cost','purchases','purchasesClicks','purchasesViews','sales','salesClicks','salesViews','addToCart','addToCartClicks','addToCartViews','brandedSearches','brandedSearchesClicks','brandedSearchesViews','detailPageViews','detailPageViewsClicks','detailPageViewsViews','newToBrandPurchases','newToBrandPurchasesClicks','newToBrandPurchasesViews','newToBrandSales','newToBrandSalesClicks','newToBrandSalesViews','unitsSold','unitsSoldClicks','unitsSoldViews','videoCompleteViews','videoFirstQuartileViews','videoMidpointViews','videoThirdQuartileViews'] },
  'SPONSORED_TELEVISION/campaigns':          { groupBy:['campaign'],       reportTypeId:'stCampaigns',         columns:['date','campaignId','campaignName','campaignStatus','campaignBudgetAmount','campaignBudgetType','campaignBudgetCurrencyCode','impressions','clicks','cost','purchases','purchasesClicks','purchasesViews','sales','salesClicks','salesViews','addToCart','addToCartClicks','addToCartViews','brandedSearches','brandedSearchesClicks','brandedSearchesViews','detailPageViews','detailPageViewsClicks','detailPageViewsViews','newToBrandPurchases','newToBrandSales','unitsSold','unitsSoldClicks','videoCompleteViews','videoFirstQuartileViews','videoMidpointViews','videoThirdQuartileViews'] },
  'SPONSORED_TELEVISION/stTargeting':        { groupBy:['targeting'],      reportTypeId:'stTargeting',         columns:['date','keywordId','keyword','keywordBid','matchType','adKeywordStatus','impressions','clicks','cost','purchases','purchasesClicks','purchasesViews','sales','salesClicks','salesViews','addToCart','addToCartClicks','addToCartViews','brandedSearches','brandedSearchesClicks','brandedSearchesViews','detailPageViews','detailPageViewsClicks','detailPageViewsViews','newToBrandPurchases','newToBrandSales','unitsSold','unitsSoldClicks','videoCompleteViews','videoFirstQuartileViews','videoMidpointViews','videoThirdQuartileViews'] },
  'SPONSORED_TELEVISION/targets':            { groupBy:['targeting'],      reportTypeId:'stTargeting',         columns:['date','keywordId','keyword','matchType','impressions','clicks','cost','purchases','sales'] },
};

export function buildAdvReportBody(
  campaignType: string,
  recordType: string,
  startDate: string,
  endDate: string,
): object | null {
  const adProduct = AD_PRODUCT_MAP[campaignType];
  if (!adProduct) return null;

  const key = `${adProduct}/${recordType}`;
  const config = REPORT_CONFIGS[key];
  if (!config) {
    logger.warn('No ADV report config found', { action: 'adv_config', key });
    return null;
  }

  // SBV must use adProduct=SPONSORED_BRANDS in the API body (SPONSORED_BRANDS_VIDEO is internal only)
  const apiAdProduct = adProduct === 'SPONSORED_BRANDS_VIDEO' ? 'SPONSORED_BRANDS' : adProduct;
  const rawDate = startDate.replace(/-/g, '').substring(0, 8);

  return {
    name:          `${apiAdProduct}-${recordType}-${rawDate}`,
    startDate,
    endDate,
    configuration: {
      adProduct:    apiAdProduct,
      groupBy:      config.groupBy,
      columns:      config.columns,
      reportTypeId: config.reportTypeId,
      timeUnit:     'DAILY',
      format:       'GZIP_JSON',
    },
  };
}

// ─── ADV API calls ───────────────────────────────────────────────────────────

async function advRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  creds: AdvCredentials,
  body?: object,
): Promise<T> {
  const base     = getBase(creds.region);
  const lwaToken = await getLwaToken(creds.client_id, creds.client_secret, creds.refresh_token);

  const response = await axios({
    method,
    url:     `${base}${path}`,
    headers: {
      'Amazon-Advertising-API-ClientId':  creds.client_id,
      'Amazon-Advertising-API-Scope':     creds.profile_id,
      'Authorization':                    `Bearer ${lwaToken}`,
      'Content-Type':                     'application/json',
    },
    data:    body,
    timeout: 30000,
  });
  return response.data as T;
}

interface CreateAdvReportResponse { reportId: string }
interface AdvReportStatusResponse {
  status:    'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  location?: string;
  url?:      string;
}

export async function createAdvReport(
  creds: AdvCredentials,
  body: object,
): Promise<string> {
  const resp = await advRequest<CreateAdvReportResponse>('POST', '/reporting/reports', creds, body);
  return resp.reportId;
}

export async function getAdvReportStatus(
  creds: AdvCredentials,
  reportId: string,
): Promise<AdvReportStatusResponse> {
  return advRequest<AdvReportStatusResponse>(
    'GET',
    `/reporting/reports/${encodeURIComponent(reportId)}`,
    creds,
  );
}

/**
 * A finished report read row by row: the gzip file is streamed and unzipped on the way and the
 * JSON array is split into rows as it arrives (utils/jsonArrayStream), so memory stays small for
 * any report size (multi-day reports, utils/advMultiDay.ts). The download pauses while the caller
 * is busy with a row batch. Throws on a cut-off or malformed file.
 */
export async function* streamAdvReportRows(downloadUrl: string): AsyncGenerator<Record<string, unknown>> {
  const resp = await axios.get<Readable>(downloadUrl, { responseType: 'stream', timeout: 120000 });
  const unzipped = resp.data.pipe(zlib.createGunzip());
  // A network error on the download stream must end the unzip stream too, or the reader waits.
  resp.data.on('error', (err) => unzipped.destroy(err));
  try {
    yield* readJsonArray(unzipped);
  } finally {
    resp.data.destroy();
    unzipped.destroy();
  }
}

export async function downloadAdvReport(downloadUrl: string): Promise<Record<string, unknown>[]> {
  const resp = await axios.get<Buffer>(downloadUrl, { responseType: 'arraybuffer', timeout: 120000 });
  const raw  = Buffer.from(resp.data);
  const decompressed = await gunzip(raw);
  return JSON.parse(decompressed.toString('utf8')) as Record<string, unknown>[];
}

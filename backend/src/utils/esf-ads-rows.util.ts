/**
 * Central fetch, step 3: eStore Factory (SellerQI) reads its Ads numbers straight from Bid Bison instead of fetching
 * them from Amazon again. POST /internal/v1/data/ads-rows answers the rows Bid Bison stored for a profile and days,
 * under Amazon's own column names (the exact columns SellerQI asks Amazon for), so SellerQI runs its own processing
 * on them and gets the same numbers. Pure rules, no I/O.
 *
 * Which rows: for every day, the newest finished event of that report kind (system_event_processes). Its rows only
 * (`system_event_process_id`), so a campaign that dropped out of a re-downloaded day is not counted, and a day whose
 * newest report came back empty (NO_DATA) answers no rows (the saver keeps the old rows on an empty report). A day
 * whose newest report was asked before the day settled may be partial: it is `missing`, and SellerQI keeps its own.
 */
import { SHAREABLE_ADS_REPORTS, dayOf, daysBetween, isSearchTerm, settledAt } from './esf-shared-ads.util.js';

/** Amazon's adProduct/reportTypeId -> Bid Bison's table and the Amazon columns SellerQI asks for (GetPPCMetrics CAMPAIGN_TYPES). */
export const ADS_ROW_REPORTS: Record<string, { table: string; columns: string[]; required?: string[] }> = {
  'SPONSORED_PRODUCTS/spCampaigns': {
    table: 'sp_campaigns_report',
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'cost', 'impressions', 'clicks',
      'sales1d', 'sales7d', 'sales14d', 'sales30d',
      'attributedSalesSameSku1d', 'attributedSalesSameSku7d', 'attributedSalesSameSku14d', 'attributedSalesSameSku30d',
      'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d',
      'unitsSoldClicks1d', 'unitsSoldClicks7d', 'unitsSoldClicks14d', 'unitsSoldClicks30d',
      'unitsSoldSameSku1d', 'unitsSoldSameSku7d', 'unitsSoldSameSku14d', 'unitsSoldSameSku30d'],
  },
  // sbCampaigns holds every Sponsored Brands campaign, video included (sbv_campaigns_report is a second copy of the
  // video ones and is never read here, so video is not counted twice).
  'SPONSORED_BRANDS/sbCampaigns': {
    table: 'sb_campaigns_report',
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'cost', 'impressions', 'clicks', 'sales', 'salesClicks',
      'purchases', 'purchasesClicks', 'unitsSoldClicks', 'newToBrandSales', 'newToBrandPurchases', 'newToBrandUnitsSold',
      'detailPageViews', 'brandedSearches'],
  },
  'SPONSORED_DISPLAY/sdCampaigns': {
    table: 'sd_campaigns_report',
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'cost', 'impressions', 'clicks', 'sales', 'salesClicks',
      'purchases', 'purchasesClicks', 'unitsSoldClicks', 'newToBrandSales', 'newToBrandPurchases', 'newToBrandUnitsSold',
      'detailPageViews'],
  },
  // SellerQI's keyword performance (GetWastedSpendKeywords SHARED_COLUMNS). `required`: Bid Bison asked Amazon for the
  // campaign / ad group ids and names only from central fetch step 4 (SP_KEYWORDS_SHARED_EXTRA), so a day saved before
  // has them empty: that day is `missing` and SellerQI keeps its own.
  'SPONSORED_PRODUCTS/spKeywords': {
    table: 'sp_keywords_report',
    columns: ['date', 'keywordId', 'keyword', 'campaignName', 'adGroupName', 'matchType', 'impressions', 'clicks', 'cost',
      'sales7d', 'purchases7d', 'unitsSoldClicks7d', 'campaignId', 'adGroupId', 'adKeywordStatus'],
    required: ['campaignId', 'adGroupId', 'campaignName', 'adGroupName'],
  },
  // SellerQI's search terms (GetSearchKeywords SHARED_COLUMNS). Bid Bison saves each day whole (deleteKeys: day, marketplace,
  // profile), and its search-term events are told apart by their flag (isSearchTerm), as in SHAREABLE_ADS_REPORTS.
  'SPONSORED_PRODUCTS/spSearchTerm': {
    table: 'sp_search_term_report',
    columns: ['date', 'campaignId', 'campaignName', 'adGroupId', 'adGroupName', 'searchTerm', 'keyword', 'impressions', 'clicks',
      'cost', 'sales7d', 'purchases7d', 'unitsSoldClicks7d'],
    required: ['campaignId', 'adGroupId', 'campaignName', 'adGroupName'],
  },
  // SellerQI's weekly targets snapshot (AdsTargets.js: spTargeting, 14 days summed per target). `required`: Bid Bison asked Amazon
  // for keywordType only from central fetch step 2, and SellerQI tells product / auto targets from keywords by it.
  'SPONSORED_PRODUCTS/spTargeting': {
    table: 'sp_targeting_report',
    columns: ['date', 'keywordId', 'keywordType', 'targeting', 'campaignId', 'adGroupId', 'clicks', 'cost', 'sales7d'],
    required: ['keywordType'],
  },
  'SPONSORED_TELEVISION/stCampaigns': {
    table: 'st_campaigns_report',
    columns: ['date', 'campaignId', 'campaignName', 'campaignStatus', 'cost', 'impressions', 'clicks', 'sales', 'salesClicks',
      'purchases', 'purchasesClicks', 'unitsSold', 'unitsSoldClicks'],
  },
};

/** Columns kept as text (ids, names, statuses). Everything else is a number. */
const TEXT_COLUMNS = new Set(['campaignId', 'campaignName', 'campaignStatus', 'adGroupId', 'adGroupName', 'keywordId', 'keyword',
  'keywordText', 'matchType', 'keywordType', 'searchTerm', 'targeting', 'adKeywordStatus', 'advertisedAsin', 'advertisedSku',
  'promotedAsin', 'promotedSku']);

export const ADS_ROWS_MAX_LIMIT = 20000;

/** Bid Bison's column for an Amazon column (ts_pipeline advSaver toColumnName: date -> report_date, camelCase -> snake_case). */
export function columnOf(amazonName: string): string {
  if (amazonName === 'date') return 'report_date';
  if (amazonName === 'keywordText') return 'keyword';
  if (amazonName === 'bid') return 'keyword_bid';
  return amazonName.replace(/(?<!^)(?=[A-Z])/g, '_').toLowerCase();
}

/**
 * The SELECT list: every Amazon column under its own name. Numbers are FLOAT in Bid Bison: they are read as DOUBLE and
 * rounded to 2 places, which gives back the value Amazon sent (money and counts carry at most 2 places), not the FLOAT's
 * nearest binary value (12345.67 is stored as 12345.669921875).
 */
export function selectList(columns: string[]): string {
  return columns.map((c) => {
    const col = `\`${columnOf(c)}\``;
    if (c === 'date') return `DATE_FORMAT(${col}, '%Y-%m-%d') AS \`date\``;
    if (TEXT_COLUMNS.has(c)) return `${col} AS \`${c}\``;
    return `ROUND(${col} + 0e0, 2) AS \`${c}\``;
  }).join(', ');
}

export type AdsDayEvent = { id: number; event_date: string | Date; event_status: string; event_details: string | null };
/** `fetchedAt`: when Bid Bison last asked Amazon for any of these days (unix seconds), 0 when none. */
export type AdsDays = { done: Record<string, number>; noData: string[]; missing: string[]; fetchedAt: number };

/** For every day of [from, to]: the newest finished event of this report kind, settled, else the day is missing. */
export function pickAdsDays(rows: AdsDayEvent[], key: string, from: string, to: string): AdsDays {
  const kind = SHAREABLE_ADS_REPORTS[key];
  const days = daysBetween(from, to);
  const best = new Map<string, { id: number; status: string; requestedAt: number }>();
  if (kind) {
    for (const row of rows) {
      if (row.event_status !== 'DONE' && row.event_status !== 'NO_DATA') continue;
      let details: Record<string, unknown>;
      try { details = JSON.parse(row.event_details ?? '{}') as Record<string, unknown>; } catch { continue; }
      if (!details || typeof details !== 'object') continue;
      if (!kind.campaignTypes.includes(String(details['campaign_type'] ?? ''))) continue;
      const recordType = isSearchTerm(details) ? 'search_term' : String(details['record_type'] ?? '');
      if (!kind.recordTypes.includes(recordType)) continue;
      const requestedAt = Number(details['requested_at']) || 0;
      const day = dayOf(row.event_date);
      const seen = best.get(day);
      // Newest request wins; the same request: the higher event id (the later save).
      if (!seen || requestedAt > seen.requestedAt || (requestedAt === seen.requestedAt && row.id > seen.id)) {
        best.set(day, { id: row.id, status: row.event_status, requestedAt });
      }
    }
  }
  const out: AdsDays = { done: {}, noData: [], missing: [], fetchedAt: 0 };
  for (const day of days) {
    const hit = best.get(day);
    // Not asked yet, or the newest report may hold a partial day: SellerQI keeps what it has.
    if (!hit || hit.requestedAt < settledAt(day)) { out.missing.push(day); continue; }
    if (hit.status === 'NO_DATA') out.noData.push(day);
    else out.done[day] = hit.id;
    out.fetchedAt = Math.max(out.fetchedAt, hit.requestedAt);
  }
  return out;
}

/** WHERE part matching a row that lacks any required column (NULL or empty); null when the report has none. */
export function lacksRequiredSql(required: string[] | undefined): string | null {
  if (!required?.length) return null;
  return required.map((c) => `\`${columnOf(c)}\` IS NULL OR \`${columnOf(c)}\` = ''`).join(' OR ');
}

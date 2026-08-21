function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calcAcos(spend: number, sales: number): number {
  return sales > 0 ? r2((spend / sales) * 100) : 0;
}

export function calcRoas(sales: number, spend: number): number {
  return spend > 0 ? r2(sales / spend) : 0;
}

export function calcRoasPer(sales: number, spend: number): number {
  return spend > 0 ? r2((sales / spend) * 100) : 0;
}

export function calcCpc(spend: number, clicks: number): number {
  return clicks > 0 ? r2(spend / clicks) : 0;
}

export function calcCtr(clicks: number, impressions: number): number {
  return impressions > 0 ? r2((clicks / impressions) * 100) : 0;
}

export function calcCpm(spend: number, impressions: number): number {
  return impressions > 0 ? r2((spend / impressions) * 1000) : 0;
}

export function calcSpm(sales: number, impressions: number): number {
  return impressions > 0 ? r2((sales / impressions) * 1000) : 0;
}

export function calcSpc(sales: number, clicks: number): number {
  return clicks > 0 ? r2(sales / clicks) : 0;
}

export function calcCvr(purchases: number, clicks: number): number {
  return clicks > 0 ? r2(purchases / clicks) : 0;
}

export function sumColumn(rows: Record<string, unknown>[], key: string): number {
  return r2(rows.reduce((s, r) => s + (Number(r[key]) || 0), 0));
}

/**
 * Every metric key `advertisingRepository.getCampaignListMetrics()` can return, zeroed.
 *
 * Those per-ad-type report queries only emit a row for a campaign that actually has report
 * data inside the requested date range. A campaign with none (brand new, paused all period,
 * or a report-sync gap) is absent from the results entirely, so merging by campaign_id used
 * to leave its row with NO metric keys at all — not even 0. Downstream that surfaced as:
 * bare "%" / blank cells in the campaign list, `undefined - undefined` (NaN) in the local
 * column sorters, metric filters skipping the row, and empty CSV export cells.
 *
 * Spread this FIRST when merging so real values still win, and every campaign row shares one
 * complete numeric shape. Zero is the correct value here — it matches the `IFNULL(...,0)`
 * convention the report SQL already applies to campaigns that do have rows but no spend.
 *
 * Keys must stay in sync with the SELECT aliases in getCampaignListMetrics(). Several are
 * inherently ad-type specific — video/view metrics don't exist for Sponsored Products, and
 * top-of-search share isn't reported for Sponsored Display — so those queries alias a literal
 * 0 for them. That is a real value ("this ad type has no video"), not missing data.
 */
export const ZERO_CAMPAIGN_METRICS: Readonly<Record<string, number>> = Object.freeze({
  impressions: 0,
  clicks: 0,
  CTR: 0,
  spend: 0,
  CPC: 0,
  CPM: 0,
  sales: 0,
  ACoS: 0,
  RoAS: 0,
  SPC: 0,
  CVR: 0,
  unit_ordered: 0,
  new_to_brand_orders: 0,
  new_to_brand_orders_percentage: 0,
  new_to_brand_sales: 0,
  new_to_brand_sales_percentage: 0,
  detail_page_views: 0,
  viewable_impressions: 0,
  top_of_search_impression_share: 0,
  video_video_first_quartile: 0,
  video_mid_point: 0,
  video_third_quartile: 0,
  video_complete: 0,
  video_unmute: 0,
  video_through_rate: 0,
  click_through_rate_for_views: 0,
});

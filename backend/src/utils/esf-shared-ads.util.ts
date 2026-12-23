/**
 * Central fetch, Phase 3 step 4: Bid Bison owns the Ads reports. eStore Factory (SellerQI) asks which daily Ads
 * reports Bid Bison already has for a profile and a range of days (POST /internal/v1/data/ads-reports), and downloads
 * them from Amazon itself by report id (the same Ads app, so its own token reads them). Pure rules, no I/O.
 */

/** The daily Ads reports SellerQI can take from Bid Bison: Amazon's adProduct + reportTypeId -> how Bid Bison's events name it. */
export const SHAREABLE_ADS_REPORTS: Record<string, { campaignTypes: string[]; recordTypes: string[] }> = {
  'SPONSORED_PRODUCTS/spCampaigns': { campaignTypes: ['sponsoredProducts', 'SPONSORED_PRODUCTS'], recordTypes: ['spCampaigns', 'campaigns'] },
  'SPONSORED_BRANDS/sbCampaigns': { campaignTypes: ['sponsoredBrands', 'SPONSORED_BRANDS'], recordTypes: ['sbCampaigns', 'campaigns'] },
  'SPONSORED_DISPLAY/sdCampaigns': { campaignTypes: ['sponsoredDisplay', 'SPONSORED_DISPLAY'], recordTypes: ['sdCampaigns', 'campaigns'] },
  'SPONSORED_TELEVISION/stCampaigns': { campaignTypes: ['sponsoredTelevision', 'SPONSORED_TV', 'SPONSORED_TELEVISION'], recordTypes: ['stCampaigns', 'campaigns'] },
  'SPONSORED_PRODUCTS/spAdvertisedProduct': { campaignTypes: ['sponsoredProducts', 'SPONSORED_PRODUCTS'], recordTypes: ['spAdvertisedProduct', 'product_ads', 'asins'] },
  // SD advertised products: Bid Bison's SD `asins` report (sd_asins_report) is sdAdvertisedProduct; its metrics columns came with central fetch step 2.
  'SPONSORED_DISPLAY/sdAdvertisedProduct': { campaignTypes: ['sponsoredDisplay', 'SPONSORED_DISPLAY'], recordTypes: ['asins', 'sdAdvertisedProduct'] },
  'SPONSORED_PRODUCTS/spKeywords': { campaignTypes: ['sponsoredProducts', 'SPONSORED_PRODUCTS'], recordTypes: ['keywords'] },
  // A search-term event is named by its flag (is_search_term), whatever its record_type says (ts_pipeline advRecordType).
  'SPONSORED_PRODUCTS/spSearchTerm': { campaignTypes: ['sponsoredProducts', 'SPONSORED_PRODUCTS'], recordTypes: ['search_term'] },
  // SP targeting (sp_targeting_report; record_type 'targets'). A search-term event with that record type is told apart by its flag.
  'SPONSORED_PRODUCTS/spTargeting': { campaignTypes: ['sponsoredProducts', 'SPONSORED_PRODUCTS'], recordTypes: ['targets', 'spTargeting'] },
};

/** A report is shared only when Bid Bison asked Amazon for it within this many hours (it re-downloads the last 30 days nightly). */
export const SHARED_ADS_MAX_AGE_HOURS = 36;
export const SHARED_ADS_MAX_DAYS = 62;

export type AdsEventRow = { event_date: string | Date; event_status: string; event_details: string | null };
/** `days`: the days this report was picked for. A multi-day report may also hold days another report was picked for, so the
 * reader keeps only these (no day counted twice). */
export type SharedAdsReport = { reportId: string; startDate: string; endDate: string; requestedAt: number; days: string[] };

/**
 * A day's Ads numbers keep changing for a few hours after it ends in the profile's own time zone. Profile time zones run down
 * to UTC-12, and Bid Bison waits ADV_REPORT_SETTLE_HOURS (3) on top: a report requested before day + 1, 15:00 UTC may hold a
 * partial day and is not shared.
 */
export const SHARED_ADS_SETTLED_AFTER_HOURS = 24 + 12 + 3;
export function settledAt(day: string): number {
  return Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) + SHARED_ADS_SETTLED_AFTER_HOURS * 3600;
}
export type SharedAdsAnswer = { reports: SharedAdsReport[]; noData: string[]; missing: string[] };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function dayOf(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function daysBetween(from: string, to: string): string[] {
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return [];
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); ; d = new Date(d.getTime() + 86400000)) {
    const day = d.toISOString().slice(0, 10);
    if (day > to) break;
    out.push(day);
    if (out.length > SHARED_ADS_MAX_DAYS) return [];
  }
  return out;
}

export function isSearchTerm(details: Record<string, unknown>): boolean {
  const v = details['is_search_term'];
  return v === true || v === 1 || v === 'true' || v === '1';
}

/**
 * For every day of [from, to]: the newest finished event of this report kind. A day is `noData` when Amazon's report
 * for it was empty, `missing` when Bid Bison has no fresh finished report for it (SellerQI then asks Amazon itself).
 * A multi-day report (range_start / range_end) is listed once.
 */
export function pickSharedAdsReports(rows: AdsEventRow[], key: string, from: string, to: string, nowSec: number,
  maxAgeHours = SHARED_ADS_MAX_AGE_HOURS): SharedAdsAnswer {
  const kind = SHAREABLE_ADS_REPORTS[key];
  const days = daysBetween(from, to);
  if (!kind || !days.length) return { reports: [], noData: [], missing: days };
  const oldest = nowSec - maxAgeHours * 3600;
  const best = new Map<string, { status: string; reportId: string; start: string; end: string; requestedAt: number }>();
  for (const row of rows) {
    if (row.event_status !== 'DONE' && row.event_status !== 'NO_DATA') continue;
    let details: Record<string, unknown>;
    try { details = JSON.parse(row.event_details ?? '{}') as Record<string, unknown>; } catch { continue; }
    if (!details || typeof details !== 'object') continue;
    if (!kind.campaignTypes.includes(String(details['campaign_type'] ?? ''))) continue;
    const recordType = isSearchTerm(details) ? 'search_term' : String(details['record_type'] ?? '');
    if (!kind.recordTypes.includes(recordType)) continue;
    const requestedAt = Number(details['requested_at']) || 0;
    const reportId = typeof details['report_id'] === 'string' ? details['report_id'] : '';
    if (requestedAt < oldest || !reportId) continue;
    const day = dayOf(row.event_date);
    if (requestedAt < settledAt(day)) continue;
    const start = typeof details['range_start'] === 'string' && DAY_RE.test(details['range_start']) ? details['range_start'] : day;
    const end = typeof details['range_end'] === 'string' && DAY_RE.test(details['range_end']) ? details['range_end'] : day;
    const seen = best.get(day);
    if (!seen || requestedAt > seen.requestedAt) best.set(day, { status: row.event_status, reportId, start, end, requestedAt });
  }
  const reports = new Map<string, SharedAdsReport>();
  const noData: string[] = [];
  const missing: string[] = [];
  for (const day of days) {
    const hit = best.get(day);
    if (!hit) { missing.push(day); continue; }
    if (hit.status === 'NO_DATA') { noData.push(day); continue; }
    const listed = reports.get(hit.reportId);
    if (listed) listed.days.push(day);
    else reports.set(hit.reportId, { reportId: hit.reportId, startDate: hit.start, endDate: hit.end, requestedAt: hit.requestedAt, days: [day] });
  }
  return { reports: [...reports.values()], noData, missing };
}

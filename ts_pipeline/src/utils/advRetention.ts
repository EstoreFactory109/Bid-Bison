/**
 * How long Amazon keeps Ads report data, per ad product, where we know it for sure.
 *
 * Sponsored Brands (and SB video) reports are refused for any day older than 60 days:
 * "startDate (2026-09-24) must be equal to or after report type data retention start date
 * (2026-09-27)" (Nov 2026, the weekly 59-day re-fetch waiting out a 70-hour backlog). Other ad
 * products keep longer, so they are not listed and nothing changes for them.
 */
const RETENTION_DAYS: Record<string, number> = {
  SPONSORED_BRANDS: 60,
  sponsoredBrands: 60,
  SPONSORED_BRANDS_VIDEO: 60,
  sponsoredBrandsVideo: 60,
};

/** Campaign types with a known retention, as stored in event_details.campaign_type. */
export const RETENTION_LIMITED_TYPES: readonly string[] = Object.keys(RETENTION_DAYS);

/** Days before a report's data is gone where it is requested ahead of newer days. */
export const RETENTION_EDGE_DAYS = 7;

/** Amazon's retention for this campaign type in days, or null when we do not know one. */
export function advRetentionDays(campaignType: string | null | undefined): number | null {
  return RETENTION_DAYS[String(campaignType ?? '')] ?? null;
}

/**
 * True when the report's first day is already older than Amazon keeps: requesting it can only
 * be refused (400), so it is failed without a request. `today` is YYYY-MM-DD (UTC).
 */
export function beyondAdvRetention(campaignType: string | null | undefined, startDate: string | null | undefined, today: string): boolean {
  const days = advRetentionDays(campaignType);
  if (days == null || !startDate || !/^\d{4}-\d{2}-\d{2}/.test(startDate)) return false;
  const start = Date.parse(`${startDate.slice(0, 10)}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(now)) return false;
  return (now - start) / 86_400_000 > days;
}

/**
 * report-day-sql.util.ts — the "newest report day" query, shared by the budget pacer and
 * AI health. Leaf module: imports nothing.
 */

/**
 * Newest report day across SP (targeting) / SB / SD (campaign) reports for one marketplace,
 * as `d` = 'YYYY-MM-DD', or '' when none of the three has a row. Bind the marketplace id
 * three times: `[marketplaceId, marketplaceId, marketplaceId]`.
 */
export const NEWEST_REPORT_DAY_SQL = `SELECT GREATEST(
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sp_targeting_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sb_campaigns_report WHERE marketplace_id = ?), ''),
       COALESCE((SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') FROM sd_campaigns_report WHERE marketplace_id = ?), '')
     ) AS d`;

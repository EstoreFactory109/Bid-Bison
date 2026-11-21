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

/**
 * Oldest report day per marketplace across SP (targeting) / SB / SD (campaign) reports:
 * rows of `marketplace_id`, `d` = 'YYYY-MM-DD' (one per table that has data, so take the
 * smallest per marketplace). GROUP BY marketplace_id lets MySQL read only each group's first
 * index entry instead of the whole table. No bind parameters.
 */
export const OLDEST_REPORT_DAY_BY_MARKETPLACE_SQL = `
  SELECT marketplace_id, DATE_FORMAT(MIN(report_date), '%Y-%m-%d') AS d FROM sp_targeting_report GROUP BY marketplace_id
  UNION ALL
  SELECT marketplace_id, DATE_FORMAT(MIN(report_date), '%Y-%m-%d') AS d FROM sb_campaigns_report GROUP BY marketplace_id
  UNION ALL
  SELECT marketplace_id, DATE_FORMAT(MIN(report_date), '%Y-%m-%d') AS d FROM sd_campaigns_report GROUP BY marketplace_id`;

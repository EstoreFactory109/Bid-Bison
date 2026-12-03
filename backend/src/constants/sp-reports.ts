/**
 * SP-API reports Bid Bison no longer fetches.
 *
 * Sales and Traffic (GET_SALES_AND_TRAFFIC_REPORT) needs the Brand Analytics role, which our
 * SP-API app does not have, so Amazon refused it (403) for every seller every day and the app
 * showed "One Amazon report is not arriving". Nothing needs it: Total Sales / TACoS / the weekly
 * report read the orders report, the stock guard falls back to the orders report, Autopilot's
 * parent ASIN reads the listings first (Dec 2026). The one feature built on it, the Buy Box
 * alert, shows nothing once its data is older than SALES_TRAFFIC_STALE_DAYS.
 *
 * To fetch it again (after the role is granted in Solution Provider Portal): remove it here and
 * put it back in the event seeder's SP_DEFAULT_CONFIGS.
 */
export const RETIRED_SP_REPORTS: ReadonlyArray<{ eventName: string; reportType: string }> = [
  { eventName: 'get_sales_and_traffic_report', reportType: 'GET_SALES_AND_TRAFFIC_REPORT' },
];

export const RETIRED_SP_EVENT_NAMES: ReadonlySet<string> = new Set(RETIRED_SP_REPORTS.map((r) => r.eventName));
export const RETIRED_SP_REPORT_TYPES: ReadonlySet<string> = new Set(RETIRED_SP_REPORTS.map((r) => r.reportType));

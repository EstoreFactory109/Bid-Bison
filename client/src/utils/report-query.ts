import dayjs from "dayjs";
import { ConvertParams } from "../config";
import { advertisingProfileId } from "./profile-id";

/**
 * Query building shared by the report and list pages (keyword report, search terms,
 * placements, ad groups...). Each of those pages used to rebuild the same object by hand
 * in every handler (first load, page change, per-page change, every filter), and the
 * copies drifted: some carried the selected account's profile_id, some did not.
 */

/** The page's sort state (EsfTable's sortFilters / sortOrderColumns), as query params. */
export interface ReportSort {
  /** "-column" = ascending, "column" = descending, "" = none. */
  value: string;
  /** The column being sorted on (dataIndex). */
  column: string;
  /** The param the endpoint reads the column from. */
  key?: "order_column" | "order_key";
}

export interface ReportQueryOptions {
  /** GlobalContext `data.selected_account` (a JSON string). */
  selectedAccount?: unknown;
  /**
   * Metric filter rows (the "Metrics" popover). Sent as JSON, or as an empty value when
   * there are none. Leave undefined for a page that has no metric filter.
   */
  metrics?: unknown[] | null;
  /** Send the metric rows as they are (a POST body) instead of as JSON text. */
  rawMetrics?: boolean;
  sort?: ReportSort;
  /**
   * false leaves the profile_id out. Only for the request paths that did not send it
   * before this helper existed; removed by the profile_id fix.
   */
  withProfile?: boolean;
}

/** A date filter value (dayjs, Date or string) as the API's YYYY-MM-DD. */
export const reportDate = (value: unknown): string =>
  dayjs((value as any)?.$d ?? (value as any)).format("YYYY-MM-DD");

/** The metric filter as the API reads it: JSON rows, or [] (sent as an empty value). */
export const metricFilterParam = (rows: unknown[] | null | undefined): string | never[] =>
  rows?.length > 0 ? JSON.stringify(rows) : [];

/**
 * The params for one request: the page's filters with dates formatted, the metric filter
 * and sort applied, and the profile_id of the account picked in the header whenever one
 * is picked (an Advertising-API account). Absent values are dropped by ConvertParams.
 */
export const buildReportQuery = <F extends Record<string, any>>(
  filters: F,
  { selectedAccount, metrics, rawMetrics = false, sort, withProfile = true }: ReportQueryOptions = {}
): Record<string, any> => {
  const query: Record<string, any> = { ...filters };
  if ("start_date" in filters) query.start_date = reportDate(filters.start_date);
  if ("end_date" in filters) query.end_date = reportDate(filters.end_date);
  if (metrics !== undefined) {
    query.metric_filter = rawMetrics ? (metrics?.length > 0 ? metrics : []) : metricFilterParam(metrics);
  }
  if (sort) {
    query[sort.key ?? "order_column"] = sort.column;
    query.order_value = sort.value?.startsWith("-") ? "SORT_ASC" : "SORT_DESC";
  }
  if (withProfile) query.profile_id = advertisingProfileId(selectedAccount);
  return query;
};

/** `path?a=1&b=2`, the URL MakeApiCall is given. */
export const reportUrl = (path: string, query: Record<string, any>): string =>
  `${path}${ConvertParams(query)}`;

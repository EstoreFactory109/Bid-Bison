import { useContext, useState } from "react";
import { MakeApiCall } from "../../apis/make-api-call";
import { GlobalContext } from "../../commonContext";
import { DefaultPerPage, DisplayNotification } from "../../config";
import { clearCacheByPrefix, getCached, setCached } from "../../utils/api-cache";
import { buildReportQuery, reportUrl, type ReportSort } from "../../utils/report-query";
import { useAttributionRefetch } from "./useAttributionRefetch";
import { useDebouncedSearch } from "./useDebouncedSearch";
import { useLatestRequest } from "./useLatestRequest";
import { usePagination } from "./usePagination";
import { useReportPageInit } from "./useReportPageInit";

export interface ReportListOptions<F> {
  /** The list endpoint, e.g. "targeting/keyword-search-term". */
  path: string;
  /** POST the query as the body instead of a GET with it in the URL (metric rows sent as is). */
  post?: boolean;
  /** The filters the page starts with (page, per-page, dates, filter fields). */
  initialFilters: F;
  /** Cache answers for 5 minutes under this key prefix (utils/api-cache). Omit for no cache. */
  cachePrefix?: string;
  /** The param the endpoint reads the sort column from. Default order_column. */
  sortKey?: ReportSort["key"];
  /** The page has a metric filter ("Metrics" popover). */
  metrics?: boolean;
  /** A filter change also resets the page size to the default (otherwise it is kept). */
  resetPerPageOnFilter?: boolean;
  /** Page and page-size changes scroll back to the top. */
  scrollOnPage?: boolean;
  /** Show the API's message when the list request fails. Default true. */
  notifyErrors?: boolean;
  /** false skips the subscription check (pages that never had one). Default true. */
  checkSubscription?: boolean;
  /** Fields set on the filters at first load besides the marketplace (e.g. campaign_id). */
  initExtra?: Partial<F>;
  /**
   * Text filters searched as the seller types (one shared debounce, page 1), besides on
   * Enter. Omit for a page whose boxes search on Enter only.
   */
  debounceSearch?: (keyof F)[];
  /** The answer's page-specific parts (totals, limits...), also called for a cached answer. */
  onData?: (data: any) => void;
}

type ReloadOptions = { sort?: string; column?: string };

/**
 * Everything a report/list page did by hand around its table: start-up (subscription,
 * agency client, marketplace), the filters with page and page size, sort and metric filter
 * state, the request with its query, loading flags, out-of-order answers, the cache, the
 * Pagination handlers and the attribution toggle refetch.
 */
export function useReportList<F extends Record<string, any>>(opts: ReportListOptions<F>) {
  const {
    path,
    post = false,
    initialFilters,
    cachePrefix,
    sortKey = "order_column",
    metrics: hasMetrics = false,
    resetPerPageOnFilter = false,
    scrollOnPage = false,
    notifyErrors = true,
    checkSubscription = true,
    initExtra,
    debounceSearch,
    onData,
  } = opts;
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [initialLoading, setInitialLoading] = useState(true);
  const [list, setList] = useState<any[]>([]);
  const [totalPage, setTotalPage] = useState<any>(1);
  const [filters, setFilters] = useState<F>(initialFilters);
  const [sortFilters, setSortFilters] = useState("");
  const [sortOrderColumns, setSortOrderColumns] = useState("");
  const [metricRows, setMetricRows] = useState<any[]>([]);
  const beginRequest = useLatestRequest();

  const toQuery = (f: F, { sort = sortFilters, column = sortOrderColumns }: ReloadOptions = {}, rows = metricRows) =>
    buildReportQuery(f, {
      selectedAccount: contextValue?.data?.selected_account,
      metrics: hasMetrics ? rows : undefined,
      rawMetrics: post,
      sort: { value: sort, column, key: sortKey },
    });

  const applyData = (data: any) => {
    setList(data?.records);
    setTotalPage(data?.pagination?.totalCount);
    onData?.(data);
  };

  const fetchList = async (query: Record<string, any>) => {
    const isLatest = beginRequest();
    setLoading(true);
    const cacheKey = cachePrefix ? `${cachePrefix}${JSON.stringify(query)}` : null;
    const cached = cacheKey ? getCached(cacheKey) : null;
    if (cached) {
      applyData(cached);
      setLoading(false);
      setInitialLoading(false);
      return;
    }
    const response = post
      ? await MakeApiCall(path, "post", query, true)
      : await MakeApiCall(reportUrl(path, query), "get", null, true);
    if (!isLatest()) return;
    if (response?.status) {
      if (cacheKey) setCached(cacheKey, response?.data);
      applyData(response?.data);
    } else if (notifyErrors) {
      DisplayNotification("error", "Error", response?.message);
    }
    setLoading(false);
    setInitialLoading(false);
  };

  const searchKeyOf = (f: F) => JSON.stringify((debounceSearch ?? []).map((k) => f?.[k] ?? ""));
  // A search box changed and the seller stopped typing: page 1 with the current filters.
  const markSearched = useDebouncedSearch(searchKeyOf(filters), () => applyFilters({}));

  /** Store the next filters and load them (sort and metric filter as given or current). */
  const reload = (next: F, options: ReloadOptions = {}, rows = metricRows) => {
    setFilters(next);
    markSearched(searchKeyOf(next));
    return fetchList(toQuery(next, options, rows));
  };

  const init = useReportPageInit({
    checkSubscription,
    onReady: (marketplaceId) =>
      reload({ ...filters, ...initExtra, marketplace_id: marketplaceId }),
    onIdle: () => setLoading(false),
  });

  useAttributionRefetch(() => {
    if (checkSubscription && !init.allowApi) return;
    if (!init.selectedMarketplace) return;
    fetchList(toQuery({ ...filters, marketplace_id: init.selectedMarketplace }));
  });

  const { onPageNo, onPerPage } = usePagination({ filters, reload, scrollToTop: scrollOnPage });

  /** Page 1 of `patch` applied to the filters (and the default page size where the page did that). */
  const firstPage = (patch: Partial<F> = {}) =>
    ({
      ...filters,
      page: 1,
      "per-page": resetPerPageOnFilter ? DefaultPerPage : filters?.["per-page"],
      ...patch,
    }) as F;

  /** A filter changed: back to page 1. */
  const applyFilters = (patch: Partial<F>) => reload(firstPage(patch));

  /** The marketplace dropdown changed. */
  const changeMarketplace = (marketplaceId: string) => {
    init.selectMarketplace(marketplaceId);
    return applyFilters({ marketplace_id: marketplaceId } as unknown as Partial<F>);
  };

  /** EsfTable's onSortChange: page 1 with the new sort. */
  const onSortChange = (sort: string, column: string) => reload(firstPage(), { sort, column });

  /** The metric filter popover: apply the rows (page 1), or clear them (same page unless asked). */
  const applyMetrics = () => reload(firstPage());
  const clearMetrics = (toFirstPage = false) => {
    setMetricRows([]);
    return reload(toFirstPage ? firstPage() : filters, {}, []);
  };

  /** The page the seller is on, fresh from the server (after a change). */
  const refresh = () => {
    if (cachePrefix) clearCacheByPrefix(cachePrefix);
    return reload(filters);
  };

  return {
    ...init,
    contextValue,
    loading,
    setLoading,
    initialLoading,
    list,
    setList,
    totalPage,
    filters,
    setFilters,
    sortFilters,
    setSortFilters,
    sortOrderColumns,
    setSortOrderColumns,
    metricRows,
    setMetricRows,
    toQuery,
    reload,
    applyFilters,
    changeMarketplace,
    onSortChange,
    applyMetrics,
    clearMetrics,
    refresh,
    onPageNo,
    onPerPage,
  };
}

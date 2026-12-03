import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactApexChart from "react-apexcharts";
import { storeStaffSwitch } from "../../../../core/auth/enterAccount";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  DownloadCsvUsingApi,
  ENDPOINT,
  PhotoUrl,
  configMarketplaceObj,
  getTableLoading,
} from "../../../../config";
import moment from "moment";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Input, Popconfirm, Switch, Tooltip, message } from "antd";
import AddUser from "./lib/add-user";
import AmsModal from "./lib/ams-modal";
import CancelSubscriptionModal from "./lib/cancel-subscription-modal";
import GoogleDriveConnect from "./lib/google-drive-connect";
import NoData from "../../../../component/no-data";
import Pagination from "../../../../component/esf-table/lib/pagination";
import { useLatestRequest } from "../../../../core/report/useLatestRequest";
import { useDebouncedSearch } from "../../../../core/report/useDebouncedSearch";
import { Wrapper } from "./style";
import StickyHScroll from "../../../../component/sticky-hscroll/sticky-hscroll";

/** sessionStorage key holding Manage Users' query string (filters, sort, page). */
const MANAGE_USER_QUERY_KEY = "manage_user_query";
/** The filters applied in the browser (connection, seller/vendor) and the chosen page size, kept with it. */
const MANAGE_USER_LOCAL_KEY = "manage_user_local_filters";
/** Most rows (and connection-status ids) the server returns per call: user-management.service caps the page, admin connection-status slices the ids. */
const SERVER_PAGE_MAX = 100;
type ConnFilter = { card: 'all'|'yes'|'no'; sp: 'all'|'yes'|'no'; ads: 'all'|'yes'|'no' };
type LocalFilters = { conn: ConnFilter; sellerType: 'all' | 'seller' | 'vendor'; pageSize: number };

/** The browser-side filters saved with the query; null when none, or storage is off. */
function readLocalFilters(): Partial<LocalFilters> | null {
  try {
    const raw = sessionStorage.getItem(MANAGE_USER_LOCAL_KEY);
    return raw ? (JSON.parse(raw) as Partial<LocalFilters>) : null;
  } catch {
    return null;
  }
}

// ── Phone code lookup (ISO → dial prefix) ─────────────────────────────────
const PHONE_CODES: Record<string, string> = {
  AF:'93',AU:'61',BD:'880',BR:'55',CA:'1',CN:'86',EG:'20',FR:'33',DE:'49',
  IN:'91',ID:'62',IT:'39',JP:'81',MX:'52',NL:'31',NZ:'64',NG:'234',PK:'92',
  PH:'63',PL:'48',RU:'7',SA:'966',SG:'65',ZA:'27',KR:'82',ES:'34',SE:'46',
  TR:'90',AE:'971',GB:'44',US:'1',VN:'84',
};

const COUNTRY_NAMES: Record<string, string> = {
  AF:"Afghanistan",AU:"Australia",AE:"UAE",BD:"Bangladesh",BR:"Brazil",
  CA:"Canada",CN:"China",DE:"Germany",EG:"Egypt",FJ:"Fiji",FR:"France",
  GB:"United Kingdom",ID:"Indonesia",IN:"India",IT:"Italy",JP:"Japan",
  KR:"South Korea",MX:"Mexico",NL:"Netherlands",NG:"Nigeria",NZ:"New Zealand",
  PK:"Pakistan",PE:"Peru",PH:"Philippines",PL:"Poland",RU:"Russia",
  SA:"Saudi Arabia",SG:"Singapore",SE:"Sweden",TR:"Turkey",US:"United States",
  VN:"Vietnam",ZA:"South Africa",
};

// "All types" dropdown options — mirrors the same type labels already shown as
// badges in the table's User Type column (getUserTypeLabel), minus Organization.
const USER_TYPE_FILTER_OPTIONS = [
  { key: "all" as const,    label: "All types" },
  { key: "seller" as const, label: "Seller" },
  { key: "vendor" as const, label: "Vendor" },
  { key: "agency" as const, label: "Agency" },
];

const PIE_COLORS = [
  "#5b8ff9","#f7a325","#5ad8a6","#ff6b6b","#9d81ec",
  "#ff9d4d","#3cc8ff","#ff7eb2","#4caf50","#ff5722",
  "#2196f3","#e91e63","#009688","#ff9800","#795548",
  "#607d8b","#673ab7","#03a9f4","#8bc34a","#ffc107",
];

const formatContactNo = (contactNo: string | null | undefined, countryCode: string | null | undefined): string => {
  if (!contactNo) return "-";
  if (!countryCode) return contactNo;
  const phoneCode = PHONE_CODES[String(countryCode).toUpperCase()];
  if (!phoneCode) return contactNo;
  const prefix = `+${phoneCode}`;
  return contactNo.startsWith(prefix) ? contactNo : `${prefix} ${contactNo}`;
};

// ── Types ──────────────────────────────────────────────────────────────────

type SortKey = "created_at" | "pending_reports" | "stripe_status" | "sales_30d";
type SortOrder = "asc" | "desc";
// "autopilot" / "esf" are not plan states: they filter by Autopilot switched on, and by the
// ESF Pro plan (paid to eStore Factory). The server reads them from the same plan_status param.
// "agency_client" lists the clients of live agencies (shown under their agency otherwise).
type PlanStatus = "all" | "active" | "canceling" | "trialing" | "canceled" | "expired" | "autopilot" | "esf" | "agency_client";

interface Filters {
  page: number;
  "per-page": number;
  /** Server-side search: the whole phrase in name, email, phone, campaign or any connected brand. */
  search: string;
  /** Column to sort by — empty string means no explicit sort (default: created_at DESC). */
  sort_by: string;
  sort_order: string;
  /** Stripe status filter — empty string means no filter. */
  plan_status: string;
  /** User type filter — "2" = agencies only, empty = all. */
  user_type: string;
  /** Joining-date range filter — inclusive lower bound, unix seconds as string. Empty = no bound. */
  date_from: string;
  /** Joining-date range filter — inclusive upper bound, unix seconds as string. Empty = no bound. */
  date_to: string;
  /** Acquisition source (users.acq_source); "unknown" = signed up before tracking. Empty = all. */
  source: string;
}

/** YYYY-MM-DD → unix seconds at local midnight (start of day). Empty input returns ''. */
const dateInputToEpochStart = (value: string): string => {
  if (!value) return "";
  const t = new Date(`${value}T00:00:00`).getTime();
  return Number.isNaN(t) ? "" : String(Math.floor(t / 1000));
};

/** YYYY-MM-DD → unix seconds at local end-of-day (23:59:59). Empty input returns ''. */
const dateInputToEpochEnd = (value: string): string => {
  if (!value) return "";
  const t = new Date(`${value}T23:59:59`).getTime();
  return Number.isNaN(t) ? "" : String(Math.floor(t / 1000));
};

/** unix seconds (as string) → YYYY-MM-DD in local time, for hydrating the date-input UI from the URL. */
const epochToDateInput = (epoch: string | null): string => {
  if (!epoch) return "";
  const d = new Date(Number(epoch) * 1000);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// ── Component ──────────────────────────────────────────────────────────────

const ManageUser = () => {
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // The filters live in the URL, and "Login as user" -> back to admin returns to /manage-user
  // with no query string, so they were lost (a selected "Autopilot" card reset). The query is
  // kept per tab in sessionStorage and used when the page opens without one.
  const [startParams] = useState<URLSearchParams>(() => {
    if ([...searchParams.keys()].length) return searchParams;
    try {
      const saved = sessionStorage.getItem(MANAGE_USER_QUERY_KEY);
      if (saved) return new URLSearchParams(saved);
    } catch { /* storage switched off: start from defaults */ }
    return searchParams;
  });
  // The browser-side filters come back with it, only when the query itself was restored.
  const [startLocal] = useState<Partial<LocalFilters> | null>(() =>
    startParams !== searchParams ? readLocalFilters() : null);

  // ── State ----------------------------------------------------------------

  const [loading, setLoading] = useState(false);
  const [isOpenUserModal, setIsOpenUserModal] = useState(false);
  const [isAmsOpen, setIsAmsOpen] = useState(false);
  const [user_list, set_user_list] = useState<any[]>([]);
  const [user_data, set_user_data] = useState<Record<string, unknown>>({});
  const [isSwitching, setIsSwitching] = useState(false);
  const [totalPage, setTotalPage] = useState(0);
  // Global Stripe "collect card at checkout" toggle (null = not yet loaded).
  const [collectCard, setCollectCard] = useState<boolean | null>(null);
  const [cardToggleLoading, setCardToggleLoading] = useState(false);
  // Platform-wide Autopilot switch. null = not loaded yet, which keeps the control
  // disabled rather than showing a confident "Off" it has not actually read.
  const [autopilotEnabled, setAutopilotEnabled] = useState<boolean | null>(null);
  const [autopilotToggleLoading, setAutopilotToggleLoading] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<Record<number, { sp_connected: boolean; ads_connected: boolean; amz_seller_type?: string | null; card_connected?: boolean; brand_name?: string | null } | null>>({});
  const [expandedAgencies, setExpandedAgencies] = useState<Set<number>>(new Set());
  const [agencyClients, setAgencyClients] = useState<Record<number, any[]>>({});
  const [agencyClientsLoading, setAgencyClientsLoading] = useState<Set<number>>(new Set());
  const [connectionStatusLoading, setConnectionStatusLoading] = useState(false);
  const [connectionFilter, setConnectionFilter] = useState<ConnFilter>(() => startLocal?.conn ?? { card: 'all', sp: 'all', ads: 'all' });
  const [openConnFilter, setOpenConnFilter] = useState<'card'|'sp'|'ads'|'source'|null>(null);
  // Which row's Actions "…" menu (Edit/Delete) is open — only one at a time.
  const [openActionMenu, setOpenActionMenu] = useState<number | null>(null);
  // Row whose "Cancel subscription" dialog is open.
  const [cancelTarget, setCancelTarget] = useState<any | null>(null);
  // Joining-date range filter UI state (YYYY-MM-DD, for the <input type="date"> value).
  // The actual filtering happens server-side via all_filters.date_from/date_to (unix seconds).
  const [dateFilter, setDateFilter] = useState<{ from: string; to: string }>(() => ({
    from: epochToDateInput(startParams.get("date_from")),
    to: epochToDateInput(startParams.get("date_to")),
  }));
  const [isUserTypeFilterOpen, setIsUserTypeFilterOpen] = useState(false);
  // Seller vs Vendor is not a backend filter param (both are user_type=3, split only by
  // amz_seller_type) — filtered client-side, same pattern as connection status/date.
  const [sellerTypeFilter, setSellerTypeFilter] = useState<'all' | 'seller' | 'vendor'>(() => startLocal?.sellerType ?? 'all');
  // True whenever a client-side-only filter is active (connection status or
  // seller/vendor split) — these require the full matching dataset to be
  // loaded up front, so pagination is then handled client-side instead.
  // (The joining-date range is filtered server-side, so it does NOT need this.)
  const hasConnFilter = connectionFilter.card !== 'all' || connectionFilter.sp !== 'all' || connectionFilter.ads !== 'all' || sellerTypeFilter !== 'all';
  /** With a connection / seller-vendor filter the list is ready only once the statuses it filters on are in. */
  const listLoading = loading || (hasConnFilter && connectionStatusLoading);
  const hasDateFilter = !!dateFilter.from || !!dateFilter.to;
  const [memberStats, setMemberStats] = useState({
    total: 0,
    active: 0,
    trialing: 0,
    canceling: 0,
    canceled: 0,
    expired: 0,
    agencies: 0,
    agency_clients: 0,
    autopilot: 0,
    esf: 0,
  });
  const [countryStats, setCountryStats] = useState<{ country_code: string; count: number }[]>([]);
  // Signups per acquisition source — the options of the Source filter.
  const [sourceStats, setSourceStats] = useState<{ source: string; count: number }[]>([]);
  const [countryLoading, setCountryLoading] = useState(true);

  // Search input (controlled — drives debounce timer)
  const [searchInput, setSearchInput] = useState(
    () => startParams.get("search") || ""
  );

  // Plan filter UI state (display only)
  const [planStatusFilter, setPlanStatusFilter] = useState<PlanStatus>(
    () => (startParams.get("plan_status") as PlanStatus) || "all"
  );
  // Agency filter UI state (display only)
  const [agencyFilterActive, setAgencyFilterActive] = useState(
    () => startParams.get("user_type") === "2"
  );
  const [isPlanFilterOpen, setIsPlanFilterOpen] = useState(false);

  // Sort UI state (indicators only — actual sort driven by all_filters).
  // Defaults to Date (created_at) descending when no explicit sort is in the URL.
  const [sortState, setSortState] = useState<{
    key: SortKey | null;
    order: SortOrder | null;
  }>(() => {
    const k = (startParams.get("sort_by") as SortKey | null) || "created_at";
    const o = (startParams.get("sort_order") as SortOrder | null) || "desc";
    return { key: k, order: o };
  });

  // The user's chosen page size for on-screen pagination — kept separate from
  // all_filters["per-page"], which gets temporarily bumped to "fetch everything"
  // while a client-side filter (connection/seller-vendor) is active.
  const [pageSizeChoice, setPageSizeChoice] = useState(
    () => startLocal?.pageSize || Number(startParams.get("per_page")) || DefaultPerPage
  );

  // The single source of truth for all API query params
  const [all_filters, set_all_filters] = useState<Filters>(() => ({
    page: Number(startParams.get("page")) || 1,
    "per-page": Number(startParams.get("per_page")) || DefaultPerPage,
    search: startParams.get("search") || "",
    sort_by: startParams.get("sort_by") || "created_at",
    sort_order: startParams.get("sort_order") || "desc",
    plan_status: startParams.get("plan_status") || "",
    user_type: startParams.get("user_type") || "",
    date_from: startParams.get("date_from") || "",
    date_to: startParams.get("date_to") || "",
    source: startParams.get("source") || "",
  }));

  // ── Refs -----------------------------------------------------------------

  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const planFilterRef = useRef<HTMLDivElement | null>(null);
  const userTypeFilterRef = useRef<HTMLDivElement | null>(null);
  const fetchThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFetchAtRef = useRef(0);
  /**
   * Mirror of all_filters kept up-to-date synchronously so debounce/throttle
   * callbacks always read the latest state without stale closures.
   */
  const filtersRef = useRef(all_filters);
  useEffect(() => {
    filtersRef.current = all_filters;
  });

  // ── URL sync -------------------------------------------------------------

  useEffect(() => {
    const params: Record<string, string> = {};
    if (all_filters.page > 1) params.page = String(all_filters.page);
    if (all_filters["per-page"] !== DefaultPerPage)
      params.per_page = String(all_filters["per-page"]);
    if (all_filters.search) params.search = all_filters.search;
    if (all_filters.sort_by) params.sort_by = all_filters.sort_by;
    if (all_filters.sort_order) params.sort_order = all_filters.sort_order;
    if (all_filters.plan_status) params.plan_status = all_filters.plan_status;
    if (all_filters.user_type) params.user_type = all_filters.user_type;
    if (all_filters.date_from) params.date_from = all_filters.date_from;
    if (all_filters.date_to) params.date_to = all_filters.date_to;
    if (all_filters.source) params.source = all_filters.source;
    setSearchParams(params, { replace: true });
    try {
      sessionStorage.setItem(MANAGE_USER_QUERY_KEY, new URLSearchParams(params).toString());
    } catch { /* storage switched off: the URL still holds them */ }
  }, [all_filters]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    try {
      const local: LocalFilters = { conn: connectionFilter, sellerType: sellerTypeFilter, pageSize: pageSizeChoice };
      sessionStorage.setItem(MANAGE_USER_LOCAL_KEY, JSON.stringify(local));
    } catch { /* storage switched off */ }
  }, [connectionFilter, sellerTypeFilter, pageSizeChoice]);

  // ── API helpers ----------------------------------------------------------

  const scrollToTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  // The server answers at most SERVER_PAGE_MAX ids per call, so a full dataset (the
  // connection filters load every user) is asked for in parts. With one call only the
  // first 100 users had a status and the SP / Ads filter showed 28 of 108 accounts.
  const GetConnectionStatus = useCallback(async (users: any[]) => {
    if (!users || users.length === 0) return;
    const ids: number[] = users.map((u: any) => u.id).filter(Boolean);
    if (!ids.length) return;
    const parts: number[][] = [];
    for (let i = 0; i < ids.length; i += SERVER_PAGE_MAX) parts.push(ids.slice(i, i + SERVER_PAGE_MAX));
    setConnectionStatusLoading(true);
    const responses = await Promise.all(parts.map((part) => MakeApiCall(
      `admin/users/connection-status?user_ids=${part.join(',')}`,
      "get",
      null,
      true
    )));
    setConnectionStatusLoading(false);
    const merged: Record<string, unknown> = {};
    let failed = 0;
    for (const response of responses) {
      if (response?.status) Object.assign(merged, (response?.data as any)?.data ?? {});
      else failed++;
    }
    setConnectionStatus(prev => ({ ...prev, ...(merged as any) }));
    if (failed) DisplayNotification("error", "Error", "Connection status could not be loaded for some users. Reload to try again.");
  }, []);

  const toggleAgencyExpand = useCallback(async (agencyId: number) => {
    if (expandedAgencies.has(agencyId)) {
      setExpandedAgencies(prev => { const s = new Set(prev); s.delete(agencyId); return s; });
      return;
    }
    if (agencyClients[agencyId]) {
      setExpandedAgencies(prev => new Set([...prev, agencyId]));
      return;
    }
    setAgencyClientsLoading(prev => new Set([...prev, agencyId]));
    const response = await MakeApiCall(`admin/agency-clients/${agencyId}`, "get", null, true);
    setAgencyClientsLoading(prev => { const s = new Set(prev); s.delete(agencyId); return s; });
    if (response?.status) {
      const clients = (response?.data as any)?.data ?? [];
      setAgencyClients(prev => ({ ...prev, [agencyId]: clients }));
      setExpandedAgencies(prev => new Set([...prev, agencyId]));
      GetConnectionStatus(clients);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  }, [expandedAgencies, agencyClients, GetConnectionStatus]);

  // Only the newest list request may fill the table (paging, search and filters overlap).
  const beginRequest = useLatestRequest();
  const GetUserList = useCallback(async (filters: Filters) => {
    const isLatest = beginRequest();
    setLoading(true);
    // The server caps a page at SERVER_PAGE_MAX rows. The full dataset the client-side
    // filters need (per-page = everyone) is read as several pages and joined.
    const wanted = Number(filters["per-page"]) || DefaultPerPage;
    const fullDataset = wanted > SERVER_PAGE_MAX;
    const pageFilters: Filters = fullDataset ? { ...filters, page: 1, "per-page": SERVER_PAGE_MAX } : filters;
    const response = await MakeApiCall(
      `user${ConvertParams(pageFilters)}`,
      "get",
      null,
      true
    );
    if (!isLatest()) return;
    if (response?.status) {
      let records = (response?.data as any)?.records ?? [];
      const totalCount = (response?.data as any)?.pagination?.totalCount ?? 0;
      if (fullDataset && totalCount > records.length) {
        const pages = Math.ceil(totalCount / SERVER_PAGE_MAX);
        const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => MakeApiCall(
          `user${ConvertParams({ ...pageFilters, page: i + 2 })}`,
          "get",
          null,
          true
        )));
        if (!isLatest()) return;
        const failed = rest.filter((r) => !r?.status).length;
        records = records.concat(...rest.map((r) => (r?.status ? (r?.data as any)?.records ?? [] : [])));
        if (failed) DisplayNotification("error", "Error", "Some users could not be loaded. Reload to try again.");
      }
      setLoading(false);
      setTotalPage(totalCount);
      set_user_list(records);
      const s = (response?.data as any)?.stats;
      if (s) setMemberStats(s);
      GetConnectionStatus(records);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  }, [GetConnectionStatus, beginRequest]);

  /** Calls GetUserList at most once per 300ms to avoid request floods. */
  const throttledGetUserList = useCallback(
    (filters: Filters) => {
      const now = Date.now();
      const elapsed = now - lastFetchAtRef.current;
      const invoke = () => {
        lastFetchAtRef.current = Date.now();
        GetUserList(filters);
      };
      if (elapsed >= 300) {
        invoke();
      } else {
        if (fetchThrottleRef.current) clearTimeout(fetchThrottleRef.current);
        fetchThrottleRef.current = setTimeout(invoke, 300 - elapsed);
      }
    },
    [GetUserList]
  );

  // Initial fetch on mount
  useEffect(() => {
    GetUserList(all_filters);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Stripe card-collection toggle ---------------------------------------

  const GetCardCollection = useCallback(async () => {
    const response = await MakeApiCall(
      "admin/settings/payment-collection",
      "get",
      null,
      true
    );
    if (!response?.status) {
      // Leaving collectCard as null keeps the switch disabled, so say why rather
      // than letting the admin stare at a spinner that never resolves.
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Could not load the card-collection setting"
      );
      return;
    }
    // The controller replies `{ data: { collect_card } }`, and MakeApiCall wraps
    // the body again as `{ status, data }` — so the flag sits at data.data.
    // Reading it one level too shallow yielded undefined → Boolean(undefined) →
    // false, which pinned the switch to Off on every load no matter what was
    // stored. The `?? ` fallback tolerates either envelope depth.
    const body = (response?.data as any) ?? {};
    const value = body?.data?.collect_card ?? body?.collect_card;
    setCollectCard(Boolean(value));
  }, []);

  useEffect(() => {
    GetCardCollection();
  }, [GetCardCollection]);

  // ── Autopilot platform switch -------------------------------------------

  const GetAutopilotSetting = useCallback(async () => {
    const response = await MakeApiCall("admin/settings/autopilot", "get", null, true);
    if (!response?.status) {
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Could not load the Autopilot setting"
      );
      return;
    }
    // Same double-envelope as the card toggle: the controller replies
    // `{ data: { autopilot_enabled } }` and MakeApiCall wraps it again, so the flag
    // sits at data.data. The `??` tolerates either depth.
    const body = (response?.data as any) ?? {};
    const value = body?.data?.autopilot_enabled ?? body?.autopilot_enabled;
    setAutopilotEnabled(Boolean(value));
  }, []);

  useEffect(() => {
    GetAutopilotSetting();
  }, [GetAutopilotSetting]);

  const ToggleAutopilot = async (next: boolean) => {
    setAutopilotToggleLoading(true);
    const response = await MakeApiCall(
      "admin/settings/autopilot",
      "post",
      { autopilot_enabled: next },
      true
    );
    setAutopilotToggleLoading(false);
    if (response?.status) {
      setAutopilotEnabled(next);
      DisplayNotification(
        "success",
        "Saved",
        next
          ? "Autopilot is on. Sellers who have switched it on will be planned for on the weekly cycle."
          : "Autopilot is off platform-wide. No new plans will be generated for anyone."
      );
    } else {
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Could not update the Autopilot setting"
      );
    }
  };

  useEffect(() => {
    MakeApiCall("user/country-stats", "get", null, true).then((res: any) => {
      if (res?.status) setCountryStats(res?.data?.data ?? []);
      else DisplayNotification("error", "Error", res?.message || "Could not load users by country");
      setCountryLoading(false);
    });
    MakeApiCall("user/source-stats", "get", null, true).then((res: any) => {
      if (res?.status) setSourceStats(res?.data?.data ?? []);
      else DisplayNotification("error", "Error", res?.message || "Could not load users by source");
    });
  }, []);

  const ToggleCardCollection = async (next: boolean) => {
    setCardToggleLoading(true);
    const response = await MakeApiCall(
      "admin/settings/payment-collection",
      "post",
      { collect_card: next },
      true
    );
    setCardToggleLoading(false);
    if (response?.status) {
      setCollectCard(next);
      DisplayNotification(
        "success",
        "Saved",
        next
          ? "New signups add a card up front and are charged when their 14-day trial ends."
          : "New signups get a 90-day trial with no card. Accounts lock at trial end until one is added."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const handleExport = () => {
    setExportLoading(true);
    const f = filtersRef.current;
    const params = new URLSearchParams();
    if (f.search)      params.set('search',      f.search);
    if (f.sort_by)     params.set('sort_by',     f.sort_by);
    if (f.sort_order)  params.set('sort_order',  f.sort_order);
    if (f.plan_status) params.set('plan_status', f.plan_status);
    if (f.user_type)   params.set('user_type',   f.user_type);
    if (f.date_from)   params.set('date_from',   f.date_from);
    if (f.date_to)     params.set('date_to',     f.date_to);
    if (f.source)      params.set('source',      f.source);
    const qs = params.toString();
    DownloadCsvUsingApi(`${ENDPOINT}user/export${qs ? `?${qs}` : ''}`, 'users');
    setTimeout(() => setExportLoading(false), 2000);
  };

  // ── Business logic (unchanged) ------------------------------------------

  const SwitchUser = async (id: number) => {
    const response = await MakeApiCall(
      `user/switch-user/${id}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      message.destroy();
      setIsSwitching(false);
      SetUserInformation(contextValue, response?.data);
      if ((response?.data as any)?.user_data?.user_type == 2) {
        GetSubUserList();
      } else {
        navigate("/dashboard");
      }
    } else {
      message.destroy();
      setIsSwitching(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetSubUserList = async () => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall(
      "user/get-all-sub-user",
      "get",
      null,
      true
    );
    if (response?.status) {
      if ((response?.data as any[])?.length > 0) {
        localStorage.setItem("token_type", "");
        localStorage.setItem("sub_user_list", JSON.stringify(response?.data));
        contextValue?.updateCommonUserListVal({
          user_list: JSON.stringify(response?.data),
        });
      } else {
        localStorage.removeItem("sub_user_list");
      }
      // Agencies have no dashboard of their own — land on their client list.
      navigate("/user-accounts");
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // ESF Pro plan: for a customer who paid eStore Factory directly. Converting cancels
  // their Stripe subscription (so the card is never charged) and gives them the
  // unlimited plan; removing it puts them back on Stripe with no plan.
  // A live plan = a paying customer: Paid, Trial, Past due, already ending, or the ESF Pro
  // plan. They get "Cancel subscription"; everyone else gets "Convert to Pro plan".
  const hasLivePlan = (u: any) =>
    !!u?.managed_plan_at || ["active", "trialing", "past_due", "canceling"].includes(u?.stripe_status);

  // Convert: anyone not already paying. A trial gets both actions — converting cancels
  // its Stripe trial, so nothing is ever charged.
  const canConvert = (u: any) => !u?.managed_plan_at && (!hasLivePlan(u) || u?.stripe_status === "trialing");

  /** One account action from the menu: POST, then reload the list. */
  const RunUserAction = async (path: string, body: Record<string, unknown>, loadingText: string) => {
    message.loading(loadingText, 0);
    const response = await MakeApiCall(path, "post", body, true);
    message.destroy();
    if (response?.status) {
      setLoading(true);
      GetUserList(filtersRef.current);
      DisplayNotification("success", "Success", response?.message);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const SetManagedPlan = (id: number, enabled: boolean) =>
    RunUserAction(`admin/users/${id}/managed-plan`, { enabled }, enabled ? "Converting to Pro plan…" : "Removing Pro plan…");

  // The weekly report emails (sales, spend, the AI summary). On by default.
  const weeklyEmailOn = (u: any) => u?.weekly_report_subscribed !== 0;
  const SetWeeklyEmail = (id: number, enabled: boolean) =>
    RunUserAction(`admin/users/${id}/weekly-email`, { enabled }, enabled ? "Turning weekly email on…" : "Stopping weekly email…");

  // Autopilot prompt v2 (goals other than ACoS, rules, levers) is opened per account while it is piloted.
  const autopilotV2On = (u: any) => u?.autopilot_v2_at != null;
  const SetAutopilotV2 = (id: number, enabled: boolean) =>
    RunUserAction(`admin/users/${id}/autopilot-v2`, { enabled }, enabled ? "Opening Autopilot goals…" : "Closing Autopilot goals…");

  const DeleteUser = async (id: number) => {
    const response = await MakeApiCall(`user/${id}`, "delete", null, true);
    if (response?.status) {
      setLoading(true);
      GetUserList(filtersRef.current);
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const SetUserInformation = storeStaffSwitch;

  // ── Pagination -----------------------------------------------------------

  const onPageNo = useCallback(
    (e: number) => {
      if (hasConnFilter) {
        // Full matching dataset is already loaded client-side — just move the
        // on-screen page, no refetch needed.
        set_all_filters({ ...filtersRef.current, page: e });
        scrollToTop();
        return;
      }
      const apiObj: Filters = { ...filtersRef.current, page: e };
      set_all_filters(apiObj);
      throttledGetUserList(apiObj);
      scrollToTop();
    },
    [hasConnFilter, throttledGetUserList, scrollToTop]
  );

  const onPerPage = useCallback(
    (e: number) => {
      setPageSizeChoice(e);
      if (hasConnFilter) {
        set_all_filters({ ...filtersRef.current, page: 1 });
        scrollToTop();
        return;
      }
      const apiObj: Filters = { ...filtersRef.current, page: 1, "per-page": e };
      set_all_filters(apiObj);
      throttledGetUserList(apiObj);
      scrollToTop();
    },
    [hasConnFilter, throttledGetUserList, scrollToTop]
  );

  // ── Debounced search (server-side) ---------------------------------------

  const markSearched = useDebouncedSearch(
    searchInput.trim(),
    () => {
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
        search: searchInput.trim(),
      };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
    },
    400
  );

  // Close plan filter on outside click
  useEffect(() => {
    const onOutsideClick = (event: MouseEvent) => {
      if (
        isPlanFilterOpen &&
        planFilterRef.current &&
        !planFilterRef.current.contains(event.target as Node)
      ) {
        setIsPlanFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [isPlanFilterOpen]);

  // Close "All types" filter on outside click
  useEffect(() => {
    const onOutsideClick = (event: MouseEvent) => {
      if (
        isUserTypeFilterOpen &&
        userTypeFilterRef.current &&
        !userTypeFilterRef.current.contains(event.target as Node)
      ) {
        setIsUserTypeFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [isUserTypeFilterOpen]);

  // Close connection filter dropdowns on outside click
  useEffect(() => {
    if (!openConnFilter) return;
    const onOutsideClick = (event: MouseEvent) => {
      const wraps = document.querySelectorAll('.conn-filter-wrap');
      const inside = Array.from(wraps).some(w => w.contains(event.target as Node));
      if (!inside) setOpenConnFilter(null);
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [openConnFilter]);

  // Close the row Actions "…" menu on outside click
  useEffect(() => {
    if (openActionMenu === null) return;
    const onOutsideClick = (event: MouseEvent) => {
      const wraps = document.querySelectorAll('.action-menu-wrap');
      const inside = Array.from(wraps).some(w => w.contains(event.target as Node));
      // A menu item's Popconfirm renders in a portal on <body>, outside the wrap. Closing
      // the menu on mousedown there unmounts the Popconfirm before the click lands, so
      // its OK button (Convert / Delete) silently did nothing.
      const inPopconfirm = (event.target as Element | null)?.closest?.('.ant-popover');
      if (!inside && !inPopconfirm) setOpenActionMenu(null);
    };
    document.addEventListener("mousedown", onOutsideClick);
    return () => document.removeEventListener("mousedown", onOutsideClick);
  }, [openActionMenu]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (fetchThrottleRef.current) clearTimeout(fetchThrottleRef.current);
    };
  }, []);

  // ── Sort helpers (server-side) -------------------------------------------

  const getSortIndicator = useCallback(
    (key: SortKey) => {
      if (sortState.key !== key || !sortState.order) return "↕";
      return sortState.order === "asc" ? "↑" : "↓";
    },
    [sortState]
  );

  /**
   * Clicking a column flips asc/desc; clicking a different column switches
   * to it (ascending first). There's no "unsorted" state — the list always
   * has an active sort (defaults to Date/created_at descending).
   */
  const onSortToggle = useCallback(
    (key: SortKey) => {
      const newOrder: SortOrder = sortState.key === key && sortState.order === "asc" ? "desc" : "asc";
      setSortState({ key, order: newOrder });
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
        sort_by: key,
        sort_order: newOrder,
      };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
      scrollToTop();
    },
    [sortState, throttledGetUserList, scrollToTop]
  );

  // ── Plan status filter (server-side) ------------------------------------

  const onPlanFilterSelect = useCallback(
    (status: string) => {
      const plan = status === "all" ? "" : status;
      setPlanStatusFilter(status as PlanStatus);
      setIsPlanFilterOpen(false);
      // "Total" also clears the agency + seller/vendor filter (and its full-dataset page size)
      if (status === "all") {
        setAgencyFilterActive(false);
        setSellerTypeFilter("all");
      }

      // "Total" (no plan filter) falls back to the default Date-descending sort
      // instead of clearing sort entirely, so the list always has a stable default order.
      const newSortKey: SortKey | null =
        plan ? "stripe_status" : sortState.key !== "stripe_status" ? sortState.key : "created_at";
      const newSortOrder: SortOrder | null =
        plan ? "asc" : sortState.key !== "stripe_status" ? sortState.order : "desc";

      setSortState({ key: newSortKey, order: newSortOrder });
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
        "per-page": status === "all" ? DefaultPerPage : filtersRef.current["per-page"],
        plan_status: plan,
        sort_by: newSortKey ?? "",
        sort_order: newSortOrder ?? "",
        // "all" also clears agency filter
        user_type: status === "all" ? "" : filtersRef.current.user_type,
      };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
      scrollToTop();
    },
    [sortState, throttledGetUserList, scrollToTop]
  );

  // Opens the native date picker on click anywhere in the field, not just the tiny calendar icon.
  const openDatePicker = useCallback((e: React.MouseEvent<HTMLInputElement>) => {
    const el = e.currentTarget as HTMLInputElement & { showPicker?: () => void };
    try {
      el.showPicker?.();
    } catch {
      // showPicker() throws if the input isn't connected/focused yet in some browsers — ignore.
    }
  }, []);

  // ── Connection / date / type filter helpers ──────────────────────────────

  // Loads every matching user (instead of one page) so client-side filters
  // (connection status, seller/vendor split) can see the full result set.
  const loadFullDatasetForClientFilter = useCallback((overrides?: Partial<Filters>) => {
    const allFilters: Filters = { ...filtersRef.current, ...overrides, page: 1, 'per-page': Math.max(memberStats.total || 100, 100) };
    set_all_filters(allFilters);
    GetUserList(allFilters);
  }, [memberStats.total, GetUserList]);

  // "All types" dropdown. Agency uses the existing server-side user_type param.
  // Seller/Vendor are both user_type=3 server-side — split client-side by amz_seller_type.
  const onUserTypeFilterSelect = useCallback((key: 'all' | 'seller' | 'vendor' | 'agency') => {
    setIsUserTypeFilterOpen(false);
    setAgencyFilterActive(key === "agency");
    setSellerTypeFilter(key === "seller" ? "seller" : key === "vendor" ? "vendor" : "all");
    const userTypeParam = key === "agency" ? "2" : (key === "seller" || key === "vendor") ? "3" : "";
    if (key === "seller" || key === "vendor") {
      loadFullDatasetForClientFilter({ user_type: userTypeParam });
    } else {
      const nextFilters: Filters = { ...filtersRef.current, page: 1, "per-page": DefaultPerPage, user_type: userTypeParam };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
    }
    scrollToTop();
  }, [throttledGetUserList, scrollToTop, loadFullDatasetForClientFilter]);

  // Agency stat pill toggle — delegates to the same handler as the dropdown so
  // sellerTypeFilter/pagination stay in sync no matter which control was used.
  const onAgencyFilterSelect = useCallback(() => {
    onUserTypeFilterSelect(agencyFilterActive ? "all" : "agency");
  }, [agencyFilterActive, onUserTypeFilterSelect]);

  const applyConnectionFilter = useCallback((key: 'card'|'sp'|'ads', val: 'all'|'yes'|'no') => {
    const newFilter = { ...connectionFilter, [key]: val };
    setConnectionFilter(newFilter);
    setOpenConnFilter(null);
    const active = newFilter.card !== 'all' || newFilter.sp !== 'all' || newFilter.ads !== 'all' || sellerTypeFilter !== 'all';
    if (active) loadFullDatasetForClientFilter();
  }, [connectionFilter, sellerTypeFilter, loadFullDatasetForClientFilter]);

  // Joining-date range filter — applied server-side (all_filters.date_from/date_to),
  // so it scales past the page-size cap instead of needing the full dataset client-side.
  const applyDateFilter = useCallback((key: 'from'|'to', value: string) => {
    const newDateFilter = { ...dateFilter, [key]: value };
    setDateFilter(newDateFilter);
    const dateFrom = dateInputToEpochStart(newDateFilter.from);
    const dateTo = dateInputToEpochEnd(newDateFilter.to);
    if (hasConnFilter) {
      // A connection/seller-vendor filter is also active — it still needs the
      // full matching dataset loaded, now narrowed server-side by this date range too.
      loadFullDatasetForClientFilter({ date_from: dateFrom, date_to: dateTo });
    } else {
      const nextFilters: Filters = { ...filtersRef.current, page: 1, date_from: dateFrom, date_to: dateTo };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
    }
    scrollToTop();
  }, [dateFilter, hasConnFilter, loadFullDatasetForClientFilter, throttledGetUserList, scrollToTop]);

  // Acquisition-source filter — server-side, like the date range.
  const applySourceFilter = useCallback((source: string) => {
    setOpenConnFilter(null);
    if (hasConnFilter) {
      loadFullDatasetForClientFilter({ source });
    } else {
      const nextFilters: Filters = { ...filtersRef.current, page: 1, source };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
    }
    scrollToTop();
  }, [hasConnFilter, loadFullDatasetForClientFilter, throttledGetUserList, scrollToTop]);

  const clearConnectionFilter = useCallback(() => {
    setConnectionFilter({ card: 'all', sp: 'all', ads: 'all' });
    setDateFilter({ from: '', to: '' });
    const wasSellerTypeActive = sellerTypeFilter !== 'all';
    setSellerTypeFilter('all');
    const normalFilters: Filters = {
      ...filtersRef.current,
      page: 1,
      'per-page': pageSizeChoice,
      date_from: '',
      date_to: '',
      source: '',
      user_type: wasSellerTypeActive ? '' : filtersRef.current.user_type,
    };
    set_all_filters(normalFilters);
    GetUserList(normalFilters);
  }, [GetUserList, sellerTypeFilter, pageSizeChoice]);

  // ── Display helpers -------------------------------------------------------

  // Derives User Type label: agencies by user_type, sellers/vendors by amz_seller_type
  const getUserTypeLabel = useCallback((userType: any, amzSellerType?: string | null) => {
    if (String(userType) === "2") return { label: "Agency",   cls: "badge-light-info" };
    if (String(userType) === "4") return { label: "Organization", cls: "badge-light-primary" };
    const t = (amzSellerType ?? "").toLowerCase();
    if (t === "vendor")  return { label: "Vendor", cls: "badge-light-warning" };
    if (t === "seller")  return { label: "Seller", cls: "badge-light-primary" };
    return null;
  }, []);

  const PLAN_STATUS_MAP: Record<string, { label: string; dot: string; bg: string; color: string }> = {
    active:             { label: "Paid",     dot: "●", bg: "rgba(34,197,94,.15)",   color: "#22c55e" },
    trialing:           { label: "Trial",    dot: "●", bg: "rgba(251,191,36,.15)",  color: "#f59e0b" },
    canceling:          { label: "Cancel",   dot: "○", bg: "rgba(239,68,68,.12)",   color: "#ef4444" },
    canceled:           { label: "Cancel",   dot: "○", bg: "rgba(239,68,68,.12)",   color: "#ef4444" },
    inactive:           { label: "Cancel",   dot: "○", bg: "rgba(239,68,68,.12)",   color: "#ef4444" },
    // Stripe pauses a subscription when a trial ends with no card on file —
    // the account is locked until one is added.
    paused:             { label: "Paused",   dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
    past_due:           { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
    incomplete_expired: { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
    unpaid:             { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
  };

  // Icon-only connected/not-connected indicator for the SPAPI / ADS / CARD columns.
  // Sales (30d) · Products, shown under the brand name. Precomputed server-side every few
  // hours, never fetched per row. A multi-marketplace seller shows their highest-selling
  // marketplace (its flag), with that marketplace's product count.
  const renderSales = (u: any) => {
    // No live SP-API connection (never connected, or disconnected since): nothing to show.
    if (u?.sales_30d == null && u?.products_count == null) {
      return <span style={{ fontSize: 11, color: "var(--color-text-muted, #888)", marginTop: 2 }}>-</span>;
    }
    const amount = Number(u?.sales_30d ?? 0);
    let sales: string;
    try {
      sales = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency: u?.sales_30d_currency || "USD",
        maximumFractionDigits: 0,
      }).format(amount);
    } catch {
      sales = Math.round(amount).toLocaleString();
    }
    const mp = u?.sales_30d_marketplace_id;
    const products = Number(u?.products_count ?? 0);
    return (
      <Tooltip
        title={
          u?.sales_snapshot_at
            ? `Last 30 days · ${configMarketplaceObj[mp as keyof typeof configMarketplaceObj] ?? mp ?? ""} · updated ${moment(u.sales_snapshot_at * 1000).fromNow()}`
            : undefined
        }
      >
        <span
          className="d-inline-flex align-items-center gap-1"
          style={{ fontSize: 11, color: "var(--color-text-muted, #888)", marginTop: 2 }}
        >
          {mp && (
            <img
              src={`/assets/media/domainImage/${mp}.png`}
              alt=""
              style={{ width: 13, height: 13, objectFit: "contain" }}
              onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
            />
          )}
          <strong style={{ color: "var(--color-text-primary)" }}>{sales}</strong>
          <span>· {products.toLocaleString()} product{products === 1 ? "" : "s"}</span>
        </span>
      </Tooltip>
    );
  };

  const renderConnIcon = (userId: number, field: 'card_connected' | 'sp_connected' | 'ads_connected') => {
    if (connectionStatusLoading) {
      return <span className="conn-icon-skeleton" />;
    }
    const status = connectionStatus[userId];
    if (!status) return <span className="text-muted" style={{ fontSize: 12 }}>-</span>;
    const connected = !!status[field];
    return connected ? (
      <i className="ki-duotone ki-check-circle fs-1" style={{ color: "#22c55e" }} title="Connected">
        <span className="path1" /><span className="path2" /><span className="path3" />
      </i>
    ) : (
      <i className="ki-duotone ki-cross-circle fs-1" style={{ color: "#ef4444" }} title="Not connected">
        <span className="path1" /><span className="path2" /><span className="path3" /><span className="path4" />
      </i>
    );
  };

  // Client-side filter by connection status + seller/vendor split
  // (only affects currently loaded page unless a full-dataset load was triggered).
  // The joining-date range is already applied server-side, so user_list only ever
  // contains rows matching it — nothing further to do here for dates.
  const displayedUsers = useMemo(() => {
    const { card, sp, ads } = connectionFilter;
    if (card === 'all' && sp === 'all' && ads === 'all' && sellerTypeFilter === 'all') return user_list;
    return user_list.filter((d: any) => {
      const cs = connectionStatus[d?.id];
      // No status yet (still loading, or its part failed): it cannot be said to match. Letting
      // it through showed every user (438) in the count and pages until the statuses arrived.
      if (!cs) return false;
      if (card !== 'all' && (card === 'yes') !== !!cs.card_connected) return false;
      if (sp   !== 'all' && (sp   === 'yes') !== cs.sp_connected)      return false;
      if (ads  !== 'all' && (ads  === 'yes') !== cs.ads_connected)     return false;
      if (sellerTypeFilter !== 'all') {
        const isVendor = (cs?.amz_seller_type ?? '').toLowerCase() === 'vendor';
        if (sellerTypeFilter === 'vendor' && !isVendor) return false;
        if (sellerTypeFilter === 'seller' && isVendor)  return false;
      }
      return true;
    });
  }, [user_list, connectionStatus, connectionFilter, sellerTypeFilter]);

  // When a client-side filter is active, displayedUsers holds the FULL matching
  // set (fetched all at once) — paginate it here for display. Otherwise the
  // list is already server-paginated to all_filters["per-page"] size.
  const pagedUsers = useMemo(() => {
    if (!hasConnFilter) return displayedUsers;
    const start = (all_filters.page - 1) * pageSizeChoice;
    return displayedUsers.slice(start, start + pageSizeChoice);
  }, [displayedUsers, hasConnFilter, all_filters.page, pageSizeChoice]);

  // ── Render ----------------------------------------------------------------

  return (
    <>
      <Wrapper>
        <div className="container-fluid" id="kt_content_container">
          {/* ── Toolbar row ──────────────────────────────────────────── */}
          <div className="row g-5 mb-5 manage-user-toolbar align-items-stretch">
            {/* Search + filters + stats */}
            <div className="col-md-6 col-xl-6">
              <div className="card h-100">
                <div className="card-body py-3 px-4 d-flex flex-column gap-3">
                  {/* Search + Export */}
                  <div className="d-flex align-items-center gap-2">
                    <Input
                      style={{ flex: 1 }}
                      prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-1" />}
                      className="form-control form-control-solid manage-user-search"
                      placeholder="Search name, email, brand…"
                      size="large"
                      value={searchInput}
                      onChange={(e) => setSearchInput((e.target.value || "").replace(/\s+/g, " "))}
                      onPressEnter={(e) => {
                        const entered = ((e.target as HTMLInputElement).value || "").trim();
                        // Searched now: the pending debounce must not repeat it.
                        markSearched(entered);
                        setSearchInput(entered);
                        const nextFilters: Filters = { ...filtersRef.current, page: 1, search: entered };
                        set_all_filters(nextFilters);
                        throttledGetUserList(nextFilters);
                        scrollToTop();
                      }}
                    />
                    <Tooltip title={exportLoading ? 'Exporting…' : 'Export current view as CSV (respects active search, filters, and sort)'}>
                      <button
                        type="button"
                        className="export-icon-btn"
                        aria-label="Export CSV"
                        disabled={exportLoading}
                        onClick={handleExport}
                      >
                        <i className={`ki-outline ${exportLoading ? 'ki-loading' : 'ki-exit-down'} fs-3`} />
                      </button>
                    </Tooltip>
                  </div>

                  {/* Admin switches + stream link, side by side in one row (wraps when narrow) */}
                  <div className="d-flex flex-wrap align-items-center justify-content-between" style={{ columnGap: 16, rowGap: 8 }}>
                  {/* Collect-card-at-checkout toggle (admin-only operational switch, kept as-is) */}
                  <Tooltip title="When ON, checkout collects a card up front and gives a 14-day free trial, then charges automatically when it ends. When OFF, new signups get a 90-day free trial with no card, and their account is locked when it ends unless they add one.">
                    <div className="d-flex align-items-center gap-2">
                      <span className="fw-semibold fs-8 text-gray-700">Collect card at checkout</span>
                      <Switch
                        size="small"
                        checked={collectCard ?? false}
                        loading={cardToggleLoading || collectCard === null}
                        disabled={collectCard === null}
                        checkedChildren="On"
                        unCheckedChildren="Off"
                        onChange={ToggleCardCollection}
                      />
                    </div>
                  </Tooltip>

                  {/* Autopilot platform switch. Off by default: Autopilot spends real ad
                      budget unattended, so turning it on must be a deliberate act, never
                      the side effect of a deploy. Takes effect on the next planning tick,
                      the value is read fresh each time, never cached. */}
                  <Tooltip title="Master switch for Autopilot across every account. When OFF, no plans are generated for anyone, whatever an individual seller has configured. Turning it ON only affects sellers who have switched Autopilot on themselves, and, while AUTOPILOT_ALLOWED_USER_IDS is set, only the accounts on that list.">
                    <div className="d-flex align-items-center gap-2">
                      <span className="fw-semibold fs-8 text-gray-700">Autopilot (all accounts)</span>
                      <Switch
                        size="small"
                        checked={autopilotEnabled ?? false}
                        loading={autopilotToggleLoading || autopilotEnabled === null}
                        disabled={autopilotEnabled === null}
                        checkedChildren="On"
                        unCheckedChildren="Off"
                        onChange={ToggleAutopilot}
                      />
                    </div>
                  </Tooltip>

                  <Tooltip title="Hourly data feed for the day-parting autopilot: subscriptions, status and last data received.">
                    <span
                      className="fw-semibold fs-8 text-primary"
                      style={{ cursor: "pointer" }}
                      onClick={() => setIsAmsOpen(true)}
                    >
                      Marketing Stream subscriptions
                    </span>
                  </Tooltip>

                  {/* Google Drive copy of every weekly seller email */}
                  <GoogleDriveConnect />
                  </div>

                  {/* Filter rows: All types (own row) / joining-date range (own row) / SP-API + Ads-API (own row) */}
                  <div className="manage-user-filter-row">
                    {/* Row 1 — All types */}
                    <div className="filter-row-line">
                      <div className="filter-dd-wrap filter-dd-wrap-flex" ref={userTypeFilterRef}>
                        <button
                          type="button"
                          className="filter-dd-btn filter-dd-btn-flex"
                          onClick={() => setIsUserTypeFilterOpen((s) => !s)}
                          aria-haspopup="menu"
                          aria-expanded={isUserTypeFilterOpen}
                        >
                          {all_filters.user_type === "2" ? "Agency"
                            : sellerTypeFilter === "vendor" ? "Vendor"
                            : sellerTypeFilter === "seller" ? "Seller"
                            : "All types"}
                          <span className="filter-dd-caret">▾</span>
                        </button>
                        {isUserTypeFilterOpen && (
                          <div className="plan-filter-dropdown" role="menu">
                            {USER_TYPE_FILTER_OPTIONS.map((opt) => {
                              const isActive = opt.key === "agency" ? all_filters.user_type === "2"
                                : opt.key === "seller" ? sellerTypeFilter === "seller"
                                : opt.key === "vendor" ? sellerTypeFilter === "vendor"
                                : all_filters.user_type === "" && sellerTypeFilter === "all";
                              return (
                                <button
                                  type="button"
                                  key={opt.key}
                                  className={`plan-filter-option${isActive ? " active" : ""}`}
                                  onClick={() => onUserTypeFilterSelect(opt.key)}
                                >
                                  {opt.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Row 2 — Joining date range (server-side) */}
                    <div className="filter-row-line">
                      <input
                        type="date"
                        className="filter-date-input filter-date-input-flex"
                        value={dateFilter.from}
                        max={dateFilter.to || undefined}
                        onChange={(e) => applyDateFilter('from', e.target.value)}
                        onClick={openDatePicker}
                      />
                      <span className="filter-date-sep">to</span>
                      <input
                        type="date"
                        className="filter-date-input filter-date-input-flex"
                        value={dateFilter.to}
                        min={dateFilter.from || undefined}
                        onChange={(e) => applyDateFilter('to', e.target.value)}
                        onClick={openDatePicker}
                      />
                    </div>

                    {/* Row 2b — Acquisition source (server-side) */}
                    <div className="filter-row-line">
                      <div className="conn-filter-wrap filter-dd-wrap filter-dd-wrap-flex">
                        <button
                          type="button"
                          className="filter-dd-btn filter-dd-btn-flex"
                          onClick={() => setOpenConnFilter((p) => (p === 'source' ? null : 'source'))}
                          aria-haspopup="menu"
                          aria-expanded={openConnFilter === 'source'}
                        >
                          {all_filters.source ? `Source: ${all_filters.source === 'unknown' ? 'Unknown' : all_filters.source}` : "All sources"}
                          <span className="filter-dd-caret">▾</span>
                        </button>
                        {openConnFilter === 'source' && (
                          <div className="plan-filter-dropdown" role="menu">
                            <button
                              type="button"
                              className={`plan-filter-option${!all_filters.source ? " active" : ""}`}
                              onClick={() => applySourceFilter('')}
                            >
                              All sources
                            </button>
                            {sourceStats.map((s) => (
                              <button
                                type="button"
                                key={s.source}
                                className={`plan-filter-option${all_filters.source === s.source ? " active" : ""}`}
                                onClick={() => applySourceFilter(s.source)}
                                title={s.source === 'unknown' ? 'Signed up before source tracking existed' : undefined}
                              >
                                {s.source === 'unknown' ? 'Unknown' : s.source} ({s.count})
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Row 3 — All SP-API / All Ads API */}
                    <div className="filter-row-line">
                      <div className="conn-filter-wrap filter-dd-wrap filter-dd-wrap-flex">
                        <button
                          type="button"
                          className="filter-dd-btn filter-dd-btn-flex"
                          onClick={() => setOpenConnFilter((p) => (p === 'sp' ? null : 'sp'))}
                          aria-haspopup="menu"
                          aria-expanded={openConnFilter === 'sp'}
                        >
                          {connectionFilter.sp === 'all' ? "All SP-API" : connectionFilter.sp === 'yes' ? "SP-API: Connected" : "SP-API: Not connected"}
                          <span className="filter-dd-caret">▾</span>
                        </button>
                        {openConnFilter === 'sp' && (
                          <div className="plan-filter-dropdown" role="menu">
                            {(['all', 'yes', 'no'] as const).map((v) => (
                              <button
                                type="button"
                                key={v}
                                className={`plan-filter-option${connectionFilter.sp === v ? " active" : ""}`}
                                onClick={() => applyConnectionFilter('sp', v)}
                              >
                                {v === 'all' ? 'All SP-API' : v === 'yes' ? <span style={{ color: '#22c55e' }}>● Connected</span> : <span style={{ color: '#9ca3af' }}>○ Not connected</span>}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="conn-filter-wrap filter-dd-wrap filter-dd-wrap-flex">
                        <button
                          type="button"
                          className="filter-dd-btn filter-dd-btn-flex"
                          onClick={() => setOpenConnFilter((p) => (p === 'ads' ? null : 'ads'))}
                          aria-haspopup="menu"
                          aria-expanded={openConnFilter === 'ads'}
                        >
                          {connectionFilter.ads === 'all' ? "All Ads API" : connectionFilter.ads === 'yes' ? "Ads API: Connected" : "Ads API: Not connected"}
                          <span className="filter-dd-caret">▾</span>
                        </button>
                        {openConnFilter === 'ads' && (
                          <div className="plan-filter-dropdown" role="menu">
                            {(['all', 'yes', 'no'] as const).map((v) => (
                              <button
                                type="button"
                                key={v}
                                className={`plan-filter-option${connectionFilter.ads === v ? " active" : ""}`}
                                onClick={() => applyConnectionFilter('ads', v)}
                              >
                                {v === 'all' ? 'All Ads API' : v === 'yes' ? <span style={{ color: '#22c55e' }}>● Connected</span> : <span style={{ color: '#9ca3af' }}>○ Not connected</span>}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {(hasConnFilter || hasDateFilter) && (
                      <button type="button" className="filter-clear-link" onClick={clearConnectionFilter}>
                        Clear filters
                      </button>
                    )}
                  </div>

                  {/* Stats */}
                  <div className="stat-pill-grid">
                    <button type="button" className={`stat-pill total${planStatusFilter === "all" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect("all")} title="Show all members">
                      <span className="stat-pill-label">Total</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.total}</span>
                    </button>
                    <button type="button" className={`stat-pill active${planStatusFilter === "active" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect("active")} title="Paying customers: active plan with a card on file or a payment in Stripe. Excludes agency clients and ESF Pro.">
                      <span className="stat-pill-label">Paid</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.active}</span>
                    </button>
                    <button type="button" className={`stat-pill trialing${planStatusFilter === "trialing" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect("trialing")} title="Filter by Trial">
                      <span className="stat-pill-label">Trial</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.trialing}</span>
                    </button>
                    <button type="button" className={`stat-pill expired${planStatusFilter === "expired" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect("expired")} title="Filter by Expired, plan lapsed due to non-payment">
                      <span className="stat-pill-label">Expired</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.expired ?? 0}</span>
                    </button>
                    <button type="button" className={`stat-pill canceling${planStatusFilter === "canceling" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect("canceling")} title="Filter by Cancel">
                      <span className="stat-pill-label">Cancelled</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.canceling + memberStats.canceled}</span>
                    </button>
                    <button type="button" className={`stat-pill agency${agencyFilterActive ? " stat-pill-active" : ""}`} onClick={onAgencyFilterSelect} title="Filter by Agency users">
                      <span className="stat-pill-label">Agency</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.agencies}</span>
                    </button>
                    <button type="button" className={`stat-pill agency${planStatusFilter === "agency_client" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect(planStatusFilter === "agency_client" ? "all" : "agency_client")} title="Clients of an agency: the agency pays, so they are not counted under Paid">
                      <span className="stat-pill-label">Agency clients</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.agency_clients ?? 0}</span>
                    </button>
                    <button type="button" className={`stat-pill autopilot${planStatusFilter === "autopilot" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect(planStatusFilter === "autopilot" ? "all" : "autopilot")} title="Accounts that have set up Autopilot and switched it on">
                      <span className="stat-pill-label">Autopilot</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.autopilot ?? 0}</span>
                    </button>
                    <button type="button" className={`stat-pill esf${planStatusFilter === "esf" ? " stat-pill-active" : ""}`} onClick={() => onPlanFilterSelect(planStatusFilter === "esf" ? "all" : "esf")} title="ESF clients: on the Pro plan paid to eStore Factory (★ Pro (ESF))">
                      <span className="stat-pill-label">ESF client</span>
                      <span className="stat-pill-value">{loading ? "…" : memberStats.esf ?? 0}</span>
                    </button>
                  </div>

                  {/* Showing text */}
                  <div className="filter-showing-text">
                    {hasConnFilter
                      ? (listLoading ? "Checking connections..." : `Showing ${displayedUsers.length} of ${totalPage} users`)
                      : `Showing all ${totalPage} users`}
                  </div>
                </div>
              </div>
            </div>

            {/* Users by Country donut chart */}
            <div className="col-md-6 col-xl-6">
              <div className="card h-100">
                <div className="card-body py-3 px-3 d-flex flex-column">
                  <div className="d-flex align-items-center justify-content-between mb-2">
                    <div className="country-chart-title">Users by Country</div>
                    {!countryLoading && Array.isArray(countryStats) && countryStats.length > 0 && (
                      <span className="country-total-badge">
                        {countryStats.reduce((s: number, r: { count: number }) => s + r.count, 0)} users
                      </span>
                    )}
                  </div>
                  {countryLoading ? (
                    <div className="d-flex align-items-center justify-content-center" style={{ flex: 1, minHeight: 200 }}>
                      <span style={{ color: "var(--color-text-muted)", fontSize: 12 }}>Loading…</span>
                    </div>
                  ) : !Array.isArray(countryStats) || countryStats.length === 0 ? (
                    <div className="d-flex align-items-center justify-content-center" style={{ flex: 1, minHeight: 200 }}>
                      <span style={{ color: "var(--color-text-muted)", fontSize: 12 }}>No country data</span>
                    </div>
                  ) : (() => {
                    const top = countryStats.slice(0, 15);
                    const otherCount = countryStats.slice(15).reduce((s: number, r: { count: number }) => s + r.count, 0);
                    const series = [...top.map((r: { count: number }) => r.count), ...(otherCount > 0 ? [otherCount] : [])];
                    const labels = [
                      ...top.map((r: { country_code: string }) => r.country_code),
                      ...(otherCount > 0 ? ["Other"] : []),
                    ];
                    const total = series.reduce((s, v) => s + v, 0);
                    return (
                      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 20, flex: 1, minHeight: 0 }}>
                        {/* Donut — with centered total */}
                        <div className="country-donut-wrap">
                          <ReactApexChart
                            type="donut"
                            width={260}
                            height={260}
                            series={series}
                            options={{
                              labels,
                              colors: PIE_COLORS,
                              chart: { background: "transparent", toolbar: { show: false }, sparkline: { enabled: true } },
                              plotOptions: { pie: { donut: { size: "72%" } } },
                              dataLabels: { enabled: false },
                              legend: { show: false },
                              stroke: { width: 2, colors: ["var(--color-surface)"] },
                              tooltip: {
                                theme: "dark",
                                y: {
                                  formatter: (val: number) => `${val} users`,
                                  title: { formatter: (name: string) => COUNTRY_NAMES[name] ?? name },
                                },
                              },
                              theme: { mode: "dark" },
                              responsive: [
                                { breakpoint: 1200, options: { chart: { width: 190, height: 190 } } },
                                { breakpoint: 480,  options: { chart: { width: 150, height: 150 } } },
                              ],
                            }}
                          />
                          <div className="country-donut-center">{total}</div>
                        </div>
                        {/* Single-column, scrollable country legend — right */}
                        <div className="country-legend-col">
                          {labels.map((code, i) => (
                            <div key={code} className="country-legend-row">
                              <span className="country-legend-dot" style={{ background: PIE_COLORS[i % PIE_COLORS.length] }} />
                              <span className="country-legend-code">{code}</span>
                              <span className="country-legend-count">{series[i]}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>

          {/* ── Table card ───────────────────────────────────────────── */}
          <div className="row gy-5 g-xl-5">
            <div className="col-xxl-12">
              <div className="card card-xxl-stretch mb-5 mb-xl-8 manage-user-card">
                <div className="card-body py-2 manage-user-card-body">
                  <div className="main-box clearfix manage-user-mainbox">
                    {/* ── Scrollable table area ─────────────────────── */}
                    <div
                      className="table-responsive manage-user-scroll-area"
                      ref={tableScrollRef}
                    >
                      <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d manage-user-table">
                        <thead>
                          <tr className="fw-bolder bg-gray-300 manage-user-head-row">
                            <th className="min-w-200px">User</th>
                            <th className="min-w-125px">User Type</th>
                            <th
                              className="min-w-160px sortable-col"
                              data-active={sortState.key === "sales_30d" ? "true" : "false"}
                              onClick={() => onSortToggle("sales_30d")}
                              title="Sort by last 30 days sales"
                            >
                              Brand / Sales (30d){" "}
                              <span className="sort-indicator">
                                {getSortIndicator("sales_30d")}
                              </span>
                            </th>
                            <th className="min-w-160px">
                              <div
                                className="plan-filter-wrap"
                                ref={planFilterRef}
                              >
                                <button
                                  type="button"
                                  className="plan-filter-btn"
                                  onClick={() =>
                                    setIsPlanFilterOpen((s) => !s)
                                  }
                                  aria-haspopup="menu"
                                  aria-expanded={isPlanFilterOpen}
                                >
                                  Status
                                  {planStatusFilter !== "all" && (
                                    <span
                                      style={{
                                        marginLeft: 4,
                                        fontWeight: 400,
                                        opacity: 0.75,
                                      }}
                                    >
                                      ({PLAN_STATUS_MAP[planStatusFilter]?.label ?? ({ autopilot: "Autopilot", esf: "ESF client", agency_client: "Agency clients" } as Record<string, string>)[planStatusFilter] ?? planStatusFilter})
                                    </span>
                                  )}{" "}
                                  <span className="sort-indicator">
                                    {getSortIndicator("stripe_status")}
                                  </span>
                                </button>
                                {isPlanFilterOpen && (
                                  <div
                                    className="plan-filter-dropdown"
                                    role="menu"
                                  >
                                    {(
                                      [
                                        { key: "all",       label: "All",     dot: "",  bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
                                        { key: "active",    label: "Paid",    dot: "●", bg: "rgba(34,197,94,.15)",   color: "#22c55e" },
                                        { key: "trialing",  label: "Trial",   dot: "●", bg: "rgba(251,191,36,.15)",  color: "#f59e0b" },
                                        { key: "canceling", label: "Cancel",  dot: "○", bg: "rgba(239,68,68,.12)",   color: "#ef4444" },
                                        { key: "expired",   label: "Expired", dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
                                        { key: "agency_client", label: "Agency client", dot: "●", bg: "rgba(99,102,241,.12)", color: "#6366f1" },
                                      ] as const
                                    ).map((item) => (
                                      <button
                                        type="button"
                                        key={item.key}
                                        className={`plan-filter-option ${planStatusFilter === item.key ? "active" : ""}`}
                                        onClick={() => onPlanFilterSelect(item.key)}
                                      >
                                        <span className="badge" style={{ background: item.bg, color: item.color, fontWeight: 600, fontSize: 12 }}>
                                          {item.dot}{item.dot ? " " : ""}{item.label}
                                        </span>
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </th>
                            {(['sp', 'ads', 'card'] as const).map(col => {
                              const label = col === 'sp' ? 'SPAPI' : col === 'ads' ? 'ADS' : 'Card';
                              const active = connectionFilter[col] !== 'all';
                              return (
                                <th key={col} className="min-w-100px text-center">
                                  <div className="conn-filter-wrap" style={{ display: 'inline-flex', alignItems: 'center', position: 'relative', gap: 4 }}>
                                    <button type="button"
                                      className={`plan-filter-btn conn-filter-btn${active ? ' conn-filter-active' : ''}`}
                                      onClick={() => setOpenConnFilter(p => p === col ? null : col)}
                                      title={`Filter by ${label}`}
                                    >
                                      {label}
                                      <svg className="conn-filter-icon" width="11" height="11" viewBox="0 0 16 16" fill="currentColor" style={{ marginLeft: 5, opacity: active ? 1 : 0.45, flexShrink: 0 }}>
                                        <path d="M6 10.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 0 1h-3a.5.5 0 0 1-.5-.5zm-2-3a.5.5 0 0 1 .5-.5h7a.5.5 0 0 1 0 1h-7a.5.5 0 0 1-.5-.5zm-2-3a.5.5 0 0 1 .5-.5h11a.5.5 0 0 1 0 1h-11a.5.5 0 0 1-.5-.5z"/>
                                      </svg>
                                      {active && (
                                        <span className="conn-filter-indicator">{connectionFilter[col] === 'yes' ? ' ●' : ' ○'}</span>
                                      )}
                                    </button>
                                    {openConnFilter === col && (
                                      <div className="plan-filter-dropdown" role="menu">
                                        {(['all', 'yes', 'no'] as const).map(v => (
                                          <button type="button" key={v}
                                            className={`plan-filter-option${connectionFilter[col] === v ? ' active' : ''}`}
                                            onClick={() => applyConnectionFilter(col, v)}
                                          >
                                            {v === 'all' ? 'All'
                                              : v === 'yes' ? <span style={{ color: '#22c55e' }}>● Connected</span>
                                              : <span style={{ color: '#9ca3af' }}>○ Not Connected</span>}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </th>
                              );
                            })}
                            <th
                              className="min-w-110px sortable-col reports-col"
                              data-active={
                                sortState.key === "pending_reports"
                                  ? "true"
                                  : "false"
                              }
                              onClick={() => onSortToggle("pending_reports")}
                            >
                              Reports{" "}
                              <span className="sort-indicator">
                                {getSortIndicator("pending_reports")}
                              </span>
                            </th>
                            <th
                              className="min-w-150px sortable-col date-col"
                              data-active={
                                sortState.key === "created_at"
                                  ? "true"
                                  : "false"
                              }
                              onClick={() => onSortToggle("created_at")}
                            >
                              Date{" "}
                              <span className="sort-indicator">
                                {getSortIndicator("created_at")}
                              </span>
                            </th>
                            <th className="min-w-100px text-center">Actions</th>
                          </tr>
                        </thead>

                        <tbody>
                          {listLoading ? (
                            getTableLoading(10)
                          ) : pagedUsers?.length > 0 ? (
                            pagedUsers.map((d: any, i: number) => (
                              <React.Fragment key={d?.id ?? `${d?.email}-${i}`}>
                              <tr
                                className="bg-light text-gray-800 manage-user-row"
                              >
                                {/* User */}
                                <td className="bdr-left-user">
                                  <div className="d-flex align-items-center">
                                    {d?.user_type === 2 && (
                                      <span
                                        onClick={() => toggleAgencyExpand(d.id)}
                                        style={{ cursor: "pointer", marginRight: 6, fontSize: 12, color: "var(--color-primary)", transition: "transform 0.15s" }}
                                        title={expandedAgencies.has(d.id) ? "Collapse clients" : "Expand clients"}
                                      >
                                        {agencyClientsLoading.has(d.id) ? "⟳" : expandedAgencies.has(d.id) ? "▼" : "▶"}
                                      </span>
                                    )}
                                    <div className="symbol symbol-circle symbol-50px overflow-hidden me-3">
                                      {d?.photo ? (
                                        <img
                                          src={`${PhotoUrl}${d?.photo}`}
                                          alt=""
                                        />
                                      ) : (
                                        <div
                                          style={{
                                            height: "50px",
                                            width: "50px",
                                            background: "rgb(55 57 67)",
                                            borderRadius: "30px",
                                            color: "#fff",
                                            fontWeight: "500",
                                            fontSize: "22px",
                                          }}
                                          className="d-flex justify-content-center align-items-center"
                                        >
                                          <span
                                            style={{
                                              textTransform: "uppercase",
                                            }}
                                          >
                                            {d?.name?.charAt(0)}
                                          </span>
                                        </div>
                                      )}
                                    </div>
                                    <div className="d-flex flex-column">
                                      <span className="text-gray-900 mb-1 fw-bolder gotham_black">
                                        {d?.name || "-"}
                                      </span>
                                      <span style={{ fontSize: "11px" }}>{d?.email || "-"}</span>
                                      {d?.contact_no && (
                                        <span style={{ fontSize: "11px", color: "var(--color-text-muted, #888)" }}>
                                          {formatContactNo(d.contact_no, d.country_code)}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </td>

                                {/* User Type */}
                                <td>
                                  {(() => {
                                    const label = getUserTypeLabel(d?.user_type, connectionStatus[d?.id]?.amz_seller_type);
                                    if (!label) return <span className="text-muted" style={{ fontSize: 12 }}>-</span>;
                                    return <span className={`badge ${label.cls}`}>{label.label}</span>;
                                  })()}
                                </td>

                                {/* Brand */}
                                <td>
                                  <div className="d-flex flex-column">
                                    <span style={{ fontSize: 13 }}>{connectionStatus[d?.id]?.brand_name || d?.company_name || d?.seller_name || "-"}</span>
                                    {renderSales(d)}
                                  </div>
                                </td>

                                {/* Status (plan status), plus Autopilot when the account has it switched on */}
                                <td>
                                  {(() => {
                                    if (d?.managed_plan_at) {
                                      return (
                                        <Tooltip title={`Pro plan, paid to ESF, converted ${moment(d.managed_plan_at * 1000).format("MMM D, YYYY")}`}>
                                          <span className="badge" style={{ background: "#ede9fe", color: "#6d28d9", fontWeight: 600, fontSize: 12 }}>★ Pro (ESF)</span>
                                        </Tooltip>
                                      );
                                    }
                                    if (Number(d?.is_agency_client) === 1) {
                                      return (
                                        <Tooltip title="Client of an agency: the agency pays for this account">
                                          <span className="badge" style={{ background: "rgba(99,102,241,.12)", color: "#6366f1", fontWeight: 600, fontSize: 12 }}>● Agency client</span>
                                        </Tooltip>
                                      );
                                    }
                                    // "Paid" only with a card on file or a payment taken in Stripe; an
                                    // active plan with neither is not a paying customer.
                                    const isSelfServe = d?.user_type === 3 || d?.user_type === 4;
                                    if (d?.stripe_status === "active" && isSelfServe && !d?.card_on_file_at && !d?.first_paid_at) {
                                      return (
                                        <Tooltip title="Active plan, but Stripe has no card on file and no payment for this account">
                                          <span className="badge" style={{ background: "rgba(156,163,175,.12)", color: "#6b7280", fontWeight: 600, fontSize: 12 }}>○ Active (no payment)</span>
                                        </Tooltip>
                                      );
                                    }
                                    const ps = PLAN_STATUS_MAP[d?.stripe_status ?? ""];
                                    if (!ps) return <span className="text-muted" style={{ fontSize: 12 }}>{d?.stripe_status || "-"}</span>;
                                    const paidSince = d?.stripe_status === "active" && d?.first_paid_at
                                      ? `Paying since ${moment(d.first_paid_at * 1000).format("MMM D, YYYY")}`
                                      : null;
                                    const badge = <span className="badge" style={{ background: ps.bg, color: ps.color, fontWeight: 600, fontSize: 12 }}>{ps.dot} {ps.label}</span>;
                                    return paidSince ? <Tooltip title={paidSince}>{badge}</Tooltip> : badge;
                                  })()}
                                  {(d?.autopilot_status === "auto" || d?.autopilot_status === "suggest" || d?.autopilot_status === "paused") && (
                                    <div className="mt-1">
                                      <Tooltip
                                        title={
                                          d.autopilot_status === "paused"
                                            ? "Autopilot is set up but paused"
                                            : `Autopilot on, ${d.autopilot_status === "auto" ? "Do it for me" : "Ask me first"}${d?.autopilot_on_at ? `, since ${moment(d.autopilot_on_at * 1000).format("MMM D, YYYY")}` : ""}`
                                        }
                                      >
                                        <span
                                          className="badge"
                                          style={d.autopilot_status === "paused"
                                            ? { background: "#f3f4f6", color: "#6b7280", fontWeight: 600, fontSize: 11 }
                                            : { background: "#dcfce7", color: "#15803d", fontWeight: 600, fontSize: 11 }}
                                        >
                                          {d.autopilot_status === "paused" ? "Autopilot paused" : "🤖 Autopilot"}
                                        </span>
                                      </Tooltip>
                                    </div>
                                  )}
                                </td>

                                {/* SPAPI */}
                                <td className="text-center">{renderConnIcon(d?.id, 'sp_connected')}</td>

                                {/* ADS */}
                                <td className="text-center">{renderConnIcon(d?.id, 'ads_connected')}</td>

                                {/* Card */}
                                <td className="text-center">{renderConnIcon(d?.id, 'card_connected')}</td>

                                {/* Pending Reports */}
                                <td className="reports-col">
                                  <span className="fw-bold">
                                    {d?.pending_reports ?? "0"}
                                  </span>
                                </td>

                                {/* Date (Joining / Renewal) */}
                                <td className="date-col">
                                  {d?.created_at && (
                                    <div style={{ fontSize: "12px", color: "var(--color-text-muted, #888)" }}>
                                      <span>Joining </span>
                                      <strong>{moment(new Date(d.created_at * 1000)).format("MMM D, YYYY")}</strong>
                                    </div>
                                  )}
                                  {d?.stripe_renewal_date && (
                                    <div style={{ fontSize: "12px", marginTop: "2px" }}>
                                      <span style={{ color: "var(--color-text-muted, #888)" }}>Renewal </span>
                                      <strong>{moment(new Date(d.stripe_renewal_date * 1000)).format("MMM D, YYYY")}</strong>
                                    </div>
                                  )}
                                  {d?.acq_source && (
                                    // Campaign names (Facebook ads especially) run long and widened the
                                    // whole table: one line, cut with "...", the full text on hover.
                                    <Tooltip title={`${d.acq_source}${d?.acq_campaign ? ` / ${d.acq_campaign}` : ""}`}>
                                      <div className="source-line" style={{ fontSize: "12px", marginTop: "2px" }}>
                                        <span style={{ color: "var(--color-text-muted, #888)" }}>Source </span>
                                        <strong>{d.acq_source}{d?.acq_campaign ? ` / ${d.acq_campaign}` : ""}</strong>
                                      </div>
                                    </Tooltip>
                                  )}
                                </td>

                                {/* Actions */}
                                <td>
                                  <div className="d-flex flex-shrink-0 justify-content-center align-items-center gap-2">
                                    <Tooltip title="Switch to this account">
                                      <span
                                        className="btn btn-icon bg-light btn-active-color-primary btn-sm"
                                        style={{
                                          pointerEvents: isSwitching ? "none" : "auto",
                                          opacity: isSwitching ? 0.5 : 1,
                                        }}
                                        onClick={() => {
                                          setIsSwitching(true);
                                          message.loading("Switching…", 0);
                                          SwitchUser(d?.id);
                                        }}
                                      >
                                        <i className="ki-duotone ki-fasten fs-2 text-primary">
                                          <span className="path1" />
                                          <span className="path2" />
                                          <span className="path3" />
                                        </i>
                                      </span>
                                    </Tooltip>
                                    <div className="action-menu-wrap">
                                      <span
                                        className="btn btn-icon bg-light btn-active-color-primary btn-sm"
                                        onClick={() => setOpenActionMenu((p) => (p === d.id ? null : d.id))}
                                        aria-haspopup="menu"
                                        aria-expanded={openActionMenu === d.id}
                                      >
                                        <i className="ki-outline ki-dots-vertical fs-2" />
                                      </span>
                                      {openActionMenu === d.id && (
                                        <div className="plan-filter-dropdown action-menu-dropdown" role="menu">
                                          <button
                                            type="button"
                                            className="plan-filter-option"
                                            onClick={() => {
                                              setOpenActionMenu(null);
                                              set_user_data(d);
                                              setIsOpenUserModal(true);
                                            }}
                                          >
                                            <i className="ki-outline ki-pencil fs-4 text-success me-2" /> Edit
                                          </button>
                                          {(d?.user_type === 3 || d?.user_type === 4) && !d?.parent && hasLivePlan(d) && (
                                            // Paying or trialing customers (through the app, or the ESF Pro plan).
                                            <button
                                              type="button"
                                              className="plan-filter-option"
                                              onClick={() => { setOpenActionMenu(null); setCancelTarget(d); }}
                                            >
                                              <i className="ki-outline ki-cross-circle fs-4 text-danger me-2" /> Cancel subscription
                                            </button>
                                          )}
                                          {(d?.user_type === 3 || d?.user_type === 4) && !d?.parent && canConvert(d) && (
                                            <Popconfirm
                                              title="Convert to Pro plan"
                                              description={
                                                <div style={{ maxWidth: 300 }}>
                                                  For a customer who paid ESF directly. They get the full Pro plan with no
                                                  expiry, and Stripe never charges their card.
                                                  {d?.stripe_status === "trialing" && " Their Stripe trial is cancelled now."}
                                                </div>
                                              }
                                              onConfirm={() => {
                                                setOpenActionMenu(null);
                                                SetManagedPlan(d?.id, true);
                                              }}
                                              onCancel={() => setOpenActionMenu(null)}
                                              okText="Convert"
                                              cancelText="Cancel"
                                            >
                                              <button type="button" className="plan-filter-option">
                                                <i className="ki-outline ki-crown fs-4 text-warning me-2" /> Convert to Pro plan
                                              </button>
                                            </Popconfirm>
                                          )}
                                          {(d?.user_type === 3 || d?.user_type === 4) && (
                                            <Popconfirm
                                              title={autopilotV2On(d) ? "Close Autopilot goals" : "Open Autopilot goals"}
                                              description={
                                                <div style={{ maxWidth: 300 }}>
                                                  {autopilotV2On(d)
                                                    ? "This account goes back to the ACoS-only Autopilot setup. What it saved stays as it is."
                                                    : "This account can pick a goal other than ACoS (ROAS, TACoS, sales growth, clear stock) and set rules, events and budget / placement / new campaign changes in Autopilot."}
                                                </div>
                                              }
                                              onConfirm={() => {
                                                setOpenActionMenu(null);
                                                SetAutopilotV2(d?.id, !autopilotV2On(d));
                                              }}
                                              onCancel={() => setOpenActionMenu(null)}
                                              okText={autopilotV2On(d) ? "Close" : "Open"}
                                              cancelText="Cancel"
                                            >
                                              <button type="button" className="plan-filter-option">
                                                <i className={`ki-outline ki-rocket fs-4 me-2 ${autopilotV2On(d) ? "text-success" : "text-gray-600"}`} />
                                                {autopilotV2On(d) ? "Close Autopilot goals" : "Open Autopilot goals"}
                                              </button>
                                            </Popconfirm>
                                          )}
                                          {(d?.user_type === 3 || d?.user_type === 4) && (
                                            <Popconfirm
                                              title={weeklyEmailOn(d) ? "Stop weekly email" : "Turn weekly email back on"}
                                              description={
                                                <div style={{ maxWidth: 300 }}>
                                                  {weeklyEmailOn(d)
                                                    ? "This account stops getting the weekly report emails (sales, spend and the AI summary). Other emails are not affected."
                                                    : "This account gets the weekly report emails again from next week."}
                                                </div>
                                              }
                                              onConfirm={() => {
                                                setOpenActionMenu(null);
                                                SetWeeklyEmail(d?.id, !weeklyEmailOn(d));
                                              }}
                                              onCancel={() => setOpenActionMenu(null)}
                                              okText={weeklyEmailOn(d) ? "Stop" : "Turn on"}
                                              cancelText="Cancel"
                                            >
                                              <button type="button" className="plan-filter-option">
                                                <i className={`ki-outline ki-sms fs-4 me-2 ${weeklyEmailOn(d) ? "text-gray-600" : "text-success"}`} />
                                                {weeklyEmailOn(d) ? "Stop weekly email" : "Turn weekly email back on"}
                                              </button>
                                            </Popconfirm>
                                          )}
                                          <Popconfirm
                                            title="Delete User"
                                            description="Are you sure to delete this user?"
                                            onConfirm={() => {
                                              setOpenActionMenu(null);
                                              DeleteUser(d?.id);
                                            }}
                                            onCancel={() => setOpenActionMenu(null)}
                                            okText="Yes"
                                            cancelText="No"
                                          >
                                            <button type="button" className="plan-filter-option">
                                              <i className="ki-outline ki-trash fs-4 text-primary me-2" /> Delete
                                            </button>
                                          </Popconfirm>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                </td>
                              </tr>

                              {/* Agency client sub-rows */}
                              {d?.user_type === 2 && expandedAgencies.has(d.id) && (
                                agencyClientsLoading.has(d.id)
                                  ? <tr key={`loading-${d.id}`}><td colSpan={10} style={{ paddingLeft: 48, background: "var(--color-sidebar-hover, rgba(0,0,0,.03))" }}><span className="text-muted" style={{ fontSize: 12 }}>Loading clients…</span></td></tr>
                                  : (agencyClients[d.id] ?? []).map((c: any) => (
                                    <tr key={`client-${c.id}`} className="bg-light text-gray-800" style={{ borderLeft: "3px solid var(--color-primary)", opacity: 0.92 }}>
                                      <td>
                                        <div className="d-flex align-items-center" style={{ paddingLeft: 24 }}>
                                          <div className="symbol symbol-circle symbol-35px overflow-hidden me-3">
                                            {c?.photo
                                              ? <img src={`${PhotoUrl}${c.photo}`} alt="" />
                                              : <div style={{ height: 35, width: 35, background: "rgb(55 57 67)", borderRadius: "50%", color: "#fff", fontWeight: 500, fontSize: 16 }} className="d-flex justify-content-center align-items-center">
                                                  <span style={{ textTransform: "uppercase" }}>{c?.name?.charAt(0)}</span>
                                                </div>
                                            }
                                          </div>
                                          <div className="d-flex flex-column">
                                            <span className="text-gray-900 fw-bolder" style={{ fontSize: 13 }}>{c?.name || "-"}</span>
                                            <span style={{ fontSize: 11 }}>{c?.email || "-"}</span>
                                            {c?.contact_no && <span style={{ fontSize: 11, color: "var(--color-text-muted, #888)" }}>{formatContactNo(c.contact_no, c.country_code)}</span>}
                                          </div>
                                        </div>
                                      </td>
                                      <td>{(() => { const l = getUserTypeLabel(c?.user_type, connectionStatus[c?.id]?.amz_seller_type); return l ? <span className={`badge ${l.cls}`}>{l.label}</span> : <span className="text-muted" style={{ fontSize: 12 }}>-</span>; })()}</td>
                                      <td>
                                        <div className="d-flex flex-column">
                                          <span style={{ fontSize: 13 }}>{connectionStatus[c?.id]?.brand_name || c?.company_name || c?.seller_name || "-"}</span>
                                          {renderSales(c)}
                                        </div>
                                      </td>
                                      <td>{(() => { const ps = PLAN_STATUS_MAP[c?.stripe_status ?? ""]; return ps ? <span className="badge" style={{ background: ps.bg, color: ps.color, fontWeight: 600, fontSize: 12 }}>{ps.dot} {c?.stripe_status === "active" ? "Active (agency pays)" : ps.label}</span> : <span className="text-muted" style={{ fontSize: 12 }}>{c?.stripe_status || "-"}</span>; })()}</td>
                                      <td className="text-center">{renderConnIcon(c?.id, 'sp_connected')}</td>
                                      <td className="text-center">{renderConnIcon(c?.id, 'ads_connected')}</td>
                                      <td className="text-center">{renderConnIcon(c?.id, 'card_connected')}</td>
                                      <td className="reports-col"><span className="fw-bold">{c?.pending_reports ?? "0"}</span></td>
                                      <td className="date-col">
                                        {c?.created_at && <div style={{ fontSize: 12, color: "var(--color-text-muted, #888)" }}><span>Joining </span><strong>{moment(new Date(c.created_at * 1000)).format("MMM D, YYYY")}</strong></div>}
                                        {c?.stripe_renewal_date && <div style={{ fontSize: 12, marginTop: 2 }}><span style={{ color: "var(--color-text-muted, #888)" }}>Renewal </span><strong>{moment(new Date(c.stripe_renewal_date * 1000)).format("MMM D, YYYY")}</strong></div>}
                                      </td>
                                      <td>
                                        <div className="d-flex flex-shrink-0 justify-content-center">
                                          <Tooltip title="Switch to this account">
                                            <span className="btn btn-icon bg-light btn-active-color-primary btn-sm me-2" onClick={() => { setIsSwitching(true); message.loading("Switching…", 0); SwitchUser(c?.id); }}>
                                              <i className="ki-duotone ki-fasten fs-2 text-primary"><span className="path1" /><span className="path2" /><span className="path3" /></i>
                                            </span>
                                          </Tooltip>
                                          <span className="btn btn-icon bg-light btn-active-color-success btn-sm" onClick={() => { set_user_data(c); setIsOpenUserModal(true); }}>
                                            <i className="ki-outline ki-pencil fs-2 text-success" />
                                          </span>
                                        </div>
                                      </td>
                                    </tr>
                                  ))
                              )}
                              </React.Fragment>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={10}>
                                {(hasConnFilter || hasDateFilter) ? (
                                  <div style={{ textAlign: 'center', padding: '32px 16px' }}>
                                    <div style={{ fontSize: 14, color: 'var(--color-text-muted, #888)', marginBottom: 10 }}>
                                      No users match the current filters.
                                    </div>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-light"
                                      onClick={clearConnectionFilter}
                                    >
                                      Clear filters
                                    </button>
                                  </div>
                                ) : (
                                  <NoData type="new" />
                                )}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* ── Sticky pagination — paginates client-side over the full
                         filtered set when a connection/seller-vendor filter is active ── */}
                    <div className="manage-user-pagination-sticky">
                      {/* The table's sideways scrollbar, kept on screen (the table's own one is at its very bottom). */}
                      <StickyHScroll target={tableScrollRef} />
                      <Pagination
                        loading={listLoading}
                        pageSize={hasConnFilter ? pageSizeChoice : all_filters["per-page"]}
                        page={all_filters.page}
                        totalPage={hasConnFilter ? displayedUsers.length : totalPage}
                        onPerPage={onPerPage}
                        onPageNo={onPageNo}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Wrapper>

      <AmsModal open={isAmsOpen} onClose={() => setIsAmsOpen(false)} />
      <CancelSubscriptionModal
        user={cancelTarget}
        onClose={() => setCancelTarget(null)}
        onDone={() => {
          setCancelTarget(null);
          setLoading(true);
          GetUserList(filtersRef.current);
        }}
      />

      {isOpenUserModal && (
        <AddUser
          show={isOpenUserModal}
          onHide={() => {
            setIsOpenUserModal(false);
            set_user_data({});
            GetUserList(filtersRef.current);
          }}
          data={user_data}
        />
      )}
    </>
  );
};

export default ManageUser;

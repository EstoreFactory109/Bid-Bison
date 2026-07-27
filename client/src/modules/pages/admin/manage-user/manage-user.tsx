import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactApexChart from "react-apexcharts";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  DownloadCsvUsingApi,
  ENDPOINT,
  PhotoUrl,
  getTableLoading,
} from "../../../../config";
import moment from "moment";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Input, Popconfirm, Switch, Tooltip, message } from "antd";
import AddUser from "./lib/add-user";
import NoData from "../../../../component/no-data";
import Pagination from "../../../../component/esf-table/lib/pagination";
import { Wrapper } from "./style";
import {
  getAuthToken,
  setAuthToken,
  setSubUserToken,
} from "../../../../core/auth/tokenStorage";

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

type SortKey = "updated_at" | "pending_reports" | "stripe_status";
type SortOrder = "asc" | "desc";
type PlanStatus = "all" | "active" | "canceling" | "trialing" | "canceled" | "expired";

interface Filters {
  page: number;
  "per-page": number;
  /** Server-side full-text search (name / email / contact_no). */
  search: string;
  /** Column to sort by — empty string means no explicit sort (default: updated_at DESC). */
  sort_by: string;
  sort_order: string;
  /** Stripe status filter — empty string means no filter. */
  plan_status: string;
  /** User type filter — "2" = agencies only, empty = all. */
  user_type: string;
}

// ── Component ──────────────────────────────────────────────────────────────

const ManageUser = () => {
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  // ── State ----------------------------------------------------------------

  const [loading, setLoading] = useState(false);
  const [isOpenUserModal, setIsOpenUserModal] = useState(false);
  const [user_list, set_user_list] = useState<any[]>([]);
  const [user_data, set_user_data] = useState<Record<string, unknown>>({});
  const [isSwitching, setIsSwitching] = useState(false);
  const [totalPage, setTotalPage] = useState(0);
  // Global Stripe "collect card at checkout" toggle (null = not yet loaded).
  const [collectCard, setCollectCard] = useState<boolean | null>(null);
  const [cardToggleLoading, setCardToggleLoading] = useState(false);
  const [exportLoading, setExportLoading] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<Record<number, { sp_connected: boolean; ads_connected: boolean; amz_seller_type?: string | null; card_connected?: boolean } | null>>({});
  const [expandedAgencies, setExpandedAgencies] = useState<Set<number>>(new Set());
  const [agencyClients, setAgencyClients] = useState<Record<number, any[]>>({});
  const [agencyClientsLoading, setAgencyClientsLoading] = useState<Set<number>>(new Set());
  const [connectionStatusLoading, setConnectionStatusLoading] = useState(false);
  const [connectionFilter, setConnectionFilter] = useState<{ card: 'all'|'yes'|'no'; sp: 'all'|'yes'|'no'; ads: 'all'|'yes'|'no' }>({ card: 'all', sp: 'all', ads: 'all' });
  const [openConnFilter, setOpenConnFilter] = useState<'card'|'sp'|'ads'|null>(null);
  const [memberStats, setMemberStats] = useState({
    total: 0,
    active: 0,
    trialing: 0,
    canceling: 0,
    canceled: 0,
    expired: 0,
    agencies: 0,
  });
  const [countryStats, setCountryStats] = useState<{ country_code: string; count: number }[]>([]);
  const [countryLoading, setCountryLoading] = useState(true);

  // Search input (controlled — drives debounce timer)
  const [searchInput, setSearchInput] = useState(
    () => searchParams.get("search") || ""
  );

  // Plan filter UI state (display only)
  const [planStatusFilter, setPlanStatusFilter] = useState<PlanStatus>(
    () => (searchParams.get("plan_status") as PlanStatus) || "all"
  );
  // Agency filter UI state (display only)
  const [agencyFilterActive, setAgencyFilterActive] = useState(
    () => searchParams.get("user_type") === "2"
  );
  const [isPlanFilterOpen, setIsPlanFilterOpen] = useState(false);

  // Sort UI state (indicators only — actual sort driven by all_filters)
  const [sortState, setSortState] = useState<{
    key: SortKey | null;
    order: SortOrder | null;
  }>(() => {
    const k = searchParams.get("sort_by") as SortKey | null;
    const o = searchParams.get("sort_order") as SortOrder | null;
    return k && o ? { key: k, order: o } : { key: null, order: null };
  });

  // The single source of truth for all API query params
  const [all_filters, set_all_filters] = useState<Filters>(() => ({
    page: Number(searchParams.get("page")) || 1,
    "per-page": Number(searchParams.get("per_page")) || DefaultPerPage,
    search: searchParams.get("search") || "",
    sort_by: searchParams.get("sort_by") || "",
    sort_order: searchParams.get("sort_order") || "",
    plan_status: searchParams.get("plan_status") || "",
    user_type: searchParams.get("user_type") || "",
  }));

  // ── Refs -----------------------------------------------------------------

  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const planFilterRef = useRef<HTMLDivElement | null>(null);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    setSearchParams(params, { replace: true });
  }, [all_filters]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── API helpers ----------------------------------------------------------

  const scrollToTop = useCallback(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (tableScrollRef.current) {
      tableScrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, []);

  const GetConnectionStatus = useCallback(async (users: any[]) => {
    if (!users || users.length === 0) return;
    const ids = users.map((u: any) => u.id).filter(Boolean).join(',');
    if (!ids) return;
    setConnectionStatusLoading(true);
    const response = await MakeApiCall(
      `admin/users/connection-status?user_ids=${ids}`,
      "get",
      null,
      true
    );
    setConnectionStatusLoading(false);
    if (response?.status) {
      setConnectionStatus(prev => ({ ...prev, ...((response?.data as any)?.data ?? {}) }));
    }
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

  const GetUserList = useCallback(async (filters: Filters) => {
    setLoading(true);
    const response = await MakeApiCall(
      `user${ConvertParams(filters)}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setTotalPage((response?.data as any)?.pagination?.totalCount ?? 0);
      const records = (response?.data as any)?.records ?? [];
      set_user_list(records);
      const s = (response?.data as any)?.stats;
      if (s) setMemberStats(s);
      GetConnectionStatus(records);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  }, [GetConnectionStatus]);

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
    if (response?.status) {
      setCollectCard(
        Boolean((response?.data as any)?.collect_card)
      );
    }
  }, []);

  useEffect(() => {
    GetCardCollection();
  }, [GetCardCollection]);

  useEffect(() => {
    MakeApiCall("user/country-stats", "get", null, true).then((res: any) => {
      if (res?.status) setCountryStats(res?.data?.data ?? []);
      setCountryLoading(false);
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
          ? "Checkout will now collect a credit card."
          : "Checkout will not collect a credit card (free-trial launch offer)."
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

  const SetUserInformation = (ctx: any, response: any) => {
    const { token: adminToken } = getAuthToken();
    const adminData = localStorage.getItem("user_data");
    const data = { token: adminToken, user_data: adminData };
    ctx?.updateCommonGlobalVal({
      admin_data: JSON.stringify(data),
      isAdmin: 1,
      user_data: JSON.stringify(response?.user_data),
      user_type: response?.user_data?.user_type,
      primary_marketplace: response?.user_data?.default_marketplace || null,
      selected_sub_user: response?.user_data?.sub_user?.name || null,
    });
    localStorage.setItem("admin_data", JSON.stringify(data));
    localStorage.setItem("isAdmin", "1");
    localStorage.setItem(
      "primary_marketplace",
      response?.user_data?.default_marketplace || null
    );
    localStorage.setItem("user_data", JSON.stringify(response?.user_data));
    setAuthToken(response?.auth_token);
    localStorage.setItem("user_type", response?.user_data?.user_type);
    setSubUserToken(response?.user_data?.sub_user?.auth_token);
    localStorage.setItem(
      "selected_sub_user",
      response?.user_data?.sub_user?.name || null
    );
    sessionStorage.setItem("onboarding_credentials_ok", "1");
  };

  // ── Pagination -----------------------------------------------------------

  const onPageNo = useCallback(
    (e: number) => {
      const apiObj: Filters = { ...filtersRef.current, page: e };
      set_all_filters(apiObj);
      throttledGetUserList(apiObj);
      scrollToTop();
    },
    [throttledGetUserList, scrollToTop]
  );

  const onPerPage = useCallback(
    (e: number) => {
      const apiObj: Filters = { ...filtersRef.current, page: 1, "per-page": e };
      set_all_filters(apiObj);
      throttledGetUserList(apiObj);
      scrollToTop();
    },
    [throttledGetUserList, scrollToTop]
  );

  // ── Debounced search (server-side) ---------------------------------------

  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
        search: searchInput.trim(),
      };
      set_all_filters(nextFilters);
      throttledGetUserList(nextFilters);
    }, 400);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [searchInput]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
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
   * 1st click → ASC, 2nd → DESC, 3rd → reset.
   * Immediately fires a server-side query so sort operates on the full DB.
   */
  const onSortToggle = useCallback(
    (key: SortKey) => {
      const cur = sortState;
      let newKey: SortKey | null = key;
      let newOrder: SortOrder | null = "asc";
      if (cur.key === key) {
        if (cur.order === "asc") newOrder = "desc";
        else if (cur.order === "desc") {
          newKey = null;
          newOrder = null;
        }
      }
      setSortState({ key: newKey, order: newOrder });
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
        sort_by: newKey ?? "",
        sort_order: newOrder ?? "",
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
      // "Total" also clears the agency filter
      if (status === "all") setAgencyFilterActive(false);

      const newSortKey: SortKey | null =
        plan ? "stripe_status" : sortState.key !== "stripe_status" ? sortState.key : null;
      const newSortOrder: SortOrder | null =
        plan ? "asc" : sortState.key !== "stripe_status" ? sortState.order : null;

      setSortState({ key: newSortKey, order: newSortOrder });
      const nextFilters: Filters = {
        ...filtersRef.current,
        page: 1,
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

  const onAgencyFilterSelect = useCallback(() => {
    const next = !agencyFilterActive;
    setAgencyFilterActive(next);
    const nextFilters: Filters = {
      ...filtersRef.current,
      page: 1,
      user_type: next ? "2" : "",
    };
    set_all_filters(nextFilters);
    throttledGetUserList(nextFilters);
    scrollToTop();
  }, [agencyFilterActive, throttledGetUserList, scrollToTop]);

  // ── Connection filter helpers ─────────────────────────────────────────────

  const applyConnectionFilter = useCallback((key: 'card'|'sp'|'ads', val: 'all'|'yes'|'no') => {
    const newFilter = { ...connectionFilter, [key]: val };
    setConnectionFilter(newFilter);
    setOpenConnFilter(null);
    const active = newFilter.card !== 'all' || newFilter.sp !== 'all' || newFilter.ads !== 'all';
    if (active) {
      // Load ALL users so client-side filter sees every record, not just one page
      const allFilters: Filters = { ...filtersRef.current, page: 1, 'per-page': Math.max(memberStats.total || 100, 100) };
      set_all_filters(allFilters);
      GetUserList(allFilters);
    }
  }, [connectionFilter, memberStats.total, GetUserList]);

  const clearConnectionFilter = useCallback(() => {
    setConnectionFilter({ card: 'all', sp: 'all', ads: 'all' });
    const normalFilters: Filters = { ...filtersRef.current, page: 1, 'per-page': DefaultPerPage };
    set_all_filters(normalFilters);
    GetUserList(normalFilters);
  }, [GetUserList]);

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
    past_due:           { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
    incomplete_expired: { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
    unpaid:             { label: "Expired",  dot: "○", bg: "rgba(156,163,175,.12)", color: "#9ca3af" },
  };

  const renderConnectionBadge = (userId: number, type: 'sp' | 'ads') => {
    if (connectionStatusLoading) {
      return (
        <span
          style={{
            display: 'inline-block',
            width: 90,
            height: 16,
            borderRadius: 4,
            background: 'rgba(128,128,128,.15)',
            animation: 'pulse 1.5s ease-in-out infinite',
          }}
        />
      );
    }
    const status = connectionStatus[userId];
    if (!status) return <span className="text-muted" style={{ fontSize: 12 }}>-</span>;
    const connected = type === 'sp' ? status.sp_connected : status.ads_connected;
    return connected
      ? <span className="badge" style={{ background: 'rgba(34,197,94,.15)', color: '#22c55e', fontWeight: 600, fontSize: 12 }}>● Connected</span>
      : <span className="badge" style={{ background: 'rgba(156,163,175,.12)', color: '#9ca3af', fontWeight: 600, fontSize: 12 }}>○ Not connected</span>;
  };

  // Client-side filter by connection status (only affects currently loaded page)
  const displayedUsers = useMemo(() => {
    const { card, sp, ads } = connectionFilter;
    if (card === 'all' && sp === 'all' && ads === 'all') return user_list;
    return user_list.filter((d: any) => {
      const cs = connectionStatus[d?.id];
      if (!cs) return true; // not yet loaded — include
      if (card !== 'all' && (card === 'yes') !== !!cs.card_connected) return false;
      if (sp   !== 'all' && (sp   === 'yes') !== cs.sp_connected)      return false;
      if (ads  !== 'all' && (ads  === 'yes') !== cs.ads_connected)     return false;
      return true;
    });
  }, [user_list, connectionStatus, connectionFilter]);

  const hasConnFilter = connectionFilter.card !== 'all' || connectionFilter.sp !== 'all' || connectionFilter.ads !== 'all';

  // ── Render ----------------------------------------------------------------

  return (
    <>
      <Wrapper>
        <div className="container-fluid" id="kt_content_container">
          {/* ── Toolbar row ──────────────────────────────────────────── */}
          <div className="row g-5 mb-5 manage-user-toolbar align-items-stretch">
            {/* Search + action buttons + quick filters */}
            <div className="col-md-6 col-xl-6">
              <div className="card h-100">
                <div className="card-body py-3 px-4 d-flex flex-column gap-3">
                  {/* Search */}
                  <Input
                    style={{ width: "100%" }}
                    prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-1" />}
                    className="form-control form-control-solid manage-user-search"
                    placeholder="Search name, email, mobile…"
                    size="large"
                    value={searchInput}
                    onChange={(e) => setSearchInput((e.target.value || "").replace(/\s+/g, " "))}
                    onPressEnter={(e) => {
                      const entered = ((e.target as HTMLInputElement).value || "").trim();
                      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
                      setSearchInput(entered);
                      const nextFilters: Filters = { ...filtersRef.current, page: 1, search: entered };
                      set_all_filters(nextFilters);
                      throttledGetUserList(nextFilters);
                      scrollToTop();
                    }}
                  />

                  {/* Action buttons */}
                  <div className="d-flex align-items-center gap-3 flex-wrap">
                    <Tooltip title="Export current view as CSV (respects active search, filters, and sort)">
                      <span
                        className="btn fs-7 btn-light-primary fw-bold"
                        onClick={handleExport}
                        style={{ opacity: exportLoading ? 0.7 : 1, cursor: exportLoading ? 'not-allowed' : 'pointer', pointerEvents: exportLoading ? 'none' : 'auto' }}
                      >
                        {exportLoading ? 'Exporting...' : 'Export CSV'}
                      </span>
                    </Tooltip>
                    <Tooltip title="When ON, checkout requires a credit card. When OFF, checkout collects no card and applies a 3-month free trial (launch offer).">
                      <span className="d-flex align-items-center gap-2">
                        <span className="fw-semibold fs-7 text-gray-700">Collect card at checkout</span>
                        <Switch
                          checked={collectCard ?? false}
                          loading={cardToggleLoading || collectCard === null}
                          disabled={collectCard === null}
                          checkedChildren="On"
                          unCheckedChildren="Off"
                          onChange={ToggleCardCollection}
                        />
                      </span>
                    </Tooltip>
                  </div>

                  {/* Quick connection filters */}
                  {([
                    { key: 'card' as const, label: 'Card Connected' },
                    { key: 'sp'   as const, label: 'Seller Account (SP-API)' },
                    { key: 'ads'  as const, label: 'Ads Account (Ads-API)' },
                  ]).map(({ key, label }) => (
                    <div key={key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ fontSize: 12, color: "var(--color-text-secondary)", width: 160, flexShrink: 0 }}>{label}</span>
                      <div style={{ display: "flex", gap: 6 }}>
                        {(['all', 'yes', 'no'] as const).map(val => {
                          const active = connectionFilter[key] === val;
                          const color = val === 'yes' ? '#22c55e' : val === 'no' ? '#9ca3af' : 'var(--color-text-secondary)';
                          return (
                            <button
                              key={val}
                              type="button"
                              onClick={() => applyConnectionFilter(key, val)}
                              style={{
                                padding: "3px 12px",
                                borderRadius: 20,
                                fontSize: 12,
                                fontWeight: active ? 700 : 400,
                                border: `1px solid ${active ? color : 'var(--color-border)'}`,
                                background: active ? (val === 'yes' ? 'rgba(34,197,94,.12)' : val === 'no' ? 'rgba(156,163,175,.12)' : 'var(--color-surface-raised)') : 'transparent',
                                color: active ? color : 'var(--color-text-muted)',
                                cursor: 'pointer',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              {val === 'all' ? 'All' : val === 'yes' ? '● Yes' : '○ No'}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}

                  {/* Clear filters link */}
                  {hasConnFilter && (
                    <div>
                      <button
                        type="button"
                        onClick={clearConnectionFilter}
                        style={{ background: 'none', border: 'none', padding: 0, fontSize: 12, color: 'var(--color-primary)', cursor: 'pointer', textDecoration: 'underline' }}
                      >
                        Clear connection filters
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Users by Country pie chart */}
            <div className="col-md-6 col-xl-6">
              <div className="card h-100">
                <div className="card-body py-3 px-3 d-flex flex-column">
                  <div style={{ color: "var(--color-text-secondary)", letterSpacing: "0.06em", textTransform: "uppercase", fontSize: 11, fontWeight: 700, marginBottom: 8 }}>
                    Users by Country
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
                    return (
                      <div style={{ display: "flex", alignItems: "center", gap: 16, flex: 1 }}>
                        {/* Pie — left */}
                        <div style={{ flexShrink: 0, width: 200 }}>
                          <ReactApexChart
                            type="pie"
                            width={200}
                            height={200}
                            series={series}
                            options={{
                              labels,
                              colors: PIE_COLORS,
                              chart: { background: "transparent", toolbar: { show: false }, sparkline: { enabled: true } },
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
                            }}
                          />
                        </div>
                        {/* Multi-column country grid — right */}
                        <div style={{ flex: 1, display: "flex", flexWrap: "wrap", gap: "8px 0", alignContent: "flex-start" }}>
                          {labels.map((code, i) => (
                            <div key={code} style={{ width: "50%", display: "flex", alignItems: "center", gap: 6, paddingRight: 10, minWidth: 0 }}>
                              <span style={{ width: 8, height: 8, borderRadius: "50%", background: PIE_COLORS[i % PIE_COLORS.length], flexShrink: 0 }} />
                              <span style={{ fontSize: 12, color: "var(--color-text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                                {COUNTRY_NAMES[code] ?? code}
                              </span>
                              <span style={{ fontSize: 12, fontWeight: 700, color: "var(--color-text-primary)", flexShrink: 0 }}>
                                {series[i]}
                              </span>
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
                <div className="card-header">
                  <h3 className="card-title align-items-start flex-column">
                    <span className="card-label fw-bold fs-3 mb-1">
                      Members Statistics
                    </span>
                    <span className="member-stats-row mt-2">
                      {/* Total */}
                      <span
                        className={`member-stat-chip total${planStatusFilter === "all" ? " chip-active" : ""}`}
                        onClick={() => onPlanFilterSelect("all")}
                        title="Show all members"
                      >
                        <span className="chip-dot" />
                        Total&nbsp;
                        <strong>{loading ? "…" : memberStats.total}</strong>
                      </span>

                      {/* Agency */}
                      <span
                        className={`member-stat-chip agency${agencyFilterActive ? " chip-active" : ""}`}
                        onClick={onAgencyFilterSelect}
                        title="Filter by Agency users"
                      >
                        <span className="chip-dot" />
                        Agency&nbsp;
                        <strong>{loading ? "…" : memberStats.agencies}</strong>
                      </span>

                      {/* Paid (active) */}
                      <span
                        className={`member-stat-chip active${planStatusFilter === "active" ? " chip-active" : ""}`}
                        onClick={() => onPlanFilterSelect("active")}
                        title="Filter by Paid"
                      >
                        <span className="chip-dot" />
                        Paid&nbsp;
                        <strong>{loading ? "…" : memberStats.active}</strong>
                      </span>

                      {/* Trial (trialing) */}
                      <span
                        className={`member-stat-chip trialing${planStatusFilter === "trialing" ? " chip-active" : ""}`}
                        onClick={() => onPlanFilterSelect("trialing")}
                        title="Filter by Trial"
                      >
                        <span className="chip-dot" />
                        Trial&nbsp;
                        <strong>{loading ? "…" : memberStats.trialing}</strong>
                      </span>

                      {/* Cancel (canceling) */}
                      <span
                        className={`member-stat-chip canceling${planStatusFilter === "canceling" ? " chip-active" : ""}`}
                        onClick={() => onPlanFilterSelect("canceling")}
                        title="Filter by Cancel"
                      >
                        <span className="chip-dot" />
                        Cancel&nbsp;
                        <strong>{loading ? "…" : memberStats.canceling + memberStats.canceled}</strong>
                      </span>

                      {/* Expired (past_due / incomplete_expired / unpaid) */}
                      <span
                        className={`member-stat-chip expired${planStatusFilter === "expired" ? " chip-active" : ""}`}
                        onClick={() => onPlanFilterSelect("expired")}
                        title="Filter by Expired — plan lapsed due to non-payment"
                      >
                        <span className="chip-dot" />
                        Expired&nbsp;
                        <strong>{loading ? "…" : memberStats.expired ?? 0}</strong>
                      </span>

                    </span>
                  </h3>
                  <div className="card-toolbar" />
                </div>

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
                            <th className="w-75px text-center index-col">#</th>
                            <th className="min-w-200px">Name</th>
                            <th className="min-w-125px">User Type</th>
                            {(['card', 'sp', 'ads'] as const).map(col => {
                              const label = col === 'card' ? 'Card' : col === 'sp' ? 'Seller Account' : 'Ads Account';
                              const active = connectionFilter[col] !== 'all';
                              return (
                                <th key={col} className={col === 'card' ? 'min-w-125px text-center' : 'min-w-140px'}>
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
                            <th className="min-w-175px">Switch User</th>
                            <th
                              className="min-w-175px sortable-col"
                              data-active={
                                sortState.key === "pending_reports"
                                  ? "true"
                                  : "false"
                              }
                              onClick={() => onSortToggle("pending_reports")}
                            >
                              Pending Reports{" "}
                              <span className="sort-indicator">
                                {getSortIndicator("pending_reports")}
                              </span>
                            </th>
                            <th className="min-w-175px">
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
                                  Plan Status
                                  {planStatusFilter !== "all" && (
                                    <span
                                      style={{
                                        marginLeft: 4,
                                        fontWeight: 400,
                                        opacity: 0.75,
                                      }}
                                    >
                                      ({PLAN_STATUS_MAP[planStatusFilter]?.label ?? planStatusFilter})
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
                            <th
                              className="min-w-150px sortable-col"
                              data-active={
                                sortState.key === "updated_at"
                                  ? "true"
                                  : "false"
                              }
                              onClick={() => onSortToggle("updated_at")}
                            >
                              Joining Date{" "}
                              <span className="sort-indicator">
                                {getSortIndicator("updated_at")}
                              </span>
                            </th>
                            <th className="min-w-100px text-center">Action</th>
                          </tr>
                        </thead>

                        <tbody>
                          {loading ? (
                            getTableLoading(10)
                          ) : displayedUsers?.length > 0 ? (
                            displayedUsers.map((d: any, i: number) => (
                              <React.Fragment key={d?.id ?? `${d?.email}-${i}`}>
                              <tr
                                className="bg-light text-gray-800 manage-user-row"
                              >
                                {/* # */}
                                <td className="bdr-left-user text-center">
                                  {(all_filters.page - 1) *
                                    all_filters["per-page"] +
                                    1 +
                                    i}
                                </td>

                                {/* Name */}
                                <td>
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

                                {/* Card Connected */}
                                <td className="text-center">
                                  {connectionStatusLoading
                                    ? <span style={{ display: 'inline-block', width: 48, height: 16, borderRadius: 4, background: 'rgba(128,128,128,.15)', animation: 'pulse 1.5s ease-in-out infinite' }} />
                                    : connectionStatus[d?.id]?.card_connected
                                      ? <span className="badge" style={{ background: 'rgba(34,197,94,.15)', color: '#22c55e', fontWeight: 600, fontSize: 12 }}>● Yes</span>
                                      : <span className="badge" style={{ background: 'rgba(156,163,175,.12)', color: '#9ca3af', fontWeight: 600, fontSize: 12 }}>○ No</span>
                                  }
                                </td>

                                {/* Seller Account */}
                                <td>{renderConnectionBadge(d?.id, 'sp')}</td>

                                {/* Ads Account */}
                                <td>{renderConnectionBadge(d?.id, 'ads')}</td>

                                {/* Switch */}
                                <td>
                                  <span
                                    className="d-flex align-items-center py-2 text-gray-100 cursor-pointer"
                                    style={{
                                      pointerEvents: isSwitching
                                        ? "none"
                                        : "auto",
                                      opacity: isSwitching ? 0.5 : 1,
                                    }}
                                    onClick={() => {
                                      setIsSwitching(true);
                                      message.loading("Switching…", 0);
                                      SwitchUser(d?.id);
                                    }}
                                  >
                                    <i className="ki-duotone ki-fasten fs-1 text-primary">
                                      <span className="path1" />
                                      <span className="path2" />
                                      <span className="path3" />
                                    </i>
                                    <span className="fw-bold text-gray-900 ms-2">
                                      Switch Account
                                    </span>
                                  </span>
                                </td>

                                {/* Pending Reports */}
                                <td>
                                  <span className="fw-bold">
                                    {d?.pending_reports ?? "0"}
                                  </span>
                                </td>

                                {/* Plan Status */}
                                <td>
                                  {(() => {
                                    const ps = PLAN_STATUS_MAP[d?.stripe_status ?? ""];
                                    if (!ps) return <span className="text-muted" style={{ fontSize: 12 }}>{d?.stripe_status || "-"}</span>;
                                    return <span className="badge" style={{ background: ps.bg, color: ps.color, fontWeight: 600, fontSize: 12 }}>{ps.dot} {ps.label}</span>;
                                  })()}
                                </td>

                                {/* Joining Date / Renewal Date */}
                                <td>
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
                                </td>

                                {/* Actions */}
                                <td>
                                  <div className="d-flex flex-shrink-0 justify-content-center">
                                    <span
                                      className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
                                      onClick={() => {
                                        set_user_data(d);
                                        setIsOpenUserModal(true);
                                      }}
                                    >
                                      <i className="ki-outline ki-pencil fs-2 text-success" />
                                    </span>
                                    <Popconfirm
                                      title="Delete User"
                                      description="Are you sure to delete this user?"
                                      onConfirm={() => DeleteUser(d?.id)}
                                      onCancel={() => {}}
                                      okText="Yes"
                                      cancelText="No"
                                    >
                                      <span className="btn btn-icon bg-light btn-active-color-primary btn-sm">
                                        <i className="ki-outline ki-trash fs-2 text-primary" />
                                      </span>
                                    </Popconfirm>
                                  </div>
                                </td>
                              </tr>

                              {/* Agency client sub-rows */}
                              {d?.user_type === 2 && expandedAgencies.has(d.id) && (
                                agencyClientsLoading.has(d.id)
                                  ? <tr key={`loading-${d.id}`}><td colSpan={11} style={{ paddingLeft: 48, background: "var(--color-sidebar-hover, rgba(0,0,0,.03))" }}><span className="text-muted" style={{ fontSize: 12 }}>Loading clients…</span></td></tr>
                                  : (agencyClients[d.id] ?? []).map((c: any) => (
                                    <tr key={`client-${c.id}`} className="bg-light text-gray-800" style={{ borderLeft: "3px solid var(--color-primary)", opacity: 0.92 }}>
                                      <td className="text-center" style={{ paddingLeft: 16 }}>—</td>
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
                                      <td className="text-center">{connectionStatus[c?.id]?.card_connected ? <span className="badge" style={{ background: 'rgba(34,197,94,.15)', color: '#22c55e', fontWeight: 600, fontSize: 12 }}>● Yes</span> : <span className="badge" style={{ background: 'rgba(156,163,175,.12)', color: '#9ca3af', fontWeight: 600, fontSize: 12 }}>○ No</span>}</td>
                                      <td>{renderConnectionBadge(c?.id, 'sp')}</td>
                                      <td>{renderConnectionBadge(c?.id, 'ads')}</td>
                                      <td><span className="d-flex align-items-center py-2 cursor-pointer" onClick={() => { setIsSwitching(true); message.loading("Switching…", 0); SwitchUser(c?.id); }}><i className="ki-duotone ki-fasten fs-1 text-primary"><span className="path1" /><span className="path2" /><span className="path3" /></i><span className="fw-bold text-gray-900 ms-2">Switch Account</span></span></td>
                                      <td><span className="fw-bold">{c?.pending_reports ?? "0"}</span></td>
                                      <td>{(() => { const ps = PLAN_STATUS_MAP[c?.stripe_status ?? ""]; return ps ? <span className="badge" style={{ background: ps.bg, color: ps.color, fontWeight: 600, fontSize: 12 }}>{ps.dot} {ps.label}</span> : <span className="text-muted" style={{ fontSize: 12 }}>{c?.stripe_status || "-"}</span>; })()}</td>
                                      <td>{c?.created_at && <div style={{ fontSize: 12, color: "var(--color-text-muted, #888)" }}><span>Joining </span><strong>{moment(new Date(c.created_at * 1000)).format("MMM D, YYYY")}</strong></div>}{c?.stripe_renewal_date && <div style={{ fontSize: 12, marginTop: 2 }}><span style={{ color: "var(--color-text-muted, #888)" }}>Renewal </span><strong>{moment(new Date(c.stripe_renewal_date * 1000)).format("MMM D, YYYY")}</strong></div>}</td>
                                      <td><div className="d-flex flex-shrink-0 justify-content-center"><span className="btn btn-icon bg-light btn-active-color-success btn-sm me-2" onClick={() => { set_user_data(c); setIsOpenUserModal(true); }}><i className="ki-outline ki-pencil fs-2 text-success" /></span></div></td>
                                    </tr>
                                  ))
                              )}
                              </React.Fragment>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={11}>
                                {hasConnFilter ? (
                                  <div style={{ textAlign: 'center', padding: '32px 16px' }}>
                                    <div style={{ fontSize: 14, color: 'var(--color-text-muted, #888)', marginBottom: 10 }}>
                                      No users match the current connection filters.
                                    </div>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-light"
                                      onClick={clearConnectionFilter}
                                    >
                                      Clear connection filters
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

                    {/* ── Sticky pagination — hidden when connection filter is active ── */}
                    {!hasConnFilter && (
                      <div className="manage-user-pagination-sticky">
                        <Pagination
                          loading={loading}
                          pageSize={all_filters["per-page"]}
                          page={all_filters.page}
                          totalPage={totalPage}
                          onPerPage={onPerPage}
                          onPageNo={onPageNo}
                        />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Wrapper>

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

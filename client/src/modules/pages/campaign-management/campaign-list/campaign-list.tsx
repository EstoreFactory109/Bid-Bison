import { CloudUploadOutlined } from "@ant-design/icons";
import {
  Alert,
  Checkbox,
  Drawer,
  Dropdown,
  Input,
  message,
  Modal,
  Select,
  Switch,
  Table,
  Tag,
  theme,
  Tooltip,
} from "antd";
import dayjs from "dayjs";
import moment from "moment";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { GlobalContext } from "../../../../commonContext";
import { CampaignRowAutomationCell } from "./lib/campaign-row-automation";
import NoDataTable from "../../../../component/no-data-table";
import TableSkeleton from "../../../../component/table-skeleton";
import { clearCacheByPrefix, getCached, setCached } from "../../../../utils/api-cache";
import Pagination from "../../../../component/pagination";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  DownloadCsvUsingApi,
  ENDPOINT,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  getArrayPayload,
  isNot2000SeriesYear,
  NumberWithCommas,
} from "../../../../config";
import { CampaignWrapper } from "../style";
import CampaignEdit from "./lib/campaign-edit";
import CampaignFilters from "./lib/campaign-filters";
import UpdateBulkCampaign from "./lib/update_bulk_campaign";
import { OffAmazonReachModal, ReachCell, reachCampaignIds } from "./lib/off-amazon-reach";
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";
import { useAttributionWindow } from "../../../../core/attribution/attributionWindow";
import AttributionToggle from "../../../../component/attribution-toggle";
const { useToken } = theme;

// Module-level sorters so useMemo deps stay stable
const COLUMN_SORTERS: Record<string, (a: any, b: any) => number> = {
  campaign_name:                   (a, b) => (a?.campaign_name ?? '').localeCompare(b?.campaign_name ?? ''),
  ad_type:                         (a, b) => (a?.ad_type ?? '').localeCompare(b?.ad_type ?? ''),
  state:                           (a, b) => (a?.state ?? '').localeCompare(b?.state ?? ''),
  budget_type:                     (a, b) => (a?.budget_type ?? '').localeCompare(b?.budget_type ?? ''),
  start_date:                      (a, b) => (a?.start_date ?? '').localeCompare(b?.start_date ?? ''),
  end_date:                        (a, b) => (a?.end_date ?? '').localeCompare(b?.end_date ?? ''),
  targeting_settings:              (a, b) => (a?.targeting_settings ?? '').localeCompare(b?.targeting_settings ?? ''),
  portfolio_name:                  (a, b) => (a?.portfolio_name ?? '').localeCompare(b?.portfolio_name ?? ''),
  bid_strategy:                    (a, b) => (a?.bid_strategy ?? '').localeCompare(b?.bid_strategy ?? ''),
  budget_amount:                   (a, b) => (a?.budget_amount ?? 0) - (b?.budget_amount ?? 0),
  impressions:                     (a, b) => (a?.impressions ?? 0) - (b?.impressions ?? 0),
  clicks:                          (a, b) => (a?.clicks ?? 0) - (b?.clicks ?? 0),
  CTR:                             (a, b) => (a?.CTR ?? 0) - (b?.CTR ?? 0),
  spend:                           (a, b) => (a?.spend ?? 0) - (b?.spend ?? 0),
  CPC:                             (a, b) => (a?.CPC ?? 0) - (b?.CPC ?? 0),
  sales:                           (a, b) => (a?.sales ?? 0) - (b?.sales ?? 0),
  ACoS:                            (a, b) => (a?.ACoS ?? 0) - (b?.ACoS ?? 0),
  RoAS:                            (a, b) => (a?.RoAS ?? 0) - (b?.RoAS ?? 0),
  new_to_brand_orders:             (a, b) => (a?.new_to_brand_orders ?? 0) - (b?.new_to_brand_orders ?? 0),
  unit_ordered:                    (a, b) => (a?.unit_ordered ?? 0) - (b?.unit_ordered ?? 0),
  detail_page_views:               (a, b) => (a?.detail_page_views ?? 0) - (b?.detail_page_views ?? 0),
  new_to_brand_orders_percentage:  (a, b) => (a?.new_to_brand_orders_percentage ?? 0) - (b?.new_to_brand_orders_percentage ?? 0),
  new_to_brand_sales:              (a, b) => (a?.new_to_brand_sales ?? 0) - (b?.new_to_brand_sales ?? 0),
  new_to_brand_sales_percentage:   (a, b) => (a?.new_to_brand_sales_percentage ?? 0) - (b?.new_to_brand_sales_percentage ?? 0),
  viewable_impressions:            (a, b) => (a?.viewable_impressions ?? 0) - (b?.viewable_impressions ?? 0),
  CPM:                             (a, b) => (a?.CPM ?? 0) - (b?.CPM ?? 0),
  CVR:                             (a, b) => (a?.CVR ?? 0) - (b?.CVR ?? 0),
  top_of_search_impression_share:  (a, b) => (a?.top_of_search_impression_share ?? 0) - (b?.top_of_search_impression_share ?? 0),
  video_video_first_quartile:      (a, b) => (a?.video_video_first_quartile ?? 0) - (b?.video_video_first_quartile ?? 0),
  video_mid_point:                 (a, b) => (a?.video_mid_point ?? 0) - (b?.video_mid_point ?? 0),
  video_third_quartile:            (a, b) => (a?.video_third_quartile ?? 0) - (b?.video_third_quartile ?? 0),
  video_complete:                  (a, b) => (a?.video_complete ?? 0) - (b?.video_complete ?? 0),
  video_unmute:                    (a, b) => (a?.video_unmute ?? 0) - (b?.video_unmute ?? 0),
  video_through_rate:              (a, b) => (a?.video_through_rate ?? 0) - (b?.video_through_rate ?? 0),
  click_through_rate_for_views:    (a, b) => (a?.click_through_rate_for_views ?? 0) - (b?.click_through_rate_for_views ?? 0),
};

const CampaignList = (props) => {
  const {
    selected_marketplace,
    set_selected_marketplace,
    marketplace_list,
    set_marketplace_list,
    currency_list,
    set_currency_list,
    selected_currency_sign,
    set_selected_currency_sign,
    setIsVisible,
    setSelctedCampaignData,
    actionsSlot,
  } = props;
  const { token } = useToken();
  const contentStyle = {
    backgroundColor: token.colorBgElevated,
    borderRadius: token.borderRadiusLG,
    boxShadow: token.boxShadowSecondary,
    minWidth: "150px",
  };

  const contextValue = useContext(GlobalContext);
  const isAdmin = (contextValue as any)?.data?.isAdmin == 1;

  // Derive profile_id from the global account switcher.
  // Only Advertising-API accounts carry a profile_id — SP-API accounts don't have one.
  const selected_profile_id: string | undefined = (() => {
    try {
      const acc = JSON.parse((contextValue as any)?.data?.selected_account ?? "null");
      return acc?.credential_type === "Advertising-API" ? (acc?.profile_id ?? undefined) : undefined;
    } catch { return undefined; }
  })();

  const SYNC_COOLDOWN_KEY = "campaign_sync_until";
  const SYNC_COOLDOWN_MS = 60_000; // 60 seconds

  // Persist the applied filters so they survive a page refresh.
  const CAMPAIGN_FILTERS_KEY = "campaign_list_filters";
  const CAMPAIGN_METRICS_KEY = "campaign_list_metric_filters";

  const [loading, setLoading] = useState(true);
  const [initialLoading, setInitialLoading] = useState(true);
  const [syncing, setSyncing] = useState(() => {
    const until = Number(localStorage.getItem(SYNC_COOLDOWN_KEY) ?? 0);
    return Date.now() < until;
  });
  const [isOpenColumConfig, setIsOpenColumnConfig] = useState(false);
  const [totalPage, setTotalPage] = useState(1);
  const [all_campaign_list, set_all_campaign_list] = useState([]);
  const [list, setList] = useState([]);
  const [selectedCampaign, setSelectedCampaign] = useState([]);
  const [isOpenEditCampaign, setIsOpenEditCampaign] = useState(false);
  const [edit_campaign_data, set_edit_campaign_data] = useState({});
  const [isOpenBulkOperationModal, setIsOpenBulkOperationModal] = useState<boolean>(false);
  const [bulkOperationType, setbulkOperationType] = useState<string | undefined>(undefined);
  const [updatingCampaignStatus, setUpdatingCampaignStatus] = useState(false);
  // SP "Adjust reach on and off Amazon": changeable only once the backend says so.
  const [offAmazonWritable, setOffAmazonWritable] = useState(false);
  const [reachModalIds, setReachModalIds] = useState<string[] | null>(null);
  const [portfolioList, setPortfolioList] = useState([]);
  const [columnConfigLoading, setColumnConfigLoading] = useState(false);
  const DEFAULT_CAMPAIGN_COLUMNS = [
    "ad_type",
    "targeting_settings",
    "state",
    "budget_type",
    "start_date",
    "end_date",
    "budget_amount",
    "impressions",
    "clicks",
    "CTR",
    "spend",
    "CPC",
    "sales",
    "ACoS",
    "RoAS",
    "new_to_brand_orders",
    "unit_ordered",
    "portfolio_name",
    "bid_strategy",
    "detail_page_views",
    "new_to_brand_orders_percentage",
    "new_to_brand_sales",
    "new_to_brand_sales_percentage",
    "viewable_impressions",
  ];
  const [selectedFilterCheckbox, setSelectedFilterCheckbox] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("campaign_list_columns");
      if (saved) return JSON.parse(saved) as string[];
    } catch { /* ignore */ }
    return DEFAULT_CAMPAIGN_COLUMNS;
  });

  const [isOpenFilterDrawer, setIsOpenFilterDrawer] = useState(false);
  const [newFilter, setNewFilter] = useState({});
  const [allowApi, setAllowApi] = useState(false);

  const [sortFilters, setSortFilters] = useState("");
  const [sortOrderColumns, setSortOrderColumns] = useState("");
  const [sum_on_campaign, set_sum_on_campaign] = useState<Record<string, any>>({});
  const [metrics_filter_obj, set_metrics_filter_obj] = useState(() => {
    try {
      const saved = localStorage.getItem(CAMPAIGN_METRICS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch { /* ignore */ }
    return [
      {
        attribute: null,
        operator: null,
        value: "",
      },
    ];
  });
  const [pagination, setPagination] = useState({
    current: 1,
    pageSize: 20,
  });
  const [sortState, setSortState] = useState<{ field: string | null; order: 'ascend' | 'descend' | null }>({ field: 'start_date', order: 'descend' });

  // Derived — no separate state, no useEffect race condition
  const isAllCampaign = list.length > 0 && list.every((d: any) => selectedCampaign.includes(d.campaign_id));

  // Sort the full list before slicing so column-header sort works across all pages
  const sortedList = useMemo(() => {
    const fn = sortState.field ? COLUMN_SORTERS[sortState.field] : null;
    if (!fn || !sortState.order) return list;
    const sorted = [...list].sort(fn);
    return sortState.order === 'descend' ? sorted.reverse() : sorted;
  }, [list, sortState]);
  const [all_filters, set_all_filters] = useState(() => {
    const defaults = {
      page: 1,
      "per-page": DefaultPerPage,
      marketplace_id: null,
      search_key: "",
      ad_type: null,
      campaign_name: "",
      state: null,
      start_date: dayjs().subtract(30, "d"),
      end_date: dayjs().subtract(1, "d"),
      no_pagination: true,
      portfolio_id: null,
    };
    try {
      const saved = localStorage.getItem(CAMPAIGN_FILTERS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          ...defaults,
          ...parsed,
          // marketplace_id is derived from the active account, not persisted.
          marketplace_id: null,
          start_date: parsed.start_date ? dayjs(parsed.start_date) : defaults.start_date,
          end_date: parsed.end_date ? dayjs(parsed.end_date) : defaults.end_date,
        };
      }
    } catch { /* ignore */ }
    return defaults;
  });

  // Persist filters (dates serialized) and metric filters whenever they change,
  // so applied filters are restored after a page refresh.
  useEffect(() => {
    try {
      localStorage.setItem(
        CAMPAIGN_FILTERS_KEY,
        JSON.stringify({
          ...all_filters,
          start_date: all_filters?.start_date?.format?.("YYYY-MM-DD") ?? all_filters?.start_date,
          end_date: all_filters?.end_date?.format?.("YYYY-MM-DD") ?? all_filters?.end_date,
        })
      );
    } catch { /* ignore */ }
  }, [all_filters]);

  useEffect(() => {
    try {
      localStorage.setItem(CAMPAIGN_METRICS_KEY, JSON.stringify(metrics_filter_obj));
    } catch { /* ignore */ }
  }, [metrics_filter_obj]);

  // ── Automation bar state ─────────────────────────────────────────
  const [aiToggle, setAiToggle] = useState(false);
  const [ruleOptions, setRuleOptions] = useState<any[]>([]);
  const [ruleOptionsLoading, setRuleOptionsLoading] = useState(false);
  const [selectedRule, setSelectedRule] = useState<any>(null);
  const [applying, setApplying] = useState(false);
  const [applyModalOpen, setApplyModalOpen] = useState(false);
  const [applyForm, setApplyForm] = useState({ targetAcos: "", breakEven: "" });

  useEffect(() => {
    localStorage.setItem("token_type", "");
    // Determine if API calls are allowed based on user_data.stripe_status

    const userDataRaw = localStorage.getItem("user_data");
    const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if ((contextValue as any)?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
      }
    }
  }, [(contextValue as any)?.data?.selected_sub_user, (contextValue as any)?.data?.selected_account]);

  const handleTableChange = (_pag: any, _filters: any, sorter: any) => {
    setSortState({
      field: sorter?.field ?? null,
      order: sorter?.order ?? null,
    });
    // Reset to first page whenever sort changes
    setPagination(prev => ({ ...prev, current: 1 }));
  };
  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(
        getPreferredMarketplaceId(marketplace?.marketplace_list)
      );
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(
        marketplace?.currency_list[
          getPreferredMarketplaceId(marketplace?.marketplace_list)
        ]
      );
      set_all_filters({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
      const restoredMetrics = metrics_filter_obj.filter(
        (item) =>
          item.attribute !== null &&
          item.operator !== null &&
          item.value !== ""
      );
      GetCampaignList({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
        profile_id: selected_profile_id,
        start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
        end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
        metric_filter: restoredMetrics.length ? JSON.stringify(restoredMetrics) : [],
      });
      GetPortfolioList(getPreferredMarketplaceId(marketplace?.marketplace_list));
    } else {
      setLoading(false);
    }
  };
  const GetCampaignList = async (filters) => {
    const cacheKey = `campaign-list:${JSON.stringify(filters)}`;
    const cached = getCached(cacheKey);
    if (cached) {
      const payload = (cached as any)?.data ?? cached;
      if (payload?.campaign_filter) setSelectedFilterCheckbox(payload.campaign_filter);
      setOffAmazonWritable(payload?.off_amazon_writable === true);
      setList(payload?.records ?? []);
      setTotalPage(payload?.pagination?.totalCount ?? 0);
      set_sum_on_campaign(payload?.sum_of_column_data ?? payload?.sum_on_campaign ?? {});
      setLoading(false);
      setInitialLoading(false);
      return;
    }
    setList([]);
    setSelectedCampaign([]);
    const response = await MakeApiCall(
      `advertising/get-all-campaigns-list${ConvertParams(filters)}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setCached(cacheKey, response?.data);
      setLoading(false);
      setInitialLoading(false);
      const payload = (response?.data as any)?.data ?? response?.data;
      if (payload?.campaign_filter) {
        setSelectedFilterCheckbox(payload.campaign_filter);
        try { localStorage.setItem("campaign_list_columns", JSON.stringify(payload.campaign_filter)); } catch { /* ignore */ }
      }
      const tableData = payload?.records ?? payload?.table_data ?? [];
      setOffAmazonWritable(payload?.off_amazon_writable === true);
      setList(tableData);
      set_all_campaign_list(tableData);
      setTotalPage(payload?.pagination?.totalCount ?? 0);
      set_sum_on_campaign(payload?.sum_of_column_data ?? payload?.sum_on_campaign ?? {});
    } else {
      setLoading(false);
      setInitialLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  // Search as the user types, not on Enter alone.
  //
  // The box used to run the search only from onPressEnter, so typing a campaign name
  // and waiting did nothing at all — no request, no spinner, no empty state. With no
  // search button next to it there was nothing to suggest a key had to be pressed, so
  // the feature read as broken. Enter still works and is still instant; this is the
  // path for everyone who does not think to press it.
  //
  // The ref holds the term the list currently reflects. It starts null so the first
  // run only records the initial value — GetMarketplace has already issued that load,
  // and firing here too would double every page open.
  const lastSearchedName = useRef<string | null>(null);
  useEffect(() => {
    const name = all_filters?.campaign_name ?? "";
    if (lastSearchedName.current === null) {
      lastSearchedName.current = name;
      return;
    }
    if (lastSearchedName.current === name) return;

    // Long enough that typing a name is one request rather than twenty, short enough
    // that it still feels like a response to what was typed.
    const timer = setTimeout(() => {
      // Re-checked here, not just above: pressing Enter runs the search immediately and
      // stamps the ref, and this timer is already in flight by then. Without the check
      // every Enter would cost a second, identical request.
      if (lastSearchedName.current === name) return;
      lastSearchedName.current = name;
      setLoading(true);
      GetCampaignList({
        ...all_filters,
        campaign_name: name,
        start_date: all_filters?.start_date?.format("YYYY-MM-DD") ?? "",
        end_date: all_filters?.end_date?.format("YYYY-MM-DD") ?? "",
        order_column: sortOrderColumns,
        order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      });
    }, 450);
    return () => clearTimeout(timer);
  }, [all_filters?.campaign_name]);

  // Attribution window changed: refetch on the current filters, sort and metric filters
  // (pagination is client-side, so the current page is kept).
  const [attributionWindow] = useAttributionWindow();
  const attributionFirstRun = useRef(true);
  useEffect(() => {
    if (attributionFirstRun.current) {
      attributionFirstRun.current = false;
      return;
    }
    if (!allowApi || !selected_marketplace) return;
    const activeMetrics = metrics_filter_obj.filter(
      (item) =>
        item.attribute !== null &&
        item.operator !== null &&
        item.value !== ""
    );
    setLoading(true);
    GetCampaignList({
      ...all_filters,
      marketplace_id: selected_marketplace,
      profile_id: selected_profile_id,
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      start_date: all_filters?.start_date?.format("YYYY-MM-DD") ?? "",
      end_date: all_filters?.end_date?.format("YYYY-MM-DD") ?? "",
      metric_filter: activeMetrics.length ? JSON.stringify(activeMetrics) : [],
    });
  }, [attributionWindow]);

  const GetPortfolioList = async (marketplace_id) => {
    const response = await MakeApiCall(
      `advertising/all-portfolios?marketplace_id=${marketplace_id}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setPortfolioList(getArrayPayload(response?.data));
    } else {
      setPortfolioList([]);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  // ── Automation bar helpers ────────────────────────────────────────
  const GetRulesAndStrategies = async () => {
    if (!selected_marketplace) return;
    setRuleOptionsLoading(true);
    const [rulesResp, presetsResp] = await Promise.all([
      MakeApiCall(`rule-management/get-rules?marketplace_id=${selected_marketplace}&per-page=100`, "get", null, true),
      MakeApiCall("rule-presets", "get", null, true),
    ]);
    const opts: any[] = [];
    if (presetsResp?.status) {
      const presets = (presetsResp?.data as any)?.data || [];
      presets.forEach((p: any) => {
        opts.push({
          value: `preset::${p.key}`,
          label: `[AI] ${p.name}`,
          group: "AI Strategies",
          adType: p.ad_type || "SPONSORED_PRODUCTS",
          needsBreakEven: !!p.needs_break_even,
          raw: p,
          kind: "preset",
        });
      });
    }
    if (rulesResp?.status) {
      const rules = (rulesResp?.data as any)?.records || [];
      rules
        .filter((r: any) => r.rule_mode !== "AI_STRATEGY")
        .forEach((r: any) => {
          opts.push({
            value: `rule::${r.id}`,
            label: `[Rule] ${r.name}`,
            group: "My Rules",
            adType: null,
            needsBreakEven: false,
            raw: r,
            kind: "rule",
          });
        });
      rules
        .filter((r: any) => r.rule_mode === "AI_STRATEGY" && r.rule_status === "ACTIVE")
        .forEach((r: any) => {
          opts.push({
            value: `strategy::${r.id}`,
            label: `[AI] ${r.name}`,
            group: "Your Strategies",
            adType: null,
            needsBreakEven: false,
            raw: r,
            kind: "strategy",
          });
        });
    }
    setRuleOptions(opts);
    setRuleOptionsLoading(false);
  };

  const getSelectedAdTypes = (): Set<string> => {
    const types = new Set<string>();
    for (const id of selectedCampaign) {
      const camp = list.find((c: any) => c.campaign_id === id) as any;
      if (camp?.ad_type) types.add(String(camp.ad_type).toUpperCase());
    }
    return types;
  };

  const filteredRuleOptions = (() => {
    if (!ruleOptions.length) return [];
    const selTypes = getSelectedAdTypes();
    return ruleOptions.filter((opt) => {
      if (!opt.adType) return true; // custom rules always shown
      if (!selTypes.size) return true; // nothing selected → show all
      return selTypes.has(String(opt.adType).toUpperCase());
    });
  })();

  const handleApply = () => {
    if (!selectedRule) return;
    const selTypes = getSelectedAdTypes();
    const ruleAdType = selectedRule.adType ? String(selectedRule.adType).toUpperCase() : null;

    // Determine which selected campaigns are applicable
    const applicableCampaigns = selectedCampaign
      .map((id: string) => list.find((c: any) => c.campaign_id === id) as any)
      .filter(Boolean)
      .filter((c: any) => {
        if (!ruleAdType) return true;
        return String(c.ad_type || "").toUpperCase() === ruleAdType;
      });

    const skipped = selectedCampaign.length - applicableCampaigns.length;

    if (!applicableCampaigns.length) {
      const label = ruleAdType?.replace("SPONSORED_", "").replace("_", " ") || "this type";
      DisplayNotification("error", "No match", `None of the selected campaigns are ${label} campaigns.`);
      return;
    }

    if (selectedRule.kind === "preset") {
      // AI Strategy preset — need target ACoS
      setApplyModalOpen(true);
    } else {
      // Custom rule — apply directly
      doApplyRule(applicableCampaigns, skipped);
    }
  };

  const doApplyRule = async (applicableCampaigns: any[], skipped: number) => {
    if (!selectedRule) return;
    setApplying(true);
    const ruleId = selectedRule.raw?.id;
    const campaigns: Record<string, string> = {};
    applicableCampaigns.forEach((c: any) => { campaigns[c.campaign_id] = c.campaign_name || c.campaign_id; });

    const response = await MakeApiCall(`rule-management/${ruleId}/add-campaigns`, "post", { campaigns }, true);
    setApplying(false);
    if (response?.status) {
      const skippedNote = skipped ? ` (${skipped} campaign(s) skipped, wrong type)` : "";
      DisplayNotification("success", "Applied", `Rule applied to ${applicableCampaigns.length} campaign(s).${skippedNote}`);
      setSelectedRule(null);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const doApplyPreset = async (applicableCampaigns: any[], skipped: number) => {
    if (!selectedRule) return;
    const targetAcos = Number(applyForm.targetAcos);
    if (!targetAcos || targetAcos <= 0) {
      DisplayNotification("error", "Error", "Please enter a valid Target ACoS.");
      return;
    }
    if (selectedRule.needsBreakEven && (!applyForm.breakEven || Number(applyForm.breakEven) <= 0)) {
      DisplayNotification("error", "Error", "This strategy requires a Break-even ACoS.");
      return;
    }
    setApplying(true);
    const campaigns = applicableCampaigns.map((c: any) => ({ campaign_id: c.campaign_id, campaign_name: c.campaign_name }));
    const response = await MakeApiCall("rule-presets/bulk-apply", "post", {
      preset_key: selectedRule.raw?.key,
      marketplace_id: selected_marketplace,
      campaigns,
      target_acos: targetAcos,
      break_even: applyForm.breakEven ? Number(applyForm.breakEven) : undefined,
      activate: true,
      run_now: false,
    }, true);
    setApplying(false);
    setApplyModalOpen(false);
    setApplyForm({ targetAcos: "", breakEven: "" });
    if (response?.status) {
      const skippedNote = skipped ? ` (${skipped} skipped, wrong campaign type)` : "";
      DisplayNotification("success", "Applied", `AI Strategy applied to ${applicableCampaigns.length} campaign(s).${skippedNote}`);
      setSelectedRule(null);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const onPageNo = (page: number) => setPagination((prev) => ({ ...prev, current: page }));
  const onPerPage = (size: number) => setPagination({ current: 1, pageSize: size });

  const SaveCampaignStatus = async (state, campaignList) => {
    const response = await MakeApiCall(
      `advertising/update-bulk-campaign`,
      `put`,
      {
        marketplace_id: selected_marketplace,
        campaigns: campaignList.map((id: string) => ({ campaign_id: id, state })),
      },
      true
    );
    const refreshFilters = {
      ...all_filters,
      profile_id: selected_profile_id,
      order_column: sortOrderColumns,
      order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
      start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
      end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
    };
    if (response?.status) {
      // The summary is in the body's `data`; reading one level up found no status, so a
      // refused pause still said "paused successfully".
      const mutData = ((response?.data as any)?.data ?? {}) as any;
      const mutStatus = mutData?.status;
      const affected = mutData?.affected_count ?? 0;
      const failed = mutData?.failed_count ?? 0;
      const reason = (mutData?.actions ?? []).find((a: any) => a?.status === "failed")?.error;
      if (mutStatus === "failed" || (failed > 0 && affected === 0)) {
        DisplayNotification("error", "Not changed", reason ? `Amazon refused the change: ${reason}` : "Campaign update failed on Amazon. Please try again.");
      } else if (mutStatus === "partial" || failed > 0) {
        DisplayNotification("warning", "Partial", `${affected} campaign(s) updated, ${failed} failed on Amazon.`);
      } else {
        DisplayNotification("success", "Updated", `Campaign ${state === "ENABLED" ? "enabled" : "paused"} successfully.`);
      }
      GetCampaignList(refreshFilters);
    } else {
      DisplayNotification("error", "Error", response?.message || "Failed to update campaign.");
      GetCampaignList(refreshFilters);
    }
    setUpdatingCampaignStatus(false);
  };
  const items = [
    {
      key: "1",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("status");
          }}
        >
          Update Status
        </span>
      ),
    },
    {
      key: "2",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("budget");
          }}
        >
          Update Budget
        </span>
      ),
    },
    {
      key: "3",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("move_to_portfolio");
          }}
        >
          Move to Portfolio
        </span>
      ),
    },
    {
      key: "4",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("remove_portfolio");
          }}
        >
          Remove from Portfolio
        </span>
      ),
    },
    {
      key: "5",
      label: (
        <span
          onClick={() => {
            setIsOpenBulkOperationModal(true);
            setbulkOperationType("end_date");
          }}
        >
          End Date
        </span>
      ),
    },
    ...(offAmazonWritable
      ? [{
          key: "6",
          label: (
            <span
              onClick={() => {
                const ids = reachCampaignIds(selectedCampaign, list);
                if (!ids.length) {
                  DisplayNotification("info", "Off-Amazon reach", "Only Sponsored Products campaigns have this setting.");
                  return;
                }
                setReachModalIds(ids);
              }}
            >
              Off-Amazon Reach
            </span>
          ),
        }]
      : []),
  ];

  useEffect(() => {
    if (selected_marketplace && !ruleOptions.length) {
      GetRulesAndStrategies();
    }
  }, [selected_marketplace]);
  const defaultColumns = [
    {
      title: () => {
        return (
          <Checkbox
            checked={isAllCampaign}
            indeterminate={
              selectedCampaign.length > 0 &&
              selectedCampaign.length < (list?.length || 0)
            }
            onChange={(e) => {
              if (e.target.checked) {
                setSelectedCampaign(list.map((d: any) => d.campaign_id));
              } else {
                setSelectedCampaign([]);
              }
            }}
          />
        );
      },
      ellipsis: true,
      align: "left",
      fixed: "left",
      width: 80,
      render: (_, record) => {
        return (
          <Checkbox
            checked={selectedCampaign.includes(record?.campaign_id)}
            onChange={(e) => {
              const checkboxId = record?.campaign_id;
              setSelectedCampaign((prev) =>
                e?.target?.checked
                  ? [...prev, checkboxId]
                  : prev.filter((id) => id !== checkboxId)
              );
            }}
          />
        );
      },
    },
    // {
    //   title: "Sr. No.",
    //   ellipsis: true,
    //   align: "left",
    //   fixed: "left",
    //   width: 80,
    //   render: (text) => {
    //     return (
    //       <span>
    //         {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + text.key}
    //       </span>
    //     );
    //   },
    // },
    {
      title: "Campaign Name",
      width: 300,
      dataIndex: "campaign_name",
      key: "campaign_name",
      localSort: true,
      sorter: (a, b) => a?.campaign_name?.localeCompare(b?.campaign_name),
      render: (text, record) => {
        return (
          <span
            className="fw-bold text-gray-800"
            onClick={() => {
              setSelctedCampaignData(record);
              setIsVisible("ad_group");
            }}
            style={{ cursor: "pointer" }}
          >
            {text}
          </span>
        );
      },
    },
  ];
  // ── Per-row automation column (isolated — remove this block + import to disable) ──
  const automationColumns = [
    {
      // Shown to everyone (not part of the saved column choice), like the AI column.
      title: "Off-Amazon Reach",
      key: "off_amazon_reach_col",
      width: 160,
      render: (_: any, record: any) => (
        <ReachCell record={record} writable={offAmazonWritable} onChange={(id) => setReachModalIds([id])} />
      ),
    },
    {
      title: "AI Strategies & Rules",
      key: "ai_strategies_rules_col",
      width: 280,
      render: (_: any, record: any) => (
        <CampaignRowAutomationCell
          campaign={record}
          options={ruleOptions}
          optionsLoading={ruleOptionsLoading}
          marketplace_id={selected_marketplace}
        />
      ),
    },
  ];

  const actionColumns = [
    {
      title: "Action",
      fixed: "right",
      width: 100,
      render: (text) => {
        return (
          <div className="d-flex justify-content-between">
            <div className="mx-1">
              <button
                className="btn btn-icon btn-bg-light btn-active-color-success btn-sm"
                onClick={() => {
                  set_edit_campaign_data(text);
                  setIsOpenEditCampaign(true);
                }}
              >
                <i className="ki-outline ki-pencil fs-2 text-success"></i>
              </button>
            </div>

            {/* <Popconfirm
              title="Are you sure to delete this campaign ?"
              onConfirm={() => {
                // console.log(
                //   [{ campaign_id: text?.campaign_id }],
                //   "[ { campaign_id: text?.campaign_id },]"
                // );
                // message.destroy();
                // message.loading("Deleting...", 0);
                // DeleteWalmartCampaignAction([
                //   { campaign_id: text?.campaign_id },
                // ]);
              }}
              onCancel={() => {}}
              okText="Yes"
              cancelText="No"
            >
              <div className="mx-1">
                <button class="btn btn-icon btn-bg-light btn-active-color-primary btn-sm">
                  <i class="ki-outline ki-trash fs-2 text-danger"></i>
                </button>
              </div>
            </Popconfirm> */}
          </div>
        );
      },
    },
  ];
  const columns = [
    {
      title: "Type",
      dataIndex: "ad_type",
      key: "ad_type",
      localSort: true,
      sorter: (a, b) => a?.ad_type?.localeCompare(b?.ad_type),
      width: 150,
      render: (text) => {
        return (
          <Tag
            className="fw-bold"
            color={
              text === "SPONSORED_PRODUCTS"
                ? "gold"
                : text === "SPONSORED_DISPLAY"
                ? "green"
                : text === "SPONSORED_BRANDS"
                ? "geekblue"
                : "purple"
            }
            style={{ textTransform: "capitalize" }}
            // bordered={false}
          >
            {text}
          </Tag>
        );
      },
    },
    {
      title: "Status",
      dataIndex: "state",
      key: "state",
      width: 150,
      localSort: true,
      sorter: (a, b) => a?.state?.localeCompare(b?.state),
      render: (text, _) => {
        const upper = (text || "").toUpperCase();
        return (
          <>
            <Tag
              className="fw-bolder"
              color={
                upper === "PROPOSAL"
                  ? "blue"
                  : upper === "ENABLED"
                  ? "green"
                  : upper === "PAUSED"
                  ? "orange"
                  : upper === "COMPLETED"
                  ? "purple"
                  : "error"
              }
            >
              {upper || text}
            </Tag>
          </>
        );
      },
    },
    {
      title: "Budget Type",
      dataIndex: "budget_type",
      key: "budget_type",
      width: 150,
      localSort: true,
      sorter: (a, b) => a?.budget_type?.localeCompare(b?.budget_type),
    },
    {
      title: "Start Date",
      dataIndex: "start_date",
      key: "start_date",
      width: 120,
      localSort: true,
      defaultSortOrder: "descend" as const,
      sorter: (a, b) => a?.start_date?.localeCompare(b?.start_date),
    },
    {
      title: "End Date",
      dataIndex: "end_date",
      key: "end_date",
      width: 120,
      localSort: true,
      // sorter: (a, b) => a?.end_date?.localeCompare(b?.end_date),
      sorter: (a, b) => {
        const dateA = a?.end_date || "";
        const dateB = b?.end_date || "";
        return dateA?.localeCompare(dateB);
      },
      render: (text) => {
        const year = isNot2000SeriesYear(text);
        return <label>{year ? "No End Date" : text}</label>;
      },
    },
    {
      title: "Targeting Type",
      dataIndex: "targeting_settings",
      key: "targeting_settings",
      localSort: true,
      className: "min-w-150px",
      sorter: (a, b) => {
        const extractNumber = (str) => {
          if (!str) return NaN; // Handle null or undefined
          const match = str.match(/\d+/); // Extract numeric part
          return match ? parseInt(match[0], 10) : NaN;
        };

        const isNumericA = !isNaN(extractNumber(a?.targeting_settings));
        const isNumericB = !isNaN(extractNumber(b?.targeting_settings));

        if (isNumericA && isNumericB) {
          // Both are alphanumeric with numeric parts
          return (
            extractNumber(a?.targeting_settings) -
            extractNumber(b?.targeting_settings)
          );
        } else if (isNumericA) {
          return -1; // Prioritize alphanumeric values
        } else if (isNumericB) {
          return 1; // Deprioritize plain text
        } else {
          // Both are plain text, handle null gracefully
          const valA = a?.targeting_settings || ""; // Fallback to empty string
          const valB = b?.targeting_settings || ""; // Fallback to empty string
          return valA?.localeCompare(valB);
        }
      },
      render: (type) => {
        return (
          <label>
            {type === "T00020"
              ? "Contextual"
              : type === "T00030"
              ? "Audiences"
              : type}
          </label>
        );
      },
    },
    {
      title: "Budget",
      dataIndex: "budget_amount",
      key: "budget_amount",
      width: 120,
      localSort: true,
      sorter: (a, b) => a?.budget_amount - b?.budget_amount,
      render: (text) => {
        return (
          <span className="">
            {selected_currency_sign}
            {text}
          </span>
        );
      },
    },
    {
      title: "Impressions",
      dataIndex: "impressions",
      key: "impressions",
      width: 150,
      localSort: true,
      sorter: (a, b) => a?.impressions - b?.impressions,
      render: (text) => {
        return <span>{text || "0"}</span>;
      },
    },
    {
      title: "Clicks",
      dataIndex: "clicks",
      key: "clicks",
      width: 120,
      localSort: true,
      sorter: (a, b) => a?.clicks - b?.clicks,
      render: (text) => {
        return <span>{text || "0"}</span>;
      },
    },
    {
      title: "Clickthrough rate (CTR)",
      dataIndex: "CTR",
      key: "CTR",
      width: 220,
      localSort: true,
      sorter: (a, b) => a?.CTR - b?.CTR,
      render: (text) => {
        return <span>{parseFloat(text) || "0"}%</span>;
      },
    },
    {
      title: "Spend",
      dataIndex: "spend",
      key: "spend",
      width: 120,
      localSort: true,
      sorter: (a, b) => a?.spend - b?.spend,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign}
            {text || "0"}
          </span>
        );
      },
    },
    {
      title: "Cost-per-click (CPC)",
      dataIndex: "CPC",
      key: "CPC",
      width: 200,
      localSort: true,
      sorter: (a, b) => a?.CPC - b?.CPC,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign}
            {text || "0"}
          </span>
        );
      },
    },
    {
      title: "Sales",
      dataIndex: "sales",
      key: "sales",
      width: 120,
      localSort: true,
      sorter: (a, b) => a?.sales - b?.sales,
      render: (text) => {
        return (
          <span>
            {selected_currency_sign}
            {text || "0"}
          </span>
        );
      },
    },
    {
      title: "Advertising cost of sales (ACOS)",
      dataIndex: "ACoS",
      key: "ACoS",
      width: 270,
      localSort: true,
      sorter: (a, b) => a?.ACoS - b?.ACoS,
      render: (text) => {
        // Fallback matches the sibling metric columns (CTR/CPC): without it a campaign with no
        // report data for the selected range rendered a bare "%" with no number in front.
        return <span>{parseFloat(text) || "0"}%</span>;
      },
    },
    {
      title: "Return on ad spend (ROAS)",
      dataIndex: "RoAS",
      key: "RoAS",
      width: 200,
      localSort: true,
      sorter: (a, b) => a?.RoAS - b?.RoAS,
      render: (text) => {
        // Same fallback as ACoS above — this rendered a fully blank cell when the metric was absent.
        return (
          <span>
            {/* {selected_currency_sign} */}
            {parseFloat(text) || "0"}
          </span>
        );
      },
    },

    {
      title: "New-to-brand (NTB) orders",
      dataIndex: "new_to_brand_orders",
      key: "new_to_brand_orders",
      width: 240,
      localSort: true,
      sorter: (a, b) => a?.new_to_brand_orders - b?.new_to_brand_orders,
      render: (text) => {
        return <span>{text || "0"}</span>;
      },
    },
    {
      title: "Orders",
      dataIndex: "unit_ordered",
      key: "unit_ordered",
      width: 120,
      localSort: true,
      sorter: (a, b) => a?.unit_ordered - b?.unit_ordered,
      render: (text) => {
        return <span>{text || "0"}</span>;
      },
    },
    {
      title: "Portfolio",
      dataIndex: "portfolio_name",
      key: "portfolio_name",
      width: 150,
      sorter: (a, b) => {
        const extractNumber = (str) => {
          if (!str) return NaN; // Handle null or undefined
          const match = str.match(/\d+/); // Extract numeric part
          return match ? parseInt(match[0], 10) : NaN;
        };

        const isNumericA = !isNaN(extractNumber(a?.portfolio_name));
        const isNumericB = !isNaN(extractNumber(b?.portfolio_name));

        if (isNumericA && isNumericB) {
          // Both are alphanumeric with numeric parts
          return (
            extractNumber(a?.portfolio_name) - extractNumber(b?.portfolio_name)
          );
        } else if (isNumericA) {
          return -1; // Prioritize alphanumeric values
        } else if (isNumericB) {
          return 1; // Deprioritize plain text
        } else {
          // Both are plain text, handle null gracefully
          const valA = a?.portfolio_name || ""; // Fallback to empty string
          const valB = b?.portfolio_name || ""; // Fallback to empty string
          return valA?.localeCompare(valB);
        }
      },
    },
    {
      title: "Campaign bidding strategy",
      dataIndex: "bid_strategy",
      key: "bid_strategy",
      width: 250,
      localSort: true,
      sorter: (a, b) => {
        const extractNumber = (str) => {
          if (!str) return NaN; // Handle null or undefined
          const match = str.match(/\d+/); // Extract numeric part
          return match ? parseInt(match[0], 10) : NaN;
        };

        const isNumericA = !isNaN(extractNumber(a?.bid_strategy));
        const isNumericB = !isNaN(extractNumber(b?.bid_strategy));

        if (isNumericA && isNumericB) {
          // Both are alphanumeric with numeric parts
          return (
            extractNumber(a?.bid_strategy) - extractNumber(b?.bid_strategy)
          );
        } else if (isNumericA) {
          return -1; // Prioritize alphanumeric values
        } else if (isNumericB) {
          return 1; // Deprioritize plain text
        } else {
          // Both are plain text, handle null gracefully
          const valA = a?.bid_strategy || ""; // Fallback to empty string
          const valB = b?.bid_strategy || ""; // Fallback to empty string
          return valA?.localeCompare(valB);
        }
      },
    },
    // {
    //   title: "Cost type",
    //   dataIndex: "cost_type",
    //   key: "cost_type",
    //   width: 150,
    //   localSort: true,
    //   sorter: (a, b) => a?.cost_type?.localeCompare(b?.cost_type),
    // },
    {
      title: "Top-of-search impression share (IS)",
      dataIndex: "top_of_search_impression_share",
      key: "top_of_search_impression_share",
      width: 200,
      localSort: true,
      // Numeric compare: these arrive as numbers from the report queries, and calling the
      // string-only localeCompare on a number throws ("not a function").
      sorter: (a, b) =>
        (a?.top_of_search_impression_share ?? 0) - (b?.top_of_search_impression_share ?? 0),
    },
    {
      title: "Top-of-search bid adjustment",
      dataIndex: "top_of_search_bid_adjustment_new_feature_new",
      key: "top_of_search_bid_adjustment_new_feature_new",
      width: 230,
      localSort: true,
      sorter: (a, b) =>
        a?.top_of_search_bid_adjustment_new_feature_new?.localeCompare(
          b?.top_of_search_bid_adjustment_new_feature_new
        ),
    },
    {
      title: "Detail Page Views (DPV)",
      dataIndex: "detail_page_views",
      key: "detail_page_views",
      width: 200,
      localSort: true,
      sorter: (a, b) => a?.detail_page_views - b?.detail_page_views,
    },
    {
      title: "% of orders new-to-brand (NTB)",
      dataIndex: "new_to_brand_orders_percentage",
      key: "new_to_brand_orders_percentage",
      width: 200,
      localSort: true,
      sorter: (a, b) =>
        a?.new_to_brand_orders_percentage - b?.new_to_brand_orders_percentage,
    },
    {
      title: "New-to-brand (NTB) sales",
      dataIndex: "new_to_brand_sales",
      key: "new_to_brand_sales",
      width: 150,
      localSort: true,
      sorter: (a, b) => a?.new_to_brand_sales - b?.new_to_brand_sales,
    },
    {
      title: "% of sales new-to-brand (NTB)",
      dataIndex: "new_to_brand_sales_percentage",
      key: "new_to_brand_sales_percentage",
      width: 150,
      localSort: true,
      sorter: (a, b) =>
        a?.new_to_brand_sales_percentage - b?.new_to_brand_sales_percentage,
    },
    {
      title: "Viewable impressions",
      dataIndex: "viewable_impressions",
      key: "viewable_impressions",
      width: 150,
      localSort: true,
      sorter: (a, b) => a?.viewable_impressions - b?.viewable_impressions,
    },
    {
      title: "Video first quartile",
      dataIndex: "video_video_first_quartile",
      key: "video_video_first_quartile",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_video_first_quartile ?? 0) - (b?.video_video_first_quartile ?? 0),
    },
    {
      title: "Video midpoint",
      dataIndex: "video_mid_point",
      key: "video_mid_point",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_mid_point ?? 0) - (b?.video_mid_point ?? 0),
    },
    {
      title: "Video third quartile",
      dataIndex: "video_third_quartile",
      key: "video_third_quartile",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_third_quartile ?? 0) - (b?.video_third_quartile ?? 0),
    },
    {
      title: "Video complete",
      dataIndex: "video_complete",
      key: "video_complete",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_complete ?? 0) - (b?.video_complete ?? 0),
    },
    {
      title: "Video unmute",
      dataIndex: "video_unmute",
      key: "video_unmute",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_unmute ?? 0) - (b?.video_unmute ?? 0),
    },
    {
      title: "View-through rate (VTR)",
      dataIndex: "video_through_rate",
      key: "video_through_rate",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.video_through_rate ?? 0) - (b?.video_through_rate ?? 0),
    },
    {
      title: "Click-through rate for views (CTR)",
      dataIndex: "click_through_rate_for_views",
      key: "click_through_rate_for_views",
      width: 200,
      localSort: true,
      sorter: (a, b) => (a?.click_through_rate_for_views ?? 0) - (b?.click_through_rate_for_views ?? 0),
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },

    {
      title: "CPM",
      dataIndex: "CPM",
      key: "CPM",
      width: 150,
      localSort: true,
      sorter: (a, b) => (a?.CPM ?? 0) - (b?.CPM ?? 0),
      render: (text) => {
        return <span>{NumberWithCommas(text)}</span>;
      },
    },
    // {
    //   title: "Targeting Type",
    //   dataIndex: "targeting_settings",
    //   key: "targeting_settings",
    //   localSort: true,
    //   width: 140,
    //   render: (text) => {
    //     return (
    //       <Tag
    //         className="fw-bolder"
    //         color={
    //           text === "MANUAL" ? "magenta" : text === "AUTO" ? "blue" : ""
    //         }
    //         style={{ textTransform: "capitalize" }}
    //         bordered={false}
    //       >
    //         {text}
    //       </Tag>
    //     );
    //   },
    // },
  ];
  // const onPageNo = (e) => {
  //   set_all_filters({ ...all_filters, page: e });
  //   setLoading(true);
  //   const apiObj = {
  //     ...all_filters,
  //     page: e,
  //     "per-page": all_filters?.["per-page"],
  //     start_date: moment(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
  //     end_date: moment(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
  //     order_column: sortOrderColumns,
  //     order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
  //   };
  //   GetCampaignList(apiObj);
  // };

  // const onPerPage = (e) => {
  //   set_all_filters({ ...all_filters, page: 1, "per-page": e });
  //   setLoading(true);
  //   const apiObj = {
  //     ...all_filters,
  //     page: 1,
  //     "per-page": e,
  //     start_date: moment(all_filters?.start_date?.$d).format("YYYY-MM-DD"),
  //     end_date: moment(all_filters?.end_date?.$d).format("YYYY-MM-DD"),
  //     order_column: sortOrderColumns,
  //     order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
  //   };
  //   GetCampaignList(apiObj);
  // };
  const checkoxOptions = columns?.map((d) => ({
    label: d?.title,
    value: d?.dataIndex,
  }));
  // function downloadXlsxFile(url) {
  //   fetch(url)
  //     .then((response) => {
  //       return response.blob();
  //     })
  //     .then((blob) => {
  //       console.log(blob, "-----------------");
  //       if (validateBlobFile(blob)) {
  //         // Create a temporary URL for the blob
  //         const fileURL = URL.createObjectURL(blob);
  //         console.log(fileURL, "blob");

  //         // Create a link element
  //         const link = document.createElement("a");
  //         link.href = fileURL;
  //         link.download = `campaign_list.xlsx`; // Specify the desired filename

  //         // Simulate a click on the link to initiate the download
  //         message.destroy();
  //         link.click();
  //         // Clean up the temporary URL
  //         URL.revokeObjectURL(fileURL);
  //       } else {
  //         message.destroy();
  //         handleBlobError(blob);
  //       }
  //     })
  //     .catch((error) => {
  //       message.destroy();
  //       message.error("Error in file");
  //     });
  // }

  // function validateBlobFile(blob) {
  //   if (
  //     blob.type !==
  //     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  //   ) {
  //     return false;
  //   }
  //   return true;
  // }

  // const handleBlobError = async (blob) => {
  //   try {
  //     console.log(blob, "blob");
  //     const newBlob = await blob.text();
  //     message.destroy();
  //     message.error(newBlob.split(".")?.[0]);
  //   } catch (error) {
  //     return "Invalid File";
  //     // Handle the error accordingly
  //   }
  // };
  const SaveCampaignColumnConfig = async () => {
    try { localStorage.setItem("campaign_list_columns", JSON.stringify(selectedFilterCheckbox)); } catch { /* ignore */ }
    message.loading("Saving...", 0);
    const response = await MakeApiCall(
      `advertising/new-campaign-creation/update-campaign-filter`,
      `post`,
      {
        campaign_filter: selectedFilterCheckbox,
      },
      true
    );
    if (response?.status) {
      setLoading(true);
      setColumnConfigLoading(false);
      GetCampaignList({
        ...all_filters,
        order_column: sortOrderColumns,
        order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
        start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
        end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
      });
      setIsOpenColumnConfig(false);
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      setColumnConfigLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  const AddCommas = (number) => {
    return number?.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  };
  const PaginationConfig = (props) => {
    const {
      table = true,
      pageSize,
      currentPage,
      page,
      totalPage,
      onChange = () => {},
    } = props;

    if (!table) {
      return (
        <Pagination
          pageSize={pageSize}
          page={page}
          totalPage={totalPage}
          onPerPage={(e, r) => {
            onChange(r, e);
          }}
          onPageNo={(e, t) => {
            onChange(e, t);
          }}
        />
      );
    }
    return {
      pageSize: pageSize,
      current: page,
      total: totalPage,
      onChange: (e, f) => {
        onChange(e, f);
      },
      showSizeChanger: true, // To show page size options
      pageSizeOptions: [10, 20, 50, 100], // Page size options
      showTotal: (total, range) =>
        `${AddCommas(range[0] || 0)}-${AddCommas(range[1] || 0)} of ${AddCommas(
          total || 0
        )} items`,
    };
  };

  return (
    <CampaignWrapper>
      <div className="row">
        {/*begin::Col*/}
        <div className="col-xxl-12">
          {/*begin::Tables Widget 9*/}
          <div className="card card-xxl-stretch mb-5 mb-xl-8">
            {/*begin::Header*/}
            <div className="card-header border-0" style={{ flexWrap: "nowrap" }}>
              <div className="d-flex align-items-center gap-2 p-2">
                <div className="position-relative me-2">
                  <Input
                    style={{ width: "220px" }}
                    prefix={
                      <i className="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                    }
                    className="form-control d-flex"
                    placeholder="Search by Campaign Name"
                    size="large"
                    value={all_filters?.campaign_name}
                    onChange={(e) => {
                      const apiObj = {
                        ...all_filters,
                        campaign_name: (e.target as HTMLInputElement).value,
                      };
                      set_all_filters(apiObj);
                    }}
                    onPressEnter={(e) => {
                      // Tell the debounce this term is already being searched, so its
                      // pending timer does not repeat the request.
                      lastSearchedName.current = (e.target as HTMLInputElement).value;
                      const apiObj = {
                        ...all_filters,
                        start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
                        end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
                        campaign_name: (e.target as HTMLInputElement).value,
                        order_column: sortOrderColumns,
                        order_value: sortFilters?.startsWith("-")
                          ? "SORT_ASC"
                          : "SORT_DESC",
                      };
                      setLoading(true);
                      GetCampaignList(apiObj);
                    }}
                  />
                </div>

                {/* ── Automation bar ── */}
                <div className="d-flex align-items-center gap-2" style={{ flexWrap: "nowrap" }}>
                  {/* Pill toggle */}
                  <div
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      background: "var(--color-surface-raised)",
                      border: "1px solid var(--color-border)",
                      borderRadius: "8px",
                      padding: "0 10px",
                      height: "32px",
                      flexShrink: 0,
                      cursor: selectedCampaign.length === 0 ? "not-allowed" : "pointer",
                      userSelect: "none",
                      opacity: selectedCampaign.length === 0 ? 0.5 : 1,
                    }}
                    onClick={() => selectedCampaign.length > 0 && setAiToggle((v) => !v)}
                  >
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        color: "var(--color-text-secondary)",
                        fontSize: "13px",
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                        pointerEvents: selectedCampaign.length === 0 ? "none" : "auto",
                      }}
                    >
                      <i className="ki-outline ki-rocket fs-6" />
                      AI Strategies &amp; Rules
                      <Switch
                        size="small"
                        checked={aiToggle}
                        disabled={selectedCampaign.length === 0}
                        onClick={(_, e) => e.stopPropagation()}
                        onChange={setAiToggle}
                      />
                    </div>
                  </div>

                  {/* Dropdown — enabled only when AI toggle is ON */}
                  <Select
                    size="middle"
                    disabled={!aiToggle}
                    loading={ruleOptionsLoading}
                    placeholder="Select strategy / rule"
                    popupMatchSelectWidth={true}
                    style={{ width: 360, flexShrink: 0, opacity: aiToggle ? 1 : 0.45 }}
                    value={selectedRule?.value ?? null}
                    onChange={(val) => {
                      const opt = filteredRuleOptions.find((o) => o.value === val);
                      setSelectedRule(opt ?? null);
                    }}
                    options={[
                      {
                        label: "Your Strategies",
                        options: filteredRuleOptions
                          .filter((o) => o.kind === "strategy")
                          .map((o) => ({ value: o.value, label: o.label })),
                      },
                      {
                        label: "AI Strategies",
                        options: filteredRuleOptions
                          .filter((o) => o.kind === "preset")
                          .map((o) => ({ value: o.value, label: o.label })),
                      },
                      {
                        label: "My Rules",
                        options: filteredRuleOptions
                          .filter((o) => o.kind === "rule")
                          .map((o) => ({ value: o.value, label: o.label })),
                      },
                    ]}
                    allowClear
                    onClear={() => setSelectedRule(null)}
                  />

                  {/* Apply button — always visible; tooltip explains why it's disabled */}
                  <Tooltip
                    title={
                      !aiToggle
                        ? "Enable AI Strategies & Rules to apply"
                        : selectedCampaign.length === 0
                        ? "Select at least one campaign to apply"
                        : !selectedRule
                        ? "Choose a strategy or rule from the dropdown"
                        : ""
                    }
                  >
                    <span style={{ flexShrink: 0 }}>
                      <button
                        className="btn btn-primary btn-sm fw-bold"
                        disabled={applying || !aiToggle || !selectedRule || selectedCampaign.length === 0}
                        onClick={handleApply}
                      >
                        {applying ? "Applying…" : "Apply"}
                      </button>
                    </span>
                  </Tooltip>
                </div>
              </div>
              {(() => {
                const toolbarActions = (
                  <>
                <AttributionToggle className="me-3" />
                <div className="position-relative me-2">
                  <Tooltip title={selectedCampaign.length === 0 ? "Select campaigns to update them together" : ""}>
                    <span>
                      <Dropdown
                        menu={{ items }}
                        placement="bottom"
                        disabled={selectedCampaign.length === 0}
                        trigger={["click"]}
                      >
                        <button className="btn btn-light-primary btn-sm" disabled={selectedCampaign.length === 0}>
                          Bulk update{selectedCampaign.length > 0 ? ` (${selectedCampaign.length})` : ""}
                        </button>
                      </Dropdown>
                    </span>
                  </Tooltip>
                </div>
                <div className="position-relative me-2">
                  <Dropdown
                    disabled={list?.length === 0 || loading || columnConfigLoading}
                    trigger={["click"]}
                    open={isOpenColumConfig}
                    onOpenChange={(flag) => {
                      setIsOpenColumnConfig(flag);
                    }}
                    dropdownRender={() => (
                      // <div className="" style={contentStyle}>
                      <div
                        className=""
                        style={{
                          boxShadow: "0px 0px 30px rgba(0, 0, 0, 0.3)",
                          background: "var(--color-surface-raised)",
                        }}
                      >
                        <div>
                          <div
                            style={{
                              minHeight: "306px",
                              maxHeight: "306px",
                              minWidth: "200px",
                              // border: "1px solid #e6332a8a",
                              borderRadius: "7px",
                              overflow: "auto",
                              padding: "5px 20px",
                            }}
                            className=""
                          >
                            <div className="my-3" />
                            <Checkbox.Group
                              value={selectedFilterCheckbox}
                              className=""
                              options={checkoxOptions}
                              onChange={(value) => {
                                setSelectedFilterCheckbox(value);
                              }}
                              style={{
                                display: "grid",
                                justifyContent: "center",
                                gap: "5px",
                              }}
                            />
                            <div className="separator border-gray-200 mt-3 mb-2" />
                            <div className="mb-2 text-end">
                              <button
                                className="btn btn-primary btn-sm me-4"
                                disabled={columnConfigLoading}
                                onClick={() => {
                                  setColumnConfigLoading(true);
                                  SaveCampaignColumnConfig();
                                }}
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  >
                    <button className="btn btn-secondary btn-sm">
                      Column Config
                    </button>
                  </Dropdown>
                </div>
                <div
                  className="position-relative me-2"
                  onClick={() => {
                    setIsOpenFilterDrawer(true);
                    set_metrics_filter_obj([
                      ...metrics_filter_obj,
                      // {
                      //   attribute: null,
                      //   operator: null,
                      //   value: "",
                      // },
                    ]);
                  }}
                >
                  <button className="btn btn-primary btn-sm">
                    Filters <i className="ki-outline ki-filter fs-2 ms-1"></i>
                  </button>
                </div>
                {isAdmin && (
                <div className="position-relative me-2">
                  <Tooltip title={syncing ? "Sync in progress…" : "Pull latest campaigns from Amazon"}>
                    <button
                      className="btn btn-light-primary h-40px"
                      disabled={syncing}
                      onClick={async () => {
                        setSyncing(true);
                        localStorage.setItem(SYNC_COOLDOWN_KEY, String(Date.now() + SYNC_COOLDOWN_MS));
                        const resp = await MakeApiCall(
                          "advertising/campaigns/sync",
                          "POST",
                          { marketplace_id: selected_marketplace },
                          true
                        );
                        if (resp?.status) {
                          message.success("Sync started, campaigns will update in ~1 minute.");
                          setTimeout(() => {
                            setSyncing(false);
                            localStorage.removeItem(SYNC_COOLDOWN_KEY);
                          }, SYNC_COOLDOWN_MS);
                        } else {
                          setSyncing(false);
                          localStorage.removeItem(SYNC_COOLDOWN_KEY);
                          message.error(resp?.message || "Sync failed.");
                        }
                      }}
                    >
                      {syncing ? (
                        <span className="spinner-border spinner-border-sm me-1" />
                      ) : (
                        <i className="ki-outline ki-arrows-circle fs-4 me-1" />
                      )}
                      Sync
                    </button>
                  </Tooltip>
                </div>
                )}
                <div className="position-relative me-2">
                  <button
                    className="btn export-button h-40px"
                    onClick={() => {
                      const data = {
                        ...all_filters,
                        start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
                        end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
                        marketplace_id: selected_marketplace,
                      };
                      message.loading("Preparing export...", 0);
                      DownloadCsvUsingApi(
                        `${ENDPOINT}advertising/campaigns/export${ConvertParams(data)}`,
                        "campaign_list"
                      );
                    }}
                  >
                    <CloudUploadOutlined />
                    Export
                  </button>
                </div>
                  </>
                );
                return actionsSlot
                  ? createPortal(toolbarActions, actionsSlot)
                  : <div className="card-toolbar">{toolbarActions}</div>;
              })()}
            </div>
            {/*end::Header*/}
            <div className="px-6 pt-3">
              <Alert
                type="warning"
                showIcon
                message="Please filter by the same Campaign Type and Status (Enabled) before applying campaign type-based strategies in bulk."
              />
            </div>
            {/*begin::Body*/}
            <div className="card-body py-2">
              {/*begin::Table container*/}
              <div className="table-responsive">
                {initialLoading ? (
                  <TableSkeleton
                    columns={[
                      ...defaultColumns,
                      ...columns?.filter((d) =>
                        selectedFilterCheckbox?.includes(d?.dataIndex)
                      ),
                      ...actionColumns,
                    ]}
                    rowCount={10}
                  />
                ) : list?.length > 0 ? (
                  <>
                    <Table
                      columns={([
                        ...defaultColumns,
                        ...columns?.filter((d) =>
                          selectedFilterCheckbox?.includes(d?.dataIndex)
                        ),
                        ...automationColumns,
                        ...actionColumns,
                      ]) as any}
                      sticky={{
                        offsetHeader: 10,
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 330px)",
                      }}
                      fixed="top"
                      dataSource={sortedList.slice(
                        (pagination.current - 1) * pagination.pageSize,
                        pagination.current * pagination.pageSize
                      )}
                      rowKey="campaign_id"
                      loading={loading}
                      pagination={false}
                      onChange={handleTableChange}
                      summary={() => (
                        <Table.Summary fixed>
                          <Table.Summary.Row>
                            <Table.Summary.Cell index={0} colSpan={3}>
                              <label className="fw-bold fs-5">
                                Total {sum_on_campaign?.campaign_count}{" "}
                                Campaigns
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell
                              index={1}
                              colSpan={3}
                            ></Table.Summary.Cell>
                            <Table.Summary.Cell
                              index={2}
                              colSpan={2}
                            ></Table.Summary.Cell>
                            <Table.Summary.Cell index={3}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}
                                {sum_on_campaign?.budget}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={4}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.impressions}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={5}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.clicks}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={6}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.CTR} %
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={7}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}
                                {sum_on_campaign?.spend}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={8}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign} {sum_on_campaign?.CPC}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={9}>
                              <label className="fw-bold fs-5">
                                {selected_currency_sign}
                                {sum_on_campaign?.sales}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={10}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.ACoS} %
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={11}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.RoAS}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={12}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.new_to_brand_orders}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell index={13}>
                              <label className="fw-bold fs-5">
                                {sum_on_campaign?.unit_ordered}
                              </label>
                            </Table.Summary.Cell>
                            <Table.Summary.Cell
                              index={13}
                              colSpan={2}
                            ></Table.Summary.Cell>
                            <Table.Summary.Cell index={14}></Table.Summary.Cell>
                          </Table.Summary.Row>
                        </Table.Summary>
                      )}
                    />
                    {/* <EsfTable
                      columns={[
                        ...defaultColumns,
                        ...columns?.filter((d) =>
                          selectedFilterCheckbox?.includes(d?.dataIndex)
                        ),
                        ...automationColumns,
                        ...actionColumns,
                      ]}
                      sticky={{
                        offsetHeader: "10px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 330px)",
                      }}
                      fixed="top"
                      dataSource={list}
                      rowKey="campaign_id"
                      loading={loading}
                      pagination={true}
                      setSortFilters={setSortFilters}
                      sortFilters={sortFilters}
                      setSortOrderColumns={setSortOrderColumns}
                      onSortChange={(
                        sort,
                        currentPage,
                        pageSize,
                        order_column
                      ) => {
                        set_all_filters({
                          ...all_filters,
                          page: currentPage,
                          "per-page": pageSize,
                        });
                        // setList([]);
                        // setLoading(true);
                        // GetCampaignList({
                        //   ...all_filters,
                        //   page: 1,
                        //   "per-page": DefaultPerPage,
                        //   start_date: moment(all_filters?.start_date?.$d).format(
                        //     "YYYY-MM-DD"
                        //   ),
                        //   end_date: moment(all_filters?.end_date?.$d).format(
                        //     "YYYY-MM-DD"
                        //   ),
                        //   order_column: order_column,
                        //   order_value: sort?.startsWith("-")
                        //     ? "SORT_ASC"
                        //     : "SORT_DESC",
                        // });
                      }}
                    /> */}
                  </>
                ) : loading ? (
                  // A refetch empties the list before the request goes out, so search,
                  // filter and sort all flashed "No data" while still loading — which
                  // reads as "nothing matched" at the one moment we do not know yet.
                  // The Table's own loading overlay cannot cover this: it is only
                  // mounted when there are already rows to show.
                  <TableSkeleton
                    columns={[
                      ...defaultColumns,
                      ...columns?.filter((d) =>
                        selectedFilterCheckbox?.includes(d?.dataIndex)
                      ),
                      ...actionColumns,
                    ]}
                    rowCount={10}
                  />
                ) : (
                  <>
                    <NoDataTable columns={columns} type="no-data" />
                  </>
                )}
              </div>
              <Pagination
                loading={loading || list?.length === 0}
                pageSize={pagination.pageSize}
                page={pagination.current}
                totalPage={sortedList.length}
                onPerPage={onPerPage}
                onPageNo={onPageNo}
              />
            </div>
            {/*begin::Body*/}
          </div>
          {/*end::Tables Widget 9*/}
        </div>
        {/*end::Col*/}
      </div>
      {/* Apply AI Strategy modal */}
      <Modal
        open={applyModalOpen}
        title={`Apply: ${selectedRule?.raw?.name || selectedRule?.label || ""}`}
        onCancel={() => { setApplyModalOpen(false); setApplyForm({ targetAcos: "", breakEven: "" }); }}
        onOk={() => {
          const selTypes = getSelectedAdTypes();
          const ruleAdType = selectedRule?.adType ? String(selectedRule.adType).toUpperCase() : null;
          const applicableCampaigns = selectedCampaign
            .map((id: string) => list.find((c: any) => c.campaign_id === id) as any)
            .filter(Boolean)
            .filter((c: any) => !ruleAdType || String(c.ad_type || "").toUpperCase() === ruleAdType);
          const skipped = selectedCampaign.length - applicableCampaigns.length;
          doApplyPreset(applicableCampaigns, skipped);
        }}
        okText={applying ? "Applying…" : "Apply"}
        okButtonProps={{ disabled: applying, loading: applying }}
        width={420}
      >
        <div className="mb-3">
          <div className="text-muted fs-7 mb-3">
            {selectedCampaign.length} campaign(s) selected
            {selectedRule?.adType && ` · Strategy is for ${selectedRule.adType.replace("SPONSORED_", "").replace("_", " ")} campaigns only`}
          </div>
          <label className="form-label fw-semibold">Target ACoS (%)<span className="text-danger"> *</span></label>
          <Input
            type="number"
            min={1}
            max={200}
            placeholder="e.g. 25"
            value={applyForm.targetAcos}
            onChange={(e) => setApplyForm((f) => ({ ...f, targetAcos: e.target.value }))}
            suffix="%"
          />
        </div>
        {selectedRule?.needsBreakEven && (
          <div className="mb-3">
            <label className="form-label fw-semibold">Break-even ACoS (%)<span className="text-danger"> *</span></label>
            <Input
              type="number"
              min={1}
              max={200}
              placeholder="e.g. 40"
              value={applyForm.breakEven}
              onChange={(e) => setApplyForm((f) => ({ ...f, breakEven: e.target.value }))}
              suffix="%"
            />
          </div>
        )}
      </Modal>

      {isOpenEditCampaign && (
        <CampaignEdit
          show={isOpenEditCampaign}
          data={edit_campaign_data}
          portfolioList={portfolioList}
          selected_marketplace={selected_marketplace}
          selected_currency_sign={selected_currency_sign}
          automationOptions={ruleOptions}
          automationOptionsLoading={ruleOptionsLoading}
          onSuccess={() => {
            GetCampaignList({
              ...all_filters,
              order_column: sortOrderColumns,
              order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
              start_date: all_filters?.start_date?.format("YYYY-MM-DD") ?? "",
              end_date: all_filters?.end_date?.format("YYYY-MM-DD") ?? "",
            });
          }}
          onHide={() => {
            setIsOpenEditCampaign(false);
            set_edit_campaign_data({});
          }}
        />
      )}

      {isOpenBulkOperationModal && (
        <UpdateBulkCampaign
          show={isOpenBulkOperationModal}
          operationType={bulkOperationType}
          selectedCampaign={selectedCampaign}
          campaignList={list}
          portfolioList={portfolioList}
          selected_marketplace={selected_marketplace}
          setLoading={setLoading}
          onHide={() => {
            setIsOpenBulkOperationModal(false);
          }}
          onSuccess={() => {
            setLoading(true);
            GetCampaignList({
              ...all_filters,
              order_column: sortOrderColumns,
              order_value: sortFilters?.startsWith("-")
                ? "SORT_ASC"
                : "SORT_DESC",
              start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
              end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
            });
            setbulkOperationType("");
            setSelectedCampaign([]);
            setIsOpenBulkOperationModal(false);
          }}
        />
      )}

      {reachModalIds && (
        <OffAmazonReachModal
          show
          campaignIds={reachModalIds}
          marketplaceId={selected_marketplace}
          onHide={() => setReachModalIds(null)}
          onSuccess={() => {
            setReachModalIds(null);
            setSelectedCampaign([]);
            clearCacheByPrefix("campaign-list:");
            setLoading(true);
            GetCampaignList({
              ...all_filters,
              order_column: sortOrderColumns,
              order_value: sortFilters?.startsWith("-") ? "SORT_ASC" : "SORT_DESC",
              start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
              end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
            });
          }}
        />
      )}

      <Drawer
        title="Filters"
        onClose={() => {
          setIsOpenFilterDrawer(false);
        }}
        maskClosable={false}
        open={isOpenFilterDrawer}
        width={"min(520px, 100vw)"}
        footer={
          <div className="d-flex justify-content-evenly">
            <button
              className="btn btn-primary"
              onClick={() => {
                setIsOpenFilterDrawer(false);
                const filteredMetrics = metrics_filter_obj.filter(
                  (item) =>
                    item.attribute !== null &&
                    item.operator !== null &&
                    item.value !== ""
                );
                // set_metrics_filter_obj(filteredMetrics);

                set_metrics_filter_obj([...metrics_filter_obj]);
                const apiObj = {
                  ...all_filters,
                  page: 1,
                  "per-page": DefaultPerPage,
                  start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
                  end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
                  order_column: sortOrderColumns,
                  order_value: sortFilters?.startsWith("-")
                    ? "SORT_ASC"
                    : "SORT_DESC",
                  metric_filter: JSON.stringify(filteredMetrics) || [],
                  marketplace_id: selected_marketplace,
                };
                setLoading(true);
                GetCampaignList(apiObj);
              }}
            >
              Save
            </button>
            <button
              className="btn btn-secondary fs-7"
              onClick={() => {
                const apiObj = {
                  ...all_filters,
                  page: 1,
                  "per-page": DefaultPerPage,
                  search_key: "",
                  ad_type: null,
                  campaign_name: "",
                  targeting_settings: "",
                  portfolio_id: null,
                  state: null,
                };
                // This clears the search box too, which the debounce would otherwise
                // pick up and re-run as a second identical request.
                lastSearchedName.current = "";
                set_all_filters(apiObj);
                set_metrics_filter_obj([
                  {
                    attribute: null,
                    operator: null,
                    value: "",
                  },
                ]);
                setIsOpenFilterDrawer(false);
                setLoading(true);
                GetCampaignList({
                  ...apiObj,
                  start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
                  end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
                });
              }}
            >
              Clear All Filters
            </button>
          </div>
        }
      >
        <CampaignFilters
          set_selected_currency_sign={set_selected_currency_sign}
          currency_list={currency_list}
          all_filters={all_filters}
          set_all_filters={set_all_filters}
          marketplace_list={marketplace_list}
          selected_marketplace={selected_marketplace}
          set_selected_marketplace={set_selected_marketplace}
          setLoading={setLoading}
          GetApiCall={(data) => {
            setList([]);
            setSortOrderColumns("");
            setSortFilters("");
            set_metrics_filter_obj([
              {
                attribute: null,
                operator: null,
                value: "",
              },
            ]);
            GetCampaignList({
              ...data,
              order_column: sortOrderColumns,
              order_value: sortFilters?.startsWith("-")
                ? "SORT_ASC"
                : "SORT_DESC",
              start_date: (all_filters?.start_date?.format("YYYY-MM-DD") ?? ""),
              end_date: (all_filters?.end_date?.format("YYYY-MM-DD") ?? ""),
              marketplace_id: selected_marketplace,
            });
          }}
          setIsOpenFilterDrawer={setIsOpenFilterDrawer}
          metrics_filter_obj={metrics_filter_obj}
          set_metrics_filter_obj={set_metrics_filter_obj}
          portfolioList={portfolioList}
        />
      </Drawer>
    </CampaignWrapper>
  );
};

export default CampaignList;

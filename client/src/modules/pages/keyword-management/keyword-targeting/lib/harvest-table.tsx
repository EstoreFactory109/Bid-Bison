import { Drawer, Input, InputNumber, Select, Tag, Tooltip } from "antd";
import dayjs from "dayjs";
import moment from "moment";
import React, { useContext, useEffect, useMemo, useState } from "react";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { GlobalContext } from "../../../../../commonContext";
import EsfTable from "../../../../../component/esf-table";
import Pagination from "../../../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../../../component/no-data-table";
import {
  DefaultPerPage,
  DisplayNotification,
  NumberWithCommas,
} from "../../../../../config";
import KeywordSearchtermFilter from "./keyword-searchterm-filter";
import NegativeKeywordSearchtermFilter from "./negative-keyword-filter";

// Shared table UI for the manual Keyword Harvesting page. Server-driven: the backend applies
// performance-threshold filters (metric_filter → SQL HAVING), pagination, and sorting, so the
// list narrows thousands of terms to the qualifying set. One row per search term, smart
// defaults (target = source campaign/ad group, EXACT, bid = CPC) so harvesting is one click,
// plus "harvest all matching" to act on the whole filtered set at once. `mode` switches
// between promoting a term ("harvest") and blocking it ("negative").
const HARVEST_ALL_CAP = 500; // matches the backend per-page cap (buildPagination MAX_PAGE_SIZE)

const HarvestTable = (props) => {
  const {
    loading,
    setLoading,
    selected_marketplace,
    set_selected_marketplace,
    currency,
    mode = "harvest",
  } = props;
  const isNegative = mode === "negative";
  const contextValue = useContext(GlobalContext);

  const getProfileId = () => {
    try {
      const acc = JSON.parse((contextValue as any)?.data?.selected_account ?? "null");
      return acc?.credential_type === "Advertising-API" ? (acc?.profile_id ?? undefined) : undefined;
    } catch { return undefined; }
  };

  const [rows, setRows] = useState<any[]>([]);
  const [adGroupList, setAdGroupList] = useState<any[]>([]);
  const [autoCampaignList, setAutoCampaignList] = useState<any[]>([]);
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  const [allSaving, setAllSaving] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [bulkMatchType, setBulkMatchType] = useState(isNegative ? "NEGATIVE_EXACT" : "EXACT");
  const [bulkBid, setBulkBid] = useState<number | null>(null);
  const [isOpenFilterDrawer, setIsOpenFilterDrawer] = useState(false);

  // Server-driven list state
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(DefaultPerPage);
  const [total, setTotal] = useState(0);
  const [activeMetricFilter, setActiveMetricFilter] = useState<any[]>([]);
  const [sortColumn, setSortColumn] = useState("spend");
  const [sortDir, setSortDir] = useState<"SORT_ASC" | "SORT_DESC">("SORT_DESC");

  const [campaign_filters] = useState({ campaign_type: "", state: "", targeting_type: "MANUAL" });
  const [search_term_filters, set_search_term_filters] = useState<any>({
    marketplace_id: "",
    campaign_type: isNegative ? ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS"] : [],
    targeting_type: isNegative ? "MANUAL" : null,
    start_date: dayjs().add(-30, "d"),
    end_date: dayjs(),
    search: "",
    campaign_state: null,
    match_type: null,
    keyword_state: null,
  });
  const [metrics_filter_obj, set_metrics_filter_obj] = useState<any[]>([
    { attribute: "", operator: "", value: "" },
  ]);

  const MATCH_OPTIONS = isNegative
    ? [
        { label: "Negative Exact", value: "NEGATIVE_EXACT" },
        { label: "Negative Phrase", value: "NEGATIVE_PHRASE" },
      ]
    : [
        { label: "Exact", value: "EXACT" },
        { label: "Phrase", value: "PHRASE" },
        { label: "Broad", value: "BROAD" },
      ];
  const DEFAULT_MATCH = isNegative ? "NEGATIVE_EXACT" : "EXACT";

  // Preset threshold that narrows the list to the terms worth acting on.
  const PRESET_FILTER = isNegative
    ? [
        { attribute: "clicks", operator: ">=", value: "15" },
        { attribute: "sales", operator: "==", value: "0" },
      ]
    : [
        { attribute: "unit_ordered", operator: ">=", value: "2" },
        { attribute: "ACoS", operator: "<=", value: "30" },
      ];
  const PRESET_LABEL = isNegative ? "Wasteful terms" : "Recommended winners";
  const PRESET_WHY = isNegative
    ? "Terms wasting spend: enough clicks to judge but zero sales — worth blocking."
    : "Terms proven to sell profitably — worth promoting to their own keyword.";

  // Human-readable rendering of a metric-filter row (for the caption / active-filter chip).
  const ATTR_LABEL: Record<string, string> = {
    unit_ordered: "Orders", orders: "Orders", ACoS: "ACoS", total_acos: "Total ACoS",
    clicks: "Clicks", sales: "Sales", spend: "Spend", impressions: "Impressions",
    CPC: "CPC", CTR: "CTR", CVR: "Conv. Rate", RoAS: "RoAS",
  };
  const PCT_ATTRS = new Set(["ACoS", "total_acos", "CTR", "CVR", "RoAS_per"]);
  const describeFilter = (f) =>
    `${ATTR_LABEL[f.attribute] || f.attribute} ${f.operator === "==" ? "=" : f.operator} ${f.value}${PCT_ATTRS.has(f.attribute) ? "%" : ""}`;
  const PRESET_DESC = PRESET_FILTER.map(describeFilter).join(" AND ");
  const activeFilterText = (activeMetricFilter || []).map(describeFilter).join(" AND ");

  useEffect(() => {
    if (selected_marketplace) {
      set_search_term_filters((p) => ({ ...p, marketplace_id: selected_marketplace }));
      fetchList({ page: 1 });
      GetAllCampaigns({ ...campaign_filters, marketplace_id: selected_marketplace });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected_marketplace, (contextValue as any)?.data?.selected_account]);

  // ── Row mapping (backend returns one flat row per search term) ──
  const toRow = (rec) => {
    const cpc = Number(rec?.CPC ?? 0);
    // Auto ad groups can't hold manual keywords — so for auto-sourced terms DON'T default the
    // target to the source; the user must pick a manual campaign/ad group. Manual-sourced
    // terms default to their own campaign/ad group (valid, one-click).
    const isAutoSourced = String(rec?.source_targeting_type ?? "").toUpperCase() === "AUTO";
    return {
      uid: `${rec?.campaign_id}::${rec?.ad_group_id}::${rec?.search_term}`,
      search_term: rec?.search_term,
      source_campaign_id: rec?.campaign_id,
      source_campaign_name: rec?.campaign_name,
      source_ad_group_id: rec?.ad_group_id,
      source_ad_group_name: rec?.ad_group_name,
      source_targeting_type: rec?.source_targeting_type || null,
      is_auto_sourced: isAutoSourced,
      // Persisted state from the backend so a refresh doesn't lose the "Harvested" mark.
      already_harvested: !!rec?.already_harvested,
      // Match types this term already exists as, e.g. ['PHRASE']. Only a collision with the
      // CURRENTLY selected match type is a real duplicate — existing PHRASE ≠ blocking EXACT.
      existing_match_types: Array.isArray(rec?.existing_match_types) ? rec.existing_match_types : [],
      existing_campaign_name: rec?.existing_campaign_name || null,
      campaign_type: rec?.campaign_type || "SPONSORED_PRODUCTS",
      impressions: Number(rec?.impressions ?? 0),
      clicks: Number(rec?.clicks ?? 0),
      spend: Number(rec?.spend ?? 0),
      sales: Number(rec?.sales ?? 0),
      orders: Number(rec?.orders ?? 0),
      acos: Number(rec?.ACoS ?? 0),
      cpc,
      ctr: Number(rec?.CTR ?? 0),
      target_campaign_id: isAutoSourced ? undefined : rec?.campaign_id,
      target_ad_group_id: isAutoSourced ? undefined : rec?.ad_group_id,
      match_type: DEFAULT_MATCH,
      bid: Math.max(Math.round(cpc * 100) / 100, 0.02),
    };
  };

  const buildBody = (overrides: any = {}) => ({
    marketplace_id: selected_marketplace,
    is_negative: isNegative ? 1 : 0,
    campaign_type: search_term_filters.campaign_type,
    targeting_type: search_term_filters.targeting_type,
    start_date: moment(search_term_filters?.start_date?.$d).format("YYYY-MM-DD"),
    end_date: moment(search_term_filters?.end_date?.$d).format("YYYY-MM-DD"),
    search: overrides.search ?? search_term_filters.search,
    metric_filter: overrides.metric_filter ?? activeMetricFilter,
    order_column: overrides.order_column ?? sortColumn,
    order_value: overrides.order_value ?? sortDir,
    page: overrides.page ?? page,
    "per-page": overrides.perPage ?? perPage,
    profile_id: getProfileId(),
  });

  const fetchList = async (overrides: any = {}) => {
    setLoading(true);
    const response = await MakeApiCall(
      `advertising/keyword-targeting/search-term`,
      `post`,
      buildBody(overrides),
      true
    );
    if (response?.status) {
      const body = response?.data as any;
      const records = Array.isArray(body?.records) ? body.records : [];
      const mapped = records.map(toRow);
      setRows(mapped);
      setTotal(Number(body?.pagination?.totalCount ?? mapped.length));
      if (overrides.page != null) setPage(overrides.page);
      if (overrides.perPage != null) setPerPage(overrides.perPage);
      if (overrides.metric_filter != null) setActiveMetricFilter(overrides.metric_filter);
      setSelectedRowKeys([]);
      setSavedKeys(new Set());
      setLoading(false);
      // Fetch ad groups for the distinct source campaigns on this page so the default
      // ad-group label renders without the user changing the campaign.
      const seen = new Set<string>();
      const srcCampaigns = mapped
        .filter((r) => r.source_campaign_id && !seen.has(r.source_campaign_id) && seen.add(r.source_campaign_id))
        .map((r) => ({ campaign_id: r.source_campaign_id, campaign_type: r.campaign_type }));
      if (srcCampaigns.length) GetAdGroupList(srcCampaigns);
    } else {
      setLoading(false);
      setRows([]);
      setTotal(0);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAdGroupList = async (campaignData) => {
    const data = {
      marketplace_id: selected_marketplace,
      listing_type: "manual_campaign",
      campaign_list: (campaignData || []).map((d) => ({ campaign_type: d?.campaign_type, campaign_id: d?.campaign_id })),
    };
    const response = await MakeApiCall(`advertising/get-ad-group-list`, `post`, data, true);
    if (response?.status) {
      const body = response?.data as any;
      const fetched = Array.isArray(body) ? body : (body?.data ?? body?.records ?? []);
      setAdGroupList((prev) => {
        const map = new Map();
        [...(prev || []), ...fetched].forEach((ag) => {
          if (ag?.ad_group_id) map.set(String(ag.ad_group_id), ag);
        });
        return Array.from(map.values());
      });
    }
  };

  const GetAllCampaigns = async (filters) => {
    const qs = Object.entries(filters)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
    const response = await MakeApiCall(`advertising/get-all-campaigns?${qs}`, `get`, null, true);
    if (response?.status) {
      const body = response?.data as any;
      setAutoCampaignList(Array.isArray(body) ? body : (body?.data ?? body?.records ?? []));
    } else {
      setAutoCampaignList([]);
    }
  };

  // ── Row editing ──
  const updateRow = (uid, patch) =>
    setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));

  // Target-campaign options = MANUAL campaigns only. Keywords can't be harvested into an auto
  // ad group, so auto campaigns must never appear as a target. autoCampaignList is already
  // filtered to MANUAL by the backend; we only merge in a row's own source campaign when it is
  // NOT auto-sourced (so a manual source not on the fetched page still resolves its label).
  const campaignOptions = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of autoCampaignList || [])
      if (c?.campaign_id) map.set(String(c.campaign_id), { label: c.campaign_name, value: c.campaign_id });
    for (const r of rows)
      if (r?.source_campaign_id && !r.is_auto_sourced && !map.has(String(r.source_campaign_id)))
        map.set(String(r.source_campaign_id), { label: r.source_campaign_name, value: r.source_campaign_id });
    return Array.from(map.values());
  }, [autoCampaignList, rows]);

  const adGroupOptionsFor = (campaignId, row) => {
    const opts = (adGroupList || [])
      .filter((ag) => String(ag?.campaign_id) === String(campaignId))
      .map((ag) => ({ label: ag?.ad_group_name ?? ag?.name, value: ag?.ad_group_id }));
    // Ensure the row's own source ad group is always an option (label from the record) even
    // before the ad-group fetch resolves.
    if (row?.source_ad_group_id && !opts.some((o) => String(o.value) === String(row.source_ad_group_id)))
      opts.unshift({ label: row.source_ad_group_name || row.source_ad_group_id, value: row.source_ad_group_id });
    return opts;
  };

  // ── Save ──
  const buildItem = (row, override: { match_type?: string; bid?: number } = {}) => ({
    campaign_id: row.target_campaign_id,
    ad_group_id: row.target_ad_group_id,
    keyword_text: row.search_term,
    match_type: override.match_type ?? row.match_type,
    state: "ENABLED",
    marketplace_id: selected_marketplace,
    advertising_type: row.campaign_type || "SPONSORED_PRODUCTS",
    ...(isNegative ? {} : { bid: Number(override.bid ?? row.bid) }),
  });

  const postKeywords = async (items) => {
    const endpoint = isNegative
      ? `advertising/keyword-targeting/create-negative-keywords`
      : `advertising/keyword-targeting/create-keywords`;
    const finalJson = isNegative
      ? { marketplace_id: selected_marketplace, negative_keywords: items }
      : { marketplace_id: selected_marketplace, keywords: items };
    return MakeApiCall(endpoint, `post`, finalJson, true);
  };

  const rowReady = (r) =>
    r?.target_campaign_id && r?.target_ad_group_id && r?.match_type &&
    (isNegative || (r?.bid != null && r?.bid !== "" && Number(r?.bid) > 0));

  // True duplicate: the term already exists as a keyword with the SAME match type the user has
  // selected. An existing PHRASE keyword does NOT collide with an EXACT harvest, so that stays
  // allowed (a common, legitimate PPC move).
  const isDuplicateMatch = (r) =>
    (r?.existing_match_types || []).includes(String(r?.match_type || "").toUpperCase());

  // Already actioned by us — this run (savedKeys) or a previous one (already_harvested).
  // These are settled, so controls are locked.
  const isDone = (r) => savedKeys.has(r?.uid) || r?.already_harvested;

  // Excluded from bulk / "harvest all" to avoid mass duplicate attempts — but a single row can
  // still be harvested deliberately (the per-row button stays enabled).
  const skipInBulk = (r) => isDone(r) || isDuplicateMatch(r);

  // Interpret the backend mutation summary (Part A): Amazon returns per-item codes inside a
  // 200, so a "success" HTTP response can still contain rejected keywords. Returns the set of
  // keyword_texts that actually succeeded + a human summary of failures.
  const readResult = (response) => {
    const summary = (response?.data as any)?.data ?? {};
    const actions: any[] = Array.isArray(summary?.actions) ? summary.actions : [];
    const failedByText = new Map<string, string>();
    for (const a of actions) if (a?.status === "failed") failedByText.set(String(a?.entity_id), a?.error || "rejected");
    const failedCount = Number(summary?.failed_count ?? failedByText.size);
    const firstError = actions.find((a) => a?.status === "failed")?.error;
    return { failedByText, failedCount, firstError };
  };

  const saveSingle = async (row) => {
    if (!rowReady(row)) return;
    setSavingKeys((p) => new Set(p).add(row.uid));
    const response = await postKeywords([buildItem(row)]);
    setSavingKeys((p) => { const n = new Set(p); n.delete(row.uid); return n; });
    if (!response?.status) { DisplayNotification("error", "Error", response?.message); return; }
    const { failedByText, firstError } = readResult(response);
    if (failedByText.has(String(row.search_term))) {
      DisplayNotification("error", "Not created", `Amazon rejected "${row.search_term}": ${failedByText.get(String(row.search_term))}`);
    } else {
      setSavedKeys((p) => new Set(p).add(row.uid));
      DisplayNotification("success", "Success", `${isNegative ? "Added" : "Harvested"} "${row.search_term}"`);
    }
  };

  // Report a bulk/all result: mark succeeded rows saved, surface failures + skips honestly.
  const reportBulk = (response, attempted, skipped) => {
    if (!response?.status) { DisplayNotification("error", "Error", response?.message); return; }
    const { failedByText, failedCount, firstError } = readResult(response);
    const succeeded = attempted.filter((r) => !failedByText.has(String(r.search_term)));
    if (succeeded.length) setSavedKeys((p) => { const n = new Set(p); succeeded.forEach((r) => n.add(r.uid)); return n; });
    const parts = [`${isNegative ? "Added" : "Harvested"} ${succeeded.length}`];
    if (failedCount > 0) parts.push(`${failedCount} failed${firstError ? ` — ${firstError}` : ""}`);
    if (skipped > 0) parts.push(`${skipped} skipped (auto-sourced — pick a manual campaign)`);
    DisplayNotification(failedCount > 0 ? "warning" : "success", failedCount > 0 ? "Partially applied" : "Success", parts.join(" · "));
  };

  const saveBulk = async () => {
    const selected = rows.filter((r) => selectedRowKeys.includes(r.uid) && !skipInBulk(r));
    const ready = selected.filter(rowReady);
    const skipped = selected.length - ready.length;
    if (!ready.length) { DisplayNotification("error", "Error", "Selected rows need a manual target campaign + ad group."); return; }
    setBulkSaving(true);
    const items = ready.map((r) => buildItem(r, { match_type: bulkMatchType, ...(isNegative ? {} : { bid: Number(bulkBid ?? r.bid) }) }));
    const response = await postKeywords(items);
    setBulkSaving(false);
    reportBulk(response, ready, skipped);
    setSelectedRowKeys([]);
  };

  // Fetch the entire matching set (capped) and act on all of it with smart defaults — the
  // core "don't review each of thousands" action. Auto-sourced terms (no valid manual target)
  // are skipped and reported, never sent to an invalid target.
  const saveAllMatching = async () => {
    setAllSaving(true);
    const response = await MakeApiCall(
      `advertising/keyword-targeting/search-term`,
      `post`,
      buildBody({ page: 1, perPage: HARVEST_ALL_CAP }),
      true
    );
    if (!response?.status) { setAllSaving(false); DisplayNotification("error", "Error", response?.message); return; }
    const records = Array.isArray((response?.data as any)?.records) ? (response?.data as any).records : [];
    const mapped = records.map(toRow).filter((r) => !skipInBulk(r)); // never re-attempt duplicates
    const ready = mapped.filter(rowReady);
    const skipped = mapped.length - ready.length;
    if (!ready.length) {
      setAllSaving(false);
      DisplayNotification("info", "Nothing harvested", skipped > 0
        ? `All ${skipped} matching terms are auto-sourced — open each and pick a manual campaign.`
        : "No matching terms.");
      return;
    }
    const items = ready.map((r) => buildItem(r));
    const res = await postKeywords(items);
    setAllSaving(false);
    const { failedByText, failedCount, firstError } = readResult(res);
    if (!res?.status) { DisplayNotification("error", "Error", res?.message); return; }
    const succeeded = ready.length - (failedCount || 0);
    const capped = total > HARVEST_ALL_CAP;
    const parts = [`${isNegative ? "Added" : "Harvested"} ${succeeded}`];
    if (failedCount > 0) parts.push(`${failedCount} failed${firstError ? ` — ${firstError}` : ""}`);
    if (skipped > 0) parts.push(`${skipped} skipped (auto-sourced)`);
    if (capped) parts.push(`first ${HARVEST_ALL_CAP} of ${total} — refine the filter for the rest`);
    DisplayNotification(failedCount > 0 ? "warning" : "success", failedCount > 0 ? "Partially applied" : "Success", parts.join(" · "));
    fetchList({ page: 1 });
  };

  const applyPreset = () => fetchList({ page: 1, metric_filter: PRESET_FILTER });
  // Reset every applied filter (preset / drawer metric thresholds + search) back to the full list.
  const clearFilters = () => {
    set_metrics_filter_obj([{ attribute: "", operator: "", value: "" }]);
    set_search_term_filters((p) => ({ ...p, search: "" }));
    fetchList({ page: 1, metric_filter: [], search: "" });
  };
  const hasActiveFilter = (activeMetricFilter?.length || 0) > 0 || !!search_term_filters?.search;

  // ── Columns (metrics inside the search-term cell so controls stay visible) ──
  const campaignTypeColor = (t) =>
    t === "SPONSORED_PRODUCTS" ? "gold" : t === "SPONSORED_DISPLAY" ? "green" : t === "SPONSORED_BRANDS" ? "geekblue" : "purple";
  const metric = (label, val, suffix = "") => (
    <span className="me-3"><span className="text-gray-500">{label} </span><span className="fw-bold text-gray-800">{val}{suffix}</span></span>
  );

  const columns: any[] = [
    {
      title: "Search Term & Performance",
      dataIndex: "search_term",
      key: "search_term",
      width: 300,
      fixed: "left",
      render: (t, r) => (
        <div>
          <div className="fw-bold text-gray-800 fs-6">{t}</div>
          <div className="mt-1"><Tag color={campaignTypeColor(r.campaign_type)}>{r.source_campaign_name}</Tag></div>
          <div className="fs-8 mt-1">
            {metric("Clicks", NumberWithCommas(r.clicks))}
            {metric("Spend", `${currency}${NumberWithCommas(r.spend)}`)}
            {metric("Orders", NumberWithCommas(r.orders))}
            {metric("ACoS", NumberWithCommas(r.acos), "%")}
            {metric("CPC", `${currency}${NumberWithCommas(r.cpc)}`)}
          </div>
        </div>
      ),
    },
    {
      title: "Target Campaign",
      key: "target_campaign",
      width: 240,
      render: (_, r) => (
        <div>
          <Select
            size="small" style={{ width: "100%" }} showSearch placeholder="Select manual campaign"
            disabled={isDone(r)}
            status={r.is_auto_sourced && !r.target_campaign_id ? "warning" : undefined}
            filterOption={(input, option: any) => String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())}
            value={r.target_campaign_id} options={campaignOptions}
            onChange={(val) => {
              updateRow(r.uid, { target_campaign_id: val, target_ad_group_id: undefined });
              GetAdGroupList([{ campaign_id: val, campaign_type: "SPONSORED_PRODUCTS" }]);
            }}
          />
          {r.is_auto_sourced && !r.target_campaign_id ? (
            <div className="fs-9 text-warning mt-1">
              Auto-sourced — pick a manual campaign to harvest into
            </div>
          ) : null}
        </div>
      ),
    },
    {
      title: "Ad Group",
      key: "ad_group",
      width: 200,
      render: (_, r) => {
        const opts = adGroupOptionsFor(r.target_campaign_id, r);
        return (
          <Select
            size="small" style={{ width: "100%" }} showSearch placeholder={opts.length ? "Ad group" : "No ad groups"}
            disabled={isDone(r)}
            filterOption={(input, option: any) => String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())}
            value={r.target_ad_group_id} options={opts}
            onChange={(val) => updateRow(r.uid, { target_ad_group_id: val })}
          />
        );
      },
    },
    {
      title: "Match",
      key: "match_type",
      width: 130,
      render: (_, r) => (
        <div>
          <Select
            size="small" style={{ width: "100%" }} disabled={isDone(r)}
            status={isDuplicateMatch(r) ? "warning" : undefined}
            value={r.match_type} options={MATCH_OPTIONS}
            onChange={(val) => updateRow(r.uid, { match_type: val })}
          />
          {(r.existing_match_types || []).length > 0 ? (
            <Tooltip
              title={
                `Already exists as ${(r.existing_match_types || []).join(", ")}` +
                (r.existing_campaign_name ? ` in "${r.existing_campaign_name}"` : "") +
                (isDuplicateMatch(r)
                  ? " — harvesting the same match type would be a duplicate. Choose a different match type."
                  : " — harvesting a different match type is fine.")
              }
            >
              <div className={`fs-9 mt-1 ${isDuplicateMatch(r) ? "text-warning" : "text-muted"}`}>
                Exists as {(r.existing_match_types || []).join(", ")}
              </div>
            </Tooltip>
          ) : null}
        </div>
      ),
    },
  ];

  if (!isNegative) {
    columns.push({
      title: "Bid",
      key: "bid",
      width: 110,
      render: (_, r) => (
        <InputNumber size="small" style={{ width: "100%" }} min={0.02} step={0.01} prefix={currency} disabled={isDone(r)} value={r.bid} onChange={(val) => updateRow(r.uid, { bid: val })} />
      ),
    });
  }

  columns.push({
    title: "Action",
    key: "action",
    width: 120,
    fixed: "right",
    render: (_, r) => {
      if (savedKeys.has(r.uid)) return <span className="badge badge-light-success">{isNegative ? "Added" : "Harvested"}</span>;
      // Persisted state (survives refresh): harvested earlier by this tool, or the term already
      // exists as a keyword on Amazon — either way, harvesting again would just be a duplicate.
      if (r.already_harvested)
        return (
          <Tooltip title={`Already ${isNegative ? "added" : "harvested"} previously — re-adding would be a duplicate.`}>
            <span className="badge badge-light-success">{isNegative ? "Added" : "Harvested"}</span>
          </Tooltip>
        );
      const btn = (
        <button className={`btn btn-sm ${isNegative ? "btn-primary" : "btn-success"}`} disabled={!rowReady(r) || savingKeys.has(r.uid)} onClick={() => saveSingle(r)}>
          {savingKeys.has(r.uid) ? <span className="spinner-border spinner-border-sm align-middle" /> : isNegative ? "Add negative" : "Harvest"}
        </button>
      );
      return rowReady(r) ? btn : <Tooltip title={`Set a target campaign, ad group, match type${isNegative ? "" : " and bid"}`}>{btn}</Tooltip>;
    },
  });

  const selectableCount = selectedRowKeys.filter((k) => !savedKeys.has(k)).length;
  const SORT_OPTIONS = [
    { label: "Spend", value: "spend" },
    { label: "Orders", value: "orders" },
    { label: "Sales", value: "sales" },
    { label: "ACoS", value: "ACoS" },
    { label: "Clicks", value: "clicks" },
    { label: "CTR", value: "CTR" },
  ];

  return (
    <div className="container-fluid" id="kt_content_container">
      <div className="row">
        <div className="col-xxl-12">
          <div className="card card-xxl-stretch mb-5 mb-xl-8" style={{ background: "transparent" }}>
            <div className="d-flex align-items-center gap-2 px-9 pt-4">
              <Tag color="orange" className="mb-0">Beta</Tag>
              <span className="text-muted fs-8">
                New feature — bulk actions create real keywords on Amazon. Review results before
                relying on {isNegative ? '"Add all matching"' : '"Harvest all matching"'}.
              </span>
            </div>
            <div className="card-header border-0">
              <div className="d-flex flex-wrap gap-3 p-2 w-100 align-items-center">
                <Input
                  style={{ width: "240px" }}
                  prefix={<i className="ki-outline ki-magnifier text-gray-800 fs-2" />}
                  size="large"
                  placeholder="Search term / campaign / ad group"
                  value={search_term_filters?.search}
                  onChange={(e) => set_search_term_filters((p) => ({ ...p, search: e.target.value }))}
                  onPressEnter={(e: any) => fetchList({ page: 1, search: e.target.value })}
                />
                <Select
                  size="large" className="w-140px" value={sortColumn} options={SORT_OPTIONS}
                  onChange={(v) => { setSortColumn(v); fetchList({ page: 1, order_column: v }); }}
                />
                <button
                  className="btn btn-light btn-sm"
                  onClick={() => {
                    const next = sortDir === "SORT_DESC" ? "SORT_ASC" : "SORT_DESC";
                    setSortDir(next); fetchList({ page: 1, order_value: next });
                  }}
                >
                  {sortDir === "SORT_DESC" ? "High → Low" : "Low → High"}
                </button>
                <Tooltip title={`${PRESET_WHY}  Applies: ${PRESET_DESC}`}>
                  <button className="btn btn-light-primary btn-sm" onClick={applyPreset}>
                    {PRESET_LABEL} <i className="ki-outline ki-information-5 fs-4 ms-1" />
                  </button>
                </Tooltip>
                <button className="btn btn-primary btn-sm" onClick={() => setIsOpenFilterDrawer(true)}>
                  Filters <i className="ki-outline ki-filter fs-2 ms-1" />
                </button>
                {hasActiveFilter ? (
                  <button className="btn btn-light-danger btn-sm" onClick={clearFilters}>
                    Clear filter <i className="ki-outline ki-cross fs-5 ms-1" />
                  </button>
                ) : null}
              </div>
              {/* Always-visible explanation of what the recommended preset does */}
              <div className="text-muted fs-8 px-2 pb-2">
                <span className="fw-semibold">{PRESET_LABEL}</span> = {PRESET_DESC} — {PRESET_WHY}
              </div>
            </div>

            {/* Bulk bar for the visible-page selection */}
            {selectableCount > 0 && (
              <div className="d-flex align-items-center flex-wrap gap-3 px-9 py-3 bg-light-primary rounded mx-9 mb-3">
                <span className="fw-bold text-gray-800">{selectableCount} selected</span>
                <Select size="middle" className="w-150px" value={bulkMatchType} options={MATCH_OPTIONS} onChange={setBulkMatchType} />
                {!isNegative && (
                  <InputNumber size="middle" className="w-140px" min={0.02} step={0.01} prefix={currency} placeholder="Bid (per-row if blank)" value={bulkBid} onChange={(v) => setBulkBid(v as number)} />
                )}
                <button className="btn btn-primary btn-sm" disabled={bulkSaving} onClick={saveBulk}>
                  {bulkSaving && <span className="spinner-border spinner-border-sm align-middle me-2" />}
                  {isNegative ? "Add negatives" : "Harvest selected"}
                </button>
                <button className="btn btn-light btn-sm" disabled={bulkSaving} onClick={() => setSelectedRowKeys([])}>Clear</button>
              </div>
            )}

            <div className="card-body py-2">
              <div className="d-flex flex-stack flex-wrap mb-3">
                <div className="text-muted fs-7 d-flex align-items-center flex-wrap">
                  {total > 0 ? `${NumberWithCommas(total)} matching search term(s)` : ""}
                  {activeFilterText ? (
                    <span className="ms-2">· Filter: <span className="fw-semibold text-gray-700">{activeFilterText}</span></span>
                  ) : null}
                  {hasActiveFilter ? (
                    <button className="btn btn-sm btn-light-danger py-0 px-2 ms-3" onClick={clearFilters}>
                      Clear filter <i className="ki-outline ki-cross fs-6 ms-1" />
                    </button>
                  ) : null}
                </div>
                {total > 0 && (
                  <button className="btn btn-success btn-sm" disabled={allSaving} onClick={saveAllMatching}>
                    {allSaving && <span className="spinner-border spinner-border-sm align-middle me-2" />}
                    {isNegative ? "Add all matching" : "Harvest all matching"}
                    {` (${NumberWithCommas(Math.min(total, HARVEST_ALL_CAP))})`}
                  </button>
                )}
              </div>

              {loading ? (
                <NoDataTable columns={columns} type="loading" />
              ) : rows.length > 0 ? (
                <>
                  <EsfTable
                    columns={columns}
                    dataSource={rows}
                    rowKey="uid"
                    loading={loading}
                    sticky={{ offsetHeader: "10px" }}
                    scroll={{ x: "max-content", y: "calc(100vh - 400px)" }}
                    isCheckBoxRow
                    rowSelection={{
                      selectedRowKeys,
                      onChange: (keys) => setSelectedRowKeys(keys as string[]),
                      getCheckboxProps: (r: any) => ({ disabled: skipInBulk(r) }),
                    }}
                    pagination={false}
                  />
                  <Pagination
                    loading={loading}
                    pageSize={perPage}
                    page={page}
                    totalPage={total}
                    onPerPage={(e) => fetchList({ page: 1, perPage: e })}
                    onPageNo={(e) => fetchList({ page: e })}
                  />
                </>
              ) : (
                <NoDataTable columns={columns} type="no-data" />
              )}
            </div>
          </div>
        </div>
      </div>

      <Drawer
        title="Filters"
        onClose={() => setIsOpenFilterDrawer(false)}
        open={isOpenFilterDrawer}
        width={"28%"}
        footer={
          <div className="text-center">
            <button
              className="btn btn-primary"
              onClick={() => {
                const filteredMetrics = metrics_filter_obj.filter(
                  (item) => item.attribute && item.operator && item.value !== ""
                );
                set_metrics_filter_obj(filteredMetrics.length ? filteredMetrics : [{ attribute: "", operator: "", value: "" }]);
                fetchList({ page: 1, metric_filter: filteredMetrics });
                setIsOpenFilterDrawer(false);
              }}
            >
              Apply
            </button>
          </div>
        }
      >
        {isNegative ? (
          <NegativeKeywordSearchtermFilter
            search_term_filters={search_term_filters}
            set_search_term_filters={set_search_term_filters}
            selected_marketplace={selected_marketplace}
            set_selected_marketplace={set_selected_marketplace}
            setLoading={setLoading}
            setIsOpenFilterDrawer={setIsOpenFilterDrawer}
            metrics_filter_obj={metrics_filter_obj}
            set_metrics_filter_obj={set_metrics_filter_obj}
            GetApiCall={() => {
              set_metrics_filter_obj([{ attribute: "", operator: "", value: "" }]);
              fetchList({ page: 1, metric_filter: [] });
            }}
          />
        ) : (
          <KeywordSearchtermFilter
            search_term_filters={search_term_filters}
            set_search_term_filters={set_search_term_filters}
            selected_marketplace={selected_marketplace}
            set_selected_marketplace={set_selected_marketplace}
            setLoading={setLoading}
            setIsOpenFilterDrawer={setIsOpenFilterDrawer}
            metrics_filter_obj={metrics_filter_obj}
            set_metrics_filter_obj={set_metrics_filter_obj}
            GetApiCall={() => {
              set_metrics_filter_obj([{ attribute: "", operator: "", value: "" }]);
              fetchList({ page: 1, metric_filter: [] });
            }}
          />
        )}
      </Drawer>
    </div>
  );
};

export default HarvestTable;

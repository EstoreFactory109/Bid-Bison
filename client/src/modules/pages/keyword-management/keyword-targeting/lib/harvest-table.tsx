import { Drawer, Input, InputNumber, Modal, Select, Switch, Tag, Tooltip } from "antd";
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
  DownloadCsvUsingApi,
  ENDPOINT,
  NumberWithCommas,
} from "../../../../../config";
import KeywordSearchtermFilter from "./keyword-searchterm-filter";
import NegativeKeywordSearchtermFilter from "./negative-keyword-filter";
import { advertisingProfileId } from "../../../../../utils/profile-id";
import { useLatestRequest } from "../../../../../core/report/useLatestRequest";
import { displaySearchTerm } from "../../../../../utils/format";

// Shared table UI for the manual Keyword Harvesting page. Server-driven: the backend applies
// performance-threshold filters (metric_filter → SQL HAVING), pagination, and sorting, so the
// list narrows thousands of terms to the qualifying set. One row per search term, smart
// defaults (target = source campaign/ad group, EXACT, bid = CPC) so harvesting is one click,
// plus "harvest all matching" to act on the whole filtered set at once. `mode` switches
// between promoting a term ("harvest") and blocking it ("negative").
const HARVEST_ALL_CAP = 500; // matches the backend per-page cap (buildPagination MAX_PAGE_SIZE)

// Preset threshold that narrows the list to the terms worth acting on. The page OPENS on it:
// unfiltered, "Harvest all matching" would have acted on every term, the ones that only spent
// money included (That Mouse: 11,553 terms, 500 at a click).
export const presetFilterFor = (isNegative: boolean) =>
  isNegative
    ? [
        { attribute: "clicks", operator: ">=", value: "15" },
        { attribute: "sales", operator: "==", value: "0" },
      ]
    : [
        { attribute: "unit_ordered", operator: ">=", value: "2" },
        { attribute: "ACoS", operator: "<=", value: "30" },
      ];

const sameFilter = (a: any[], b: any[]) =>
  a.length === b.length &&
  a.every((f, i) => f.attribute === b[i].attribute && f.operator === b[i].operator && String(f.value) === String(b[i].value));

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

  const getProfileId = () => advertisingProfileId((contextValue as any)?.data?.selected_account);

  const [rows, setRows] = useState<any[]>([]);
  const [adGroupList, setAdGroupList] = useState<any[]>([]);
  const [autoCampaignList, setAutoCampaignList] = useState<any[]>([]);
  const [savingKeys, setSavingKeys] = useState<Set<string>>(new Set());
  const [savedKeys, setSavedKeys] = useState<Set<string>>(new Set());
  const [bulkSaving, setBulkSaving] = useState(false);
  const [allSaving, setAllSaving] = useState(false);
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>([]);
  const [isOpenFilterDrawer, setIsOpenFilterDrawer] = useState(false);

  // ── Single-destination mode (opt-in) ──
  // Send EVERY harvested term to one chosen campaign/ad group at one bid, instead of setting a
  // target per row. Off by default → the per-row behaviour is completely unchanged.
  const [destEnabled, setDestEnabled] = useState(false);
  const [destCampaignId, setDestCampaignId] = useState<string | undefined>(undefined);
  const [destAdGroupId, setDestAdGroupId] = useState<string | undefined>(undefined);
  const [destMatchType, setDestMatchType] = useState(isNegative ? "NEGATIVE_EXACT" : "EXACT");
  const [destBid, setDestBid] = useState<number | null>(null);

  // Ad groups belonging to the chosen destination campaign. Amazon requires an ad group to
  // create a keyword, but the user only wants to choose a campaign — so when the campaign has
  // exactly one ad group we resolve it silently and never show the picker.
  const destAdGroupOptions = useMemo(
    () => (adGroupList || [])
      .filter((ag) => String(ag?.campaign_id) === String(destCampaignId))
      .map((ag) => ({ label: ag?.ad_group_name ?? ag?.name, value: ag?.ad_group_id })),
    [adGroupList, destCampaignId],
  );
  useEffect(() => {
    if (!destEnabled || !destCampaignId) return;
    if (destAdGroupOptions.length === 1 && !destAdGroupId) {
      setDestAdGroupId(String(destAdGroupOptions[0].value));
    }
  }, [destEnabled, destCampaignId, destAdGroupOptions, destAdGroupId]);

  // Stamp the chosen destination onto rows. This FILLS each row rather than overriding it at
  // save time, so every row stays editable — you can still harvest one row somewhere else.
  // Rows already actioned are left untouched.
  const applyDest = (list: any[]) => {
    if (!destEnabled || !destCampaignId || !destAdGroupId) return list;
    return list.map((r) =>
      // An SB negative stays in its own campaign — see sb_locked in toRow.
      savedKeys.has(r.uid) || r.already_harvested || r.sb_locked
        ? r
        : {
            ...r,
            target_campaign_id: destCampaignId,
            target_ad_group_id: destAdGroupId,
            match_type: destMatchType,
            ...(isNegative || destBid == null || !(Number(destBid) > 0) ? {} : { bid: Number(destBid) }),
          },
    );
  };
  // Re-stamp whenever the destination changes (rows already on screen pick it up immediately).
  useEffect(() => {
    if (!destEnabled || !destCampaignId || !destAdGroupId) return;
    setRows((prev) => applyDest(prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destEnabled, destCampaignId, destAdGroupId, destMatchType, destBid]);

  // Server-driven list state
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(DefaultPerPage);
  const [total, setTotal] = useState(0);
  const [activeMetricFilter, setActiveMetricFilter] = useState<any[]>(() => presetFilterFor(isNegative));
  const [sortColumn, setSortColumn] = useState("spend");
  const [sortDir, setSortDir] = useState<"SORT_ASC" | "SORT_DESC">("SORT_DESC");
  // Harvest tab only. Off by default: the list is for finding NEW keywords, so terms that are
  // already a keyword in a manual campaign (any match type) are left out by the server.
  const [showExisting, setShowExisting] = useState(false);

  const [campaign_filters] = useState({ campaign_type: "", state: "", targeting_type: "MANUAL" });
  const [search_term_filters, set_search_term_filters] = useState<any>({
    marketplace_id: "",
    campaign_type: isNegative ? ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS"] : [],
    // All five filter fields are multi-select now — always arrays, never a bare scalar.
    targeting_type: isNegative ? ["MANUAL"] : [],
    start_date: dayjs().add(-30, "d"),
    end_date: dayjs(),
    search: "",
    campaign_state: [],
    match_type: [],
    keyword_state: [],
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

  const PRESET_FILTER = presetFilterFor(isNegative);
  const PRESET_LABEL = isNegative ? "Wasteful terms" : "Recommended winners";
  const PRESET_WHY = isNegative
    ? "Terms wasting spend: enough clicks to judge but zero sales, worth blocking."
    : "Terms proven to sell profitably, worth promoting to their own keyword.";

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
    // A Sponsored Brands term cannot go back into its own campaign either: keywords are
    // created through the Sponsored Products endpoint, and the destination list holds SP
    // manual campaigns only. Defaulting an SB row to its source would send an SB campaign id
    // to the SP endpoint, which Amazon rejects — so, like an auto-sourced term, the seller
    // picks an SP manual campaign for it.
    const isSbSourced = String(rec?.campaign_type ?? "") === "SPONSORED_BRANDS";
    // On the NEGATIVE tab it is the other way round. An SB term is blocked inside its own SB
    // campaign and ad group — an SP negative would not stop it serving in Sponsored Brands,
    // and an SB negative needs both ids — so the row is locked to where the term came from.
    const sbLocked = isNegative && isSbSourced;
    const needsTarget = isAutoSourced || (isSbSourced && !isNegative);
    // An ASIN search term is a product: the server creates it as a product target (harvest)
    // or a negative product target (negative), never as a keyword — so match types don't apply.
    const isAsin = !!rec?.is_asin;
    return {
      uid: `${rec?.campaign_id}::${rec?.ad_group_id}::${rec?.search_term}`,
      search_term: rec?.search_term,
      is_asin: isAsin,
      // Negative product targets are Sponsored Products only; an SB ASIN can't be blocked here.
      asin_unsupported: isAsin && sbLocked,
      source_campaign_id: rec?.campaign_id,
      source_campaign_name: rec?.campaign_name,
      source_ad_group_id: rec?.ad_group_id,
      source_ad_group_name: rec?.ad_group_name,
      source_targeting_type: rec?.source_targeting_type || null,
      is_auto_sourced: isAutoSourced,
      is_sb_sourced: isSbSourced,
      sb_locked: sbLocked,
      // Has no valid default destination and must be given one before it can be harvested.
      needs_target: needsTarget,
      // Persisted state from the backend so a refresh doesn't lose the "Harvested" mark.
      already_harvested: !!rec?.already_harvested,
      // Match types this term already exists as, e.g. ['PHRASE']. Only a collision with the
      // CURRENTLY selected match type is a real duplicate — existing PHRASE ≠ blocking EXACT.
      existing_match_types: Array.isArray(rec?.existing_match_types) ? rec.existing_match_types : [],
      existing_campaign_name: rec?.existing_campaign_name || null,
      // [{campaignId, matchType}] — lets the duplicate check be scoped to the target campaign.
      existing_placements: Array.isArray(rec?.existing_placements) ? rec.existing_placements : [],
      campaign_type: rec?.campaign_type || "SPONSORED_PRODUCTS",
      impressions: Number(rec?.impressions ?? 0),
      clicks: Number(rec?.clicks ?? 0),
      spend: Number(rec?.spend ?? 0),
      sales: Number(rec?.sales ?? 0),
      orders: Number(rec?.orders ?? 0),
      acos: Number(rec?.ACoS ?? 0),
      cpc,
      ctr: Number(rec?.CTR ?? 0),
      target_campaign_id: needsTarget ? undefined : rec?.campaign_id,
      target_ad_group_id: needsTarget ? undefined : rec?.ad_group_id,
      match_type: DEFAULT_MATCH,
      bid: Math.max(Math.round(cpc * 100) / 100, 0.02),
    };
  };

  const beginRequest = useLatestRequest();
  const buildBody = (overrides: any = {}) => ({
    marketplace_id: selected_marketplace,
    is_negative: isNegative ? 1 : 0,
    include_existing: overrides.include_existing ?? showExisting,
    campaign_type: search_term_filters.campaign_type,
    targeting_type: search_term_filters.targeting_type,
    // Newly wired server-side (were previously collected in the UI but silently dropped).
    campaign_state: search_term_filters.campaign_state,
    match_type: search_term_filters.match_type,
    keyword_state: search_term_filters.keyword_state,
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
    const isLatest = beginRequest();
    setLoading(true);
    const response = await MakeApiCall(
      `advertising/keyword-targeting/search-term`,
      `post`,
      buildBody(overrides),
      true
    );
    // Paging quickly: only the newest request may fill the table.
    if (!isLatest()) return;
    if (response?.status) {
      const body = response?.data as any;
      const records = Array.isArray(body?.records) ? body.records : [];
      const mapped = applyDest(records.map(toRow));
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
      if (r?.source_campaign_id && !r.needs_target && !r.is_sb_sourced && !map.has(String(r.source_campaign_id)))
        map.set(String(r.source_campaign_id), { label: r.source_campaign_name, value: r.source_campaign_id });
    return Array.from(map.values());
  }, [autoCampaignList, rows]);

  const adGroupOptionsFor = (campaignId, row) => {
    const opts = (adGroupList || [])
      .filter((ag) => String(ag?.campaign_id) === String(campaignId))
      .map((ag) => ({ label: ag?.ad_group_name ?? ag?.name, value: ag?.ad_group_id }));
    // The row's own source ad group is an option before the ad-group fetch resolves — but only
    // when the chosen campaign IS the source campaign. Offering it under any other campaign
    // put an ad group from a different campaign (for an auto or Sponsored Brands term, one
    // that cannot hold the keyword at all) into the list, and Amazon rejects that pairing.
    if (
      row?.source_ad_group_id &&
      String(campaignId) === String(row?.source_campaign_id) &&
      !opts.some((o) => String(o.value) === String(row.source_ad_group_id))
    )
      opts.unshift({ label: row.source_ad_group_name || row.source_ad_group_id, value: row.source_ad_group_id });
    return opts;
  };

  // ── Save ──
  // Destination mode is only usable once a campaign + ad group (+ bid for harvest) are chosen.
  const destComplete =
    !!destCampaignId && !!destAdGroupId && !!destMatchType &&
    (isNegative || (destBid != null && Number(destBid) > 0));

  // In destination mode EVERY item goes to the one chosen campaign/ad group at the one bid,
  // ignoring each row's own target. Otherwise the row's own target is used (today's behaviour).
  // Always built from the ROW's own values. The destination panel simply fills those values in
  // (see applyDest), so a single consistent path serves both per-row and bulk harvesting — and
  // any row can still be overridden individually.
  const buildItem = (row, override: { match_type?: string; bid?: number } = {}) => ({
    campaign_id: row.target_campaign_id,
    ad_group_id: row.target_ad_group_id,
    keyword_text: row.search_term,
    match_type: override.match_type ?? row.match_type,
    state: "ENABLED",
    marketplace_id: selected_marketplace,
    // The DESTINATION's ad type, not the source's. Keywords always go to Sponsored Products
    // manual campaigns; a negative goes to SB only when it is an SB term blocked in place.
    advertising_type: row.sb_locked ? "SPONSORED_BRANDS" : "SPONSORED_PRODUCTS",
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
    !r?.asin_unsupported &&
    r?.target_campaign_id && r?.target_ad_group_id && r?.match_type &&
    (isNegative || (r?.bid != null && r?.bid !== "" && Number(r?.bid) > 0));

  // True duplicate = the term already exists in the SAME campaign with the SAME match type.
  // Scoped to the campaign this row will actually be written to, so an existing EXACT keyword
  // in campaign A never blocks harvesting the term into campaign B. An ASIN is a duplicate
  // when it is already a product target (ASIN_SAME_AS) in that campaign.
  const isDuplicateMatch = (r) => {
    const campaignId = r?.target_campaign_id;
    const matchType = r?.is_asin ? "ASIN_SAME_AS" : String(r?.match_type || "").toUpperCase();
    if (!campaignId || !matchType) return false;
    return (r?.existing_placements || []).some(
      (p) => String(p?.campaignId) === String(campaignId) && String(p?.matchType).toUpperCase() === matchType,
    );
  };

  // Already actioned by us — this run (savedKeys) or a previous one (already_harvested).
  // These are settled, so controls are locked.
  const isDone = (r) => savedKeys.has(r?.uid) || r?.already_harvested;

  // Excluded from bulk / "harvest all" to avoid mass duplicate attempts — but a single row can
  // still be harvested deliberately (the per-row button stays enabled).
  const skipInBulk = (r) => isDone(r) || isDuplicateMatch(r);

  // Would be sent by a bulk action but has no campaign, ad group or bid yet. A Sponsored Brands
  // ASIN on the negative tab cannot be blocked here at all, so it is skipped, not "missing".
  const needsSetup = (r) => !skipInBulk(r) && !r?.asin_unsupported && !rowReady(r);

  // Nothing is created on Amazon before the seller has seen how many.
  const confirmCreate = (count: number, extra?: string) =>
    new Promise<boolean>((resolve) => {
      const what = isNegative
        ? `${NumberWithCommas(count)} negative keyword(s) / product target(s)`
        : `${NumberWithCommas(count)} keyword(s) / product target(s)`;
      Modal.confirm({
        title: isNegative ? `Add ${what}?` : `Create ${what}?`,
        content: `This creates ${what} on your live Amazon account right away.${extra ? ` ${extra}` : ""}`,
        okText: isNegative ? `Add ${NumberWithCommas(count)}` : `Create ${NumberWithCommas(count)}`,
        cancelText: "Cancel",
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });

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
      DisplayNotification("error", "Not created", `Amazon rejected "${displaySearchTerm(row.search_term)}": ${failedByText.get(String(row.search_term))}`);
    } else {
      setSavedKeys((p) => new Set(p).add(row.uid));
      DisplayNotification("success", "Success", `${isNegative ? "Added" : "Harvested"} "${displaySearchTerm(row.search_term)}"`);
    }
  };

  // Report a bulk/all result: mark succeeded rows saved, surface failures + skips honestly.
  const reportBulk = (response, attempted, skipped, reasons?: { dupes: number; noTarget: number }) => {
    if (!response?.status) { DisplayNotification("error", "Error", response?.message); return; }
    const { failedByText, failedCount, firstError } = readResult(response);
    const succeeded = attempted.filter((r) => !failedByText.has(String(r.search_term)));
    if (succeeded.length) setSavedKeys((p) => { const n = new Set(p); succeeded.forEach((r) => n.add(r.uid)); return n; });
    const parts = [`${isNegative ? "Added" : "Harvested"} ${succeeded.length}`];
    if (failedCount > 0) parts.push(`${failedCount} failed${firstError ? ` - ${firstError}` : ""}`);
    if (reasons?.dupes) parts.push(`${reasons.dupes} skipped (already in that campaign)`);
    if (reasons?.noTarget) parts.push(`${reasons.noTarget} skipped (no target campaign)`);
    if (!reasons && skipped > 0) parts.push(`${skipped} skipped (needs a target campaign)`);
    DisplayNotification(failedCount > 0 ? "warning" : "success", failedCount > 0 ? "Partially applied" : "Success", parts.join(" · "));
  };

  const saveBulk = async () => {
    const chosen = rows.filter((r) => selectedRowKeys.includes(r.uid) && !isDone(r));
    const dupes = chosen.filter(isDuplicateMatch);
    const rest = chosen.filter((r) => !isDuplicateMatch(r));
    const ready = rest.filter(rowReady);
    const noTarget = rest.length - ready.length;
    const skipped = dupes.length + noTarget;
    if (!ready.length) {
      DisplayNotification("info", "Nothing to do",
        [dupes.length ? `${dupes.length} already exist in that campaign` : "",
         noTarget ? `${noTarget} need a target campaign` : ""].filter(Boolean).join(" · ")
        || "Nothing selected.");
      return;
    }
    const skipNote = [
      dupes.length ? `${dupes.length} already in that campaign` : "",
      noTarget ? `${noTarget} without a campaign, ad group or bid` : "",
    ].filter(Boolean).join(", ");
    if (!(await confirmCreate(ready.length, skipNote ? `Skipped: ${skipNote}.` : undefined))) return;
    setBulkSaving(true);
    // Use each row's own values — they already reflect the destination panel and any manual
    // edits, so there is a single source of truth for what gets sent.
    const items = ready.map((r) => buildItem(r));
    const response = await postKeywords(items);
    setBulkSaving(false);
    reportBulk(response, ready, skipped, { dupes: dupes.length, noTarget });
    setSelectedRowKeys([]);
  };

  // Fetch the entire matching set (capped) and act on all of it — the core "don't review each
  // of thousands" action. Rows visible on screen keep any edits the user made; everything else
  // uses the server defaults (+ the destination, if enabled). Terms with no valid target
  // (auto-sourced, no destination set) are skipped and reported, never sent invalid.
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
    // Start from server defaults, apply the destination (covers rows on other pages), then let
    // anything currently ON SCREEN win — so manual tweaks to visible rows are respected instead
    // of being silently replaced by the defaults.
    const onScreen = new Map(rows.map((r) => [r.uid, r]));
    const mapped = applyDest(records.map(toRow))
      .map((r) => {
        const edited = onScreen.get(r.uid);
        return edited
          ? {
              ...r,
              target_campaign_id: edited.target_campaign_id,
              target_ad_group_id: edited.target_ad_group_id,
              match_type: edited.match_type,
              bid: edited.bid,
            }
          : r;
      })
      .filter((r) => !skipInBulk(r)); // never re-attempt duplicates
    // Every term must have somewhere to go: a half-set-up list is refused, not partly sent.
    const missing = mapped.filter(needsSetup).length;
    if (missing > 0) {
      setAllSaving(false);
      DisplayNotification("warning", "Nothing created",
        `${NumberWithCommas(missing)} matching term(s) have no campaign, ad group or bid. ` +
        `Pick them per row, turn on "Apply one campaign to all", or tick only the rows that are ready.`);
      return;
    }
    const ready = mapped.filter(rowReady);
    const skipped = mapped.length - ready.length;
    if (!ready.length) {
      setAllSaving(false);
      DisplayNotification("info", "Nothing harvested", skipped > 0
        ? (destEnabled
            ? `All ${skipped} matching terms already exist in that campaign with that match type.`
            : `All ${skipped} matching terms are auto-sourced, turn on "Send all to one campaign", or pick a manual campaign per row.`)
        : "No matching terms.");
      return;
    }
    const capNote = total > HARVEST_ALL_CAP ? `Only the first ${HARVEST_ALL_CAP} of ${NumberWithCommas(total)} matching terms.` : undefined;
    if (!(await confirmCreate(ready.length, capNote))) { setAllSaving(false); return; }
    const items = ready.map((r) => buildItem(r));
    const res = await postKeywords(items);
    setAllSaving(false);
    const { failedByText, failedCount, firstError } = readResult(res);
    if (!res?.status) { DisplayNotification("error", "Error", res?.message); return; }
    const succeeded = ready.length - (failedCount || 0);
    const capped = total > HARVEST_ALL_CAP;
    const parts = [`${isNegative ? "Added" : "Harvested"} ${succeeded}`];
    if (failedCount > 0) parts.push(`${failedCount} failed${firstError ? ` - ${firstError}` : ""}`);
    if (skipped > 0) parts.push(`${skipped} skipped (${destEnabled ? "already in that campaign" : "no target campaign"})`);
    if (capped) parts.push(`first ${HARVEST_ALL_CAP} of ${total}, refine the filter for the rest`);
    DisplayNotification(failedCount > 0 ? "warning" : "success", failedCount > 0 ? "Partially applied" : "Success", parts.join(" · "));
    fetchList({ page: 1 });
  };

  const presetOn = sameFilter(activeMetricFilter || [], PRESET_FILTER);
  const togglePreset = (on: boolean) => {
    if (on) set_metrics_filter_obj([{ attribute: "", operator: "", value: "" }]);
    fetchList({ page: 1, metric_filter: on ? PRESET_FILTER : [] });
  };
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
          <div className="fw-bold text-gray-800 fs-6">
            {displaySearchTerm(t)}
            {r.is_asin ? (
              <Tooltip title={isNegative
                ? "A product (ASIN) search term, it is blocked with a negative product target, not a negative keyword."
                : "A product (ASIN) search term, it is harvested as a product target (asin=\"…\"), not a keyword."}>
                <Tag color="cyan" className="ms-2">ASIN · product target</Tag>
              </Tooltip>
            ) : null}
          </div>
          <div className="mt-1"><Tag color={campaignTypeColor(r.campaign_type)}>
            {/* Two ad types in one list now — say which one a term came from. */}
            <span className="fw-bold me-1">{r.campaign_type === "SPONSORED_BRANDS" ? "SB" : "SP"}</span>
            {r.source_campaign_name}
          </Tag></div>
          <div className="fs-8 mt-1">
            {metric("Clicks", NumberWithCommas(r.clicks))}
            {metric("Spend", `${currency}${NumberWithCommas(r.spend)}`)}
            {metric("Orders", NumberWithCommas(r.orders))}
            {/* No sales = no ACoS: 0% read as the best possible result. */}
            {r.sales > 0 ? metric("ACoS", NumberWithCommas(r.acos), "%") : metric("ACoS", "no sales")}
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
            disabled={isDone(r) || r.sb_locked}
            status={r.needs_target && !r.target_campaign_id ? "warning" : undefined}
            filterOption={(input, option: any) => String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())}
            value={r.target_campaign_id}
            options={r.sb_locked
              ? [{ label: r.source_campaign_name || r.source_campaign_id, value: r.source_campaign_id }]
              : campaignOptions}
            onChange={(val) => {
              updateRow(r.uid, { target_campaign_id: val, target_ad_group_id: undefined });
              GetAdGroupList([{ campaign_id: val, campaign_type: "SPONSORED_PRODUCTS" }]);
            }}
          />
          {r.asin_unsupported ? (
            <div className="fs-9 text-warning mt-1">
              Sponsored Brands ASIN, negative product targets can only be added to Sponsored Products here
            </div>
          ) : r.sb_locked ? (
            <div className="fs-9 text-muted mt-1">
              Sponsored Brands, blocked in its own campaign
            </div>
          ) : null}
          {r.needs_target && !r.target_campaign_id ? (
            <div className="fs-9 text-warning mt-1">
              {r.is_sb_sourced
                ? "From Sponsored Brands, pick a Sponsored Products manual campaign"
                : "Auto-sourced, pick a manual campaign"}
              , or use "Apply one campaign to all" above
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
            disabled={isDone(r) || r.sb_locked}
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
          {r.is_asin ? (
            // A product target has no match type — show what will be created instead.
            <Tag color={isDuplicateMatch(r) ? "warning" : "cyan"}>
              {isNegative ? "Negative product target" : "Product target"}
            </Tag>
          ) : (
            <Select
              size="small" style={{ width: "100%" }} disabled={isDone(r)}
              status={isDuplicateMatch(r) ? "warning" : undefined}
              value={r.match_type} options={MATCH_OPTIONS}
              onChange={(val) => updateRow(r.uid, { match_type: val })}
            />
          )}
          {r.is_asin && (r.existing_match_types || []).length > 0 ? (
            <Tooltip
              title={
                "Already a product target" +
                (r.existing_campaign_name ? ` in "${r.existing_campaign_name}"` : "") +
                (isDuplicateMatch(r)
                  ? ", targeting it again in the same campaign would be a duplicate."
                  : ", targeting it in a different campaign is fine.")
              }
            >
              <div className={`fs-9 mt-1 ${isDuplicateMatch(r) ? "text-warning" : "text-muted"}`}>
                Already targeted
              </div>
            </Tooltip>
          ) : !r.is_asin && (r.existing_match_types || []).length > 0 ? (
            <Tooltip
              title={
                `Already exists as ${(r.existing_match_types || []).join(", ")}` +
                (r.existing_campaign_name ? ` in "${r.existing_campaign_name}"` : "") +
                (isDuplicateMatch(r)
                  ? ", harvesting the same match type would be a duplicate. Choose a different match type."
                  : ", harvesting a different match type is fine.")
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
          <Tooltip title={`Already ${isNegative ? "added" : "harvested"} previously, re-adding would be a duplicate.`}>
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

  // ── The single adaptive action ──
  // Scope: whatever is ticked, else everything matching the current filter.
  // Destination: the shared panel if set, otherwise each row's own campaign.
  const hasSelection = selectableCount > 0;
  const verb = isNegative ? "Add" : "Harvest";
  const destName = campaignOptions.find((c) => String(c.value) === String(destCampaignId))?.label;
  const scopeCount = hasSelection ? selectableCount : Math.min(total, HARVEST_ALL_CAP);
  const primaryActionLabel =
    `${verb} ${hasSelection ? `${scopeCount} selected` : `all matching (${NumberWithCommas(scopeCount)})`}` +
    (destEnabled && destComplete && destName ? ` → ${destName}` : "");
  const primaryActionHint =
    (hasSelection
      ? `Acts on the ${scopeCount} ticked row(s).`
      : `Acts on all ${NumberWithCommas(total)} matching term(s)${total > HARVEST_ALL_CAP ? ` (first ${HARVEST_ALL_CAP})` : ""}.`) +
    (destEnabled && destComplete
      ? ` All go to ${destName} · ${destMatchType}${!isNegative && destBid ? ` · ${currency}${destBid}` : ""}.`
      : " Each goes to its own target campaign; terms without one are skipped.");
  // "All matching" needs a filter (an unfiltered list holds every term, the ones that only
  // spent money included) and every term on screen set up with a campaign, ad group and bid.
  const pageMissing = rows.filter(needsSetup).length;
  const allBlockedReason = hasSelection
    ? ""
    : !hasActiveFilter
    ? `Turn on "${PRESET_LABEL}" or set a filter first: without one this would act on every search term.`
    : pageMissing > 0
    ? `${pageMissing} term(s) on this page have no campaign, ad group or bid. Pick them, turn on "Apply one campaign to all", or tick only the rows that are ready.`
    : "";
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
              <span className="text-muted fs-8">
                New feature, bulk actions create real keywords on Amazon. Review results before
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
                  <label
                    className={`d-flex align-items-center gap-2 rounded px-3 py-2 mb-0 cursor-pointer border ${presetOn ? "border-primary bg-light-primary" : "border-gray-300"}`}
                  >
                    <Switch size="small" checked={presetOn} onChange={togglePreset} />
                    <span className={`fw-semibold fs-7 ${presetOn ? "text-primary" : "text-gray-700"}`}>
                      {PRESET_LABEL}: {presetOn ? "on" : "off"}
                    </span>
                  </label>
                </Tooltip>
                <button className="btn btn-primary btn-sm" onClick={() => setIsOpenFilterDrawer(true)}>
                  Filters <i className="ki-outline ki-filter fs-2 ms-1" />
                </button>
                {hasActiveFilter ? (
                  <button className="btn btn-light-danger btn-sm" onClick={clearFilters}>
                    Clear filter <i className="ki-outline ki-cross fs-5 ms-1" />
                  </button>
                ) : null}
                {/* Everything Bid Bison added (or blocked) here — automatic and by hand from
                    this page, as a CSV. Independent of the table's filters: it is the record
                    of what was done, not a copy of what is on screen. */}
                <Tooltip title={isNegative
                  ? "Every search term Bid Bison blocked in the last 60 days, automatic and manual."
                  : "Every keyword Bid Bison added in the last 60 days, automatic and manual."}>
                  <button
                    className="btn btn-light btn-sm"
                    disabled={!selected_marketplace}
                    onClick={() => DownloadCsvUsingApi(
                      `${ENDPOINT}advertising/keyword-targeting/harvested/export?marketplace_id=${encodeURIComponent(String(selected_marketplace))}&kind=${isNegative ? "negative" : "keyword"}`,
                      `${isNegative ? "bid-bison-blocked-search-terms" : "bid-bison-harvested-keywords"}-${dayjs().format("YYYY-MM-DD")}`,
                    )}
                  >
                    <i className="ki-outline ki-file-down fs-4 me-1" />
                    {isNegative ? "Download blocked terms" : "Download added keywords"}
                  </button>
                </Tooltip>
              </div>
              {/* Always-visible explanation of what the recommended preset does */}
              <div className="text-muted fs-8 px-2 pb-2">
                <span className="fw-semibold">{PRESET_LABEL}</span> = {PRESET_DESC} - {PRESET_WHY}
              </div>
            </div>

            {!isNegative && (
              <div className="d-flex align-items-center flex-wrap gap-3 mx-9 mb-3 px-1">
                <Switch
                  size="small"
                  checked={showExisting}
                  onChange={(v) => { setShowExisting(v); fetchList({ page: 1, include_existing: v }); }}
                />
                <span className="fw-semibold text-gray-800 fs-7">Show already-added terms</span>
                <span className="text-muted fs-8">
                  Search terms that are already a keyword in one of your manual campaigns (or,
                  for ASINs, already a product target) are hidden, so this list only shows what is new.
                </span>
              </div>
            )}

            {/* Single-destination mode — send every term to one campaign at one bid */}
            <div className="border border-gray-300 border-dashed rounded mx-9 mb-3 px-6 py-3">
              <div className="d-flex align-items-center flex-wrap gap-3">
                <Switch
                  checked={destEnabled}
                  onChange={(v) => { setDestEnabled(v); setSelectedRowKeys([]); }}
                />
                <span className="fw-bold text-gray-800">
                  Apply one campaign to all
                </span>
                <span className="text-muted fs-8">
                  {isNegative
                    ? "Fills every row with one campaign + match type. Any row can still be changed."
                    : "Fills every row with one campaign, match type and bid. Any row can still be changed before harvesting."}
                </span>
              </div>

              {destEnabled && (
                <div className="d-flex align-items-center flex-wrap gap-3 mt-3">
                  <Select
                    size="middle" className="w-250px" showSearch allowClear
                    placeholder="Campaign name"
                    getPopupContainer={(n) => n.parentNode as HTMLElement}
                    filterOption={(input, option: any) => String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())}
                    value={destCampaignId}
                    options={campaignOptions}
                    onChange={(val) => {
                      setDestCampaignId(val);
                      setDestAdGroupId(undefined);
                      if (val) GetAdGroupList([{ campaign_id: val, campaign_type: "SPONSORED_PRODUCTS" }]);
                    }}
                  />
                  {/* Always shown so it's clear WHICH ad group the keywords land in. It is
                      pre-selected automatically when the campaign has only one. */}
                  <Select
                    size="middle" className="w-220px" showSearch
                    placeholder={
                      !destCampaignId ? "Ad group (pick a campaign first)"
                      : destAdGroupOptions.length === 0 ? "No ad groups found"
                      : "Ad group"
                    }
                    disabled={!destCampaignId || destAdGroupOptions.length === 0}
                    getPopupContainer={(n) => n.parentNode as HTMLElement}
                    filterOption={(input, option: any) => String(option?.label ?? "").toLowerCase().includes(input.toLowerCase())}
                    value={destAdGroupId}
                    options={destAdGroupOptions}
                    onChange={setDestAdGroupId}
                  />
                  {destCampaignId && destAdGroupOptions.length > 1 && (
                    <span className="text-muted fs-9">
                      {destAdGroupOptions.length} ad groups in this campaign
                    </span>
                  )}
                  <Select
                    size="middle" className="w-150px"
                    getPopupContainer={(n) => n.parentNode as HTMLElement}
                    value={destMatchType} options={MATCH_OPTIONS} onChange={setDestMatchType}
                  />
                  {!isNegative && (
                    <InputNumber
                      size="middle" className="w-140px" min={0.02} step={0.01}
                      prefix={currency} placeholder="Bid for all"
                      value={destBid} onChange={(v) => setDestBid(v as number)}
                    />
                  )}
                  {destComplete ? (
                    <span className="badge badge-light-primary">
                      Ready, rows filled with {campaignOptions.find((c) => String(c.value) === String(destCampaignId))?.label ?? "campaign"}
                      {` · ${destMatchType}`}{!isNegative && destBid ? ` · ${currency}${destBid}` : ""}
                      {" · nothing sent yet"}
                    </span>
                  ) : (
                    <span className="text-warning fs-8">
                      {!destCampaignId
                        ? "Choose a campaign."
                        : destAdGroupOptions.length === 0
                        ? "No ad groups found for this campaign, try another campaign."
                        : destAdGroupOptions.length > 1 && !destAdGroupId
                        ? "This campaign has several ad groups, pick one."
                        : !isNegative && !(destBid != null && Number(destBid) > 0)
                        ? "Enter a bid to apply to all terms."
                        : "Finishing up…"}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Selection indicator only — the action itself lives in the single adaptive
                button below, so there is exactly one place to trigger a harvest. */}
            {selectableCount > 0 && (
              <div className="d-flex align-items-center flex-wrap gap-3 px-9 py-2 bg-light-primary rounded mx-9 mb-3">
                <span className="fw-bold text-gray-800">{selectableCount} row(s) selected</span>
                <span className="text-muted fs-8">
                  The button below will act on just these. Untick to act on everything matching.
                </span>
                <button className="btn btn-light btn-sm py-0 px-3" onClick={() => setSelectedRowKeys([])}>
                  Clear selection
                </button>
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
                {/* ONE adaptive action. Scope comes from the selection, destination from the
                    panel / each row, the label always spells out exactly what will happen. */}
                {total > 0 && (
                  <Tooltip title={allBlockedReason || primaryActionHint}>
                    <span className="d-inline-block">
                    <button
                      className="btn btn-success btn-sm"
                      disabled={allSaving || bulkSaving || !!allBlockedReason}
                      onClick={hasSelection ? saveBulk : saveAllMatching}
                    >
                      {(allSaving || bulkSaving) && (
                        <span className="spinner-border spinner-border-sm align-middle me-2" />
                      )}
                      {primaryActionLabel}
                    </button>
                    </span>
                  </Tooltip>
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
                      // Only rows WE already harvested are locked. Duplicates stay selectable
                      // (select-all should feel like it works) and are reported as skipped at
                      // send time rather than silently un-tickable.
                      getCheckboxProps: (r: any) => ({ disabled: isDone(r) }),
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

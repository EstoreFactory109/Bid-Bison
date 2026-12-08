import { Button, Dropdown, Modal, Popconfirm, Segmented, Table, Tag, Tooltip } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { httpClient } from "../../../core/api/httpClient";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  safeJsonParse,
} from "../../../config";
import SetupStrategyModal from "./lib/setup-strategy-modal";
import AutomationNote from "../../../component/automation-note";
import AgencyBroadcastModal from "./lib/agency-broadcast-modal";
import ActionLogModal from "../rule-book/lib/action-log-modal";
import ViewStrategyModal from "./lib/view-strategy-modal";
import StrategyClientsModal from "./lib/strategy-clients-modal";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";
import StrategyInsights from "./lib/strategy-insights";
import ChangeStrategyModal from "./lib/change-strategy-modal";
import AiOverviewCard from "../../../component/ai-activity/ai-overview-card";
import StrategyOverlaps from "./lib/strategy-overlaps";
import { formatMoneyCents } from "../../../utils/format";
import { useStrategyOwner } from "./lib/strategy-conflict-modal";
import { conflictOf } from "./lib/strategy-conflict";
import { DownOutlined, MoreOutlined, PlusOutlined } from "@ant-design/icons";
import { forgetCampaignOwners } from "./lib/campaign-owners";

/**
 * AI Strategies page.
 * Lets a user pick one of the ready-made bid presets ("AI Strategies"), apply it to a
 * campaign with a single Target ACoS input, then activate it.
 * Reuses the existing rule engine via the /rule-presets/* backend endpoints.
 */
const AiStrategies = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);

  const [allowApi, setAllowApi] = useState(false);

  const [presets, setPresets] = useState([]);
  const [presetsLoading, setPresetsLoading] = useState(true);

  const [marketplaceList, setMarketplaceList] = useState([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState(null);
  const [marketplaceName, setMarketplaceName] = useState("");
  const [currencyList, setCurrencyList] = useState({});
  const [currencySign, setCurrencySign] = useState("$");

  // Campaigns cached per ad type ({ SPONSORED_PRODUCTS: [...], SPONSORED_BRANDS: [...] })
  const [campaignsByType, setCampaignsByType] = useState({});

  const [strategies, setStrategies] = useState([]);
  const [strategiesLoading, setStrategiesLoading] = useState(true);
  const [strategiesPage, setStrategiesPage] = useState(1);
  const [strategiesPageSize, setStrategiesPageSize] = useState(10);

  const [setupOpen, setSetupOpen] = useState(false);
  // Which ad type's presets are showing in "Start a new strategy".
  const [presetType, setPresetType] = useState<string>("SPONSORED_PRODUCTS");
  // The strategy whose preset is being switched ("Change strategy"), or null.
  const [changing, setChanging] = useState<any>(null);
  const [selectedPreset, setSelectedPreset] = useState(null);

  // Agency broadcast mode — user_type=2 means agency JWT (switches to client change type to 3/4)
  const isAgency = contextValue?.data?.user_type == 2;
  const [broadcastOpen, setBroadcastOpen]         = useState(false);
  const [broadcastPreset, setBroadcastPreset]     = useState(null);
  const [broadcastMarkets, setBroadcastMarkets]   = useState([]);
  // Pre-filled settings when re-broadcasting an already-applied strategy (null = fresh broadcast,
  // in which case the modal falls back to the preset's defaults exactly as before).
  const [broadcastInitial, setBroadcastInitial]   = useState(null);


  const [actionLogOpen, setActionLogOpen] = useState(false);
  const [selectedActionLog, setSelectedActionLog] = useState(null);

  const [viewStrategyOpen, setViewStrategyOpen]     = useState(false);
  const [viewStrategyData, setViewStrategyData]     = useState(null);
  const [viewStrategyLoading, setViewStrategyLoading] = useState(false);

  const [clientsModalOpen, setClientsModalOpen]     = useState(false);
  const [clientsPresetKey, setClientsPresetKey]     = useState<string | null>(null);
  const [clientsPresetName, setClientsPresetName]   = useState<string>("");

  useEffect(() => {
    const userDataRaw = localStorage.getItem("user_data");
    const userData = safeJsonParse(userDataRaw);
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setPresetsLoading(false);
      setStrategiesLoading(false);
      return;
    }

    // Agency context — user_type=2 means own JWT (switching to a client changes type to 3/4)
    if (contextValue?.data?.user_type == 2) {
      GetPresets();
      GetBroadcastMarketplaces();
      GetAgencyStrategies();
      return;
    }

    GetPresets();
    GetMarketplace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  const GetPresets = async () => {
    setPresetsLoading(true);
    const response = await MakeApiCall("rule-presets", "get", null, true);
    if (response?.status) {
      setPresets(response?.data?.data || []);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
    setPresetsLoading(false);
  };

  const GetBroadcastMarketplaces = async () => {
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall("agency/broadcast/marketplaces", "get", null, true);
      if (response?.status) {
        const list = (response?.data?.data || []) as Array<{ marketplace_id: string; marketplace_name: string; client_count: number }>;
        setBroadcastMarkets(
          list.map((m) => ({
            label: `${m.marketplace_name || m.marketplace_id} (${m.client_count} client${m.client_count !== 1 ? 's' : ''})`,
            value: m.marketplace_id,
            name:  m.marketplace_name || m.marketplace_id,
          }))
        );
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
    }
  };

  const openBroadcast = (preset) => {
    setBroadcastPreset(preset);
    setBroadcastInitial(null); // fresh broadcast, use the preset's own defaults
    setBroadcastOpen(true);
  };

  /**
   * Re-broadcast an already-applied strategy: opens the same broadcast modal, but pre-filled
   * with this strategy's current settings so the agency can review/adjust rather than retyping
   * them (retyping risks silently changing every client's strategy).
   *
   * Re-broadcasting is also how clients that missed the original broadcast — e.g. clients added
   * afterwards — get the strategy, since the automatic replay only ever targets the one client
   * whose onboarding triggered it, never the agency's existing clients.
   */
  const openReBroadcast = (strategyRow) => {
    const preset = presets?.find((p) => p?.key === strategyRow?.preset_key);
    if (!preset) {
      DisplayNotification(
        "error",
        "Error",
        "Could not find this strategy's preset definition. Please refresh and try again.",
      );
      return;
    }
    setBroadcastPreset(preset);
    setBroadcastInitial({
      target_acos: strategyRow?.target_acos ?? null,
      break_even:  strategyRow?.break_even ?? null,
      bid_floor:   strategyRow?.bid_floor ?? null,
      bid_ceiling: strategyRow?.bid_ceiling ?? null,
    });
    setBroadcastOpen(true);
  };

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      const prefId = getPreferredMarketplaceId(marketplace?.marketplace_list);
      const first = marketplace?.marketplace_list.find((m: any) => m.marketplace_id === prefId) ?? marketplace?.marketplace_list[0];
      setMarketplaceList(marketplace?.marketplace_list);
      setSelectedMarketplace(first?.marketplace_id);
      setMarketplaceName(first?.marketplace || first?.marketplace_name || "");
      setCurrencyList(marketplace?.currency_list || {});
      setCurrencySign(marketplace?.currency_list?.[first?.marketplace_id] || "$");
      setCampaignsByType({});
      GetCampaignList(first?.marketplace_id, "SPONSORED_PRODUCTS");
      GetCampaignList(first?.marketplace_id, "SPONSORED_BRANDS");
      GetStrategies(first?.marketplace_id);
    } else {
      setStrategiesLoading(false);
    }
  };

  const onMarketplaceChange = (mid) => {
    setSelectedMarketplace(mid);
    const mp = marketplaceList.find((m) => m?.marketplace_id === mid);
    setMarketplaceName(mp?.marketplace || mp?.marketplace_name || "");
    setCurrencySign(currencyList?.[mid] || "$");
    setCampaignsByType({});
    GetCampaignList(mid, "SPONSORED_PRODUCTS");
    GetCampaignList(mid, "SPONSORED_BRANDS");
    GetStrategies(mid);
  };

  const GetCampaignList = async (marketplace_id, adType = "SPONSORED_PRODUCTS") => {
    const response = await MakeApiCall(
      `advertising/get-all-campaigns?campaign_type=${adType}&marketplace_id=${marketplace_id}`,
      "get",
      null,
      true
    );
    const list = response?.status
      ? Array.isArray(response?.data)
        ? response?.data
        : response?.data?.data || response?.data?.records || []
      : [];
    setCampaignsByType((prev) => ({ ...prev, [adType]: list }));
    return list;
  };

  const GetStrategies = async (marketplace_id) => {
    // The list is re-read after every change: owners may have moved, so pickers read them again.
    forgetCampaignOwners();
    setStrategiesLoading(true);
    setStrategiesPage(1);
    const response = await MakeApiCall(
      `rule-presets/active?marketplace_id=${marketplace_id}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      setStrategies(response?.data?.records || []);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
    setStrategiesLoading(false);
  };

  const GetAgencyStrategies = async () => {
    setStrategiesLoading(true);
    setStrategiesPage(1);
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall("agency/broadcast/applied-strategies", "get", null, true);
      if (response?.status) {
        setStrategies(response?.data?.data || []);
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
      setStrategiesLoading(false);
    }
  };

  const openSetup = async (preset) => {
    if (!selectedMarketplace) {
      DisplayNotification("error", "Error", "Please select a marketplace first.");
      return;
    }
    const adType = preset?.ad_type || "SPONSORED_PRODUCTS";
    // Lazy-load campaigns for this ad type if not already cached.
    if (!campaignsByType[adType]) {
      await GetCampaignList(selectedMarketplace, adType);
    }
    setSelectedPreset(preset);
    setSetupOpen(true);
  };

  const refreshStrategies = () => {
    if (isAgency) GetAgencyStrategies();
    else if (selectedMarketplace) GetStrategies(selectedMarketplace);
  };

  useEffect(() => {
    if (!allowApi) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshStrategies();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [allowApi, isAgency, selectedMarketplace]);

  const onSetupSuccess = () => {
    refreshStrategies();
  };

  const owner = useStrategyOwner();
  const setStatus = async (id, rule_status, take_over_campaign_ids?: string[]) => {
    const response = await MakeApiCall(
      `rule-presets/${id}/status`,
      "patch",
      { rule_status, ...(take_over_campaign_ids ? { take_over_campaign_ids } : {}) },
      true
    );
    const conflict = conflictOf(response);
    if (conflict && !take_over_campaign_ids) {
      // Switching on a strategy whose campaigns another one runs: ask which should run them.
      const name = (strategies as any[]).find((s) => Number(s?.id) === Number(id))?.name ?? "this strategy";
      const choice = await owner.ask(conflict, `"${name}"`, { allowKeep: false });
      if (choice) await setStatus(id, rule_status, choice.takeOver);
      return;
    }
    if (response?.status) {
      DisplayNotification("success", "Success", response?.message);
      refreshStrategies();
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const deleteStrategy = async (id) => {
    const response = await MakeApiCall(`rule-presets/${id}`, "delete", null, true);
    if (response?.status) {
      DisplayNotification("success", "Success", response?.message);
      refreshStrategies();
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const deleteAgencyStrategy = async (preset_key: string) => {
    // Force the agency's own main token — never a stale sub_user_token cookie.
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await httpClient.delete(
        `agency/broadcast/ai-strategy?preset_key=${encodeURIComponent(preset_key)}`
      );
      const d = response?.data?.data ?? {};
      const { deleted, failed, total } = d;
      DisplayNotification(
        failed > 0 ? "warning" : "success",
        "Strategy Deleted",
        `Removed from ${deleted}/${total} clients${failed > 0 ? ` (${failed} failed)` : ""}.`
      );
      GetAgencyStrategies();
    } catch {
      DisplayNotification("error", "Error", "Failed to delete strategy.");
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
    }
  };

  const openStrategyView = async (id) => {
    setViewStrategyLoading(true);
    setViewStrategyOpen(true);
    const response = await MakeApiCall(`rule-management/get-rule/${id}`, "get", null, true);
    if (response?.status) {
      const raw = response?.data as any;
      const d = raw?.data ?? raw;
      setViewStrategyData({
        ...(d?.master_rule ?? d),
        sub_rule_list: d?.sub_rules ?? d?.sub_rule_list ?? [],
      });
    } else {
      DisplayNotification("error", "Error", response?.message);
      setViewStrategyOpen(false);
    }
    setViewStrategyLoading(false);
  };

  const openClientsModal = (r: any) => {
    // Derive preset_key from the description meta or fall back to the name
    let presetKey = r?.preset_key ?? null;
    if (!presetKey && r?.description) {
      try {
        const meta = typeof r.description === "string"
          ? JSON.parse(r.description)
          : r.description;
        presetKey = meta?.preset_key ?? null;
      } catch { /* ignore */ }
    }
    if (!presetKey) {
      DisplayNotification("error", "Error", "Unable to determine preset key for this strategy.");
      return;
    }
    setClientsPresetKey(presetKey);
    setClientsPresetName(r?.name ?? "");
    setClientsModalOpen(true);
  };

  const campaignNames = (cl: unknown): string[] => {
    try {
      const obj = typeof cl === "string" ? JSON.parse(cl) : cl || {};
      return Object.values(obj || {}) as string[];
    } catch {
      return [];
    }
  };

  // "<preset> · N campaigns" names carry a count that went stale when campaigns were added
  // (That Mouse: "· 1 campaign" over 2): the title shows the count of the real campaign list.
  const strategyTitle = (name: unknown, count: number): string => {
    const n = String(name ?? "");
    return /\s·\s\d+ campaigns?$/.test(n) && count > 0
      ? n.replace(/\s·\s\d+ campaigns?$/, ` · ${count} campaign${count === 1 ? "" : "s"}`)
      : n;
  };

  const confirmDelete = (r: any) =>
    Modal.confirm({
      title: `Delete "${r?.name ?? "this strategy"}"?`,
      content: "It stops managing its campaigns. Bids already sent to Amazon stay as they are.",
      okText: "Delete",
      okButtonProps: { danger: true },
      onOk: () => deleteStrategy(r?.id),
    });

  // Seller view: one column per question a seller asks — what is it, is it on, what is it
  // aiming for, what may it bid, and what can I do with it. Details live behind the expand
  // arrow (results) and the ⋯ menu (rules, log, delete).
  const strategyColumns = [
    {
      title: "Strategy",
      dataIndex: "name",
      render: (t, r) => {
        const names = campaignNames(r?.campaign_list);
        return (
          <div className="d-flex flex-column">
            <span className="fw-bold text-gray-900">{strategyTitle(t, names.length) || "-"}</span>
            {names.length > 0 && (
              <Tooltip title={names.join(", ")}>
                <span className="text-muted fs-7" style={{ cursor: "default" }}>
                  {names.length} campaign{names.length !== 1 ? "s" : ""}
                </span>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    {
      title: "Status",
      dataIndex: "rule_status",
      width: 110,
      render: (t) =>
        t === "ACTIVE" ? <Tag color="green" className="m-0">Active</Tag> : <Tag className="m-0">Paused</Tag>,
    },
    {
      title: "Goal",
      dataIndex: "target_acos",
      render: (t, r) => (
        <div className="d-flex flex-column">
          <span className="text-gray-900">{t === null || t === undefined ? "-" : `ACoS ${t}%`}</span>
          {r?.break_even != null && <span className="text-muted fs-7">Break-even {r.break_even}%</span>}
        </div>
      ),
    },
    {
      title: "Bid range",
      dataIndex: "bid_floor",
      render: (_t, r) =>
        r?.bid_floor == null && r?.bid_ceiling == null ? (
          "-"
        ) : (
          <span className="text-gray-900">
            {r?.bid_floor != null ? formatMoneyCents(Number(r.bid_floor), currencySign) : "-"} – {r?.bid_ceiling != null ? formatMoneyCents(Number(r.bid_ceiling), currencySign) : "-"}
          </span>
        ),
    },
    {
      title: "",
      key: "actions",
      align: "right" as const,
      render: (_t, r) => (
        <div className="d-flex gap-2 justify-content-end align-items-center">
          {r?.rule_status === "ACTIVE" ? (
            <Button size="small" onClick={() => setStatus(r?.id, "INACTIVE")}>Pause</Button>
          ) : (
            <Button size="small" type="primary" onClick={() => setStatus(r?.id, "ACTIVE")}>Activate</Button>
          )}
          <Button size="small" onClick={() => setChanging(r)}>Change</Button>
          <Dropdown
            trigger={["click"]}
            menu={{
              items: [
                { key: "view", label: "View rules" },
                { key: "log", label: "Automation log" },
                { type: "divider" },
                { key: "delete", label: <span className="text-danger">Delete</span> },
              ],
              onClick: ({ key }) => {
                if (key === "view") openStrategyView(r?.id);
                else if (key === "log") { setSelectedActionLog(r); setActionLogOpen(true); }
                else if (key === "delete") confirmDelete(r);
              },
            }}
          >
            <Button size="small" icon={<MoreOutlined />} aria-label="More actions" />
          </Dropdown>
        </div>
      ),
    },
  ];

  // Column set for agency "Your strategies" table — shows broadcast-applied strategies across all clients.
  // Actions (pause/delete) are intentionally omitted because the rows live in client DBs, not the agency DB.
  const agencyStrategyColumns = [
    {
      title: "Strategy",
      dataIndex: "name",
      render: (t) => <div className="fw-semibold">{t || "-"}</div>,
    },
    {
      title: "Status",
      dataIndex: "rule_status",
      render: (t) =>
        t === "ACTIVE" ? <Tag color="green">Active</Tag> : <Tag color="default">Paused</Tag>,
    },
    {
      title: "Target ACoS",
      dataIndex: "target_acos",
      render: (t) => (t === null || t === undefined ? "-" : `${t}%`),
    },
    {
      title: "Break-even",
      dataIndex: "break_even",
      render: (t) => (t === null || t === undefined ? "-" : `${t}%`),
    },
    {
      title: "Bid Floor (USD)",
      dataIndex: "bid_floor",
      render: (t) => (t === null || t === undefined ? "-" : formatMoneyCents(Number(t), "$")),
    },
    {
      title: "Bid Ceiling (USD)",
      dataIndex: "bid_ceiling",
      render: (t) => (t === null || t === undefined ? "-" : formatMoneyCents(Number(t), "$")),
    },
    {
      title: "Total Campaigns",
      dataIndex: "campaign_count",
      render: (t) => (t === null || t === undefined ? "-" : `${t}`),
    },
    {
      title: "Clients",
      dataIndex: "client_count",
      render: (count, r) => (
        <Tooltip title="View per-client status">
          <span
            style={{ cursor: "pointer" }}
            className="d-flex align-items-center gap-1"
            onClick={() => openClientsModal(r)}
          >
            <i className="fas fa-users text-info fs-5" />
            <span className="fs-7">{count}</span>
          </span>
        </Tooltip>
      ),
    },
    {
      title: "Action",
      render: (_, r) => (
        <div className="d-flex align-items-center gap-2">
          <span
            className="btn btn-icon bg-light btn-active-color-success btn-sm"
            title="Edit strategy, changes re-broadcast to every client, and apply it to clients that don't have it yet"
            onClick={() => openReBroadcast(r)}
          >
            <i className="ki-outline ki-pencil fs-2 text-success" />
          </span>
          <Popconfirm
            title="Delete this strategy from all clients?"
            description="This will permanently remove the strategy from every client account under your agency."
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={() => deleteAgencyStrategy(r?.preset_key)}
          >
            <Button size="small" danger>Delete</Button>
          </Popconfirm>
        </div>
      ),
    },
  ];

  const AD_TYPE_LABELS = {
    SPONSORED_PRODUCTS: "Sponsored Products",
    SPONSORED_BRANDS: "Sponsored Brands",
    SPONSORED_DISPLAY: "Sponsored Display",
  };
  const adTypeGroups = ["SPONSORED_PRODUCTS", "SPONSORED_BRANDS", "SPONSORED_DISPLAY"]
    .map((t) => ({
      type: t,
      label: AD_TYPE_LABELS[t],
      items: presets.filter((p) => (p?.ad_type || "SPONSORED_PRODUCTS") === t),
    }))
    .filter((g) => g.items.length > 0);

  const setupCampaignList =
    campaignsByType[selectedPreset?.ad_type || "SPONSORED_PRODUCTS"] || [];

  if (!allowApi) {
    const noAccessCard = (
      <div className="card">
        <div className="card-body text-center text-muted py-20">
          An active subscription is required to use AI Strategies.
        </div>
      </div>
    );
    return embedded ? noAccessCard : (
      <div className="container-fluid" id="kt_content_container">
        {noAccessCard}
      </div>
    );
  }

  const inner = (
    <>
      <div className="row gy-5 g-xl-5">
        {/* Header + marketplace picker */}
        <div className="col-xxl-12">
          <div className="card">
            <div className="card-header border-0 d-flex align-items-center justify-content-between">
              <div className="card-title d-flex flex-column">
                <span className="fw-bold fs-3">AI Strategies</span>
                <span className="text-muted fs-7">
                  {isAgency
                    ? "Pick a strategy and apply it to all your client accounts at once."
                    : "Pick a goal, enter your target ACoS, and let Bid Bison manage your bids."}
                </span>
              </div>
              <div className="card-toolbar d-flex align-items-center gap-3">
                {!isAgency && selectedMarketplace && (
                  <span className="d-flex align-items-center gap-2 border border-gray-300 rounded px-3 py-2 fs-7 text-gray-800">
                    <img
                      src={`/assets/media/domainImage/${selectedMarketplace}.png`}
                      alt=""
                      style={{ width: 18, height: 18, objectFit: "contain" }}
                      onError={(e) => { (e.target as HTMLImageElement).style.display = "none"; }}
                    />
                    {marketplaceName || selectedMarketplace}
                  </span>
                )}
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => document.getElementById("strategy-presets")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  New strategy
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* Campaigns two owners set the bids of: at the top, as on the Rule Book page. */}
        {!isAgency && (
          <div className="col-xxl-12">
            <StrategyOverlaps marketplaceId={selectedMarketplace} refreshKey={strategies} onChanged={refreshStrategies} page="strategies" />
          </div>
        )}

        {/* Active strategies */}
        <div className="col-xxl-12">
          <div className="card">
            <div className="card-header border-0 flex-column align-items-stretch pt-5">
              <div className="card-title d-flex align-items-baseline gap-2 mb-4">
                <span className="fw-bold fs-4">Your strategies</span>
                {strategies.length > 0 && <span className="text-muted fs-7">{strategies.length}</span>}
              </div>
              {/* The only addition to this page. Someone picking presets by hand has no way
                  to discover that the same thing can be done for them. */}
              <AutomationNote target="bid" what="strategies" />
            </div>
            <div className="card-body py-2">
              <Table
                rowKey={(r) => r?.id ?? r?.preset_key}
                loading={strategiesLoading}
                columns={isAgency ? agencyStrategyColumns : strategyColumns}
                dataSource={strategies}
                // Each strategy opens to show how it is doing: KPIs, before/after, what it
                // changed and its products. Loaded only when opened.
                expandable={isAgency ? undefined : {
                  expandedRowRender: (r: any) => <StrategyInsights strategyId={Number(r?.id)} name={String(r?.name ?? "")} />,
                  rowExpandable: (r: any) => Boolean(r?.id),
                  expandRowByClick: false,
                  // A down arrow that turns over when open — clearer than antd's +/- box.
                  expandIcon: ({ expanded, onExpand, record }: any) => (
                    <Tooltip title={expanded ? "Hide results" : "See results"}>
                      <span
                        role="button"
                        aria-label={expanded ? "Hide results" : "See results"}
                        onClick={(e) => onExpand(record, e)}
                        className="d-inline-flex align-items-center justify-content-center rounded-circle bg-light-primary text-primary"
                        style={{ width: 28, height: 28, cursor: "pointer" }}
                      >
                        <DownOutlined style={{ transition: "transform .2s", transform: expanded ? "rotate(180deg)" : "none" }} />
                      </span>
                    </Tooltip>
                  ),
                  columnTitle: <Tooltip title="Open a strategy to see its results">Results</Tooltip>,
                }}
                pagination={{
                  current: strategiesPage,
                  pageSize: strategiesPageSize,
                  total: strategies.length,
                  showSizeChanger: true,
                  pageSizeOptions: ["10", "20", "50", "100"],
                  onChange: (page, size) => {
                    setStrategiesPage(page);
                    setStrategiesPageSize(size);
                  },
                }}
                locale={{
                  emptyText: isAgency
                    ? "No strategies broadcast yet. Use 'Apply to All Clients' on a preset below."
                    : "No AI Strategies yet. Pick a goal above to set one up.",
                }}
              />
              {changing && (
                <ChangeStrategyModal
                  strategy={changing}
                  presets={presets}
                  currencySign={currencySign}
                  onClose={() => setChanging(null)}
                  onChanged={() => { setChanging(null); refreshStrategies(); }}
                />
              )}
            </div>
          </div>
        </div>

        {!isAgency && (
          <div className="col-xxl-12">
            <AiOverviewCard marketplaceId={selectedMarketplace} />
          </div>
        )}
        {owner.modal}

        {/* Start a new strategy — one ad type at a time */}
        <div className="col-xxl-12" id="strategy-presets">
          <div className="card">
            <div className="card-header border-0 pt-5 align-items-center flex-wrap gap-3">
              <div className="card-title d-flex flex-column m-0">
                <span className="fw-bold fs-4">Start a new strategy</span>
                <span className="text-muted fs-7">
                  {isAgency ? "Pick a goal and apply it to every client." : "Pick the goal that fits your product; you set the target ACoS next."}
                </span>
              </div>
              {adTypeGroups.length > 1 && (
                <Segmented
                  value={adTypeGroups.some((g) => g.type === presetType) ? presetType : adTypeGroups[0]?.type}
                  onChange={(v) => setPresetType(String(v))}
                  options={adTypeGroups.map((g) => ({ label: g.label, value: g.type }))}
                />
              )}
            </div>
            <div className="card-body pt-2">
              {presetsLoading ? (
                <div className="text-center py-10">
                  <div className="spinner-border text-primary" role="status" />
                </div>
              ) : (
                <div className="row g-4">
                  {(adTypeGroups.find((g) => g.type === presetType) ?? adTypeGroups[0])?.items.map((p) => (
                    <div className="col-md-6 col-xl-4" key={p?.key}>
                      <div
                        className={`h-100 rounded border ${p?.recommended ? "border-primary" : "border-gray-300"} p-5 d-flex flex-column`}
                        style={{ transition: "box-shadow .15s" }}
                        onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.boxShadow = "0 4px 16px rgba(0,0,0,.06)"; }}
                        onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.boxShadow = "none"; }}
                      >
                        <div className="d-flex align-items-start justify-content-between gap-2 mb-1">
                          <span className="fs-5 fw-bold text-gray-900">{p?.name}</span>
                          {p?.recommended && <Tag color="blue" className="m-0">Recommended</Tag>}
                        </div>
                        <div className="fw-semibold text-gray-700 fs-7 mb-2">{p?.tagline}</div>
                        <Tooltip title={p?.description} placement="bottom" mouseEnterDelay={0.6}>
                          <div
                            className="text-muted fs-7 mb-4 flex-grow-1"
                            style={{ display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}
                          >
                            {p?.description}
                          </div>
                        </Tooltip>
                        <div className="d-flex align-items-center justify-content-between gap-2">
                          <span className="text-muted fs-8">
                            {p?.needs_break_even ? "Needs break-even ACoS" : "Needs target ACoS"}
                          </span>
                          {isAgency ? (
                            <Button type="primary" size="small" onClick={() => openBroadcast(p)}>Apply to all clients</Button>
                          ) : (
                            <Button type="primary" size="small" onClick={() => openSetup(p)}>Set up</Button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {setupOpen && (
        <SetupStrategyModal
          show={setupOpen}
          onHide={() => setSetupOpen(false)}
          onSuccess={onSetupSuccess}
          preset={selectedPreset}
          marketplaceId={selectedMarketplace}
          marketplaceName={marketplaceName}
          campaignList={setupCampaignList}
          currencySign={currencySign}
        />
      )}

      {broadcastOpen && (
        <AgencyBroadcastModal
          show={broadcastOpen}
          onHide={() => { setBroadcastOpen(false); setBroadcastPreset(null); setBroadcastInitial(null); }}
          onSuccess={() => { refreshStrategies(); }}
          preset={broadcastPreset}
          initialValues={broadcastInitial}
          marketplaceOptions={broadcastMarkets}
        />
      )}

      {actionLogOpen && (
        <ActionLogModal
          show={actionLogOpen}
          selectedActionLog={selectedActionLog}
          onHide={() => {
            setActionLogOpen(false);
            setSelectedActionLog(null);
          }}
          selectedMarketplace={selectedMarketplace}
        />
      )}

      <ViewStrategyModal
        show={viewStrategyOpen}
        onHide={() => { setViewStrategyOpen(false); setViewStrategyData(null); }}
        data={viewStrategyData}
        loading={viewStrategyLoading}
        currencySign={currencySign}
      />

      <StrategyClientsModal
        show={clientsModalOpen}
        onHide={() => { setClientsModalOpen(false); setClientsPresetKey(null); }}
        presetKey={clientsPresetKey}
        presetName={clientsPresetName}
      />
    </>
  );

  return embedded ? inner : (
    <div className="container-fluid" id="kt_content_container">
      {inner}
    </div>
  );
};

export default AiStrategies;

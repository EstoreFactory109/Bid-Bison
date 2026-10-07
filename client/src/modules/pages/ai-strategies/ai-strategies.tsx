import { Button, Popconfirm, Select, Table, Tag, Tooltip } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { httpClient } from "../../../core/api/httpClient";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../config";
import SetupStrategyModal from "./lib/setup-strategy-modal";
import AutopilotPanel from "./lib/autopilot-panel";
import AgencyBroadcastModal from "./lib/agency-broadcast-modal";
import ActionLogModal from "../rule-book/lib/action-log-modal";
import ViewStrategyModal from "./lib/view-strategy-modal";
import StrategyClientsModal from "./lib/strategy-clients-modal";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";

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
    const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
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
    setBroadcastInitial(null); // fresh broadcast — use the preset's own defaults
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

  /**
   * Opens one strategy's log straight from the Autopilot history's "Details" button.
   *
   * The modal only needs the master rule id, which is what the history summary is keyed by,
   * so nothing has to be matched against the strategies table first — and the link still
   * works for a strategy that has since been switched off and dropped out of that list.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("logs") !== "1") return;
    const ruleId = Number(params.get("rule"));
    params.delete("logs");
    params.delete("rule");
    params.delete("start");
    const qs = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));
    if (!Number.isFinite(ruleId) || ruleId <= 0) return;
    setSelectedActionLog({ id: ruleId } as never);
    setActionLogOpen(true);
  }, []);

  /**
   * Arriving from elsewhere with something already in mind.
   *
   * `?setup=1` — sent by "Set up" beside Bid strategies on the Autopilot page — scrolls to
   * the automatic-planning panel, which holds the target ACoS and bid range that card used
   * to ask for. `?preset=<key>` opens that one strategy's input dialog instead.
   *
   * `?setup=1` deliberately does NOT open a preset. Which strategy to run is the decision
   * this page exists to make, and opening one unasked would have the seller approving a
   * choice made for them.
   *
   * The preset branch waits for the presets AND the marketplace, because openSetup needs
   * both: it loads that ad type's campaigns before showing the dialog, and without a
   * marketplace it refuses with an error the seller did not cause. The flag is stripped
   * immediately, or a refresh would reopen a dialog they had just closed.
   */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wanted = params.get("preset");
    const toPanel = params.get("setup") === "1";
    if (!wanted && !toPanel) return;
    if (wanted && (presetsLoading || !presets?.length)) return;

    params.delete("preset");
    params.delete("setup");
    const qs = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));

    if (toPanel && !wanted) {
      document.getElementById("autopilot-panel")?.scrollIntoView({ behavior: "smooth" });
      return;
    }

    document.getElementById("ai-strategy-presets")?.scrollIntoView({ behavior: "smooth" });
    const target = presets.find((p: any) => p?.key === wanted);
    if (target && selectedMarketplace) openSetup(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetsLoading, presets, selectedMarketplace]);

  const setStatus = async (id, rule_status) => {
    const response = await MakeApiCall(
      `rule-presets/${id}/status`,
      "patch",
      { rule_status },
      true
    );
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

  const strategyColumns = [
    {
      title: "Strategy",
      dataIndex: "name",
      render: (t) => (
        <div className="fw-semibold">{t || "-"}</div>
      ),
    },
    {
      title: "Status",
      dataIndex: "rule_status",
      render: (t) =>
        t === "ACTIVE" ? (
          <Tag color="green">Active</Tag>
        ) : (
          <Tag color="default">Paused</Tag>
        ),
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
      title: "Bid Floor",
      dataIndex: "bid_floor",
      render: (t) => (t === null || t === undefined ? "-" : `$${t}`),
    },
    {
      title: "Bid Ceiling",
      dataIndex: "bid_ceiling",
      render: (t) => (t === null || t === undefined ? "-" : `$${t}`),
    },
    {
      title: "Campaigns",
      dataIndex: "campaign_list",
      render: (cl, r) => {
        try {
          const obj = typeof cl === "string" ? JSON.parse(cl) : cl || {};
          const names = Object.values(obj || {}) as string[];
          if (!names.length) return "-";
          return (
            <Tooltip title={names.join(", ")}>
              <span style={{ cursor: "default" }}>
                {names.length} campaign{names.length !== 1 ? "s" : ""}
              </span>
            </Tooltip>
          );
        } catch {
          return "-";
        }
      },
    },
    {
      title: "View",
      width: 56,
      render: (_t, r) => (
        <Tooltip title="View strategy details">
          <span style={{ cursor: "pointer" }} onClick={() => openStrategyView(r?.id)}>
            <i className="fas fa-eye text-primary fs-3" />
          </span>
        </Tooltip>
      ),
    },
    ...(isAgency
      ? [
          {
            title: "Clients",
            width: 70,
            render: (_t, r) => (
              <Tooltip title="View per-client status">
                <span style={{ cursor: "pointer" }} onClick={() => openClientsModal(r)}>
                  <i className="fas fa-users text-info fs-3" />
                </span>
              </Tooltip>
            ),
          },
        ]
      : []),
    {
      title: "Logs",
      width: 60,
      render: (_t, r) => (
        <Tooltip title="View automation log">
          <span
            style={{ cursor: "pointer" }}
            onClick={() => {
              setSelectedActionLog(r);
              setActionLogOpen(true);
            }}
          >
            <i className="fas fa-history text-primary fs-3" />
          </span>
        </Tooltip>
      ),
    },
    {
      title: "Actions",
      render: (_t, r) => (
        <div className="d-flex gap-2">
          {r?.rule_status === "ACTIVE" ? (
            <Button size="small" onClick={() => setStatus(r?.id, "INACTIVE")}>
              Pause
            </Button>
          ) : (
            <Button
              size="small"
              type="primary"
              onClick={() => setStatus(r?.id, "ACTIVE")}
            >
              Activate
            </Button>
          )}
          <Popconfirm
            title="Delete this strategy?"
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={() => deleteStrategy(r?.id)}
          >
            <Button size="small" danger>
              Delete
            </Button>
          </Popconfirm>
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
      render: (t) => (t === null || t === undefined ? "-" : `$${t}`),
    },
    {
      title: "Bid Ceiling (USD)",
      dataIndex: "bid_ceiling",
      render: (t) => (t === null || t === undefined ? "-" : `$${t}`),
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
            title="Edit strategy — changes re-broadcast to every client, and apply it to clients that don't have it yet"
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
              {!isAgency && (
                <div className="card-toolbar">
                  <Select
                    className="w-250px"
                    size="large"
                    placeholder="Select marketplace"
                    options={GetMarketplaceList(marketplaceList)}
                    value={selectedMarketplace}
                    open={false}
                    suffixIcon={null}
                    style={{ pointerEvents: 'none' }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Active strategies */}
        <div className="col-xxl-12">
          <div className="card">
            <div className="card-header border-0">
              <div className="card-title fw-bold fs-4">Your strategies</div>
            </div>
            <div className="card-body py-2">
              <Table
                rowKey={(r) => r?.id ?? r?.preset_key}
                loading={strategiesLoading}
                columns={isAgency ? agencyStrategyColumns : strategyColumns}
                dataSource={strategies}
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
            </div>
          </div>
        </div>

        {/* Automatic strategy selection.

            Between the strategies a seller made themselves and the catalogue they made them
            from, because that is what it sits between: it produces rows for the table above,
            out of the same presets listed below. On the Autopilot page it was a target ACoS
            with no visible connection to either. Agencies broadcast strategies to clients
            instead of running a planner per marketplace, so it is not shown to them. */}
        {!isAgency && (
          <div className="col-xxl-12" id="autopilot-panel">
            <AutopilotPanel
              marketplaceId={selectedMarketplace}
              currencySign={currencySign}
              onStrategiesChanged={refreshStrategies}
            />
          </div>
        )}

        {/* Strategy cards — grouped by ad type */}
        <div className="col-xxl-12" id="ai-strategy-presets">
          <div className="fs-3 fw-bold text-gray-900 mb-4">AI Strategy Presets</div>
          {presetsLoading ? (
            <div className="text-center py-10">
              <div className="spinner-border text-primary" role="status" />
            </div>
          ) : (
            adTypeGroups.map((group) => (
              <div className="mb-8" key={group.type}>
                <div className="fs-5 fw-bold text-gray-800 mb-3">
                  {group.label}
                </div>
                <div className="row g-5">
                  {group.items.map((p) => (
                    <div className="col-md-6 col-xl-4" key={p?.key}>
                      <div className="card h-100 border">
                        <div className="card-body d-flex flex-column">
                          <div className="d-flex align-items-center justify-content-between mb-2">
                            <span className="fs-4 fw-bold">{p?.name}</span>
                            {p?.recommended && <Tag color="gold">Recommended</Tag>}
                          </div>
                          <div className="fw-semibold text-gray-700 mb-2">
                            {p?.tagline}
                          </div>
                          <div className="text-muted fs-7 mb-4 flex-grow-1">
                            {p?.description}
                          </div>
                          <div className="d-flex align-items-center justify-content-between">
                            <span className="text-muted fs-8">
                              {p?.tiers?.length || 0} rules ·{" "}
                              {p?.needs_break_even
                                ? "needs break-even ACoS"
                                : "needs target ACoS"}
                            </span>
                            {isAgency ? (
                              <button
                                className="btn btn-sm btn-primary fw-bold"
                                onClick={() => openBroadcast(p)}
                              >
                                Apply to All Clients
                              </button>
                            ) : (
                              <button
                                className="btn btn-sm btn-primary fw-bold"
                                onClick={() => openSetup(p)}
                              >
                                Set up
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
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

import { Button, Empty, Popconfirm, Select, Spin, Table, Tabs, Tag, Tooltip } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import BetaBadge from "../../../component/beta-badge";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../config";
import SetupCard from "./lib/setup-card";
import AutomationStatus from "./lib/automation-status";
import ChangeHistory from "./lib/change-history";
import AiSettingsModal from "./lib/ai-settings-modal";
import PlanReviewModal from "./lib/plan-review-modal";
import HarvestingSetupModal from "../keyword-management/keyword-targeting/lib/harvesting-setup-modal";
import StockRuleModal from "../inventory-guard/lib/stock-rule-modal";
import { useStockRuleLists } from "../inventory-guard/lib/use-stock-rule-lists";

/**
 * Autopilot — one page for the whole of the automatic side.
 *
 * The switch, what it is running, how to change any of it, and everything it has done. Each
 * of those used to be somewhere else: the bid targets here, the plans here, harvesting on
 * the Keyword Harvesting page, stock rules on the Stock Rules page, and no single screen that
 * answered "what is this thing doing for me". A seller had to already know the feature
 * existed to find the parts of it.
 *
 * Setting anything up opens a dialog IN PLACE. Sending someone to another page to answer
 * three questions and then leaving them there is not setting something up, it is relocating
 * the problem — and it loses the one context that made the question make sense.
 *
 * The rules themselves still live on their own pages, which is where a seller edits and
 * audits them, and the ones written here carry "(by Bid Bison AI)" in their names so they are
 * distinguishable from hand-made ones in those lists.
 *
 * Deliberately NOT copied from the neighbouring pages: the inline
 * `stripe_status === "trialing" | "active" | "canceling"` check they each hand-roll skips
 * every API call and renders a blank page for agency users, whose access is governed by
 * agency_state rather than stripe_status. The server already enforces this properly
 * (403 SUBSCRIPTION_REQUIRED) and httpClient already turns that into the lockout screen.
 */

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",    label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",    label: "Applied" },
  discarded:  { color: "default",    label: "Discarded" },
  failed:     { color: "error",      label: "Stopped" },
  superseded: { color: "default",    label: "Replaced" },
};

const Autopilot = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(null);
  const [marketplaceName, setMarketplaceName] = useState("");
  const [currencyList, setCurrencyList] = useState<Record<string, string>>({});
  const [currencySign, setCurrencySign] = useState("$");

  const [settings, setSettings] = useState<any>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);

  const [plans, setPlans] = useState<any[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);

  const [generating, setGenerating] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reviewPlanId, setReviewPlanId] = useState<number | null>(null);
  const [applyingId, setApplyingId] = useState<number | null>(null);
  // Bumped whenever something could have changed what is running, so the status cards
  // re-read instead of showing the state from before the seller acted.
  const [statusKey, setStatusKey] = useState(0);

  // The three setup dialogs, opened from the cards rather than navigated to.
  const [bidOpen, setBidOpen] = useState(false);
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);

  // Fetched only once the stock dialog is wanted. Two list endpoints on every visit, to show
  // a button, is not a trade worth making on an account with thousands of campaigns.
  const stockLists = useStockRuleLists(selectedMarketplace, stockOpen);

  // ── Data ───────────────────────────────────────────────────────────────────

  const loadSettings = async (marketplaceId: string) => {
    setSettingsLoading(true);
    const res = await httpClient.get<any>("autopilot/settings", { marketplace_id: marketplaceId }, true);
    if (res.status) {
      setSettings((res.data as any)?.data ?? null);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setSettingsLoading(false);
  };

  const loadPlans = async (marketplaceId: string) => {
    setPlansLoading(true);
    const res = await httpClient.get<any>(
      "autopilot/plans", { marketplace_id: marketplaceId, page: 1, limit: 30 }, true,
    );
    const body = res.status ? (res.data as any)?.data ?? {} : {};
    setPlans(Array.isArray(body?.rows) ? body.rows : []);
    setPlansLoading(false);
  };

  const bootstrap = async () => {
    const marketplace = await GetMarketplaceDropdown();
    const list = marketplace?.marketplace_list || [];
    if (!list.length) {
      setSettingsLoading(false);
      setPlansLoading(false);
      return;
    }
    const preferred = getPreferredMarketplaceId(list);
    setMarketplaceList(list);
    setSelectedMarketplace(preferred);
    setMarketplaceName(list.find((m: any) => m?.marketplace_id === preferred)?.marketplace || "");
    setCurrencyList(marketplace?.currency_list || {});
    setCurrencySign(marketplace?.currency_list?.[preferred] || "$");
    await Promise.all([loadSettings(preferred), loadPlans(preferred)]);
  };

  useEffect(() => {
    bootstrap();
    // Re-bootstrap when an agency switches which client it is viewing. A change to the
    // selected ads account remounts the whole router, so that case needs no dep here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  const onMarketplaceChange = (mid: string) => {
    setSelectedMarketplace(mid);
    setMarketplaceName(marketplaceList.find((m: any) => m?.marketplace_id === mid)?.marketplace || "");
    setCurrencySign(currencyList?.[mid] || "$");
    loadSettings(mid);
    loadPlans(mid);
  };

  const refreshAll = async () => {
    setStatusKey((k) => k + 1);
    if (selectedMarketplace) await Promise.all([loadSettings(selectedMarketplace), loadPlans(selectedMarketplace)]);
  };

  // ── Actions ────────────────────────────────────────────────────────────────

  const generateNow = async () => {
    if (!selectedMarketplace) return;
    setGenerating(true);
    const res = await httpClient.post<any>("autopilot/plans/generate", { marketplace_id: selectedMarketplace }, true);
    setGenerating(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    const data = (res.data as any)?.data ?? {};
    DisplayNotification("success", "Success", "Plan generated.");
    await loadPlans(selectedMarketplace);
    if (data?.planId && data?.status === "staged") setReviewPlanId(data.planId);
  };

  /**
   * Applies a staged plan.
   *
   * Same endpoint the review dialog uses, so there is one way for a plan to become live and
   * the two cannot drift. The list is reloaded rather than patched: activation also
   * supersedes earlier plans, and those rows have to stop reading "awaiting your approval".
   */
  const applyPlan = async (planId: number) => {
    setApplyingId(planId);
    const res = await httpClient.post<any>(`autopilot/plans/${planId}/activate`, {}, true);
    setApplyingId(null);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message ?? "Could not apply the plan.");
      return;
    }
    DisplayNotification("success", "Success", (res.data as any)?.message ?? "Plan applied.");
    await refreshAll();
  };

  const pauseAutopilot = async () => {
    if (!selectedMarketplace) return;
    setPausing(true);
    const res = await httpClient.post<any>(
      "autopilot/pause", { marketplace_id: selectedMarketplace, reason: "Paused by user" }, true,
    );
    setPausing(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification("success", "Autopilot paused", "No further changes will be made.");
    await refreshAll();
  };

  const resumeAutopilot = async () => {
    if (!selectedMarketplace) return;
    const res = await httpClient.post<any>("autopilot/resume", { marketplace_id: selectedMarketplace }, true);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification("success", "Autopilot resumed", "Planning will continue on the next cycle.");
    await refreshAll();
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const isPaused = Boolean(settings?.paused_at);
  // Explicit allow-list rather than `mode !== "off"`: an unconfigured marketplace comes back
  // with no `mode` at all, and `undefined !== "off"` would read as switched on.
  const isOn = (settings?.mode === "suggest" || settings?.mode === "auto") && !isPaused;
  // False while Autopilot is still gated platform-wide. Without saying so, the seller would
  // switch it on, be told it is on, and watch nothing ever happen.
  const platformEnabled = settings?.platform_enabled !== false;
  const configured = Boolean(settings?.target_acos && settings?.bid_floor && settings?.bid_ceiling);
  const staged = plans.filter((p: any) => p?.status === "staged");

  const planColumns = [
    {
      title: "When",
      dataIndex: "created_at",
      width: 170,
      render: (v: number) => (v ? new Date(v * 1000).toLocaleString() : "-"),
    },
    {
      title: "Status",
      dataIndex: "status",
      width: 180,
      render: (v: string) => {
        const t = STATUS_TAG[v] ?? { color: "default", label: v };
        return <Tag color={t.color}>{t.label}</Tag>;
      },
    },
    {
      title: "Planner",
      dataIndex: "source",
      width: 120,
      render: (v: string) =>
        v === "ai" ? (
          <Tag color="purple">AI</Tag>
        ) : (
          // Worth surfacing rather than hiding: a run of these means the AI provider is
          // failing and the account is being managed by thresholds alone.
          <Tooltip title="Generated from thresholds because the AI planner was unavailable.">
            <Tag>Rule-based</Tag>
          </Tooltip>
        ),
    },
    {
      title: "Notes",
      dataIndex: "error",
      render: (v: string, row: any) => {
        const rejections = (() => {
          try { return JSON.parse(row?.rejections ?? "[]"); } catch { return []; }
        })();
        if (v) return <span className="text-muted fs-8">{v}</span>;
        if (rejections.length) return <span className="text-muted fs-8">{rejections.length} item(s) filtered out</span>;
        return <span className="text-muted fs-8">-</span>;
      },
    },
    {
      title: "Action",
      width: 190,
      render: (_: unknown, row: any) => {
        if (row.status === "staged") {
          return (
            <div className="d-flex align-items-center gap-2">
              <Button size="small" onClick={() => setReviewPlanId(row.id)}>Review</Button>
              <Popconfirm
                title="Apply this plan?"
                description="The strategies in it start managing bids on your campaigns."
                okText="Apply"
                onConfirm={() => applyPlan(row.id)}
              >
                <Button size="small" type="primary" loading={applyingId === row.id}>Apply</Button>
              </Popconfirm>
            </div>
          );
        }
        if (row.status === "applied") {
          return <Button size="small" onClick={() => setReviewPlanId(row.id)}>View</Button>;
        }
        return null;
      },
    },
  ];

  const plansTab = (
    <div>
      <div className="d-flex align-items-baseline justify-content-between gap-4 flex-wrap mb-4">
        <div className="text-muted fs-8">
          What Autopilot proposed, and what happened to it. A plan you have not applied is
          replaced by the next one, so review it before then.
        </div>
        {isOn && configured && (
          <Button size="small" loading={generating} disabled={!platformEnabled} onClick={generateNow}>
            Plan now
          </Button>
        )}
      </div>

      {staged.length > 0 && (
        <div className="alert alert-primary d-flex align-items-center justify-content-between gap-4 flex-wrap py-4 px-4 mb-5">
          <div style={{ minWidth: 0 }}>
            <div className="fw-bold">
              {staged.length === 1
                ? "A plan is waiting for your approval"
                : `${staged.length} plans are waiting for your approval`}
            </div>
            <div className="fs-8 mt-1">Nothing changes on your campaigns until you apply it.</div>
          </div>
          <div className="d-flex align-items-center gap-2 flex-shrink-0">
            <Button onClick={() => setReviewPlanId(staged[0].id)}>Review</Button>
            <Popconfirm
              title="Apply this plan?"
              description="The strategies in it start managing bids on your campaigns."
              okText="Apply"
              onConfirm={() => applyPlan(staged[0].id)}
            >
              <Button type="primary" loading={applyingId === staged[0].id}>Apply</Button>
            </Popconfirm>
          </div>
        </div>
      )}

      {/* Scrolled rather than left to run on. An account planning weekly has fifty rows
          within a year, and this is one tab of a page, not the page. */}
      <Table
        rowKey="id"
        size="small"
        loading={plansLoading}
        dataSource={plans}
        columns={planColumns as any}
        pagination={false}
        scroll={{ x: "max-content", y: 380 }}
        locale={{
          emptyText: (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="No plans yet. Set your targets and switch Autopilot on, and the first plan arrives within a day."
            />
          ),
        }}
      />
    </div>
  );

  const inner = (
    <div className="row gy-5 g-xl-5">
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header align-items-center">
            <div className="card-title flex-column">
              <h3 className="fw-bold mb-1" id="autopilot-setup">Autopilot<BetaBadge /></h3>
              <span className="text-muted fs-7">
                Everything Bid Bison does on its own, in one place — what it may do, what it is
                running, and what it has changed.
              </span>
            </div>
            <div className="card-toolbar gap-3">
              <Select
                style={{ minWidth: 220 }}
                value={selectedMarketplace}
                onChange={onMarketplaceChange}
                options={GetMarketplaceList(marketplaceList)}
                placeholder="Select marketplace"
              />
              {/* Never hidden behind a subscription check — a locked-out seller must still
                  be able to stop the automation. The route is un-guarded too. */}
              {isOn && (
                <Popconfirm
                  title="Pause Autopilot?"
                  description="Autopilot will stop making changes. Bids already sent to Amazon stay as they are."
                  okText="Pause"
                  onConfirm={pauseAutopilot}
                >
                  <Button danger loading={pausing}>Pause</Button>
                </Popconfirm>
              )}
              {isPaused && <Button type="primary" onClick={resumeAutopilot}>Resume</Button>}
            </div>
          </div>

          <div className="card-body">
            {!platformEnabled && (
              <div className="alert alert-info d-flex flex-column mb-6">
                <span className="fw-bold">Autopilot is not switched on for your account yet.</span>
                <span className="fs-7">
                  You can set it up now, but no plans will be produced until it is enabled. Contact
                  support if you would like early access.
                </span>
              </div>
            )}

            {isPaused && (
              <div className="alert alert-warning d-flex flex-column mb-6">
                <span className="fw-bold">Autopilot is paused.</span>
                <span className="fs-7">{settings?.paused_reason || "Paused by user."}</span>
              </div>
            )}

            {settingsLoading ? (
              <div className="text-center py-10"><Spin /></div>
            ) : (
              <SetupCard
                marketplaceId={selectedMarketplace}
                settings={settings}
                onOpenTargets={() => setBidOpen(true)}
                onSaved={(next: any) => {
                  setSettings(next);
                  setStatusKey((k) => k + 1);
                  if (selectedMarketplace) loadPlans(selectedMarketplace);
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Between the switch and the record on purpose: this answers "is any of what I just
          switched on actually doing anything?", which the switch provokes and the history —
          being about the past — does not. */}
      <div className="col-xxl-12">
        <AutomationStatus
          marketplaceId={selectedMarketplace}
          settings={settings}
          refreshKey={statusKey}
          onAddBid={() => setBidOpen(true)}
          onAddHarvest={() => setHarvestOpen(true)}
          onAddStock={() => setStockOpen(true)}
        />
      </div>

      {/* Plans and history as two tabs of one card, rather than two cards.

          They answer the same question at two distances — what is proposed, and what was
          actually done — and a seller who scrolled past the plan table rarely found the
          history underneath it. */}
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-body pt-4">
            <Tabs
              defaultActiveKey="history"
              items={[
                { key: "history", label: "History", children: <ChangeHistory marketplaceId={selectedMarketplace} embedded /> },
                { key: "plans",   label: "Plans",   children: plansTab },
              ]}
            />
          </div>
        </div>
      </div>

      <AiSettingsModal
        open={bidOpen}
        onClose={() => setBidOpen(false)}
        onSaved={(next: any) => { setSettings(next); refreshAll(); }}
        marketplaceId={selectedMarketplace}
        currencySign={currencySign}
        settings={settings}
      />

      <HarvestingSetupModal
        open={harvestOpen}
        onClose={() => setHarvestOpen(false)}
        onSaved={refreshAll}
        marketplaceId={selectedMarketplace}
        settings={settings}
      />

      {/* Mounted only while open, so the lists it needs are fetched on demand rather than on
          every visit to this page. */}
      {stockOpen && (
        <StockRuleModal
          show={stockOpen}
          onHide={() => setStockOpen(false)}
          onSuccess={() => { setStockOpen(false); refreshAll(); }}
          rule={null}
          campaignList={stockLists.campaignList}
          advertisedAsinList={stockLists.asinList}
          asinListFailed={stockLists.asinListFailed}
          marketplaceId={selectedMarketplace}
          marketplaceName={marketplaceName}
        />
      )}

      <PlanReviewModal
        planId={reviewPlanId}
        marketplaceId={selectedMarketplace}
        onClose={() => setReviewPlanId(null)}
        onChanged={refreshAll}
      />
    </div>
  );

  return embedded ? inner : (
    <div className="container-fluid" id="kt_content_container">{inner}</div>
  );
};

export default Autopilot;

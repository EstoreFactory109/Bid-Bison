import { Button, Popconfirm, Select, Spin, Tabs } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { isAdminSession } from "../../../core/auth/adminSession";
import { isDemoMode } from "../../../core/demo/demo-mode";
import { DEMO_MARKETPLACE } from "./lib/demo";
import BetaBadge from "../../../component/beta-badge";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../config";
import AutomationStatus from "./lib/automation-status";
import StatusBanner from "./lib/status-banner";
import KpiStrip from "./lib/kpi-strip";
import OutcomeCards from "./lib/outcomes";
import Timeline from "./lib/timeline";
import ChangeHistory from "./lib/change-history";
import PlanTabs from "./lib/plan-tabs";
import PlanReviewModal from "./lib/plan-review-modal";
import HarvestingSetupModal from "../keyword-management/keyword-targeting/lib/harvesting-setup-modal";
import StockRuleModal from "../inventory-guard/lib/stock-rule-modal";
import StockRulesTab from "./lib/stock-rules-tab";
import { useStockRuleLists } from "../inventory-guard/lib/use-stock-rule-lists";
import DaypartingPanel, { type DaypartingStatus } from "./lib/dayparting-panel";
import DaypartingSettingsModal from "./lib/dayparting-settings-modal";
import CheckReportCard from "../../../component/ai-activity/check-report-card";
import AiTimeline from "../../../component/ai-activity/ai-timeline";
import AutopilotSetupModal, { MODE_LABEL } from "./lib/setup-modal";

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
  const [plansLoading, setPlansLoading] = useState(false);
  // Whether this marketplace's plans have been fetched at all, so opening the tab twice
  // does not refetch and switching marketplace does.
  const [plansFetched, setPlansFetched] = useState(false);
  const [activeTab, setActiveTab] = useState("timeline");
  // "Change settings" opens the setup dialog again, filled with the saved settings.
  const [wizardOpen, setWizardOpen] = useState(false);
  // The step-by-step setup dialog. Opened by the button below, or straight away when the
  // seller arrives from the "your data has arrived" email (/automation/autopilot?setup=1).
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupRequested] = useState(() => new URLSearchParams(window.location.search).get("setup") === "1");
  const [turningOff, setTurningOff] = useState(false);
  // Which feature's plans are showing. Lifted out of PlanTabs so a card below can point
  // at its own without the two components having to agree on a ref.
  const [planFeature, setPlanFeature] = useState("bid");

  const [generating, setGenerating] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reviewPlanId, setReviewPlanId] = useState<number | null>(null);
  const [applyingId, setApplyingId] = useState<number | null>(null);
  // Bumped whenever something could have changed what is running, so the status cards
  // re-read instead of showing the state from before the seller acted.
  const [statusKey, setStatusKey] = useState(0);

  // The three setup dialogs, opened from the cards rather than navigated to.
  const [harvestOpen, setHarvestOpen] = useState(false);
  const [stockOpen, setStockOpen] = useState(false);
  // Bumped after a stock rule is saved, so View plans' Stock rules tab reloads.
  const [stockRefresh, setStockRefresh] = useState(0);
  const [dpOpen, setDpOpen] = useState(false);
  // Day-parting status. Null for an account not on the hourly data feed (Amazon Marketing
  // Stream) — every day-parting element on this page is hidden then.
  const [dpStatus, setDpStatus] = useState<DaypartingStatus | null>(null);

  // Fetched only once the stock dialog is wanted. Two list endpoints on every visit, to show
  // a button, is not a trade worth making on an account with thousands of campaigns.
  const stockLists = useStockRuleLists(selectedMarketplace, stockOpen);

  // ── Data ───────────────────────────────────────────────────────────────────

  const modeOn = settings?.mode === "suggest" || settings?.mode === "auto";

  // Arrived from the email: open setup once the settings are known, unless it is already on.
  // The ?setup=1 is removed straight away so a reload does not reopen it.
  useEffect(() => {
    if (!setupRequested || settingsLoading || !selectedMarketplace) return;
    window.history.replaceState({}, "", window.location.pathname);
    if (!modeOn) setSetupOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setupRequested, settingsLoading, selectedMarketplace]);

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

  const loadDaypartingStatus = async (marketplaceId: string) => {
    const res = await httpClient.get<any>("autopilot/dayparting/status", { marketplace_id: marketplaceId }, true);
    const data = res.status ? (res.data as any)?.data ?? null : null;
    setDpStatus(data?.stream_enabled ? data : null);
  };

  const loadPlans = async (marketplaceId: string) => {
    setPlansLoading(true);
    setPlansFetched(true);
    const res = await httpClient.get<any>(
      "autopilot/plans", { marketplace_id: marketplaceId, page: 1, limit: 30 }, true,
    );
    const body = res.status ? (res.data as any)?.data ?? {} : {};
    setPlans(Array.isArray(body?.rows) ? body.rows : []);
    setPlansLoading(false);
  };

  const bootstrap = async () => {
    const marketplace = isDemoMode() ? null : await GetMarketplaceDropdown();
    // In demo mode the account's own marketplaces are not read at all — an invented one is
    // used instead, so the screens render on a brand-new account with nothing connected.
    const list = isDemoMode() ? [DEMO_MARKETPLACE] : (marketplace?.marketplace_list || []);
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
    // Settings only. The plan list sits behind a tab nobody has opened yet, and on an
    // account with a year of plans it was the slowest call on a page that cannot render
    // until the settings arrive. Fetched when the tab is first shown instead.
    await loadSettings(preferred);
    void loadDaypartingStatus(preferred);
  };

  useEffect(() => {
    bootstrap();
    // Re-bootstrap when an agency switches which client it is viewing. A change to the
    // selected ads account remounts the whole router, so that case needs no dep here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  /**
   * Opened straight from another page's "Let AI do it", which links here with ?setup=<what>.
   *
   * Waits for the settings, because two of these dialogs decide what to ask for from them: a
   * dialog opened against a null settings object asks an already-configured account for
   * everything again, and then re-initialises itself into a shorter form under the seller's
   * hands when the real values land a moment later.
   *
   * The flag is stripped only once a dialog actually opens, so a refresh cannot reopen one
   * the seller has just closed, and an early return cannot consume it.
   */
  useEffect(() => {
    if (settingsLoading || !selectedMarketplace) return;
    const params = new URLSearchParams(window.location.search);
    const want = params.get("setup");
    if (!want) return;
    params.delete("setup");
    const qs = params.toString();
    window.history.replaceState({}, "", window.location.pathname + (qs ? `?${qs}` : ""));

    if (want === "bid") setWizardOpen(true);
    else if (want === "harvesting") setHarvestOpen(true);
    else if (want === "stock") setStockOpen(true);
    else if (want === "dayparting") setDpOpen(true);
  }, [settingsLoading, selectedMarketplace]);

  const onMarketplaceChange = (mid: string) => {
    setSelectedMarketplace(mid);
    setMarketplaceName(marketplaceList.find((m: any) => m?.marketplace_id === mid)?.marketplace || "");
    setCurrencySign(currencyList?.[mid] || "$");
    loadSettings(mid);
    setDpStatus(null);
    void loadDaypartingStatus(mid);
    // Whatever is on screen belongs to the previous marketplace. Cleared rather than left
    // stale, and re-fetched only if the Plans tab is actually open.
    setPlans([]);
    setPlansFetched(false);
    if (activeTab === "plans") loadPlans(mid);
  };

  const refreshAll = async () => {
    setStatusKey((k) => k + 1);
    if (!selectedMarketplace) return;
    await loadSettings(selectedMarketplace);
    void loadDaypartingStatus(selectedMarketplace);
    // Only if they are on screen; otherwise the next open fetches them fresh anyway.
    if (plansFetched) await loadPlans(selectedMarketplace);
  };

  // ── Actions ────────────────────────────────────────────────────────────────

  const generateNow = async () => {
    if (!selectedMarketplace) return;
    setGenerating(true);
    // Two things: re-plan the strategies, and run the AI bid check now so a fresh AI Check
    // Report follows (re-planning alone left the report on its old date).
    const [res, check] = await Promise.all([
      httpClient.post<any>("autopilot/plans/generate", { marketplace_id: selectedMarketplace }, true),
      httpClient.post<any>("ai-activity/check-now", { marketplace_id: selectedMarketplace }, true),
    ]);
    setGenerating(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    const data = (res.data as any)?.data ?? {};
    DisplayNotification(
      check.status ? "success" : "warning",
      "Checking now",
      check.status
        ? `Autopilot reviewed your strategies. ${(check as any)?.message ?? (check.data as any)?.message ?? ""}`.trim()
        : `Autopilot reviewed your strategies, but the AI bid check could not start: ${(check as any)?.message ?? "unknown error"}`
    );
    await refreshAll();
    if (data?.planId && data?.status === "staged") setReviewPlanId(data.planId);
  };

  /**
   * Applies a staged plan.
   *
   * Same endpoint the review dialog uses, so there is one way for a plan to become live and
   * the two cannot drift. The list is reloaded rather than patched: activation also
   * supersedes earlier plans, and those rows have to stop reading "awaiting your approval".
   */
  const applyPlan = async (planId: number, autoNext = false) => {
    setApplyingId(planId);
    const res = await httpClient.post<any>(`autopilot/plans/${planId}/activate`, { auto_next: autoNext }, true);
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
    DisplayNotification("success", "Autopilot resumed", "It is checking your campaigns again now.");
    await refreshAll();
  };

  const turnOff = async () => {
    if (!selectedMarketplace) return;
    setTurningOff(true);
    const res = await httpClient.put<any>("autopilot/settings", { marketplace_id: selectedMarketplace, mode: "off" }, true);
    setTurningOff(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification("success", "Autopilot is off", "It has stopped its strategies. Your own rules are untouched.");
    setSettings((res.data as any)?.data ?? null);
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

  const inner = (
    <div className="row gy-5 g-xl-5">
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header align-items-center">
            <div className="card-title flex-column">
              <h3 className="fw-bold mb-1" id="autopilot-setup">Autopilot<BetaBadge /></h3>
              <span className="text-muted fs-7">
                Bid Bison looks after your ads for you: it moves bids, finds new keywords and blocks
                wasteful search terms, towards the goal you set.
              </span>
              <span className="text-muted fs-8 fst-italic mt-1">
                AI can make mistakes, so please keep an eye on the changes it makes.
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

            {/* Never hidden behind a subscription check — a locked-out seller must still be
                able to stop the automation. The pause route is un-guarded too. */}
            <StatusBanner
              marketplaceId={selectedMarketplace}
              refreshKey={statusKey}
              onReview={setReviewPlanId}
              onResume={resumeAutopilot}
              onPause={pauseAutopilot}
              onCheckNow={generateNow}
              checking={generating}
              pausing={pausing}
            />

            {settingsLoading ? (
              <div className="text-center py-10"><Spin /></div>
            ) : !modeOn ? (
              <div className="rounded border border-primary border-dashed bg-light-primary px-6 py-6 d-flex flex-wrap align-items-center gap-5">
                <div className="flex-grow-1" style={{ minWidth: 260 }}>
                  <div className="fs-4 fw-bold text-gray-900 mb-1">Let AI Autopilot run your ads</div>
                  <div className="text-gray-700 fs-6">
                    It checks every keyword every 48 hours, moves bids toward your target ACoS, adds keywords that
                    sell, blocks search terms that waste money and pauses ads before a product runs out. Set it up
                    in four short steps; you can choose to approve every change first.
                  </div>
                </div>
                <Button type="primary" size="large" onClick={() => setSetupOpen(true)}>Set up Autopilot</Button>
              </div>
            ) : (
              <div className="d-flex flex-wrap align-items-center gap-3 border border-gray-300 rounded px-4 py-3">
                <div className="flex-grow-1 fs-6">
                  <span className="text-muted">Looking after </span>
                  <b>{settings?.included_asins?.length ? `${settings.included_asins.length} chosen product(s)` : "all your products"}</b>
                  <span className="text-muted"> · goal </span><b>ACoS {settings?.target_acos}%</b>
                  <span className="text-muted"> · monthly budget </span>
                  <b>{settings?.monthly_budget_cap != null ? `${currencySign}${Number(settings.monthly_budget_cap).toLocaleString()}` : "no limit"}</b>
                  <span className="text-muted"> · </span><b>{MODE_LABEL[settings?.mode] ?? settings?.mode}</b>
                </div>
                <Button onClick={() => setWizardOpen(true)}>Change settings</Button>
                <Popconfirm
                  title="Turn Autopilot off?"
                  description="It stops its strategies. Bids already sent to Amazon stay as they are."
                  okText="Turn off"
                  onConfirm={turnOff}
                >
                  <Button loading={turningOff}>Turn off</Button>
                </Popconfirm>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="col-xxl-12">
        <CheckReportCard marketplaceId={selectedMarketplace} refreshKey={statusKey} />
      </div>

      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header border-0 pt-5">
            <h3 className="card-title fw-bold">How are your ads doing?</h3>
          </div>
          <div className="card-body pt-2">
            <KpiStrip marketplaceId={selectedMarketplace} refreshKey={statusKey} />
          </div>
        </div>
      </div>

      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header border-0 pt-5">
            <h3 className="card-title fw-bold">What Bid Bison did for you</h3>
          </div>
          <div className="card-body pt-2">
            <OutcomeCards marketplaceId={selectedMarketplace} refreshKey={statusKey} />
          </div>
        </div>
      </div>

      {/* Plans and history as two tabs of one card, rather than two cards.

          They answer the same question at two distances, what is proposed, and what was
          actually done, and a seller who scrolled past the plan table rarely found the
          history underneath it. */}
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-body pt-4">
            <Tabs
              activeKey={activeTab}
              onChange={(k) => {
                setActiveTab(k);
                if (k === "plans" && !plansFetched && selectedMarketplace) loadPlans(selectedMarketplace);
              }}
              items={[
                { key: "timeline", label: "What happened", children: (
                  <>
                    <div className="fw-bold fs-5 text-gray-900 mb-3">AI checks</div>
                    <div className="mb-8"><AiTimeline marketplaceId={selectedMarketplace} refreshKey={statusKey} limit={20} /></div>
                    <div className="fw-bold fs-5 text-gray-900 mb-3">Everything else</div>
                    <Timeline marketplaceId={selectedMarketplace} refreshKey={statusKey} />
                  </>
                ) },
                { key: "history", label: "Weekly results", children: <ChangeHistory marketplaceId={selectedMarketplace} embedded /> },
                {
                  key: "running",
                  label: "What's running",
                  children: (
                    <AutomationStatus
                      marketplaceId={selectedMarketplace}
                      settings={settings}
                      currencySign={currencySign}
                      refreshKey={statusKey}
                      onSetUpBid={() => setWizardOpen(true)}
                      onSetUpHarvest={() => setHarvestOpen(true)}
                      onSetUpStock={() => setStockOpen(true)}
                      dayparting={dpStatus}
                      onSetUpDayparting={() => setDpOpen(true)}
                      onViewPlans={(feature) => {
                        setPlanFeature(feature);
                        setActiveTab("plans");
                        if (!plansFetched && selectedMarketplace) loadPlans(selectedMarketplace);
                      }}
                    />
                  ),
                },
                {
                  key: "plans",
                  label: "Plans",
                  children: (
                    <PlanTabs
                      feature={planFeature}
                      onFeatureChange={setPlanFeature}
                      plans={plans}
                      loading={plansLoading}
                      canPlan={isOn && configured && platformEnabled}
                      generating={generating}
                      onGenerate={generateNow}
                      onReview={setReviewPlanId}
                      onApply={applyPlan}
                      applyingId={applyingId}
                      onAddStock={() => setStockOpen(true)}
                      stockRules={<StockRulesTab marketplaceId={selectedMarketplace} onAdd={() => setStockOpen(true)} refreshKey={stockRefresh} />}
                      dayparting={dpStatus ? (
                        <DaypartingPanel
                          marketplaceId={selectedMarketplace}
                          currencySign={currencySign}
                          status={dpStatus}
                          canPlan={isOn && platformEnabled}
                          onSetUp={() => setDpOpen(true)}
                          onChanged={() => { if (selectedMarketplace) void loadDaypartingStatus(selectedMarketplace); }}
                        />
                      ) : undefined}
                    />
                  ),
                },
              ]}
            />
          </div>
        </div>
      </div>

      <AutopilotSetupModal
        open={setupOpen}
        marketplaceId={selectedMarketplace}
        currencySign={currencySign}
        v2Enabled={isAdminSession()}
        onClose={() => {
          setSetupOpen(false);
          // Not an answer, just "not now": the data-arrived email and this page stop
          // asking for a day. A failed snooze only means it asks again sooner.
          httpClient.post("onboarding/automation/snooze", {}, true).catch(() => undefined);
        }}
        onDone={() => { setSetupOpen(false); refreshAll(); }}
      />

      <AutopilotSetupModal
        open={wizardOpen}
        marketplaceId={selectedMarketplace}
        currencySign={currencySign}
        settings={settings}
        v2Enabled={isAdminSession()}
        onClose={() => setWizardOpen(false)}
        // The save answers without `stock_rule` when the stock step was left alone: keep the one we had.
        onDone={(next: any) => { setWizardOpen(false); if (next) setSettings((prev: any) => ({ ...next, stock_rule: next.stock_rule ?? prev?.stock_rule })); refreshAll(); }}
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
          onSuccess={() => { setStockOpen(false); setStockRefresh((n) => n + 1); refreshAll(); }}
          rule={null}
          campaignList={stockLists.campaignList}
          advertisedAsinList={stockLists.asinList}
          asinListFailed={stockLists.asinListFailed}
          marketplaceId={selectedMarketplace}
          marketplaceName={marketplaceName}
        />
      )}

      <DaypartingSettingsModal
        open={dpOpen}
        onClose={() => setDpOpen(false)}
        onSaved={(next: any) => { setSettings(next); refreshAll(); }}
        marketplaceId={selectedMarketplace}
        settings={settings}
      />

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

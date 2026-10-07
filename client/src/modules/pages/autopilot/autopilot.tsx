import { Button, Popconfirm, Select, Spin } from "antd";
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
import PlanReviewModal from "./lib/plan-review-modal";
import ChangeHistory from "./lib/change-history";

/**
 * Autopilot page.
 *
 * The seller gives three numbers and a mode; everything after that is automatic. This
 * screen is therefore mostly a status surface: what Autopilot is set to, what it last
 * planned, and the one button that stops it.
 *
 * Deliberately NOT copied from the neighbouring pages: the inline
 * `stripe_status === "trialing" | "active" | "canceling"` check they each hand-roll skips
 * every API call and renders a blank page for agency users, whose access is governed by
 * agency_state rather than stripe_status. The server already enforces this properly
 * (403 SUBSCRIPTION_REQUIRED) and httpClient already turns that into the lockout screen,
 * so a client-side pre-gate would only add a stale-localStorage failure mode.
 */

const Autopilot = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(null);
  const [currencyList, setCurrencyList] = useState<Record<string, string>>({});
  const [currencySign, setCurrencySign] = useState("$");

  const [settings, setSettings] = useState<any>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);

  const [plans, setPlans] = useState<any[]>([]);
  // The value is unread now that the plan table is gone; the setter still gates the
  // initial fetch, and the staged-plan banner simply does not render until it lands.
  const [, setPlansLoading] = useState(true);

  const [generating, setGenerating] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [reviewPlanId, setReviewPlanId] = useState<number | null>(null);
  const [applyingId, setApplyingId] = useState<number | null>(null);
  // Bumped whenever something could have changed what is running, so the status card
  // re-reads instead of showing the state from before the seller acted.
  const [statusKey, setStatusKey] = useState(0);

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
      "autopilot/plans",
      { marketplace_id: marketplaceId, page: 1, limit: 20 },
      true,
    );
    if (res.status) {
      const body = (res.data as any)?.data ?? {};
      setPlans(Array.isArray(body?.rows) ? body.rows : []);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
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
    setCurrencySign(currencyList?.[mid] || "$");
    loadSettings(mid);
    loadPlans(mid);
  };

  // ── Actions ────────────────────────────────────────────────────────────────

  const generateNow = async () => {
    if (!selectedMarketplace) return;
    setGenerating(true);
    const res = await httpClient.post<any>("autopilot/plans/generate", { marketplace_id: selectedMarketplace }, true);
    if (res.status) {
      const data = (res.data as any)?.data ?? {};
      DisplayNotification("success", "Success", "Plan generated.");
      await loadPlans(selectedMarketplace);
      if (data?.planId && data?.status === "staged") setReviewPlanId(data.planId);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setGenerating(false);
  };

  /**
   * Applies a staged plan straight from the history row.
   *
   * Same endpoint the review modal uses, so there is one way for a plan to become live and
   * the two cannot drift. The plan list is reloaded rather than patched: activation also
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
    setStatusKey((k) => k + 1);
    if (selectedMarketplace) await loadPlans(selectedMarketplace);
  };

  const pauseAutopilot = async () => {
    if (!selectedMarketplace) return;
    setPausing(true);
    const res = await httpClient.post<any>(
      "autopilot/pause",
      { marketplace_id: selectedMarketplace, reason: "Paused by user" },
      true,
    );
    if (res.status) {
      DisplayNotification("success", "Autopilot paused", "No further changes will be made.");
      await Promise.all([loadSettings(selectedMarketplace), loadPlans(selectedMarketplace)]);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setPausing(false);
  };

  const resumeAutopilot = async () => {
    if (!selectedMarketplace) return;
    const res = await httpClient.post<any>("autopilot/resume", { marketplace_id: selectedMarketplace }, true);
    if (res.status) {
      DisplayNotification("success", "Autopilot resumed", "Planning will continue on the next cycle.");
      await loadSettings(selectedMarketplace);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const isPaused = Boolean(settings?.paused_at);
  // Explicit allow-list rather than `mode !== "off"`: an unconfigured marketplace comes
  // back with no `mode` at all, and `undefined !== "off"` would read as switched on.
  const isOn = (settings?.mode === "suggest" || settings?.mode === "auto") && !isPaused;
  // False while Autopilot is still gated platform-wide. Without saying so, the seller
  // would switch it on, be told it is on, and watch nothing ever happen.
  const platformEnabled = settings?.platform_enabled !== false;
  // Only `staged` is actionable. Applied, discarded and superseded plans are history, and
  // history is what the section below is for.
  const stagedPlans = plans.filter((p: any) => p?.status === "staged");

  const inner = (
    <div className="row gy-5 g-xl-5">
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header align-items-center">
            <div className="card-title flex-column">
              <h3 className="fw-bold mb-1" id="autopilot-setup">Autopilot<BetaBadge /></h3>
              <span className="text-muted fs-7">
                Set a target ACoS and your bid limits once. Autopilot picks a strategy for each campaign
                and keeps it current.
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
              {isOn && (
                <>
                  <Button loading={generating} onClick={generateNow} disabled={!platformEnabled}>Plan now</Button>
                  {/* Never hidden behind a subscription check — a locked-out seller must
                      still be able to stop the automation. The route is un-guarded too. */}
                  <Popconfirm
                    title="Pause Autopilot?"
                    description="Autopilot will stop making changes. Bids already sent to Amazon stay as they are."
                    okText="Pause"
                    onConfirm={pauseAutopilot}
                  >
                    <Button danger loading={pausing}>Pause</Button>
                  </Popconfirm>
                </>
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
                currencySign={currencySign}
                settings={settings}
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

      {/* Between the settings and the plan history on purpose: this answers "is any of
          what I just switched on actually doing anything?", which is the question the
          settings card provokes and the plan list does not answer. */}
      <div className="col-xxl-12">
        <AutomationStatus
          marketplaceId={selectedMarketplace}
          settings={settings}
          refreshKey={statusKey}
        />
      </div>

      {/* The one thing on this page that needs the seller to act.

          It used to be a row inside the plan table, which is gone — and a plan waiting for
          approval buried in a history of outcomes is a plan that never gets applied. Only
          staged plans appear here, so a seller in `auto` mode never sees this block at all. */}
      {stagedPlans.length > 0 && (
        <div className="col-xxl-12">
          <div className="card border border-primary">
            <div className="card-body py-5">
              <div className="d-flex align-items-center justify-content-between gap-4 flex-wrap">
                <div style={{ minWidth: 0 }}>
                  <div className="fw-bold fs-6">
                    {stagedPlans.length === 1
                      ? "A plan is waiting for your approval"
                      : `${stagedPlans.length} plans are waiting for your approval`}
                  </div>
                  <div className="text-muted fs-8 mt-1">
                    Prepared {new Date((stagedPlans[0]?.created_at ?? 0) * 1000).toLocaleString()}.
                    Nothing changes on your campaigns until you apply it.
                  </div>
                </div>
                <div className="d-flex align-items-center gap-2 flex-shrink-0">
                  <Button onClick={() => setReviewPlanId(stagedPlans[0].id)}>Review</Button>
                  <Popconfirm
                    title="Apply this plan?"
                    description="The strategies in it start managing bids on your campaigns."
                    okText="Apply"
                    onConfirm={() => applyPlan(stagedPlans[0].id)}
                  >
                    <Button type="primary" loading={applyingId === stagedPlans[0].id}>Apply</Button>
                  </Popconfirm>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Replaces the plan list that used to sit here.

          A plan is an intention; this is the outcome. The plan list answered "did it run",
          which no seller has ever asked — the question at renewal is "did it work", and the
          only thing that answers it is what the changes did to ACoS and sales. The plans
          themselves are still reachable through Review on a staged plan above. */}
      <div className="col-xxl-12">
        <ChangeHistory marketplaceId={selectedMarketplace} />
      </div>

      <PlanReviewModal
        planId={reviewPlanId}
        marketplaceId={selectedMarketplace}
        onClose={() => setReviewPlanId(null)}
        onChanged={() => {
          if (selectedMarketplace) loadPlans(selectedMarketplace);
        }}
      />
    </div>
  );

  return embedded ? inner : (
    <div className="container-fluid" id="kt_content_container">{inner}</div>
  );
};

export default Autopilot;

import { Button, Empty, Popconfirm, Select, Spin, Table, Tag, Tooltip } from "antd";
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
import DaypartingCard from "./lib/dayparting-card";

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

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",   label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",   label: "Applied" },
  discarded:  { color: "default",   label: "Discarded" },
  failed:     { color: "error",     label: "Stopped" },
  superseded: { color: "default",   label: "Replaced" },
};

const Autopilot = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(null);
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
  // Server-derived, from the same hash the scheduler uses to pick this account's slot.
  // "week" is the honest fallback before settings load — better than naming a wrong day.
  const planDay: string = settings?.plan_weekday_label ?? "week";

  const planColumns = [
    {
      title: "When",
      dataIndex: "created_at",
      width: 160,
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
      width: 130,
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
      title: "Trigger",
      dataIndex: "trigger",
      width: 110,
      render: (v: string) => <span className="text-muted fs-8">{v ?? "-"}</span>,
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
      width: 210,
      render: (_: unknown, row: any) => {
        if (row.status === "staged") {
          return (
            <div className="d-flex align-items-center gap-2">
              <Button size="small" onClick={() => setReviewPlanId(row.id)}>Review</Button>
              {/* Apply sits in the row as well as inside the review modal. A plan waiting
                  for approval is the one thing on this page that needs an action, and
                  making the seller open a dialog to find it buried the only button that
                  does anything. Review stays first, and the confirm names what Apply does,
                  so applying without reading is still a deliberate act. */}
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

      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header align-items-center">
            <div className="card-title flex-column">
              <h3 className="fw-bold mb-1">Plan history</h3>
              <span className="text-muted fs-7">
                Every plan Autopilot has produced, and what happened to it.
              </span>
              {/* The cadence is invisible otherwise: a seller sees a plan appear and has no
                  way to know when the next one is due, or that an unapproved one is replaced
                  rather than kept. Both facts change whether they act on it today.

                  The day is NOT the same for every account. Accounts are spread across the
                  week so the whole platform does not plan inside one hour, so the server
                  sends this account's own day; naming a fixed "Monday" here would be wrong
                  for six sellers in seven. */}
              <span className="text-muted fs-8 mt-1">
                A new plan is prepared every <strong>{planDay}</strong>, or whenever you press
                {" "}<strong>Plan now</strong>. A plan you have not applied is replaced by the
                next one, so review it before then.
              </span>
            </div>
          </div>
          <div className="card-body pt-0">
            <Table
              rowKey="id"
              size="small"
              loading={plansLoading}
              dataSource={plans}
              columns={planColumns as any}
              pagination={false}
              scroll={{ x: "max-content" }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="No plans yet. Turn Autopilot on and the first plan arrives within a day."
                  />
                ),
              }}
            />
          </div>
        </div>
      </div>

      <div className="col-xxl-12">
        <DaypartingCard
          marketplaceId={selectedMarketplace}
          currencySign={currencySign}
          autopilotOn={isOn && platformEnabled}
          refreshKey={settings}
        />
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

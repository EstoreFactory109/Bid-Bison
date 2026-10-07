import { Button, Empty, InputNumber, Popconfirm, Select, Spin, Table, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import PlanReviewModal from "../../autopilot/lib/plan-review-modal";
import AutomationNote from "../../../../component/automation-note";

/**
 * The bid-strategy half of Autopilot, on the page where bid strategies live.
 *
 * These settings and these plans used to sit on the Autopilot page. They are about one
 * thing — which strategy goes on which campaign and inside what bid range — and that is
 * what this page is for. The Autopilot page kept them only because it was built first, and
 * the result was a seller setting a target ACoS in one place, seeing the strategies it
 * produced in another, and having no way to tell the two were the same feature.
 *
 * What stays on the Autopilot page is the switch (Manual / Automatic / Off), what is
 * currently running, and the change history. What moves here is everything that answers
 * "how should bids be managed": the numbers, and the plans the AI produces from them.
 *
 * UNITS: Target ACoS and Break-even ACoS are PERCENT (30 means 30%). Bid floor and ceiling
 * are the MARKETPLACE'S currency — never converted, never assumed to be dollars.
 */

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",    label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",    label: "Applied" },
  discarded:  { color: "default",    label: "Discarded" },
  failed:     { color: "error",      label: "Stopped" },
  superseded: { color: "default",    label: "Replaced" },
};

const AutopilotPanel = ({
  marketplaceId,
  currencySign,
  onStrategiesChanged,
}: {
  marketplaceId: string | null;
  currencySign: string;
  /** Applying a plan creates strategies, so the table above this has to re-read. */
  onStrategiesChanged: () => void;
}) => {
  const [settings, setSettings] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [bidFloor, setBidFloor] = useState<number | null>(null);
  const [bidCeiling, setBidCeiling] = useState<number | null>(null);
  const [aggressiveness, setAggressiveness] = useState<string>("balanced");
  const [saving, setSaving] = useState(false);

  const [plans, setPlans] = useState<any[]>([]);
  const [plansLoading, setPlansLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [reviewPlanId, setReviewPlanId] = useState<number | null>(null);
  const [applyingId, setApplyingId] = useState<number | null>(null);

  // The lowest bid we will set, in the MARKETPLACE'S currency — ¥2 in Japan, ₹1 in India,
  // $0.02 in the US. Null means we do not know that marketplace's currency, and the form
  // then asks for a positive number rather than naming a wrong minimum.
  //
  // The copy says "must be at least", never "Amazon's minimum is": the table behind this is
  // our own floor, set at or above Amazon's, with several rows rounded up rather than
  // confirmed against their console.
  const minBid: number | null = settings?.min_bid ?? null;
  const decimals: number = settings?.bid_decimals ?? 2;
  const currencyCode: string = settings?.bid_currency ?? "";
  const step = decimals === 0 ? 1 : 0.05;
  // A currency with no minor unit (yen) cannot take a fractional bid at all.
  const inputFloor = minBid ?? (decimals === 0 ? 1 : 0.01);

  const loadSettings = async (mid: string) => {
    setLoading(true);
    const res = await httpClient.get<any>("autopilot/settings", { marketplace_id: mid }, true);
    const s = res.status ? (res.data as any)?.data ?? null : null;
    setSettings(s);
    setTargetAcos(s?.target_acos ?? null);
    setBreakEven(s?.break_even_acos ?? null);
    setBidFloor(s?.bid_floor ?? null);
    setBidCeiling(s?.bid_ceiling ?? null);
    setAggressiveness(s?.aggressiveness ?? "balanced");
    setLoading(false);
  };

  const loadPlans = async (mid: string) => {
    setPlansLoading(true);
    const res = await httpClient.get<any>("autopilot/plans", { marketplace_id: mid, page: 1, limit: 20 }, true);
    const body = res.status ? (res.data as any)?.data ?? {} : {};
    setPlans(Array.isArray(body?.rows) ? body.rows : []);
    setPlansLoading(false);
  };

  useEffect(() => {
    if (!marketplaceId) { setLoading(false); setPlansLoading(false); return; }
    loadSettings(marketplaceId);
    loadPlans(marketplaceId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketplaceId]);

  const save = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Select a marketplace first.");
      return;
    }
    // Mirrors the server's checks so the message arrives immediately rather than after a
    // round trip. The server stays authoritative.
    if (!targetAcos || targetAcos <= 0) {
      DisplayNotification("error", "Error", "Target ACoS is required — a percentage, e.g. 30 for 30%.");
      return;
    }
    if (!bidFloor || !bidCeiling || bidCeiling <= bidFloor) {
      DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
      return;
    }
    if (minBid != null && bidFloor < minBid) {
      DisplayNotification("error", "Error", `Bid floor must be at least ${currencySign}${minBid} on this marketplace.`);
      return;
    }
    if (decimals === 0 && (!Number.isInteger(bidFloor) || !Number.isInteger(bidCeiling))) {
      DisplayNotification("error", "Error", "This marketplace's currency has no decimals — use whole numbers.");
      return;
    }

    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      target_acos: targetAcos,
      break_even_acos: breakEven ?? null,
      bid_floor: bidFloor,
      bid_ceiling: bidCeiling,
      aggressiveness,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    // `mode` is deliberately NOT sent from here. It belongs to the switch on the Autopilot
    // page, and posting it back from this form would quietly re-assert whatever value this
    // component happened to load — undoing a seller who turned Autopilot off in the other tab.
    setSettings((res.data as any)?.data ?? settings);
    DisplayNotification("success", "Saved", "Your bid limits are saved. Autopilot plans within them from now on.");
  };

  const generateNow = async () => {
    if (!marketplaceId) return;
    setGenerating(true);
    const res = await httpClient.post<any>("autopilot/plans/generate", { marketplace_id: marketplaceId }, true);
    setGenerating(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    const data = (res.data as any)?.data ?? {};
    DisplayNotification("success", "Success", "Plan generated.");
    await loadPlans(marketplaceId);
    if (data?.planId && data?.status === "staged") setReviewPlanId(data.planId);
  };

  const applyPlan = async (planId: number) => {
    setApplyingId(planId);
    const res = await httpClient.post<any>(`autopilot/plans/${planId}/activate`, {}, true);
    setApplyingId(null);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message ?? "Could not apply the plan.");
      return;
    }
    DisplayNotification("success", "Success", (res.data as any)?.message ?? "Plan applied.");
    if (marketplaceId) await loadPlans(marketplaceId);
    // The strategies table above now has new rows in it.
    onStrategiesChanged();
  };

  if (loading) return <div className="card mb-5"><div className="card-body text-center py-10"><Spin /></div></div>;

  const mode = settings?.mode ?? "off";
  const isOff = mode === "off";
  const isPaused = Boolean(settings?.paused_at);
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
      width: 200,
      render: (_: unknown, row: any) => {
        if (row.status === "staged") {
          return (
            <div className="d-flex align-items-center gap-2">
              <Button size="small" onClick={() => setReviewPlanId(row.id)}>Review</Button>
              {/* Apply sits in the row as well as inside the review modal. A plan waiting
                  for approval is the one thing here that needs an action, and making the
                  seller open a dialog to find it buried the only button that does anything.
                  Review stays first, and the confirm names what Apply does. */}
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

  return (
    <div className="card mb-5">
      <div className="card-header align-items-center">
        <div className="card-title flex-column">
          <h3 className="fw-bold mb-1">Let Bid Bison choose the strategies</h3>
          <span className="text-muted fs-7">
            Give it a target ACoS and the range bids may move in. It picks a strategy for every
            campaign and keeps it current — the strategies it creates appear in the list above.
          </span>
        </div>
        <div className="card-toolbar">
          {!isOff && !isPaused && (
            <Button loading={generating} disabled={!platformEnabled || !configured} onClick={generateNow}>
              Plan now
            </Button>
          )}
        </div>
      </div>

      <div className="card-body pt-2">
        <AutomationNote className="mb-5" />

        {/* The switch itself lives on the Autopilot page. Said here, with the way back,
            because a seller who fills this form in and sees nothing happen has no way to
            discover that a toggle on another page is what starts it. */}
        {isOff && (
          <div className="alert alert-light-primary d-flex flex-column py-4 px-4 mb-6">
            <span className="fw-bold">Automatic bid management is switched off.</span>
            <span className="fs-7">
              Your settings below are saved either way. Turn it on from the{" "}
              <a href="/automation/autopilot">Autopilot page</a> when you are ready.
            </span>
          </div>
        )}

        {isPaused && (
          <div className="alert alert-warning d-flex flex-column py-4 px-4 mb-6">
            <span className="fw-bold">Autopilot is paused.</span>
            <span className="fs-7">{settings?.paused_reason || "Paused by user."}</span>
          </div>
        )}

        {!platformEnabled && (
          <div className="alert alert-info d-flex flex-column py-4 px-4 mb-6">
            <span className="fw-bold">Automatic planning is not switched on for your account yet.</span>
            <span className="fs-7">
              You can save your settings now, but no plans will be produced until it is enabled.
            </span>
          </div>
        )}

        {/*
          Shown only for a currency with no minor unit — today that is JPY. Said once here
          rather than twice under the two inputs, because it is one fact about the whole
          marketplace: every bid this causes on it is a whole number, including the ones the
          rules work out later from the floor and ceiling below.
        */}
        {decimals === 0 && (
          <div className="alert alert-warning d-flex align-items-center py-3 px-4 mb-6">
            <i className="ki-outline ki-information-5 fs-2 me-3" />
            <div className="fs-7">
              <span className="fw-bold">{currencyCode || "This marketplace's currency"} has no decimals.</span>{" "}
              Enter whole numbers only — {currencySign}2, not {currencySign}2.50.
            </div>
          </div>
        )}

        <div className="row">
          <div className="col-md-3 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
            <InputNumber
              className="w-100" size="large" min={0} max={1000} step={1}
              placeholder="e.g. 30" value={targetAcos}
              onChange={(v) => setTargetAcos(v as number)}
            />
            <div className="text-muted fs-8 mt-1">The ACoS every strategy is measured against.</div>
          </div>

          <div className="col-md-3 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block">
              Break-even ACoS (%){" "}
              <Tooltip title="Optional. Only needed for the Liquidate strategy, which will not be used without it.">
                <i className="fas fa-circle-info text-muted ms-1" />
              </Tooltip>
            </label>
            <InputNumber
              className="w-100" size="large" min={0} max={1000} step={1}
              placeholder="optional" value={breakEven}
              onChange={(v) => setBreakEven(v as number)}
            />
            <div className="text-muted fs-8 mt-1">Unlocks stock-clearing strategies.</div>
          </div>

          <div className="col-md-3 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block required">Bid floor ({currencySign})</label>
            <InputNumber
              className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
              placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"}
              value={bidFloor} onChange={(v) => setBidFloor(v as number)}
            />
            <div className="text-muted fs-8 mt-1">
              No bid goes below this.
              {minBid != null && ` Must be at least ${currencySign}${minBid} on this marketplace.`}
            </div>
          </div>

          <div className="col-md-3 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block required">Bid ceiling ({currencySign})</label>
            <InputNumber
              className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
              placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"}
              value={bidCeiling} onChange={(v) => setBidCeiling(v as number)}
            />
            <div className="text-muted fs-8 mt-1">No bid goes above this.</div>
          </div>
        </div>

        <div className="row align-items-end">
          <div className="col-md-3 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block">Approach</label>
            <Select
              className="w-100" size="large" value={aggressiveness} onChange={setAggressiveness}
              options={[
                { value: "conservative", label: "Conservative" },
                { value: "balanced",     label: "Balanced" },
                { value: "aggressive",   label: "Aggressive" },
              ]}
            />
          </div>
          <div className="col-md-9 mb-4 text-md-end">
            <Button type="primary" size="large" loading={saving} onClick={save}>Save</Button>
          </div>
        </div>

        {staged.length > 0 && (
          <div className="alert alert-primary d-flex align-items-center justify-content-between gap-4 flex-wrap py-4 px-4 mt-2 mb-5">
            <div style={{ minWidth: 0 }}>
              <div className="fw-bold">
                {staged.length === 1
                  ? "A plan is waiting for your approval"
                  : `${staged.length} plans are waiting for your approval`}
              </div>
              <div className="fs-8 mt-1">
                Nothing changes on your campaigns until you apply it.
              </div>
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

        <div className="separator separator-dashed mb-5" />

        <div className="fw-bold fs-6 mb-1">Plans</div>
        <div className="text-muted fs-8 mb-3">
          Every plan produced so far, and what happened to it. A plan you have not applied is
          replaced by the next one, so review it before then.
        </div>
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
                description="No plans yet. Save your settings and turn Autopilot on, and the first plan arrives within a day."
              />
            ),
          }}
        />
      </div>

      <PlanReviewModal
        planId={reviewPlanId}
        marketplaceId={marketplaceId}
        onClose={() => setReviewPlanId(null)}
        onChanged={() => {
          if (marketplaceId) loadPlans(marketplaceId);
          onStrategiesChanged();
        }}
      />
    </div>
  );
};

export default AutopilotPanel;

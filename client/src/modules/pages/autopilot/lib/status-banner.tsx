import { Alert, Button, Popconfirm, Skeleton } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";

/**
 * The one sentence at the top of the Autopilot page: is it on, and is it doing anything?
 *
 * Exists because a seller started Autopilot and, days later, still could not tell whether it
 * had. Every state gets a coloured dot and a plain line — never "pending" — and the one
 * button that state needs (Review, Resume, Check now, Pause).
 */

export interface AutopilotStatus {
  state: "not_available" | "off" | "paused" | "starting" | "waiting_data" | "needs_approval" | "running" | "nothing_to_do" | "failed";
  tone: "green" | "orange" | "blue" | "grey" | "red";
  title: string;
  detail: string | null;
  plan_id: number | null;
  changes_so_far: number;
  data_progress: { done: number; total: number } | null;
  /** Autopilot's safety check, while it holds raises back or keeps Autopilot paused. */
  safety?: SafetyBanner | null;
}

export interface SafetyBanner {
  state: "raises_stopped" | "paused";
  /** spend: spend jumped with ACoS worse and above target; budget: 90% of the monthly budget spent. */
  reason: "spend" | "budget";
  since: number | null;
  clears_earliest: number | null;
  spend_up_pct: number | null;
  acos: number | null;
  target_acos: number | null;
}

const dayOf = (unix: number | null): string | null =>
  unix ? new Date(unix * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long" }) : null;

/** The plain-words banner for the safety check: what happened, what the AI does, when it may end. */
export function SafetyAlert({ safety }: { safety: SafetyBanner }) {
  const until = dayOf(safety.clears_earliest);
  if (safety.reason === "budget") {
    return (
      <Alert
        type="warning" showIcon className="mb-6"
        message="Bid raises are paused for the rest of the month"
        description={`90% of your monthly ad budget is spent. To stay within it, the AI is not raising any bids until ${until ?? "the 1st"}. It still lowers bids that cost too much, blocks wasteful search terms and shares what is left of the budget evenly over the days left.`}
      />
    );
  }
  const what = `Your ad spend over the last 7 days is up ${Math.round(safety.spend_up_pct ?? 0)}% on the week before`
    + (safety.acos != null ? `, and ACoS is ${safety.acos.toFixed(1)}%` : ", and ACoS got worse")
    + (safety.target_acos != null ? `, above your ${safety.target_acos}% target.` : ".");
  const when = `It checks every day and goes back to normal once spend and ACoS have been within limits for 3 days${until ? `, ${until} at the earliest` : ""}.`;
  return safety.state === "paused" ? (
    <Alert
      type="error" showIcon className="mb-6"
      message="Autopilot paused itself to protect your budget"
      description={`${what} Spend at least doubled, so Autopilot is paused. Your other strategies and rules keep running. ${when.replace("goes back to normal", "starts again by itself")}`}
    />
  ) : (
    <Alert
      type="warning" showIcon className="mb-6"
      message="Bid raises are paused by the safety check"
      description={`${what} To protect your budget, the AI is not raising any bids. It still lowers bids that cost too much, blocks wasteful search terms and does everything else as usual. ${when}`}
    />
  );
}

const DOT: Record<AutopilotStatus["tone"], string> = {
  green: "#17c653", orange: "#f6c000", blue: "#1b84ff", grey: "#99a1b7", red: "#f8285a",
};
const BG: Record<AutopilotStatus["tone"], string> = {
  green: "bg-light-success", orange: "bg-light-warning", blue: "bg-light-primary", grey: "bg-light", red: "bg-light-danger",
};

export default function StatusBanner({
  marketplaceId, refreshKey, onReview, onResume, onPause, onCheckNow, checking, pausing,
}: {
  marketplaceId: string | null;
  refreshKey: number;
  onReview: (planId: number) => void;
  onResume: () => void;
  onPause: () => void;
  onCheckNow: () => void;
  checking: boolean;
  pausing: boolean;
}) {
  const [status, setStatus] = useState<AutopilotStatus | null>(null);

  useEffect(() => {
    if (!marketplaceId) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("autopilot/status", { marketplace_id: marketplaceId }, true);
      if (live) setStatus(res.status ? ((res.data as any)?.data ?? null) : null);
    })();
    return () => { live = false; };
  }, [marketplaceId, refreshKey]);

  if (!marketplaceId) return null;
  if (!status) return <Skeleton active paragraph={{ rows: 1 }} title={false} className="mb-5" />;

  const isOn = !["off", "paused", "not_available"].includes(status.state);
  const pct = status.data_progress && status.data_progress.total > 0
    ? Math.round((status.data_progress.done / status.data_progress.total) * 100) : null;

  return (
    <>
    <div className={`rounded px-5 py-4 mb-6 d-flex flex-wrap align-items-center gap-4 ${BG[status.tone]}`}>
      <span
        className="rounded-circle flex-shrink-0"
        style={{ width: 14, height: 14, background: DOT[status.tone], boxShadow: `0 0 0 4px ${DOT[status.tone]}33` }}
      />
      <div className="flex-grow-1" style={{ minWidth: 220 }}>
        <div className="fs-5 fw-bold text-gray-900">{status.title}</div>
        {status.detail && <div className="text-gray-700 fs-7 mt-1">{status.detail}</div>}
        {status.state === "waiting_data" && pct != null && (
          <div className="progress h-6px mt-2" style={{ maxWidth: 320 }}>
            <div className="progress-bar bg-primary" style={{ width: `${pct}%` }} />
          </div>
        )}
      </div>
      <div className="d-flex gap-2 flex-wrap">
        {status.state === "needs_approval" && status.plan_id != null && (
          <Button type="primary" size="large" onClick={() => onReview(status.plan_id!)}>Review the plan</Button>
        )}
        {status.state === "paused" && <Button type="primary" size="large" onClick={onResume}>Resume</Button>}
        {["running", "nothing_to_do", "failed"].includes(status.state) && (
          <Button size="large" loading={checking} onClick={onCheckNow}>Check now</Button>
        )}
        {isOn && (
          <Popconfirm
            title="Pause Autopilot?"
            description="It stops making changes. Bids already sent to Amazon stay as they are."
            okText="Pause"
            onConfirm={onPause}
          >
            <Button danger size="large" loading={pausing}>Pause</Button>
          </Popconfirm>
        )}
      </div>
    </div>
    {status.safety && <SafetyAlert safety={status.safety} />}
    </>
  );
}

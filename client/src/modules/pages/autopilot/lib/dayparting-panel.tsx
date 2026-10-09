import { Button, Empty, Progress, Segmented, Table, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import DaypartingPlanModal from "./dayparting-plan-modal";
import DaypartingMonitor from "./dayparting-monitor";

/**
 * Plans → Day parting. How close the account is to its first schedule, and every
 * day-parting plan the autopilot has made. Grids are learned from Amazon Marketing Stream
 * hourly data, so nothing can be planned until about two weeks of it have been collected.
 */

export interface DaypartingStatus {
  dayparting_enabled: boolean;
  stream_enabled: boolean;
  data_days: number;
  required_days: number;
  ready: boolean;
  latest_plan: any | null;
}

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",    label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",    label: "Applied" },
  discarded:  { color: "default",    label: "Discarded" },
  reverted:   { color: "default",    label: "Reverted" },
  failed:     { color: "error",      label: "Stopped" },
  superseded: { color: "default",    label: "Replaced" },
};

const TRIGGER_LABEL: Record<string, string> = {
  weekly:  "Weekly plan",
  manual:  "You pressed Plan now",
  enabled: "Day parting switched on",
};

const DaypartingPanel = ({
  marketplaceId,
  currencySign,
  status,
  canPlan,
  onSetUp,
  onChanged,
}: {
  marketplaceId: string | null;
  currencySign: string;
  status: DaypartingStatus;
  /** Autopilot on, not paused, enabled platform-wide. */
  canPlan: boolean;
  onSetUp: () => void;
  onChanged: () => void;
}) => {
  const [plans, setPlans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);
  const [view, setView] = useState<"plans" | "monitor">("plans");

  const load = async () => {
    if (!marketplaceId) return;
    setLoading(true);
    const res = await httpClient.get<any>(
      "autopilot/dayparting/plans", { marketplace_id: marketplaceId, page: 1, limit: 20 }, true,
    );
    const rows = res.status ? (res.data as any)?.data?.rows : [];
    setPlans(Array.isArray(rows) ? rows : []);
    setLoading(false);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketplaceId, status]);

  const planNow = async () => {
    if (!marketplaceId) return;
    setGenerating(true);
    const res = await httpClient.post<any>("autopilot/dayparting/plans/generate", { marketplace_id: marketplaceId }, true);
    setGenerating(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    const data = (res.data as any)?.data ?? {};
    DisplayNotification(
      "success", "Success",
      data?.campaigns ? `Plan ready for ${data.campaigns} campaign(s).` : "No campaign showed a strong enough hourly pattern yet.",
    );
    onChanged();
    await load();
    if (data?.planId && data?.status === "staged") setReviewId(data.planId);
  };

  const { dayparting_enabled: enabled, data_days: dataDays, required_days: requiredDays, ready } = status;

  const columns = [
    {
      title: "When", dataIndex: "created_at", width: 190,
      render: (v: number, row: any) => (
        <div>
          <div>{v ? dayjs(v * 1000).format("DD MMM YYYY, HH:mm") : "-"}</div>
          <div className="text-muted fs-8">{TRIGGER_LABEL[row?.trigger] ?? row?.trigger ?? ""}</div>
        </div>
      ),
    },
    {
      title: "Status", dataIndex: "status", width: 180,
      render: (v: string) => {
        const t = STATUS_TAG[v] ?? { color: "default", label: v };
        return <Tag color={t.color}>{t.label}</Tag>;
      },
    },
    {
      title: "Planner", dataIndex: "source", width: 120,
      render: (v: string) => (v === "ai" ? <Tag color="purple">AI</Tag> : <Tag>Rule-based</Tag>),
    },
    { title: "Campaigns", width: 110, render: (_: unknown, row: any) => row?.plan?.campaigns?.length ?? 0 },
    { title: "Notes", dataIndex: "error", render: (v: string) => <span className="text-muted fs-8">{v || "-"}</span> },
    {
      title: "", width: 110,
      render: (_: unknown, row: any) => {
        if (row.status === "staged") return <Button size="small" type="primary" onClick={() => setReviewId(row.id)}>Review</Button>;
        if ((row?.plan?.campaigns?.length ?? 0) > 0) return <Button size="small" onClick={() => setReviewId(row.id)}>View</Button>;
        return null;
      },
    },
  ];

  return (
    <div>
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-4 mb-5">
        <div style={{ minWidth: 280, maxWidth: 480, flex: 1 }}>
          <div className="fs-7 fw-bold mb-1">
            {ready ? "Hourly data ready" : `Collecting hourly data: ${dataDays} of ${requiredDays} days`}
          </div>
          <Progress
            percent={Math.min(100, Math.round((dataDays / Math.max(requiredDays, 1)) * 100))}
            size="small"
            status={ready ? "success" : "active"}
          />
          <div className="text-muted fs-8 mt-1">
            {enabled
              ? "A new plan is prepared every Monday once the data is ready, or whenever you press Plan now."
              : "Day parting is off for this marketplace. Switch it on to start planning."}
          </div>
        </div>
        <div className="d-flex gap-2">
          {!enabled && <Button type="primary" onClick={onSetUp}>Switch on day parting</Button>}
          {enabled && (
            <Tooltip title={!canPlan ? "Autopilot must be on." : !ready ? `Available once ${requiredDays} days of hourly data are collected.` : ""}>
              <Button loading={generating} onClick={planNow} disabled={!ready || !canPlan}>Plan now</Button>
            </Tooltip>
          )}
        </div>
      </div>

      <Segmented
        className="mb-4"
        value={view}
        onChange={(v) => setView(v as "plans" | "monitor")}
        options={[{ value: "plans", label: "Plans" }, { value: "monitor", label: "Monitor" }]}
      />

      {view === "monitor" ? (
        <DaypartingMonitor marketplaceId={marketplaceId} currencySign={currencySign} />
      ) : (
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={plans}
        columns={columns as any}
        pagination={false}
        scroll={{ x: "max-content" }}
        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No day-parting plans yet." /> }}
      />
      )}

      <DaypartingPlanModal
        planId={reviewId}
        currencySign={currencySign}
        onClose={() => setReviewId(null)}
        onChanged={() => { onChanged(); load(); }}
      />
    </div>
  );
};

export default DaypartingPanel;

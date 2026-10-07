import { Button, Empty, Progress, Table, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import DaypartingPlanModal from "./dayparting-plan-modal";

/**
 * Day-parting autopilot status: is the hourly feed (Amazon Marketing Stream) collecting, how
 * close the account is to the first plan, and every day-parting plan so far.
 */

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",    label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",    label: "Applied" },
  discarded:  { color: "default",    label: "Discarded" },
  reverted:   { color: "default",    label: "Reverted" },
  failed:     { color: "error",      label: "Stopped" },
  superseded: { color: "default",    label: "Replaced" },
};

const DaypartingCard = ({
  marketplaceId,
  currencySign,
  autopilotOn,
  refreshKey,
}: {
  marketplaceId: string | null;
  currencySign: string;
  autopilotOn: boolean;
  refreshKey: unknown;
}) => {
  const [status, setStatus] = useState<any>(null);
  const [plans, setPlans] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [reviewId, setReviewId] = useState<number | null>(null);

  const load = async () => {
    if (!marketplaceId) return;
    setLoading(true);
    const [s, p] = await Promise.all([
      httpClient.get<any>("autopilot/dayparting/status", { marketplace_id: marketplaceId }, true),
      httpClient.get<any>("autopilot/dayparting/plans", { marketplace_id: marketplaceId, page: 1, limit: 20 }, true),
    ]);
    if (s.status) setStatus((s.data as any)?.data ?? null);
    if (p.status) {
      const rows = (p.data as any)?.data?.rows;
      setPlans(Array.isArray(rows) ? rows : []);
    }
    setLoading(false);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketplaceId, refreshKey]);

  const planNow = async () => {
    if (!marketplaceId) return;
    setGenerating(true);
    const res = await httpClient.post<any>("autopilot/dayparting/plans/generate", { marketplace_id: marketplaceId }, true);
    if (res.status) {
      const data = (res.data as any)?.data ?? {};
      DisplayNotification(
        "success", "Success",
        data?.campaigns ? `Plan ready for ${data.campaigns} campaign(s).` : "No campaign showed a strong enough hourly pattern yet.",
      );
      await load();
      if (data?.planId && data?.status === "staged") setReviewId(data.planId);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setGenerating(false);
  };

  const enabled = Boolean(status?.dayparting_enabled);
  const dataDays = Number(status?.data_days ?? 0);
  const requiredDays = Number(status?.required_days ?? 14);
  const ready = Boolean(status?.ready);

  const columns = [
    { title: "When", dataIndex: "created_at", width: 160, render: (v: number) => (v ? new Date(v * 1000).toLocaleString() : "-") },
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
      title: "Action", width: 120,
      render: (_: unknown, row: any) => {
        if (row.status === "staged") return <Button size="small" type="primary" onClick={() => setReviewId(row.id)}>Review</Button>;
        if (row.status === "applied" || (row?.plan?.campaigns?.length ?? 0) > 0) {
          return <Button size="small" onClick={() => setReviewId(row.id)}>View</Button>;
        }
        return null;
      },
    },
  ];

  return (
    <div className="card">
      <div className="card-header align-items-center">
        <div className="card-title flex-column">
          <h3 className="fw-bold mb-1">Day-parting autopilot</h3>
          <span className="text-muted fs-7">
            Hour-by-hour bid schedules learned from each campaign's own hourly performance.
          </span>
        </div>
        <div className="card-toolbar">
          {autopilotOn && enabled && (
            <Tooltip title={ready ? "" : `Available once ${requiredDays} days of hourly data are collected.`}>
              <Button loading={generating} onClick={planNow} disabled={!ready}>Plan day-parting now</Button>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="card-body pt-0">
        {status && !status.stream_enabled && (
          <div className="alert alert-info d-flex flex-column mb-5">
            <span className="fw-bold">The hourly data feed is not active for your account yet.</span>
            <span className="fs-7">Day-parting autopilot needs Amazon Marketing Stream. Contact support to enable it.</span>
          </div>
        )}
        {status?.stream_enabled && (
          <div className="mb-5" style={{ maxWidth: 480 }}>
            <div className="fs-7 fw-bold mb-1">
              {ready ? "Hourly data ready" : `Collecting hourly data: ${dataDays} of ${requiredDays} days`}
            </div>
            <Progress percent={Math.min(100, Math.round((dataDays / requiredDays) * 100))} size="small" status={ready ? "success" : "active"} />
            {!enabled && (
              <div className="text-muted fs-8 mt-1">Turn on Day-parting autopilot above to start planning.</div>
            )}
          </div>
        )}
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
      </div>
      <DaypartingPlanModal
        planId={reviewId}
        currencySign={currencySign}
        onClose={() => setReviewId(null)}
        onChanged={load}
      />
    </div>
  );
};

export default DaypartingCard;

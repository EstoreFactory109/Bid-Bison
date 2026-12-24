import { Button, Modal, Popconfirm, Spin, Table, Tag } from "antd";
import React, { useEffect, useRef, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import PlanLevers from "./plan-levers";
import { ApplyPlanConfirm } from "./apply-plan-confirm";

/**
 * Plan review — what Autopilot proposes, and the two buttons that resolve it.
 *
 * The dry-run rows come from the EXISTING applied-rule-logs endpoint filtered by
 * master_rule_id with status='dry_run', exactly as the AI Strategies preview modal does.
 * No Autopilot-specific endpoint exists for them, and none is needed.
 *
 * Because the dry-run is executed asynchronously on a worker, the rows are polled rather
 * than fetched once — the same pattern, and the same reason, as preview-modal.tsx.
 */

// The previews run on the worker (a few minutes for a big account on a slow connection), so
// keep asking while any is still queued: about 5 minutes.
const POLL_ATTEMPTS = 200;
const POLL_EVERY_MS = 1500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const PlanReviewModal = ({
  planId,
  marketplaceId,
  onClose,
  onChanged,
}: {
  planId: number | null;
  marketplaceId: string | null;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const [loading, setLoading] = useState(false);
  const [plan, setPlan] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsTruncated, setRowsTruncated] = useState(false);
  const [previewsPending, setPreviewsPending] = useState(0);
  const cancelled = useRef(false);
  const [acting, setActing] = useState(false);

  const load = async () => {
    if (!planId) return;
    setLoading(true);
    const res = await httpClient.get<any>(`autopilot/plans/${planId}`, undefined, true);
    if (res.status) {
      setPlan((res.data as any)?.data ?? null);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setLoading(false);
  };

  // One request per poll (the rows of every strategy, and how many previews are still
  // running), every 1.5 s, so the rows appear as soon as they exist.
  const loadDryRun = async () => {
    if (!planId || !marketplaceId) return;
    setRowsLoading(true);
    for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
      if (cancelled.current) return;
      const res = await httpClient.get<any>(`autopilot/plans/${planId}/dry-run`, { marketplace_id: marketplaceId }, true);
      if (cancelled.current) return;
      if (res.status) {
        const d = (res.data as any)?.data ?? {};
        setRows(Array.isArray(d.rows) ? d.rows : []);
        setRowsTruncated(!!d.truncated);
        setPreviewsPending(Number(d.pending ?? 0));
        if (!Number(d.pending ?? 0)) break;
      }
      await sleep(POLL_EVERY_MS);
    }
    setRowsLoading(false);
  };

  useEffect(() => {
    setRows([]);
    setPlan(null);
    if (planId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId]);

  useEffect(() => {
    cancelled.current = false;
    if (plan?.applied_master_ids?.length) void loadDryRun();
    return () => { cancelled.current = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.id]);

  const act = async (path: string, successMessage: string, body: Record<string, unknown> = {}) => {
    if (!planId) return;
    setActing(true);
    const res = await httpClient.post<any>(`autopilot/plans/${planId}/${path}`, body, true);
    if (res.status) {
      DisplayNotification("success", "Success", (res.data as any)?.message ?? successMessage);
      onChanged();
      onClose();
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setActing(false);
  };

  const parsed = (() => {
    try { return JSON.parse(plan?.validated_plan ?? "null"); } catch { return null; }
  })();
  const rejections = (() => {
    try { return JSON.parse(plan?.rejections ?? "[]"); } catch { return []; }
  })();

  const assignmentColumns = [
    { title: "Campaign", dataIndex: "campaignId", width: 200 },
    {
      title: "Strategy",
      dataIndex: "presetKey",
      width: 200,
      render: (v: string) => <Tag color="blue">{v}</Tag>,
    },
    { title: "Why", dataIndex: "reason" },
  ];

  const dryRunColumns = [
    { title: "Keyword", width: 220, render: (_: unknown, r: any) => r?.keyword_text || r?.target_text || "-" },
    { title: "Old bid", dataIndex: "old_bid", width: 100 },
    { title: "New bid", dataIndex: "new_bid", width: 100 },
    {
      title: "Change",
      width: 110,
      render: (_: unknown, r: any) => {
        const delta = Number(r?.new_bid ?? 0) - Number(r?.old_bid ?? 0);
        if (!delta) return <span className="text-muted">-</span>;
        return <Tag color={delta > 0 ? "green" : "orange"}>{delta > 0 ? "+" : ""}{delta.toFixed(2)}</Tag>;
      },
    },
  ];

  const isStaged = plan?.status === "staged";

  return (
    <Modal
      open={Boolean(planId)}
      onCancel={onClose}
      width={900}
      title={isStaged ? "Review this plan" : "Plan detail"}
      footer={
        isStaged
          ? [
              <Popconfirm
                key="discard"
                title="Discard this plan?"
                description="The proposed strategies are deleted and anything they replaced is restored."
                okText="Discard"
                onConfirm={() => act("discard", "Plan discarded.")}
              >
                <Button danger loading={acting}>Discard</Button>
              </Popconfirm>,
              <ApplyPlanConfirm key="apply" onApply={(autoNext) => act("activate", "Plan applied.", { auto_next: autoNext })}>
                <Button type="primary" loading={acting}>Apply this plan</Button>
              </ApplyPlanConfirm>,
            ]
          : [<Button key="close" onClick={onClose}>Close</Button>]
      }
    >
      {loading ? (
        <div className="text-center py-10"><Spin /></div>
      ) : (
        <div>
          {parsed?.summary && <div className="fs-6 mb-4">{parsed.summary}</div>}

          {/* Prompt v2: what advertising cannot fix, for a person to look at. */}
          {Array.isArray(parsed?.flags) && parsed.flags.length > 0 && (
            <div className="rounded border border-warning bg-light-warning px-4 py-3 mb-4">
              <div className="fw-bold fs-7 mb-2">Needs a person ({parsed.flags.length})</div>
              <ul className="mb-0 ps-4 fs-7">
                {parsed.flags.map((f: any, i: number) => (
                  <li key={i}>
                    {f.asin ? <b>{f.asin}: </b> : null}{String(f.message ?? "")}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <PlanLevers planId={planId} plan={parsed} status={plan?.status} onCreated={() => void load()} />

          <div className="fw-bold fs-7 mb-2">
            Strategy assignments ({parsed?.assignments?.length ?? 0})
          </div>
          <Table
            rowKey={(r: any) => r.campaignId}
            size="small"
            dataSource={parsed?.assignments ?? []}
            columns={assignmentColumns as any}
            pagination={false}
            scroll={{ x: "max-content", y: 240 }}
          />

          <div className="fw-bold fs-7 mt-6 mb-2">
            Bid changes this would make{" "}
            <span className="text-muted fw-normal">- dry run only, nothing has been sent to Amazon</span>
            {rowsLoading && previewsPending > 0 && <span className="text-muted fw-normal"> ({previewsPending} still being worked out)</span>}
          </div>
          <Table
            rowKey={(r: any, i?: number) => String(r?.id ?? i)}
            size="small"
            loading={rowsLoading}
            dataSource={rows}
            columns={dryRunColumns as any}
            pagination={{ pageSize: 10 }}
            scroll={{ x: "max-content" }}
            footer={rowsTruncated ? () => <span className="text-muted fs-8">Showing the first 500 changes.</span> : undefined}
            locale={{ emptyText: rowsLoading ? "Working out what would change…" : "No bid changes proposed." }}
          />

          {rejections.length > 0 && (
            <div className="mt-6">
              <div className="fw-bold fs-7 mb-2">Filtered out ({rejections.length})</div>
              <div className="text-muted fs-8">
                {/* Shown rather than hidden: a seller who wonders why a campaign was left
                    alone deserves the answer, and a rising count here is how we learn the
                    planner is drifting. */}
                {rejections.slice(0, 10).map((r: any, i: number) => (
                  <div key={i}>• {r.detail}</div>
                ))}
                {rejections.length > 10 && <div>…and {rejections.length - 10} more.</div>}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

export default PlanReviewModal;

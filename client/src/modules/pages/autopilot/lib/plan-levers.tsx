/**
 * Prompt v2 Phase 2 in the plan review: the budget moves, placement changes and proposed
 * campaigns a plan carries. Budgets and placements are applied with the plan (practice mode on
 * the server unless switched live); each proposed campaign waits for its own "Create" click.
 */
import { Button, Table, Tag } from "antd";
import { useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

const TYPE_LABEL: Record<string, string> = { AUTO: "Automatic", EXACT: "Exact keywords", PRODUCT_TARGET: "Product targets" };
const PLACEMENT_LABEL: Record<string, string> = { TOP: "Top of search", REST: "Rest of search", PRODUCT_PAGE: "Product pages" };

export default function PlanLevers({ planId, plan, status, onCreated }: {
  planId: number | null;
  /** The validated plan (parsed). */
  plan: any;
  status: string | undefined;
  /** A proposal was created: reload the plan. */
  onCreated: () => void;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const budgets: any[] = Array.isArray(plan?.budget_changes) ? plan.budget_changes : [];
  const placements: any[] = Array.isArray(plan?.placement_changes) ? plan.placement_changes : [];
  const proposals: any[] = Array.isArray(plan?.new_campaigns) ? plan.new_campaigns : [];
  if (!budgets.length && !placements.length && !proposals.length) return null;
  const canCreate = status === "staged" || status === "applied";

  const create = async (index: number) => {
    if (!planId) return;
    setBusy(index);
    const res = await httpClient.post<any>(`autopilot/plans/${planId}/new-campaigns/${index}/create`, {}, true);
    setBusy(null);
    if (res.status) {
      DisplayNotification("success", "Campaign created", "It is live on Amazon. Autopilot will look after it from the next plan.");
      onCreated();
    } else {
      DisplayNotification("error", "Not created", (res as any)?.message || "Please try again.");
    }
  };

  return (
    <div className="mb-4">
      {!!budgets.length && (
        <>
          <div className="fw-bold fs-7 mb-2">Daily budget changes ({budgets.length})</div>
          <Table
            size="small" rowKey={(r: any) => r.campaignId} pagination={false} dataSource={budgets} className="mb-4"
            columns={[
              { title: "Campaign", width: 260, render: (_: unknown, r: any) => r.campaignName || r.campaignId },
              { title: "Now", dataIndex: "oldDailyBudget", width: 80, render: (v: number | undefined) => (v == null ? "-" : v) },
              { title: "New daily budget", dataIndex: "newDailyBudget", width: 140 },
              { title: "Why", dataIndex: "reason" },
            ]}
          />
        </>
      )}
      {!!placements.length && (
        <>
          <div className="fw-bold fs-7 mb-2">Placement changes ({placements.length})</div>
          <Table
            size="small" rowKey={(r: any) => `${r.campaignId}-${r.placement}`} pagination={false} dataSource={placements} className="mb-4"
            columns={[
              { title: "Campaign", width: 260, render: (_: unknown, r: any) => r.campaignName || r.campaignId },
              { title: "Placement", dataIndex: "placement", width: 140, render: (v: string) => PLACEMENT_LABEL[v] ?? v },
              { title: "New modifier", dataIndex: "newModifier", width: 120, render: (v: number) => `${v}%` },
              { title: "Why", dataIndex: "reason" },
            ]}
          />
        </>
      )}
      {!!proposals.length && (
        <>
          <div className="fw-bold fs-7 mb-1">Proposed new campaigns ({proposals.length})</div>
          <div className="text-muted fs-8 mb-2">A new campaign starts new spend, so each one waits for your OK.</div>
          <Table
            size="small" rowKey={(_: any, i?: number) => String(i)} pagination={false} dataSource={proposals}
            columns={[
              { title: "Product", dataIndex: "asin", width: 120 },
              { title: "Type", dataIndex: "type", width: 130, render: (v: string) => TYPE_LABEL[v] ?? v },
              { title: "Starts with", render: (_: unknown, r: any) => (r.seeds?.length ? r.seeds.slice(0, 5).join(", ") + (r.seeds.length > 5 ? ` +${r.seeds.length - 5}` : "") : "Amazon picks the targets") },
              { title: "Daily budget", dataIndex: "dailyBudget", width: 100 },
              { title: "Why", dataIndex: "reason" },
              {
                title: "", width: 110,
                render: (_: unknown, r: any, i: number) => (r.created_campaign_id
                  ? <Tag color="green">Created</Tag>
                  : <Button size="small" type="primary" disabled={!canCreate} loading={busy === i} onClick={() => void create(i)}>Create</Button>),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}

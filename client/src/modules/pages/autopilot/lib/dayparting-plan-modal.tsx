import { Button, Collapse, Modal, Popconfirm, Spin, Switch, Table, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * Review of a day-parting plan: one 7×24 heatmap per campaign, with the previous grid
 * alongside so the seller can see what changes. A staged plan writes nothing until Apply.
 */

const PRESET_LABEL: Record<string, string> = {
  none: "No day-parting",
  trim_off_hours: "Trim weak hours",
  boost_peaks: "Boost strong hours",
  balanced: "Balanced",
};

// grid rows are Sunday-first (dow 0); displayed Monday-first.
const DISPLAY_DAYS: Array<{ label: string; dow: number }> = [
  { label: "Mon", dow: 1 }, { label: "Tue", dow: 2 }, { label: "Wed", dow: 3 }, { label: "Thu", dow: 4 },
  { label: "Fri", dow: 5 }, { label: "Sat", dow: 6 }, { label: "Sun", dow: 0 },
];

function cellColor(m: number): string {
  if (m === 1) return "transparent";
  const strength = Math.min(Math.abs(m - 1) / 0.6, 1);
  return m > 1
    ? `rgba(34, 160, 90, ${0.15 + 0.6 * strength})`
    : `rgba(220, 70, 60, ${0.15 + 0.6 * strength})`;
}

/** What a plan stored about each hour: [clicks, spend, sales] of the data the multiplier came from. */
interface Evidence {
  campaignRoas: number | null;
  pooled: boolean;
  cells: Array<Array<[number, number, number]>>;
  raw: number[][];
}

const DAY_NAME = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One line on why an hour ended up where it did. */
function reasonFor(raw: number, final: number, clicks: number, preset: string): string {
  if (clicks === 0) return "No clicks in this hour — left at normal";
  if (final === 1) {
    if (Math.abs(raw - 1) < 0.025) return clicks < 20 ? "Too few clicks to trust — kept near normal" : "Converts about as well as average";
    if (raw > 1) return preset === "none" ? "Strategy is 'No day-parting'" : "Better than average, but the strategy only allows cuts";
    return preset === "none" ? "Strategy is 'No day-parting'" : "Worse than average, but the strategy only allows raises";
  }
  const dir = final > 1 ? "Converts better than average" : "Converts worse than average";
  if (Math.abs(raw - final) > 0.03) return `${dir} — limited by your multiplier range or the weekly ±0.2 step`;
  return dir;
}

function hourTitle(label: string, h: number, m: number, prev: number | undefined, ev: Evidence | undefined, dow: number, cur: string): string {
  const head = `${label} ${String(h).padStart(2, "0")}:00 — ×${m.toFixed(2)}${prev != null ? ` (was ×${prev.toFixed(2)})` : ""}`;
  const c = ev?.cells?.[dow]?.[h];
  if (!c) return head;
  const [clicks, spend, sales] = c;
  const roas = spend > 0 ? (sales / spend).toFixed(2) : "—";
  return `${head}\n${clicks} clicks · ${cur}${spend.toFixed(2)} spend · ${cur}${sales.toFixed(2)} sales` +
    `\nROAS ${roas} vs campaign ${ev?.campaignRoas ?? "—"} → raw ×${(ev?.raw?.[dow]?.[h] ?? 1).toFixed(2)}` +
    (ev?.pooled ? "\n(low volume: all weekdays / weekend days pooled)" : "");
}

export const Heatmap = ({
  grid, compareTo, evidence, currencySign = "$",
}: { grid: number[][]; compareTo?: number[][] | null; evidence?: Evidence; currencySign?: string }) => (
  <div style={{ overflowX: "auto" }}>
    <table style={{ borderCollapse: "collapse", fontSize: 11 }}>
      <thead>
        <tr>
          <th style={{ padding: "2px 6px" }} />
          {Array.from({ length: 24 }, (_, h) => (
            <th key={h} style={{ padding: "2px 3px", fontWeight: 500, minWidth: 30, textAlign: "center" }}>
              {String(h).padStart(2, "0")}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {DISPLAY_DAYS.map(({ label, dow }) => (
          <tr key={dow}>
            <td style={{ padding: "2px 6px", fontWeight: 600 }}>{label}</td>
            {Array.from({ length: 24 }, (_, h) => {
              const m = grid?.[dow]?.[h] ?? 1;
              const prev = compareTo?.[dow]?.[h];
              const changed = prev != null && prev !== m;
              return (
                <td
                  key={h}
                  title={hourTitle(label, h, m, prev ?? undefined, evidence, dow, currencySign)}
                  style={{
                    background: cellColor(m),
                    border: changed ? "1px solid currentColor" : "1px solid rgba(128,128,128,0.2)",
                    textAlign: "center",
                    padding: "3px 2px",
                  }}
                >
                  {m === 1 ? "" : m.toFixed(2)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const EvidenceTable = ({ campaign, currencySign }: { campaign: any; currencySign: string }) => {
  const [all, setAll] = useState(false);
  const ev: Evidence | undefined = campaign.evidence;
  if (!ev) return <div className="text-muted fs-8">This plan was made before per-hour evidence was recorded.</div>;
  const rows: any[] = [];
  for (let dow = 0; dow < 7; dow++) {
    for (let h = 0; h < 24; h++) {
      const [clicks, spend, sales] = ev.cells[dow]?.[h] ?? [0, 0, 0];
      const final = campaign.grid?.[dow]?.[h] ?? 1;
      const raw = ev.raw?.[dow]?.[h] ?? 1;
      if (!all && final === 1) continue;
      const roas = spend > 0 ? sales / spend : null;
      rows.push({
        key: `${dow}-${h}`, order: ((dow + 6) % 7) * 24 + h,
        day: DAY_NAME[dow], hour: `${String(h).padStart(2, "0")}:00`,
        clicks, spend, sales, roas,
        vs: roas != null && ev.campaignRoas ? roas / ev.campaignRoas : null,
        raw, final, reason: reasonFor(raw, final, clicks, campaign.preset),
      });
    }
  }
  rows.sort((a, b) => a.order - b.order);
  const money = (v: number) => `${currencySign}${v.toFixed(2)}`;
  return (
    <div className="mt-4">
      <div className="d-flex align-items-center justify-content-between mb-2">
        <span className="fw-bold fs-7">The numbers behind each hour (last 28 days{ev.pooled ? ", weekdays and weekend pooled" : ""})</span>
        <span className="fs-8 text-muted">Show unchanged hours too <Switch size="small" checked={all} onChange={setAll} /></span>
      </div>
      <Table
        size="small" rowKey="key" dataSource={rows} pagination={{ pageSize: 24, size: "small" }} scroll={{ x: "max-content" }}
        columns={[
          { title: "Day", dataIndex: "day", width: 60 },
          { title: "Hour", dataIndex: "hour", width: 70 },
          { title: "Clicks", dataIndex: "clicks", width: 70 },
          { title: "Spend", dataIndex: "spend", width: 90, render: money },
          { title: "Sales", dataIndex: "sales", width: 90, render: money },
          { title: "Hour ROAS", dataIndex: "roas", width: 90, render: (v: number | null) => (v == null ? "—" : v.toFixed(2)) },
          {
            title: <Tooltip title={`Hour ROAS ÷ campaign ROAS (${ev.campaignRoas ?? "—"})`}>vs avg</Tooltip>,
            dataIndex: "vs", width: 80, render: (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(0)}%`),
          },
          {
            title: <Tooltip title="Before the strategy, your multiplier range, rounding and the weekly ±0.2 step">Raw ×</Tooltip>,
            dataIndex: "raw", width: 70, render: (v: number) => v.toFixed(2),
          },
          {
            title: "Final ×", dataIndex: "final", width: 70,
            render: (v: number) => <span className={v > 1 ? "text-success fw-bold" : v < 1 ? "text-danger fw-bold" : ""}>{v.toFixed(2)}</span>,
          },
          { title: "Why", dataIndex: "reason" },
        ]}
      />
    </div>
  );
};

const DaypartingPlanModal = ({
  planId,
  currencySign,
  onClose,
  onChanged,
}: {
  planId: number | null;
  currencySign: string;
  onClose: () => void;
  onChanged: () => void;
}) => {
  const [plan, setPlan] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState(false);

  useEffect(() => {
    setPlan(null);
    if (!planId) return;
    (async () => {
      setLoading(true);
      const res = await httpClient.get<any>(`autopilot/dayparting/plans/${planId}`, undefined, true);
      if (res.status) setPlan((res.data as any)?.data ?? null);
      else DisplayNotification("error", "Error", (res as any)?.message);
      setLoading(false);
    })();
  }, [planId]);

  const act = async (path: string) => {
    if (!planId) return;
    setActing(true);
    const res = await httpClient.post<any>(`autopilot/dayparting/plans/${planId}/${path}`, {}, true);
    if (res.status) {
      DisplayNotification("success", "Success", (res.data as any)?.message ?? "Done.");
      onChanged();
      onClose();
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setActing(false);
  };

  const campaigns: any[] = plan?.plan?.campaigns ?? [];
  const rejections: any[] = Array.isArray(plan?.rejections) ? plan.rejections : [];

  const footer = [
    <Button key="close" onClick={onClose}>Close</Button>,
    ...(plan?.status === "staged"
      ? [
          <Button key="discard" onClick={() => act("discard")} loading={acting}>Discard</Button>,
          <Popconfirm
            key="apply"
            title="Apply this day-parting plan?"
            description="Bids change hour by hour from the next hour. You can revert at any time and bids go back to their original values."
            okText="Apply"
            onConfirm={() => act("activate")}
          >
            <Button type="primary" loading={acting}>Apply</Button>
          </Popconfirm>,
        ]
      : []),
    ...(plan?.status === "applied"
      ? [
          <Popconfirm
            key="revert"
            title="Revert this plan?"
            description="Its schedules are removed and every bid they changed goes back to its original value."
            okText="Revert"
            onConfirm={() => act("revert")}
          >
            <Button danger loading={acting}>Revert</Button>
          </Popconfirm>,
        ]
      : []),
  ];

  return (
    <Modal open={!!planId} onCancel={onClose} width={1100} title="Day-parting plan" footer={footer}>
      {loading || !plan ? (
        <div className="text-center py-10"><Spin /></div>
      ) : (
        <div>
          <div className="text-muted fs-7 mb-4">
            Green hours bid above normal, red hours below. An outlined cell differs from the plan
            running now. Hover a cell for the numbers behind it; the table under each grid lists
            every changed hour with its reason.
          </div>
          {campaigns.length === 0 ? (
            <div className="text-muted">No campaign showed an hourly pattern strong enough to act on.</div>
          ) : (
            <Collapse
              items={campaigns.map((c) => ({
                key: c.campaignId,
                label: (
                  <div className="d-flex flex-wrap align-items-center gap-2">
                    <span className="fw-bold">{c.campaignName}</span>
                    <Tag color="blue">{PRESET_LABEL[c.preset] ?? c.preset}</Tag>
                    <span className="text-muted fs-8">
                      28d: {c.stats?.clicks ?? 0} clicks · {currencySign}{Number(c.stats?.cost ?? 0).toFixed(2)} spend ·
                      ACoS {c.stats?.acos == null ? "—" : `${Number(c.stats.acos).toFixed(1)}%`}
                      {c.stats?.pooled ? " · weekday/weekend pattern (low volume)" : ""}
                    </span>
                  </div>
                ),
                children: (
                  <div>
                    {c.reason && c.reason !== "rule-based" && (
                      <div className="fs-7 mb-3"><span className="fw-bold">Why: </span>{c.reason}</div>
                    )}
                    <Heatmap grid={c.grid} compareTo={c.previousGrid} evidence={c.evidence} currencySign={currencySign} />
                    <EvidenceTable campaign={c} currencySign={currencySign} />
                  </div>
                ),
              }))}
            />
          )}
          {rejections.length > 0 && (
            <div className="text-muted fs-8 mt-4">
              <Tooltip title={rejections.map((r) => `${r.campaignId ?? ""} ${r.detail}`).join("\n")}>
                <span style={{ textDecoration: "underline dotted" }}>{rejections.length} item(s) filtered out</span>
              </Tooltip>
              {" "}— campaigns you schedule by hand, or AI suggestions that contradicted the numbers.
            </div>
          )}
        </div>
      )}
    </Modal>
  );
};

export default DaypartingPlanModal;

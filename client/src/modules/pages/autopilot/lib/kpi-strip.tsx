import { App, Button, Skeleton, Tag, Tooltip } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined } from "@ant-design/icons";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { formatMoney as fmtMoney } from "../../../../utils/format";

/**
 * "How are my ads doing?" — five numbers, each with an arrow against the 30 days before,
 * plus the monthly budget bar when a cap is set.
 *
 * Colours follow what is GOOD for the seller, not the direction of the number: ACoS going
 * down is green, spend going up is neutral.
 */

interface Period { spend: number; sales: number; orders: number; acos: number | null; roas: number | null }
interface Kpis {
  currency: string;
  target_acos: number | null;
  monthly_budget_cap: number | null;
  this_month: Period;
  last_30: Period;
  /** Null when the account has too little history before the last 30 days. */
  prev_30: Period | null;
  data_through: string | null;
}
interface Budget {
  enabled: boolean;
  live: boolean;
  cap: number | null;
  currency: string;
  pace: { spent: number; remaining: number; daysLeft: number; allowedToday: number; status: "on_track" | "ahead" | "reached" } | null;
  managed_campaigns: number;
  paused_by_pacer: number;
  /** The pacer's last diary line (e.g. why it is on hold). */
  last_message?: string | null;
  /** "Ask me first": the pacer changes nothing until the seller approves. */
  asks?: boolean;
  /** At the cap: pause the campaigns (true) or drop them to the minimum budget (false). */
  pause_at_cap?: boolean;
  /** What the pacer is waiting to do this month, for the seller's OK. */
  waiting?: { action: "pace" | "floor" | "pause"; message: string } | null;
}


function change(now: number | null, before: number | null): number | null {
  if (now == null || before == null || before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 100);
}

const Arrow = ({ pct, goodWhenUp, noHistory }: { pct: number | null; goodWhenUp: boolean | null; noHistory?: boolean }) => {
  if (noHistory) return <span className="text-muted fs-8">not enough history to compare yet</span>;
  if (pct == null || pct === 0) return <span className="text-muted fs-8">same as before</span>;
  const up = pct > 0;
  const tone = goodWhenUp == null ? "text-gray-600" : up === goodWhenUp ? "text-success" : "text-danger";
  return (
    <span className={`${tone} fs-7 fw-semibold`}>
      {up ? <ArrowUpOutlined /> : <ArrowDownOutlined />} {Math.abs(pct)}%
      <span className="text-muted fw-normal ms-1">vs previous 30 days</span>
    </span>
  );
};

const Tile = ({ label, value, sub, help }: { label: string; value: string; sub: React.ReactNode; help: string }) => (
  <Tooltip title={help}>
    <div className="border border-gray-300 rounded px-4 py-3 flex-grow-1" style={{ minWidth: 150 }}>
      <div className="text-muted fs-7">{label}</div>
      <div className="fs-2 fw-bold text-gray-900">{value}</div>
      <div>{sub}</div>
    </div>
  </Tooltip>
);

export default function KpiStrip({ marketplaceId, refreshKey }: { marketplaceId: string | null; refreshKey: number }) {
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [budget, setBudget] = useState<Budget | null>(null);

  useEffect(() => {
    if (!marketplaceId) return;
    let live = true;
    (async () => {
      const [k, b] = await Promise.all([
        httpClient.get<any>("autopilot/kpis", { marketplace_id: marketplaceId }, true),
        httpClient.get<any>("autopilot/budget", { marketplace_id: marketplaceId }, true),
      ]);
      if (!live) return;
      setKpis(k.status ? ((k.data as any)?.data ?? null) : null);
      setBudget(b.status ? ((b.data as any)?.data ?? null) : null);
    })();
    return () => { live = false; };
  }, [marketplaceId, refreshKey]);

  if (!marketplaceId) return null;
  if (!kpis) return <Skeleton active paragraph={{ rows: 2 }} />;

  const c = kpis.currency;
  const now = kpis.last_30;
  const before = kpis.prev_30;
  const noHistory = before == null;
  const acosVsTarget = kpis.target_acos != null && now.acos != null
    ? (now.acos <= kpis.target_acos ? "text-success" : "text-danger") : "text-gray-900";

  return (
    <div>
      <div className="d-flex flex-wrap gap-3">
        <Tile label="All ad spend this month" value={fmtMoney(kpis.this_month.spend, c)}
          help="All your ad campaigns together, from the 1st of this month up to yesterday. The monthly budget counts only the campaigns Autopilot manages, shown in the bar below."
          sub={kpis.monthly_budget_cap != null && budget?.pace
            ? <span className="text-muted fs-7">Autopilot's campaigns: {fmtMoney(budget.pace.spent, c)} of {fmtMoney(kpis.monthly_budget_cap, c)}</span>
            : kpis.monthly_budget_cap != null
              ? <span className="text-muted fs-7">monthly budget {fmtMoney(kpis.monthly_budget_cap, c)}</span>
              : <span className="text-muted fs-7">no monthly limit</span>} />
        <Tooltip title="Ad spend ÷ ad sales. Lower is better.">
          <div className="border border-gray-300 rounded px-4 py-3 flex-grow-1" style={{ minWidth: 150 }}>
            <div className="text-muted fs-7">ACoS (last 30 days)</div>
            <div className={`fs-2 fw-bold ${acosVsTarget}`}>{now.acos != null ? `${now.acos}%` : "-"}</div>
            <div className="d-flex flex-column">
              {kpis.target_acos != null && <span className="text-muted fs-8">goal {kpis.target_acos}%</span>}
              <Arrow pct={change(now.acos, before?.acos ?? null)} goodWhenUp={false} noHistory={noHistory} />
            </div>
          </div>
        </Tooltip>
        <Tile label="Sales from ads (30 days)" value={fmtMoney(now.sales, c)} help="Sales Amazon credits to your ads."
          sub={<Arrow pct={change(now.sales, before?.sales ?? null)} goodWhenUp noHistory={noHistory} />} />
        <Tile label="ROAS (30 days)" value={now.roas != null ? `${now.roas}×` : "-"} help="Sales for every 1 spent on ads. Higher is better."
          sub={<Arrow pct={change(now.roas, before?.roas ?? null)} goodWhenUp noHistory={noHistory} />} />
        <Tile label="Orders (30 days)" value={now.orders.toLocaleString()} help="Orders that came from your ads."
          sub={<Arrow pct={change(now.orders, before?.orders ?? null)} goodWhenUp noHistory={noHistory} />} />
      </div>

      {kpis.data_through && (
        <div className="text-muted fs-8 mt-2">
          Data up to {new Date(`${kpis.data_through}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}.
          Amazon's reports arrive about a day late.
        </div>
      )}
      {budget?.enabled && <BudgetBar budget={budget} marketplaceId={marketplaceId} onChange={setBudget} />}
    </div>
  );
}

/**
 * "Autopilot's campaigns this month: £1,240 of £3,000 spent · on track · £58 today". Only the campaigns
 * Autopilot manages count against the budget; the tile above shows the whole account.
 *
 * The text says what really happened: in practice mode nothing changes on Amazon, in
 * "Ask me first" nothing changes until the seller presses Approve, and at the cap the
 * campaigns are either paused or put on the minimum budget (the seller's choice).
 */
function BudgetBar({ budget, marketplaceId, onChange }: { budget: Budget; marketplaceId: string; onChange: (b: Budget) => void }) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const c = budget.currency;
  if (!budget.pace || budget.cap == null) {
    return (
      <div className="border border-dashed border-gray-300 rounded px-4 py-3 mt-3 text-muted fs-7">
        Monthly budget {budget.cap != null ? fmtMoney(budget.cap, c) : ""}:{" "}
        {budget.cap != null && budget.managed_campaigns > 0
          // Campaigns are managed but no pace: the reports are too old to measure the month.
          ? budget.last_message ?? "on hold until fresh ad reports arrive. Nothing was changed."
          : "it starts working once Autopilot manages its first campaigns."}
      </div>
    );
  }
  const p = budget.pace;
  const pct = Math.min(100, Math.round((p.spent / budget.cap) * 100));
  const reached = p.status === "reached";
  const pauses = budget.pause_at_cap === true;
  const waiting = budget.live && budget.asks ? budget.waiting ?? null : null;
  const capStep = pauses
    ? "pause the campaigns it manages until the 1st"
    : "put the campaigns it manages on the minimum daily budget until the 1st";

  const tagText = !reached
    ? (p.status === "ahead" ? "Spending a bit fast, slowing down" : "On track")
    : !budget.live || waiting
      ? "Budget used up"
      : pauses ? "Budget used up, paused until the 1st" : "Budget used up, minimum budgets until the 1st";
  const look = reached
    ? { bar: "bg-danger", tag: "red" }
    : p.status === "ahead" ? { bar: "bg-warning", tag: "orange" } : { bar: "bg-success", tag: "green" };

  let text: string;
  if (reached && !budget.live) {
    text = `To stay within the budget Autopilot would ${capStep}. This is practice mode, so nothing has been changed on Amazon.`;
  } else if (reached && waiting) {
    text = `You chose "Ask me first", so nothing has been changed. To stay within the budget Autopilot would ${capStep}. Approve it, or raise the monthly budget to keep spending.`;
  } else if (reached && pauses) {
    text = budget.paused_by_pacer > 0
      ? `${budget.paused_by_pacer} campaign(s) are paused so you don't go over. They switch back on by themselves on the 1st.`
      : "Autopilot pauses its campaigns at the budget so you don't go over. They switch back on by themselves on the 1st.";
  } else if (reached) {
    text = "Autopilot's campaigns run on the minimum daily budget so you don't go over, keeping a little visibility. Budgets are shared out again on the 1st.";
  } else {
    text = `${fmtMoney(p.allowedToday, c)} for today, shared across ${budget.managed_campaigns} campaign(s). ${p.daysLeft} day(s) left this month.`
      + (waiting ? ' You chose "Ask me first": the new campaign budgets wait for your OK.' : "")
      + (!budget.live ? " Practice mode: budgets are not changed on Amazon yet." : "");
  }

  const approve = async () => {
    setBusy(true);
    try {
      const res = await httpClient.post<any>("autopilot/budget/approve", { marketplace_id: marketplaceId }, true);
      if (res.status === false) { message.error(res.message || "Could not apply it, please try again."); return; }
      const next = (res.data as any)?.data?.status;
      if (next) onChange(next);
      message.success("Done, Autopilot applied it.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border border-gray-300 rounded px-4 py-3 mt-3">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <div className="fs-6 fw-semibold text-gray-900">
          Autopilot's campaigns this month: {fmtMoney(p.spent, c)} of {fmtMoney(budget.cap, c)} spent
        </div>
        <div className="d-flex gap-2 align-items-center">
          <Tag color={look.tag} bordered={false}>{tagText}</Tag>
          {waiting && <Tag color="gold" bordered={false}>Waiting for your OK</Tag>}
          {!budget.live && (
            <Tooltip title="Autopilot is working out the budgets and writing down what it would do, but is not changing them on Amazon yet.">
              <Tag bordered={false}>Practice mode</Tag>
            </Tooltip>
          )}
        </div>
      </div>
      <div className="progress h-8px mb-2">
        <div className={`progress-bar ${look.bar}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div className="text-muted fs-7">{text}</div>
        {waiting && (
          <Button type="primary" size="small" loading={busy} onClick={approve}>
            {waiting.action === "pace" ? "Apply today's budgets" : "Approve"}
          </Button>
        )}
      </div>
    </div>
  );
}

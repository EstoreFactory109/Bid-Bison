import { Empty, Skeleton } from "antd";
import { Link } from "react-router-dom";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { dayHeading, historyDayLink } from "../../history/lib/describe";

/**
 * "What was started, and what was done" — Autopilot's diary, newest first.
 *
 * Its own moments (started, waiting for data, plan ready, applied, paused, budget paced) and
 * one line per day summing up the changes Bid Bison made that day. A plan that found nothing
 * to do is a line too, so "did it run?" always has an answer here.
 */

interface Item { at: number; kind: string; message: string; plan_id: number | null }

const ICON: Record<string, string> = {
  started: "🚀", stopped: "⏹️", paused: "⏸️", resumed: "▶️", settings_changed: "⚙️",
  waiting_for_data: "⏳", plan_ready: "📝", approval_reminder: "✉️", mode_changed: "⚙️", applied: "✅", nothing_to_do: "👀", discarded: "✋",
  failed: "⚠️", changes: "🔧", budget_paced: "💷", budget_cap_reached: "🛑", budget_restored: "🔄", budget_waiting: "⏳",
  // A campaign selling well got more of the day's budget before it ran out (budget pacer top-up).
  budget_topup: "⬆️",
  // Bids, budgets or placements changed outside Bid Bison (Amazon console or another tool).
  outside_changes: "👁️",
  // Winning search terms that sold only in automatic campaigns, so had nowhere to be added.
  harvest_no_destination: "🌱",
  // Autopilot's exact-match harvest campaign per parent product (created / suggested).
  harvest_campaign_created: "🌾",
  harvest_campaign_suggested: "💡",
  // The safety check stopped AI bid raises (spend spike or 90% of the monthly budget), and ended.
  safety_raises_stopped: "🛡️", safety_cleared: "✅",
  // Campaigns left to a Rule Book bid rule the seller switched on (one strategy per lever).
  left_out_rule_book: "📘",
  // Prompt v2: things the plan says advertising cannot fix (stock, conversion, budget vs goal).
  needs_person: "🙋",
  // Prompt v2 Phase 2: budget / placement moves (or practice), proposed and created campaigns.
  budget_moves: "💰", placement_moves: "🎯", campaigns_proposed: "🆕", campaign_created: "🆕",
};

const timeOf = (unix: number): string =>
  new Date(unix * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export default function Timeline({ marketplaceId, refreshKey }: { marketplaceId: string | null; refreshKey: number }) {
  const [items, setItems] = useState<Item[] | null>(null);

  useEffect(() => {
    if (!marketplaceId) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("autopilot/timeline", { marketplace_id: marketplaceId }, true);
      if (live) setItems(res.status && Array.isArray((res.data as any)?.data) ? (res.data as any).data : []);
    })();
    return () => { live = false; };
  }, [marketplaceId, refreshKey]);

  const groups = useMemo(() => {
    const out: Array<{ heading: string; rows: Item[] }> = [];
    for (const it of items ?? []) {
      const heading = dayHeading(it.at);
      const last = out[out.length - 1];
      if (last && last.heading === heading) last.rows.push(it);
      else out.push({ heading, rows: [it] });
    }
    return out;
  }, [items]);

  if (!marketplaceId) return null;
  if (items == null) return <Skeleton active paragraph={{ rows: 5 }} />;
  if (!items.length) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={<span className="fs-6">Nothing has happened yet. Start Autopilot above and every step shows up here.</span>}
      />
    );
  }

  return (
    <div>
      {groups.map((g) => (
        <div key={g.heading} className="mb-5">
          <div className="text-uppercase text-muted fw-bold fs-7 mb-2">{g.heading}</div>
          <div className="border-start border-2 border-gray-300 ps-4">
            {g.rows.map((it, i) => (
              <div key={`${it.at}-${i}`} className="d-flex gap-3 py-2">
                <span className="fs-3" aria-hidden>{ICON[it.kind] ?? "•"}</span>
                <div>
                  {it.kind === "changes"
                    ? <Link to={historyDayLink(it.at)} className="fs-6 text-gray-900 text-hover-primary">{it.message}</Link>
                    : <div className="fs-6 text-gray-900">{it.message}</div>}
                  <div className="text-muted fs-8">{timeOf(it.at)}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      <Link to="/history" className="fw-semibold">See every single change, and undo any of them →</Link>
    </div>
  );
}

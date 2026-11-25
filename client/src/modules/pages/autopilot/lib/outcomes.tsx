import { Skeleton } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { formatMoney as money } from "../../../../utils/format";

/**
 * "What has Bid Bison done for me?" — the good things it did, in money where we can say it.
 *
 * Every figure is a real one from the account, never an estimate dressed up as a result:
 * wasted spend is what the blocked search terms actually cost in the 30 days before they were
 * blocked, in the campaigns where they were blocked and made no sale; keyword sales are what those keywords have actually sold since. A card with
 * nothing to show says "Nothing yet" rather than a reassuring zero.
 */

interface Outcomes {
  currency: string;
  wasted_spend_stopped: { amount: number; terms: number };
  /** `blocked_reason`: why nothing could be added lately (winners only in automatic campaigns). */
  keywords_found: { count: number; sales_since: number; orders_since: number; blocked_reason?: string | null };
  bids: { lowered: number; raised: number; avg_cut_pct: number | null };
  performance: {
    available: boolean;
    reason?: string;
    available_on?: string;
    before?: { acos: number | null; sales: number };
    after?: { acos: number | null; sales: number };
  } | null;
}


const Card = ({ emoji, title, value, text, empty }: { emoji: string; title: string; value: string; text: string; empty?: boolean }) => (
  <div className={`rounded border px-4 py-4 flex-grow-1 ${empty ? "border-dashed border-gray-300" : "border-gray-300"}`} style={{ minWidth: 220, flexBasis: 220 }}>
    {/* Emoji and title on one line, so the four cards line up. */}
    <div className="d-flex align-items-center gap-2 mb-2" style={{ minHeight: 32 }}>
      <span className="fs-3 lh-1 flex-shrink-0" aria-hidden>{emoji}</span>
      <span className="text-muted fs-7 fw-semibold lh-sm">{title}</span>
    </div>
    <div className={`fs-2 fw-bold ${empty ? "text-muted" : "text-success"}`}>{value}</div>
    <div className="text-gray-700 fs-7 mt-1">{text}</div>
  </div>
);

export default function OutcomeCards({ marketplaceId, refreshKey }: { marketplaceId: string | null; refreshKey: number }) {
  const [o, setO] = useState<Outcomes | null>(null);

  useEffect(() => {
    if (!marketplaceId) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("autopilot/outcomes", { marketplace_id: marketplaceId }, true);
      if (live) setO(res.status ? ((res.data as any)?.data ?? null) : null);
    })();
    return () => { live = false; };
  }, [marketplaceId, refreshKey]);

  if (!marketplaceId) return null;
  if (!o) return <Skeleton active paragraph={{ rows: 3 }} />;

  const c = o.currency;
  const perf = o.performance;
  const acosBefore = perf?.before?.acos ?? null;
  const acosAfter = perf?.after?.acos ?? null;
  const acosBetter = perf?.available && acosBefore != null && acosAfter != null && acosAfter < acosBefore;

  return (
    <div className="d-flex flex-wrap gap-3">
      <Card
        emoji="💰"
        title="Wasted spend stopped"
        empty={!o.wasted_spend_stopped.terms}
        value={o.wasted_spend_stopped.terms ? money(o.wasted_spend_stopped.amount, c) : "Nothing yet"}
        text={o.wasted_spend_stopped.terms
          ? `What the ${o.wasted_spend_stopped.terms} blocked search term(s) cost in the month before, in the campaigns where they made no sale.`
          : "When a search term keeps costing money without sales, it gets blocked here."}
      />
      <Card
        emoji="🌱"
        title="New keywords found"
        empty={!o.keywords_found.count}
        value={o.keywords_found.count ? `${o.keywords_found.count}` : "Nothing yet"}
        text={o.keywords_found.count
          ? `They have brought ${money(o.keywords_found.sales_since, c)} in sales (${o.keywords_found.orders_since} orders) since they were added.`
            + (o.keywords_found.blocked_reason ? ` ${o.keywords_found.blocked_reason}` : "")
          : (o.keywords_found.blocked_reason || "Search terms that sell well get added as keywords of their own.")}
      />
      <Card
        emoji="✂️"
        title="Bids on losing keywords lowered"
        empty={!o.bids.lowered}
        value={o.bids.lowered ? `${o.bids.lowered}` : "Nothing yet"}
        text={o.bids.lowered
          ? `In the last 30 days${o.bids.avg_cut_pct != null ? `, by ${o.bids.avg_cut_pct}% on average` : ""}. ${o.bids.raised} bid(s) on winners were raised.`
          : "Keywords that cost too much per sale get a lower bid."}
      />
      <Card
        emoji="📉"
        title="ACoS since automation started"
        empty={!perf?.available}
        value={perf?.available && acosBefore != null && acosAfter != null ? `${acosBefore}% → ${acosAfter}%` : "Not yet"}
        text={perf?.available
          ? (acosBetter ? "Lower is better, your ads now cost less per sale." : "Other things also move ACoS (prices, season, stock). See the weekly results below.")
          : (perf?.available_on ? `There will be enough days to compare on ${perf.available_on}.` : (perf?.reason ?? "We need a few weeks of changes to compare."))}
      />
    </div>
  );
}

import { Skeleton } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { dateTimeText, useAiSummary } from "./use-ai-summary";

/**
 * "What the AI has done for you", since it started: money not wasted, keywords it found, ACoS
 * before and after, how many of its decisions worked.
 *
 * Every figure is read from the account's own data. Two rules shape the copy:
 *  - The success rate stays hidden until enough results are in (the server sends `min_needed`);
 *    until then the card shows progress toward it, never a number that one lucky result made.
 *  - The before/after block says plainly that other things move ACoS too. Taking full credit is
 *    believed until the first bad month, and never again.
 */

interface Perf {
  spend: number; sales: number; orders: number; clicks: number; acos: number | null; roas: number | null;
}
interface Scoreboard {
  currency: string;
  saved: { amount: number; terms: number };
  found: { count: number; sales_since: number };
  performance: {
    available: boolean; reason?: string; available_on?: string; days_compared?: number;
    before?: Perf; after?: Perf; change?: { acos: number | null; sales: number | null };
  } | null;
  checks: number;
  decisions: number;
  success: { worked: number; flat: number; worse: number; total: number; rate: number | null; min_needed: number };
  since: number | null;
}

const money = (cur: string, n: number) => `${cur}${Math.round(n).toLocaleString("en-US")}`;

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone: string }) {
  return (
    <div className={`rounded px-5 py-4 bg-light-${tone} flex-grow-1`} style={{ minWidth: 190 }}>
      <div className="fs-7 text-gray-700 mb-2">{label}</div>
      <div className="fs-2x fw-bold text-gray-900 lh-1">{value}</div>
      {sub && <div className="fs-8 text-gray-600 mt-2">{sub}</div>}
    </div>
  );
}

/** Two bars, before and after, scaled to the larger so the difference is honest. */
function Compare({ label, before, after, fmt, lowerIsBetter }: {
  label: string; before: number | null; after: number | null; fmt: (n: number) => string; lowerIsBetter: boolean;
}) {
  if (before == null || after == null) return null;
  const max = Math.max(before, after, 1e-9);
  const better = lowerIsBetter ? after < before : after > before;
  const bar = (v: number, color: string) => (
    <div className="d-flex align-items-center gap-3 mb-2">
      <div style={{ width: `${Math.max((v / max) * 100, 3)}%`, height: 14, background: color, borderRadius: 4, transition: "width .4s" }} />
      <span className="fs-7 fw-semibold text-gray-800">{fmt(v)}</span>
    </div>
  );
  return (
    <div className="flex-grow-1" style={{ minWidth: 240 }}>
      <div className="fs-7 text-gray-700 mb-2">{label}</div>
      <div className="fs-8 text-muted mb-1">Before the AI</div>
      {bar(before, "#99a1b7")}
      <div className="fs-8 text-muted mb-1">Since the AI started</div>
      {bar(after, better ? "#17c653" : "#f6c000")}
    </div>
  );
}

export default function AiScoreboard({ marketplaceId, refreshKey = 0 }: { marketplaceId: string | null | undefined; refreshKey?: number }) {
  const { summary } = useAiSummary(marketplaceId, refreshKey);
  const [data, setData] = useState<Scoreboard | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!marketplaceId || !summary?.active) return;
    let live = true;
    setLoading(true);
    (async () => {
      const res = await httpClient.get<any>("ai-activity/scoreboard", { marketplace_id: marketplaceId }, true);
      if (!live) return;
      setData(res.status ? ((res.data as any)?.data ?? null) : null);
      setLoading(false);
    })();
    return () => { live = false; };
  }, [marketplaceId, summary?.active, refreshKey]);

  if (!marketplaceId || !summary?.active) return null;
  if (loading && !data) return <div className="card mb-6"><div className="card-body"><Skeleton active paragraph={{ rows: 3 }} /></div></div>;
  if (!data) return null;

  const cur = data.currency;
  const s = data.success;
  const perf = data.performance;
  const pa = perf?.available ? perf : null;

  return (
    <div className="card mb-6">
      <div className="card-header border-0 pt-5 flex-wrap gap-2">
        <h3 className="card-title fw-bold m-0">What the AI has done for you</h3>
        {data.since && <span className="text-muted fs-7">Since {dateTimeText(data.since)}</span>}
      </div>
      <div className="card-body pt-2">
        <div className="d-flex flex-wrap gap-3 mb-5">
          <Stat
            tone="success" label="Wasted spend stopped" value={money(cur, data.saved.amount)}
            sub={data.saved.terms > 0 ? `from ${data.saved.terms} search ${data.saved.terms === 1 ? "term" : "terms"} that spent without selling` : "No search terms blocked yet"}
          />
          <Stat
            tone="primary" label="Sales from keywords the AI found" value={money(cur, data.found.sales_since)}
            sub={data.found.count > 0 ? `${data.found.count} new ${data.found.count === 1 ? "keyword" : "keywords"} added` : "No new keywords added yet"}
          />
          <Stat
            tone="warning" label="AI checks · bid changes" value={`${data.checks.toLocaleString("en-US")} · ${data.decisions.toLocaleString("en-US")}`}
            sub="every 48 hours, reported even when nothing needed changing"
          />
          <Stat
            tone="success" label="Changes that worked"
            value={s.rate != null ? `${s.rate}%` : "Building…"}
            sub={s.rate != null
              ? `${s.worked} of ${s.total} judged changes improved ACoS or sales`
              : `${s.total} of ${s.min_needed} results in. The rate shows once there are enough to mean something`}
          />
        </div>

        {pa ? (
          <>
            <div className="fs-6 fw-bold text-gray-900 mb-3">
              Before and after the AI started ({pa.days_compared} days each side)
            </div>
            <div className="d-flex flex-wrap gap-6">
              <Compare label="ACoS" before={pa.before?.acos ?? null} after={pa.after?.acos ?? null} fmt={(n) => `${n}%`} lowerIsBetter />
              <Compare label="Sales" before={pa.before?.sales ?? null} after={pa.after?.sales ?? null} fmt={(n) => money(cur, n)} lowerIsBetter={false} />
            </div>
            <div className="text-muted fs-8 mt-3">
              Season, competitors and your own changes also move these numbers, so this shows what happened alongside the AI, not all of it caused by the AI.
            </div>
          </>
        ) : (
          <div className="text-muted fs-7">
            {perf?.reason ?? "The before/after comparison appears once the AI has made changes and there are enough days of data."}
            {perf?.available_on && <> Ready on {perf.available_on}.</>}
          </div>
        )}
      </div>
    </div>
  );
}

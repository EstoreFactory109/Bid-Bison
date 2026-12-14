import { Skeleton } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { dateTimeText, useAiSummary } from "./use-ai-summary";
import { Stat } from "./check-report-card";
import AiComparisonSetting from "./ai-comparison-setting";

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
  success: { worked: number; flat: number; worse: number; too_few?: number; total: number; rate: number | null; min_needed: number };
  since: number | null;
}

const money = (cur: string, n: number) => `${cur}${Math.round(n).toLocaleString("en-US")}`;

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

export default function AiScoreboard({
  marketplaceId, refreshKey = 0, embedded = false,
}: { marketplaceId: string | null | undefined; refreshKey?: number; embedded?: boolean }) {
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
  if (loading && !data) {
    return embedded ? <Skeleton active paragraph={{ rows: 3 }} /> : <div className="card mb-6"><div className="card-body"><Skeleton active paragraph={{ rows: 3 }} /></div></div>;
  }
  if (!data) return null;

  const cur = data.currency;
  const s = data.success;
  const perf = data.performance;
  const pa = perf?.available ? perf : null;

  const body = (
    <>
      <div className="d-flex flex-wrap gap-3 mb-5">
        <Stat
          accent="success" label="Wasted spend stopped" count={money(cur, data.saved.amount)}
          sub={data.saved.terms > 0 ? `${data.saved.terms} search ${data.saved.terms === 1 ? "term" : "terms"} blocked` : "None blocked yet"}
        />
        <Stat
          accent="primary" label="Sales from keywords it found" count={money(cur, data.found.sales_since)}
          sub={data.found.count > 0 ? `${data.found.count} ${data.found.count === 1 ? "keyword" : "keywords"} added` : "None added yet"}
        />
        <Stat
          accent="muted" label="Checks · bid changes" count={`${data.checks.toLocaleString("en-US")} · ${data.decisions.toLocaleString("en-US")}`}
          sub="One check every 48 hours"
        />
        <Stat
          accent="success" label="Changes that worked" count={s.rate != null ? `${s.rate}%` : "-"}
          sub={(s.rate != null ? `${s.worked} of ${s.total} judged` : `${s.total} of ${s.min_needed} results in`)
            + ((s.too_few ?? 0) > 0 ? `, ${s.too_few} inconclusive (too little data or not caused by the bid)` : "")}
        />
      </div>

      {pa ? (
        <>
          <div className="fs-6 fw-semibold text-gray-800 mb-3">
            Before vs since the AI started <span className="text-muted fw-normal">({pa.days_compared} days each)</span>
          </div>
          <div className="d-flex flex-wrap gap-8">
            <Compare label="ACoS" before={pa.before?.acos ?? null} after={pa.after?.acos ?? null} fmt={(n) => `${n}%`} lowerIsBetter />
            <Compare label="Sales" before={pa.before?.sales ?? null} after={pa.after?.sales ?? null} fmt={(n) => money(cur, n)} lowerIsBetter={false} />
          </div>
          <div className="text-muted fs-8 mt-3">
            Season, competitors and your own changes also move these numbers, so not all of this is the AI's doing.
          </div>
        </>
      ) : (
        <div className="text-muted fs-7">
          {perf?.reason ?? "The before/after comparison appears once the AI has made changes and there are enough days of data."}
          {perf?.available_on && <> Ready on {perf.available_on}.</>}
        </div>
      )}
      <AiComparisonSetting marketplaceId={marketplaceId} />
    </>
  );

  if (embedded) return body;

  return (
    <div className="card mb-6">
      <div className="card-header border-0 pt-5 flex-wrap gap-2">
        <h3 className="card-title fw-bold m-0">What the AI has done for you</h3>
        {data.since && <span className="text-muted fs-7">Since {dateTimeText(data.since)}</span>}
      </div>
      <div className="card-body pt-2">{body}</div>
    </div>
  );
}

import { Button, Skeleton, Tooltip } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined } from "@ant-design/icons";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { httpClient } from "../../../../core/api/httpClient";
import { describe, type HistoryItem } from "../../history/lib/describe";

/**
 * "How is this strategy doing?" — opened under a strategy's row on the AI Strategies page.
 *
 * Four plain blocks, in the order a seller asks:
 *   1. How it's doing now      the strategy's campaigns together, last 30 days, with arrows
 *   2. Since you applied it    the same number of days before and after
 *   3. What it changed         bids up / down, pauses, keywords — and the latest few
 *   4. Products in it          what is being advertised, by name
 */

interface Totals { spend: number; sales: number; orders: number; clicks: number; acos: number | null; roas: number | null }
interface Insights {
  currency: string;
  campaigns: number;
  target_acos: number | null;
  data_through: string | null;
  kpis: { last_30: Totals; prev_30: Totals | null };
  compare: {
    available: boolean; days: number; applied_on: string; available_on: string | null;
    before_totals: Totals | null; after_totals: Totals | null; not_enough_history?: boolean;
  };
  changes: {
    total: number; bids_raised: number; bids_lowered: number; avg_raise_pct: number | null; avg_cut_pct: number | null;
    budgets: number; paused: number; resumed: number; keywords_added: number; terms_blocked: number;
    first_at: number | null; last_at: number | null; recent: HistoryItem[]; from_old_log: boolean;
  };
  products: { total: number; items: Array<{ asin: string; title: string | null; image_url: string | null }> };
}

const money = (n: number, c: string): string =>
  `${c}${n.toLocaleString(undefined, { maximumFractionDigits: n < 100 ? 2 : 0 })}`;
const date = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const when = (unix: number | null): string => {
  if (!unix) return "never";
  const days = Math.floor((Date.now() / 1000 - unix) / 86_400);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};

function pct(now: number | null, before: number | null): number | null {
  if (now == null || before == null || before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 100);
}

/** An arrow coloured by what is good for the seller, not by the direction of the number. */
const Change = ({ p, goodWhenUp }: { p: number | null; goodWhenUp: boolean | null }) => {
  if (p == null || p === 0) return null;
  const up = p > 0;
  const tone = goodWhenUp == null ? "text-gray-600" : up === goodWhenUp ? "text-success" : "text-danger";
  return <span className={`${tone} fs-8 ms-1`}>{up ? <ArrowUpOutlined /> : <ArrowDownOutlined />}{Math.abs(p)}%</span>;
};

const Block = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="mb-5">
    <div className="text-uppercase text-muted fw-bold fs-8 mb-2">{title}</div>
    {children}
  </div>
);

export default function StrategyInsights({ strategyId, name }: { strategyId: number; name: string }) {
  const [data, setData] = useState<Insights | null>(null);
  const [failed, setFailed] = useState(false);
  const [allProducts, setAllProducts] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const res = await httpClient.get<any>(`rule-presets/${strategyId}/insights`, {}, true);
      if (!live) return;
      if (res.status) setData((res.data as any)?.data ?? null);
      else setFailed(true);
    })();
    return () => { live = false; };
  }, [strategyId]);

  if (failed) return <div className="text-muted px-4 py-3">Could not load this strategy's results. Please try again.</div>;
  if (!data) return <div className="px-4 py-3"><Skeleton active paragraph={{ rows: 4 }} /></div>;

  const c = data.currency;
  const now = data.kpis.last_30;
  // Null when the account has too little history before these 30 days: no arrows then,
  // rather than "+585%" against the five days that happen to exist.
  const before: Totals | null = data.kpis.prev_30;
  const p = (a: number | null, b: number | null | undefined): number | null => (before ? pct(a, b ?? null) : null);
  const ch = data.changes;
  const cmp = data.compare;
  const goalMet = data.target_acos != null && now.acos != null ? now.acos <= data.target_acos : null;
  const products = allProducts ? data.products.items : data.products.items.slice(0, 8);

  return (
    <div className="px-4 py-4 bg-light rounded">
      <Block title={`How it's doing — last 30 days, ${data.campaigns} campaign(s) together`}>
        <div className="d-flex flex-wrap gap-5 fs-6">
          <span>Spend <b>{money(now.spend, c)}</b><Change p={p(now.spend, before?.spend)} goodWhenUp={null} /></span>
          <span>Sales <b>{money(now.sales, c)}</b><Change p={p(now.sales, before?.sales)} goodWhenUp /></span>
          <Tooltip title="Ad spend ÷ ad sales. Lower is better.">
            <span>
              ACoS <b className={goalMet == null ? "" : goalMet ? "text-success" : "text-danger"}>{now.acos != null ? `${now.acos}%` : "—"}</b>
              {data.target_acos != null && <span className="text-muted fs-8"> (goal {data.target_acos}%{goalMet ? " ✓" : ""})</span>}
              <Change p={p(now.acos, before?.acos)} goodWhenUp={false} />
            </span>
          </Tooltip>
          <span>ROAS <b>{now.roas != null ? `${now.roas}×` : "—"}</b><Change p={p(now.roas, before?.roas)} goodWhenUp /></span>
          <span>Orders <b>{now.orders.toLocaleString()}</b><Change p={p(now.orders, before?.orders)} goodWhenUp /></span>
        </div>
        <div className="text-muted fs-8 mt-1">
          {before
            ? "Arrows compare with the 30 days before."
            : "Not enough history before these 30 days to compare yet."}
          {data.data_through && <> · Data up to {date(data.data_through)} (Amazon's reports arrive about a day late).</>}
        </div>
      </Block>

      <Block title={`Since you applied it (${date(cmp.applied_on)})`}>
        {cmp.available && cmp.before_totals && cmp.after_totals ? (
          <div className="fs-6">
            <span className="me-5">
              ACoS <b>{cmp.before_totals.acos ?? "—"}%</b> → <b className={(cmp.after_totals.acos ?? 0) <= (cmp.before_totals.acos ?? 0) ? "text-success" : "text-danger"}>{cmp.after_totals.acos ?? "—"}%</b>
            </span>
            <span className="me-5">Sales <b>{money(cmp.before_totals.sales, c)}</b> → <b>{money(cmp.after_totals.sales, c)}</b></span>
            <span>Spend <b>{money(cmp.before_totals.spend, c)}</b> → <b>{money(cmp.after_totals.spend, c)}</b></span>
            <div className="text-muted fs-8 mt-1">{cmp.days} days before it started, against {cmp.days} days after.</div>
          </div>
        ) : (
          <div className="text-muted fs-7">
            {cmp.not_enough_history
              ? "Your account's data does not go back far enough before this strategy started to compare fairly."
              : <>It needs a week of results to compare.{cmp.available_on ? ` Check back on ${date(cmp.available_on)}.` : ""}</>}
          </div>
        )}
      </Block>

      <Block title="What it changed">
        {ch.total === 0 ? (
          <div className="text-muted fs-7">Nothing yet. It changes bids when a keyword has enough clicks to judge.</div>
        ) : (
          <>
            <div className="d-flex flex-wrap gap-4 fs-6">
              {ch.bids_raised > 0 && <span className="text-success">⬆ <b>{ch.bids_raised}</b> bids raised{ch.avg_raise_pct != null ? ` (avg +${ch.avg_raise_pct}%)` : ""}</span>}
              {ch.bids_lowered > 0 && <span className="text-warning">⬇ <b>{ch.bids_lowered}</b> bids lowered{ch.avg_cut_pct != null ? ` (avg −${ch.avg_cut_pct}%)` : ""}</span>}
              {ch.paused > 0 && <span>⏸ <b>{ch.paused}</b> paused</span>}
              {ch.resumed > 0 && <span>▶ <b>{ch.resumed}</b> switched back on</span>}
              {ch.budgets > 0 && <span>💷 <b>{ch.budgets}</b> budgets changed</span>}
              {ch.keywords_added > 0 && <span>➕ <b>{ch.keywords_added}</b> keywords added</span>}
              {ch.terms_blocked > 0 && <span>🚫 <b>{ch.terms_blocked}</b> search terms blocked</span>}
              <span className="text-muted">· last change {when(ch.last_at)}</span>
            </div>
            {ch.from_old_log && <div className="text-muted fs-8 mt-1">Counted from the last 60 days of the automation log.</div>}
            {ch.recent.length > 0 && (
              <ul className="mt-2 mb-1 ps-5 fs-7">
                {ch.recent.map((r) => {
                  const d = describe(r, c);
                  return (
                    <li key={r.id}>
                      {d.title}{d.fromTo && <> <span className="text-muted">{d.fromTo.from}</span> → <b>{d.fromTo.to}</b></>}
                    </li>
                  );
                })}
              </ul>
            )}
            <Link to={`/history?rule=${strategyId}&rule_name=${encodeURIComponent(name)}`} className="fw-semibold fs-7">
              See every change it made, and undo any of them →
            </Link>
          </>
        )}
      </Block>

      <Block title={`Products in this strategy (${data.products.total})`}>
        {data.products.total === 0 ? (
          <div className="text-muted fs-7">No products found in these campaigns yet — the product report may not have synced.</div>
        ) : (
          <>
            <div className="d-flex flex-wrap gap-3">
              {products.map((p) => (
                <div key={p.asin} className="d-flex align-items-center gap-2 border border-gray-300 rounded bg-body px-2 py-1" style={{ maxWidth: 320 }}>
                  {p.image_url
                    ? <img src={p.image_url} alt="" width={32} height={32} style={{ objectFit: "contain" }} loading="lazy" />
                    : <span className="d-inline-block bg-light rounded" style={{ width: 32, height: 32 }} />}
                  <div style={{ minWidth: 0 }}>
                    <div className="fs-7 fw-semibold text-truncate" title={p.title ?? p.asin}>{p.title ?? "Name not synced yet"}</div>
                    <div className="text-muted fs-8">{p.asin}</div>
                  </div>
                </div>
              ))}
            </div>
            {data.products.items.length > 8 && (
              <Button type="link" size="small" className="px-0 mt-1" onClick={() => setAllProducts((v) => !v)}>
                {allProducts ? "Show fewer" : `Show all ${data.products.items.length}`}
              </Button>
            )}
            {data.products.total > data.products.items.length && (
              <div className="text-muted fs-8">Showing the first {data.products.items.length} of {data.products.total}.</div>
            )}
          </>
        )}
      </Block>
    </div>
  );
}

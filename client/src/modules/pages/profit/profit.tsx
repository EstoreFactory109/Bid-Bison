/**
 * Profit after ads (Aakaar list #56-59): store sales minus the seller's unit costs, ad spend and
 * (when a fee % is given) an estimate of Amazon's fees, per product and for the account, against
 * the period before. Products with sales but no unit cost show no profit and are listed; the
 * account profit appears once every selling product has a cost. Costs are entered in CostEditor.
 */
import { Alert, Button, Image, InputNumber, Segmented, Select, Spin, Table, Tag, Tooltip } from "antd";
import dayjs from "dayjs";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { GlobalContext } from "../../../commonContext";
import { GetMarketplaceDropdown, GetMarketplaceList, getPreferredMarketplaceId } from "../../../config";
import CostEditor from "./lib/cost-editor";

interface Totals {
  sales: number; units: number; cogs: number; fees: number | null; product_ad_spend: number; other_ad_spend: number;
  profit: number | null; margin_pct: number | null; profit_of_costed_products: number; missing_cogs: number; missing_cogs_sales: number;
  fee_source?: "amazon" | "percent" | null; fees_missing?: number;
}
interface Row {
  asin: string; title: string | null; sku: string | null; image: string | null; units: number; sales: number;
  unit_cost: number | null; cogs: number | null; fees: number | null; ad_spend: number; profit: number | null;
  fee_source?: "amazon" | "percent" | null; fee_per_unit?: number | null; fee_missing?: boolean;
  margin_pct: number | null; missing_cogs: boolean; loses_money_after_ads: boolean | null;
}
interface Report {
  currency: string; period: { from: string; to: string }; compared_with: { from: string; to: string };
  fee_pct: number | null; totals: Totals; previous: Totals; rows: Row[]; notes: string[];
}

type PeriodKey = "this_month" | "last_month" | "30" | "90";
const periodOf = (k: PeriodKey): { start_date: string; end_date: string } => {
  const yesterday = dayjs().subtract(1, "day");
  const fmt = (d: dayjs.Dayjs) => d.format("YYYY-MM-DD");
  if (k === "this_month") {
    // On the 1st, "this month" has no finished day yet: show last month instead.
    const start = yesterday.startOf("month");
    return { start_date: fmt(start), end_date: fmt(yesterday) };
  }
  if (k === "last_month") {
    const last = dayjs().subtract(1, "month");
    return { start_date: fmt(last.startOf("month")), end_date: fmt(last.endOf("month")) };
  }
  return { start_date: fmt(yesterday.subtract(Number(k) - 1, "day")), end_date: fmt(yesterday) };
};

export default function Profit() {
  const contextValue = useContext(GlobalContext) as any;
  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [marketplaceId, setMarketplaceId] = useState<string | null>(null);
  const [period, setPeriod] = useState<PeriodKey>("this_month");
  const [feePct, setFeePct] = useState<number | null>(null);
  const [filter, setFilter] = useState<"all" | "losing" | "missing">("all");
  const [data, setData] = useState<Report | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);

  useEffect(() => {
    (async () => {
      const dropdown = await GetMarketplaceDropdown();
      const list = dropdown?.marketplace_list || [];
      setMarketplaceList(list);
      const preferred = getPreferredMarketplaceId(list);
      setMarketplaceId(preferred);
      if (!preferred) setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  const load = useCallback(async () => {
    if (!marketplaceId) return;
    setLoading(true);
    setError(null);
    const res = await httpClient.get<any>("profit", { marketplace_id: marketplaceId, ...periodOf(period), ...(feePct ? { fee_pct: feePct } : {}) }, true);
    if (res.status) setData(res.data?.data ?? null);
    else setError((res as { message?: string }).message || "The profit report could not be loaded.");
    setLoading(false);
  }, [marketplaceId, period, feePct]);

  useEffect(() => { void load(); }, [load]);

  const money = useCallback((n: number | null | undefined) => (n == null ? "n/a" : `${data?.currency ?? ""}${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`), [data?.currency]);
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => filter === "losing" ? r.loses_money_after_ads : filter === "missing" ? r.missing_cogs && r.sales > 0 : true), [data, filter]);

  const t = data?.totals;
  const p = data?.previous;
  const card = (label: string, value: string, sub?: string, color?: string) => (
    <div className="card p-4" style={{ minWidth: 170, flex: "1 1 170px", background: "var(--color-surface)" }}>
      <div className="text-muted fw-bold" style={{ fontSize: 11 }}>{label}</div>
      <div className="fw-bolder" style={{ fontSize: 20, color }}>{value}</div>
      {sub && <div className="text-muted" style={{ fontSize: 12 }}>{sub}</div>}
    </div>
  );

  return (
    <div className="container-fluid fadeInLeftAllPage">
      <div className="d-flex flex-wrap align-items-end justify-content-between gap-3 mb-5">
        <div>
          <h2 className="mb-1">Profit</h2>
          <div className="text-muted">
            {data ? `${data.period.from} to ${data.period.to}, compared with ${data.compared_with.from} to ${data.compared_with.to}.` : "Sales after product costs and ads."}
          </div>
        </div>
        <div className="d-flex flex-wrap gap-3 align-items-center">
          {marketplaceList.length > 1 && (
            <Select style={{ minWidth: 200 }} value={marketplaceId ?? undefined} onChange={(v) => setMarketplaceId(v)} options={GetMarketplaceList(marketplaceList)} />
          )}
          <Segmented
            value={period} onChange={(v) => setPeriod(v as PeriodKey)}
            options={[{ label: "This month", value: "this_month" }, { label: "Last month", value: "last_month" }, { label: "30 days", value: "30" }, { label: "90 days", value: "90" }]}
          />
          <Tooltip title="Left empty, Amazon's own fee is used for each product (referral, FBA and closing fees, from Amazon's fee estimate at the product's selling price). Type a % only to use your own figure for every product instead.">
            <InputNumber min={1} max={60} placeholder="Amazon's" value={feePct} onChange={(v) => setFeePct(v == null ? null : Number(v))} addonBefore="Fee % override" addonAfter="%" style={{ width: 240 }} />
          </Tooltip>
          <Button type="primary" onClick={() => setEditorOpen(true)} disabled={!marketplaceId}>Enter product costs</Button>
        </div>
      </div>

      {error && <Alert className="mb-4" type="error" showIcon message={error} />}
      {loading && !data && <div className="text-center py-10"><Spin /></div>}

      {data && t && p && (
        <Spin spinning={loading}>
          <div className="d-flex flex-wrap gap-4 mb-4">
            {card("STORE SALES", money(t.sales), `before ${money(p.sales)}`)}
            {card("COST OF GOODS", money(t.cogs), t.missing_cogs ? `${t.missing_cogs} products have no cost` : "every selling product has a cost")}
            {card("AD SPEND", money(t.product_ad_spend + t.other_ad_spend), `${money(t.other_ad_spend)} not split by product`)}
            {card(
              "AMAZON FEES",
              t.fees == null ? "Not available" : money(t.fees),
              t.fee_source === "percent"
                ? `your ${data.fee_pct}% of sales`
                : t.fee_source === "amazon"
                ? `from Amazon, per product${t.fees_missing ? ` (${t.fees_missing} not read yet)` : ""}`
                : "Amazon could not be asked; type a fee % at the top",
            )}
            {card(
              "PROFIT AFTER ADS",
              t.profit == null ? (t.cogs === 0 ? "Needs product costs" : "Some costs missing") : money(t.profit),
              t.profit == null
                ? (t.cogs === 0
                  ? `enter the cost of ${t.missing_cogs} selling product${t.missing_cogs === 1 ? "" : "s"}`
                  : `${money(t.profit_of_costed_products)} on the products with a cost; ${t.missing_cogs} still missing`)
                : `${t.margin_pct}% margin, before ${p.profit == null ? "n/a" : money(p.profit)}`,
              t.profit != null && t.profit < 0 ? "#b91c1c" : undefined,
            )}
          </div>
          {t.cogs === 0 && t.missing_cogs > 0 && (
            <Alert
              className="mb-3" type="info" showIcon
              message="How profit is worked out"
              description={
                <div>
                  <div>Profit = sales - what the products cost you - ad spend - Amazon fees.</div>
                  <ol className="mb-2 mt-2 ps-4">
                    <li><b>Product costs:</b> enter what one unit costs you (buying it, shipping it to Amazon, prep). Bid Bison cannot read this from Amazon. Type them in, or paste a list of ASIN and cost.</li>
                    <li><b>Amazon fees:</b> taken from Amazon for each product (referral, FBA and closing fees). Nothing to enter; type a % at the top right only to use your own figure instead.</li>
                  </ol>
                  <div>Sales and ad spend come from Amazon. Until a product has a cost, its profit shows "n/a".</div>
                </div>
              }
              action={<Button type="primary" onClick={() => setEditorOpen(true)}>Enter product costs</Button>}
            />
          )}
          {data.notes.map((n) => <Alert key={n} className="mb-2" type="info" showIcon message={n} />)}
          <div className="d-flex align-items-center justify-content-between mt-4 mb-3">
            <Segmented
              value={filter} onChange={(v) => setFilter(v as typeof filter)}
              options={[
                { label: "All products", value: "all" },
                { label: `Losing money (${data.rows.filter((r) => r.loses_money_after_ads).length})`, value: "losing" },
                { label: `Missing cost (${data.rows.filter((r) => r.missing_cogs && r.sales > 0).length})`, value: "missing" },
              ]}
            />
          </div>
          <Table<Row>
            rowKey="asin" dataSource={rows} pagination={{ pageSize: 25, hideOnSinglePage: true }} scroll={{ x: 1000 }}
            columns={[
              {
                title: "Product", fixed: "left", width: 320,
                render: (_, r) => (
                  <div className="d-flex align-items-center gap-3">
                    {r.image ? <Image src={r.image} width={36} height={36} preview={false} style={{ objectFit: "contain" }} /> : <div style={{ width: 36 }} />}
                    <div style={{ minWidth: 0 }}>
                      <div className="text-truncate" style={{ maxWidth: 260 }} title={r.title ?? ""}>{r.title ?? r.asin}</div>
                      <div className="text-muted" style={{ fontSize: 12 }}>{r.asin}{r.sku ? ` · ${r.sku}` : ""}</div>
                    </div>
                  </div>
                ),
              },
              { title: "Units", dataIndex: "units", align: "right", sorter: (a, b) => a.units - b.units },
              { title: "Sales", align: "right", sorter: (a, b) => a.sales - b.sales, render: (_, r) => money(r.sales) },
              { title: "Unit cost", align: "right", render: (_, r) => (r.missing_cogs ? <Tag color="orange">Not set</Tag> : money(r.unit_cost)) },
              { title: "Cost of goods", align: "right", render: (_, r) => money(r.cogs) },
              { title: "SP ad spend", align: "right", sorter: (a, b) => a.ad_spend - b.ad_spend, render: (_, r) => money(r.ad_spend) },
              ...(t.fees != null ? [{
                title: "Amazon fees", align: "right" as const,
                render: (_: unknown, r: Row) => (r.fee_missing
                  ? <Tooltip title="Amazon has not answered for this product yet. Open the page again in a minute."><span className="text-muted">not read yet</span></Tooltip>
                  : r.fee_source === "amazon" && r.fee_per_unit != null
                  ? <Tooltip title={`Amazon's fee ${money(r.fee_per_unit)} per unit x ${r.units} units`}><span>{money(r.fees)}</span></Tooltip>
                  : money(r.fees)),
              }] : []),
              {
                title: "Profit", align: "right", sorter: (a, b) => (a.profit ?? -Infinity) - (b.profit ?? -Infinity),
                render: (_, r) => (r.profit == null ? <span className="text-muted">n/a</span> : <span style={{ color: r.profit < 0 ? "#b91c1c" : "#15803d", fontWeight: 600 }}>{money(r.profit)}</span>),
              },
              { title: "Margin", align: "right", render: (_, r) => (r.margin_pct == null ? "n/a" : `${r.margin_pct}%`) },
            ]}
          />
        </Spin>
      )}

      <CostEditor open={editorOpen} marketplaceId={marketplaceId} onClose={() => setEditorOpen(false)} onSaved={() => void load()} />
    </div>
  );
}

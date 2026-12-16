/**
 * "All Clients": every client of the agency and each of their marketplaces in one table, ad spend,
 * sales and ACoS against the earlier period, and what needs attention (a connection to reconnect,
 * reports that stopped, spend that dropped, ACoS that got worse). Read only. To work inside a
 * client, use Manage Clients.
 */
import { Alert, Segmented, Spin, Table, Tag } from "antd";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { withAgencyToken } from "../../../core/auth/tokenStorage";
import AskClients from "./lib/ask-clients";

interface Kpi { spend: number; sales: number; orders: number; acos: number | null }
interface Attention { kind: string; severity: "high" | "medium"; text: string }
interface MarketRow {
  marketplace_id: string; marketplace: string; currency: string; now: Kpi; prior: Kpi;
  newest_report_day: string | null; attention: Attention[]; error?: string;
}
interface ClientRow {
  client_id: number; name: string; email: string; autopilot_status: string | null;
  markets: MarketRow[]; attention_count: number; error?: string;
}
interface Overview {
  period: { from: string; to: string }; prior_period: { from: string; to: string };
  totals_usd: { now: Kpi; prior: Kpi };
  clients_total: number; clients_needing_attention: number; clients: ClientRow[];
}

const money = (n: number, currency: string): string => {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
  } catch {
    return `${Math.round(n)}`;
  }
};
const pct = (n: number | null): string => (n == null ? "n/a" : `${n}%`);

/** ACoS is better when lower: colour the change. */
const AcosChange = ({ now, prior }: { now: number | null; prior: number | null }) => {
  if (now == null || prior == null) return <span>{pct(now)}</span>;
  const worse = now > prior;
  return <span>{pct(now)} <small style={{ color: worse ? "#b91c1c" : "#15803d" }}>(before {pct(prior)})</small></span>;
};

const AUTOPILOT_LABEL: Record<string, string> = { auto: "Autopilot: on", suggest: "Autopilot: asks first", paused: "Autopilot: paused" };

export default function AgencyOverview() {
  const [days, setDays] = useState<number>(30);
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  // The server answers { pending: true } while it reads every client (minutes for a big agency);
  // the page asks again until the overview is ready. A newer request (period change, leaving
  // the page) stops the older one's polling.
  const seq = useRef(0);
  const load = useCallback(async (d: number) => {
    const mine = ++seq.current;
    setLoading(true);
    setFailed(false);
    for (let attempt = 0; attempt < 60; attempt++) {
      // The agency's own token: the session otherwise sends its selected client's token, which
      // the server refuses here (only an agency has "all clients").
      const res = await withAgencyToken(() => httpClient.get<any>("agency/overview", { days: d }, true));
      if (mine !== seq.current) return;
      const body = res.status ? res.data?.data : null;
      if (body?.pending) { await new Promise((r) => setTimeout(r, 5000)); if (mine !== seq.current) return; continue; }
      if (body) setData(body);
      else setFailed(true);
      setLoading(false);
      return;
    }
    setFailed(true);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load(days);
    return () => { seq.current++; };
  }, [days, load]);

  const t = data?.totals_usd;
  const card = (label: string, value: string, sub: string) => (
    <div className="card p-4" style={{ minWidth: 190, background: "var(--color-surface)" }}>
      <div className="text-muted fw-bold" style={{ fontSize: 11 }}>{label}</div>
      <div className="fw-bolder" style={{ fontSize: 22 }}>{value}</div>
      <div className="text-muted" style={{ fontSize: 12 }}>{sub}</div>
    </div>
  );

  return (
    <div className="container-fluid fadeInLeftAllPage">
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mb-5">
        <div>
          <h2 className="mb-1">All Clients</h2>
          <div className="text-muted">
            {data ? `${data.period.from} to ${data.period.to}, compared with ${data.prior_period.from} to ${data.prior_period.to}. Totals in USD.` : "Every client in one view."}
          </div>
        </div>
        <Segmented
          value={days}
          onChange={(v) => setDays(Number(v))}
          options={[{ label: "30 days", value: 30 }, { label: "60 days", value: 60 }, { label: "90 days", value: 90 }]}
        />
      </div>

      {failed && <Alert className="mb-4" type="error" showIcon message="The overview could not be loaded. Please try again." />}
      {loading && !data && <div className="text-center py-10"><Spin /><div className="text-muted mt-3">Reading every client. The first load can take a few minutes for many clients; this page updates by itself.</div></div>}

      {data && (
        <Spin spinning={loading}>
          <div className="d-flex flex-wrap gap-4 mb-5">
            {card("AD SPEND", money(t!.now.spend, "USD"), `before ${money(t!.prior.spend, "USD")}`)}
            {card("AD SALES", money(t!.now.sales, "USD"), `before ${money(t!.prior.sales, "USD")}`)}
            {card("ACOS", pct(t!.now.acos), `before ${pct(t!.prior.acos)}`)}
            {card("NEED ATTENTION", `${data.clients_needing_attention} of ${data.clients_total}`, "clients")}
          </div>
          <AskClients days={days} />
          <Table<ClientRow>
            rowKey="client_id"
            pagination={{ pageSize: 25, hideOnSinglePage: true }}
            dataSource={data.clients}
            expandable={{
              rowExpandable: (c) => c.markets.length > 0 || !!c.error,
              expandedRowRender: (c) => c.error
                ? <span className="text-muted">This client could not be read.</span>
                : (
                  <Table<MarketRow>
                    size="small" rowKey="marketplace_id" pagination={false} dataSource={c.markets}
                    columns={[
                      { title: "Marketplace", dataIndex: "marketplace" },
                      { title: "Spend", align: "right", render: (_, m) => (m.error ? "n/a" : money(m.now.spend, m.currency)) },
                      { title: "Sales", align: "right", render: (_, m) => (m.error ? "n/a" : money(m.now.sales, m.currency)) },
                      { title: "ACoS", align: "right", render: (_, m) => (m.error ? "n/a" : <AcosChange now={m.now.acos} prior={m.prior.acos} />) },
                      { title: "Newest report", dataIndex: "newest_report_day", render: (v) => v ?? "none" },
                      {
                        title: "Needs attention",
                        render: (_, m) => (m.error ? <Tag>could not be read</Tag>
                          : m.attention.length ? m.attention.map((a) => <div key={a.kind}><Tag color={a.severity === "high" ? "red" : "orange"}>{a.severity}</Tag>{a.text}</div>) : <span className="text-muted">Nothing</span>),
                      },
                    ]}
                  />
                ),
            }}
            columns={[
              { title: "Client", render: (_, c) => <div><div className="fw-bold">{c.name}</div><div className="text-muted" style={{ fontSize: 12 }}>{c.email}</div></div> },
              { title: "Marketplaces", align: "right", render: (_, c) => c.markets.length },
              {
                title: "Autopilot",
                render: (_, c) => (c.autopilot_status ? <Tag color={c.autopilot_status === "paused" ? "orange" : "green"}>{AUTOPILOT_LABEL[c.autopilot_status] ?? c.autopilot_status}</Tag> : <span className="text-muted">Off</span>),
              },
              {
                title: "Attention", align: "right", defaultSortOrder: "descend", sorter: (a, b) => a.attention_count - b.attention_count,
                render: (_, c) => (c.error ? <Tag>could not be read</Tag> : c.attention_count ? <Tag color="red">{c.attention_count}</Tag> : <Tag color="green">OK</Tag>),
              },
            ]}
          />
        </Spin>
      )}
    </div>
  );
}

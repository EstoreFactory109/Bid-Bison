import { useEffect, useState } from "react";
import { Button, Skeleton, Table, Tag, Tooltip } from "antd";
import { useNavigate } from "react-router-dom";
import { httpClient } from "../../../../core/api/httpClient";
import { NothingPlanned } from "./plan-tabs";

/**
 * The "Stock rules" tab of View plans: the account's stock rules as they run now.
 *
 * A stock rule is not re-planned weekly, but a seller who opens this tab after setting one up
 * must see it. The tab used to show "Set up a stock rule" whatever the account had, which read
 * as if their rule did not exist (THI THU HA CAN, Nov 2026). Same list endpoint and fields as
 * the Stock Rules page (rule-management/get-rules, `stock` summary per row).
 */
interface StockRow {
  id: number;
  name: string;
  rule_status: string;
  rule_mode?: string | null;
  stock?: {
    pause_below_days: number | null;
    resume_at_days: number | null;
    max_bid_bands?: Array<{ min_days: number; max_days: number | null; max_bid?: number | null; bid_pct?: number | null }>;
    same_products_as?: Array<{ name: string; rule_status: string }>;
    data_warning?: string | null;
  } | null;
}

const bandText = (b: NonNullable<NonNullable<StockRow["stock"]>["max_bid_bands"]>[number]) =>
  `${b.max_days == null ? `${b.min_days}+ days` : `${b.min_days} to ${b.max_days} days`}: ${b.bid_pct != null ? `${b.bid_pct}% of bid` : `max ${b.max_bid}`}`;

export default function StockRulesTab({ marketplaceId, onAdd, refreshKey }: {
  marketplaceId: string | null;
  onAdd: () => void;
  refreshKey?: number;
}) {
  const navigate = useNavigate();
  const [rows, setRows] = useState<StockRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!marketplaceId) { setRows([]); return; }
    let live = true;
    setRows(null);
    setFailed(false);
    (async () => {
      const res = await httpClient.get<any>(`rule-management/get-rules?marketplace_id=${marketplaceId}&rule_type=inventory&per-page=50`, undefined, true);
      if (!live) return;
      if (res.status === false) { setFailed(true); setRows([]); return; }
      const d = (res.data as any)?.data ?? res.data;
      setRows(Array.isArray(d?.records) ? d.records : []);
    })();
    return () => { live = false; };
  }, [marketplaceId, refreshKey]);

  if (rows === null) return <Skeleton active paragraph={{ rows: 3 }} />;
  if (!rows.length) {
    return (
      <NothingPlanned
        title={failed ? "Stock rules could not be loaded" : "No stock rule yet"}
        body="A stock rule pauses ads for products about to run out and brings them back when restocked. It is one threshold you set once, not something re-planned each week."
        action={{ label: "Set up a stock rule", onClick: onAdd }}
      />
    );
  }

  const warning = rows.find((r) => r.stock?.data_warning)?.stock?.data_warning;
  return (
    <div>
      <div className="text-muted fs-7 mb-3">
        Stock rules are not re-planned each week: they run every day with the levels below.
      </div>
      {warning && <div className="alert alert-warning py-2 fs-7">{warning}</div>}
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={rows}
        columns={[
          {
            title: "Rule", dataIndex: "name",
            render: (name: string, row: StockRow) => (
              <div>
                <div className="fw-semibold">{name}</div>
                {(row.stock?.same_products_as ?? []).length > 0 && (
                  <Tooltip title={`Two rules on the same products pause them twice. Keep one. Same products as: ${(row.stock?.same_products_as ?? []).map((o) => `"${o.name}"${o.rule_status === "ACTIVE" ? "" : " (off)"}`).join(", ")}`}>
                    <Tag color="orange" bordered={false} className="mt-1">Same products as another rule</Tag>
                  </Tooltip>
                )}
              </div>
            ),
          },
          {
            title: "Status", width: 120,
            render: (row: StockRow) => row.rule_status === "ACTIVE"
              ? (row.rule_mode === "manual" ? <Tag bordered={false}>Runs only when you press Run</Tag> : <Tag color="green" bordered={false}>Running daily</Tag>)
              : <Tag bordered={false}>Off</Tag>,
          },
          {
            title: "Pause below", width: 120,
            render: (row: StockRow) => {
              const s = row.stock;
              if (s?.pause_below_days != null) return `${s.pause_below_days} days of cover`;
              return (s?.max_bid_bands ?? []).length ? <span className="text-muted">Never, bids only</span> : <span className="text-muted">Not set</span>;
            },
          },
          {
            title: "Back on at", width: 120,
            render: (row: StockRow) => row.stock?.resume_at_days != null
              ? `${row.stock.resume_at_days} days of cover`
              : <span className="text-muted">As soon as it clears</span>,
          },
          {
            title: "Max bid by stock",
            render: (row: StockRow) => (row.stock?.max_bid_bands ?? []).length
              ? (row.stock?.max_bid_bands ?? []).map((b, i) => <Tag key={i} color="blue" bordered={false} className="mb-1">{bandText(b)}</Tag>)
              : <span className="text-muted">None</span>,
          },
        ]}
      />
      <div className="d-flex gap-2 mt-4">
        <Button onClick={() => navigate("/automation/stock-rules")}>Open Stock Rules</Button>
        <Button type="link" onClick={onAdd}>Add another</Button>
      </div>
    </div>
  );
}

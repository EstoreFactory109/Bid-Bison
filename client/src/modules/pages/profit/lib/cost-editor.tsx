/**
 * Unit costs (COGS) per product: type them in the list, or paste "ASIN,cost" lines (CSV).
 * Saved with PUT profit/costs; the server reads the pasted lines and says which it skipped.
 * An emptied cost removes the product's cost (it is then listed as missing, never as 0).
 */
import { Alert, Button, Image, Input, InputNumber, Modal, Table, Tabs } from "antd";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

interface CostRow {
  asin: string; title: string | null; sku: string | null; image: string | null;
  unit_cost: number | null; sales_30d: number; units_30d: number;
}

export default function CostEditor({ open, marketplaceId, onClose, onSaved }: {
  open: boolean; marketplaceId: string | null; onClose: () => void; onSaved: () => void;
}) {
  const [rows, setRows] = useState<CostRow[]>([]);
  const [currency, setCurrency] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [edits, setEdits] = useState<Record<string, number | null>>({});
  const [search, setSearch] = useState("");
  const [csv, setCsv] = useState("");
  const [tab, setTab] = useState("list");
  const [skipped, setSkipped] = useState<string[]>([]);

  useEffect(() => {
    if (!open || !marketplaceId) return;
    setEdits({}); setSkipped([]); setCsv("");
    setLoading(true);
    void httpClient.get<any>("profit/costs", { marketplace_id: marketplaceId }, true).then((res) => {
      if (res.status) {
        setRows(res.data?.data?.products ?? []);
        setCurrency(res.data?.data?.currency ?? "");
      } else {
        DisplayNotification("error", "Product costs", (res as { message?: string }).message || "The product costs could not be read.");
      }
      setLoading(false);
    });
  }, [open, marketplaceId]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.asin, r.sku, r.title].some((v) => v && v.toLowerCase().includes(q)));
  }, [rows, search]);

  const missing = rows.filter((r) => r.unit_cost == null && r.units_30d > 0).length;
  const changed = Object.keys(edits).length;

  const save = async () => {
    if (!marketplaceId) return;
    const body = tab === "csv"
      ? { marketplace_id: marketplaceId, csv }
      : { marketplace_id: marketplaceId, costs: Object.entries(edits).map(([asin, unit_cost]) => ({ asin, unit_cost })) };
    setSaving(true);
    const res = await httpClient.put<any>("profit/costs", body, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Not saved", (res as { message?: string }).message || "The product costs could not be saved.");
      return;
    }
    const d = res.data?.data ?? {};
    setSkipped(d.skipped ?? []);
    DisplayNotification("success", "Saved", `${d.saved ?? 0} costs saved${d.removed ? `, ${d.removed} removed` : ""}.`);
    onSaved();
    if (!(d.skipped ?? []).length) onClose();
  };

  return (
    <Modal
      open={open} onCancel={onClose} width={900} title="Product costs (COGS)"
      footer={[
        <Button key="cancel" onClick={onClose}>Close</Button>,
        <Button key="save" type="primary" loading={saving} disabled={tab === "csv" ? !csv.trim() : !changed} onClick={() => void save()}>
          {tab === "csv" ? "Save pasted costs" : `Save ${changed || ""} change${changed === 1 ? "" : "s"}`}
        </Button>,
      ]}
    >
      <p className="text-muted mb-3">
        The landed cost of one unit (product, inbound shipping, prep), in {currency || "the marketplace currency"}. Amazon fees are not part of it.
        {missing ? ` ${missing} products that sold in the last 30 days have no cost yet.` : ""}
      </p>
      {!!skipped.length && (
        <Alert className="mb-3" type="warning" showIcon message={`${skipped.length} lines were not saved`} description={skipped.slice(0, 8).join("; ")} />
      )}
      <Tabs
        activeKey={tab} onChange={setTab}
        items={[
          {
            key: "list", label: "Type them in",
            children: (
              <>
                <Input.Search className="mb-3" allowClear placeholder="Search ASIN, SKU or title" value={search} onChange={(e) => setSearch(e.target.value)} />
                <Table<CostRow>
                  size="small" rowKey="asin" loading={loading} dataSource={shown} pagination={{ pageSize: 10, showSizeChanger: false }}
                  columns={[
                    {
                      title: "Product",
                      render: (_, r) => (
                        <div className="d-flex align-items-center gap-3">
                          {r.image ? <Image src={r.image} width={36} height={36} preview={false} style={{ objectFit: "contain" }} /> : <div style={{ width: 36 }} />}
                          <div style={{ minWidth: 0 }}>
                            <div className="text-truncate" style={{ maxWidth: 420 }} title={r.title ?? ""}>{r.title ?? r.asin}</div>
                            <div className="text-muted" style={{ fontSize: 12 }}>{r.asin}{r.sku ? ` · ${r.sku}` : ""}</div>
                          </div>
                        </div>
                      ),
                    },
                    { title: "Units (30d)", dataIndex: "units_30d", align: "right", width: 100 },
                    {
                      title: "Unit cost", width: 150,
                      render: (_, r) => (
                        <InputNumber
                          min={0.01} step={0.01} precision={2} style={{ width: 130 }} placeholder="Not set"
                          value={r.asin in edits ? edits[r.asin] : r.unit_cost}
                          onChange={(v) => setEdits((e) => ({ ...e, [r.asin]: v == null ? null : Number(v) }))}
                        />
                      ),
                    },
                  ]}
                />
              </>
            ),
          },
          {
            key: "csv", label: "Paste CSV",
            children: (
              <>
                <p className="text-muted mb-2">One product per line: ASIN, then the unit cost. Commas, semicolons or tabs all work, and a header line is skipped.</p>
                <Input.TextArea rows={10} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={"ASIN,cost\nB0XXXXXXXX,12.50"} />
              </>
            ),
          },
        ]}
      />
    </Modal>
  );
}

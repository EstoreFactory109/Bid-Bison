import { Button, InputNumber, Modal, Popover, Tag, Tooltip } from "antd";
import { useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

/**
 * Placement adjustments on the Placement page (backend: getPlacementReport, update-placement,
 * update-placements-bulk). Amazon charges up to bid x (1 + placement %), so a 25p bid with Top
 * of search at +20% can cost 30p a click. Each row shows its placement's adjustment as Amazon
 * has it, the most one click of the campaign can cost, and a warning when that is above the
 * strategy max bid or the account max bid. Edited one row at a time or in bulk.
 */

export type PlacementKey = "top" | "rest" | "product";

export const PREDICATE: Record<PlacementKey, string> = {
  top: "PLACEMENT_TOP",
  rest: "PLACEMENT_REST_OF_SEARCH",
  product: "PLACEMENT_PRODUCT_PAGE",
};

export const PLACEMENT_NAME: Record<PlacementKey, string> = {
  top: "Top of search",
  rest: "Rest of search",
  product: "Product pages",
};

export interface PlacementRow {
  campaign_id: string;
  campaign_name?: string;
  placement_key: PlacementKey | null;
  adjustment_pct: number | null;
  placements: Record<PlacementKey, number> | null;
  base_bid: number | null;
  max_possible_cpc: number | null;
  strategy_max_bid: number | null;
  cpc_warning: { max_possible_cpc: number; limit: number; limit_kind: "strategy" | "account" } | null;
}

/** The bulk updates for the selected rows: one per row with a placement (Off Amazon has none). */
export function bulkUpdatesFor(rows: PlacementRow[], percentage: number): Array<{ campaign_id: string; placement: string; percentage: number }> {
  const seen = new Set<string>();
  const out: Array<{ campaign_id: string; placement: string; percentage: number }> = [];
  for (const r of rows) {
    if (!r.placement_key || !r.campaign_id) continue;
    const k = `${r.campaign_id}|${r.placement_key}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ campaign_id: r.campaign_id, placement: PREDICATE[r.placement_key], percentage });
  }
  return out;
}

/** The warning line, in the seller's words. */
export function warningText(w: NonNullable<PlacementRow["cpc_warning"]>, money: (n: number) => string): string {
  const which = w.limit_kind === "strategy" ? "the AI strategy's max bid" : "your account max bid";
  return `A click can cost up to ${money(w.max_possible_cpc)} here, above ${which} of ${money(w.limit)}.`;
}

/** The adjustment cell: the % with an edit button, or why there is none. */
export function AdjustmentCell({ row, marketplaceId, limit, onSaved }: {
  row: PlacementRow; marketplaceId: string | null; limit: number | null; onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<number | null>(row.adjustment_pct);
  const [saving, setSaving] = useState(false);
  if (!row.placement_key) return <span className="text-gray-500">No adjustment</span>;
  if (row.adjustment_pct == null) {
    return <Tooltip title="Read from Amazon at the next campaign sync"><span className="text-gray-500">Not read yet</span></Tooltip>;
  }
  const save = async () => {
    if (!marketplaceId || value == null) return;
    setSaving(true);
    const res = await MakeApiCall("advertising/update-placement", "put", {
      marketplace_id: marketplaceId, campaign_id: row.campaign_id, placement: PREDICATE[row.placement_key!], percentage: value,
    }, true);
    setSaving(false);
    if (!res?.status) {
      DisplayNotification("error", "Not changed", res?.message);
      return;
    }
    DisplayNotification("success", "Placement updated", res?.message);
    setOpen(false);
    onSaved();
  };
  return (
    <Popover
      open={open}
      onOpenChange={(v) => { setOpen(v); if (v) setValue(row.adjustment_pct); }}
      trigger="click"
      title={`${PLACEMENT_NAME[row.placement_key]} adjustment`}
      content={
        <div style={{ width: 230 }}>
          <InputNumber min={0} max={900} step={5} precision={0} addonAfter="%" value={value ?? undefined}
            onChange={(v) => setValue(v == null ? null : Number(v))} style={{ width: "100%" }} />
          {limit != null && <div className="text-gray-500 fs-8 mt-1">Your account limit is {limit}%; higher values are held at it.</div>}
          <div className="d-flex justify-content-end gap-2 mt-3">
            <Button size="small" onClick={() => setOpen(false)}>Cancel</Button>
            <Button size="small" type="primary" loading={saving} disabled={value == null} onClick={save}>Save</Button>
          </div>
        </div>
      }
    >
      <Button size="small" type="link" className="p-0">
        <span className="fw-semibold">+{Math.round(row.adjustment_pct)}%</span>
        <i className="ki-outline ki-pencil fs-6 ms-1" />
      </Button>
    </Popover>
  );
}

/** The most one click can cost in this campaign, flagged when above a max bid. */
export function MaxCpcCell({ row, money }: { row: PlacementRow; money: (n: number) => string }) {
  if (row.max_possible_cpc == null) return <span className="text-gray-500">-</span>;
  const highest = row.placements ? Math.max(row.placements.top, row.placements.rest, row.placements.product) : 0;
  const how = `Highest bid ${money(row.base_bid ?? 0)} x (1 + ${Math.round(highest)}%) for the highest placement`;
  if (!row.cpc_warning) return <Tooltip title={how}><span>{money(row.max_possible_cpc)}</span></Tooltip>;
  return (
    <Tooltip title={`${how}. ${warningText(row.cpc_warning, money)}`}>
      <Tag color="red">{money(row.max_possible_cpc)} above max</Tag>
    </Tooltip>
  );
}

/** "Set adjustment" for the selected rows. */
export function BulkAdjustment({ rows, marketplaceId, limit, onDone }: {
  rows: PlacementRow[]; marketplaceId: string | null; limit: number | null; onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<number | null>(0);
  const [saving, setSaving] = useState(false);
  const updates = bulkUpdatesFor(rows, value ?? 0);
  const save = async () => {
    if (!marketplaceId || value == null || !updates.length) return;
    setSaving(true);
    const res = await MakeApiCall("advertising/update-placements-bulk", "put", { marketplace_id: marketplaceId, updates }, true);
    setSaving(false);
    const data = (res?.data as any)?.data;
    if (!res?.status) {
      DisplayNotification("error", "Not changed", res?.message);
      return;
    }
    DisplayNotification(Number(data?.failed_count ?? 0) > 0 ? "warning" : "success", "Placements updated", res?.message);
    setOpen(false);
    onDone();
  };
  return (
    <>
      <Button type="primary" disabled={!updates.length} onClick={() => setOpen(true)}>
        Set adjustment for {updates.length} selected
      </Button>
      <Modal title="Set placement adjustment" open={open} onCancel={() => setOpen(false)} onOk={save}
        okText={`Save for ${updates.length}`} confirmLoading={saving} okButtonProps={{ disabled: value == null || !updates.length }} destroyOnClose>
        <p className="text-gray-600 fs-7">
          Each selected row's own placement (Top of search, Rest of search or Product pages) is set to this,
          on Amazon. Amazon charges up to the bid x (1 + this %) there. Off Amazon rows have no adjustment.
        </p>
        <InputNumber min={0} max={900} step={5} precision={0} addonAfter="%" value={value ?? undefined}
          onChange={(v) => setValue(v == null ? null : Number(v))} style={{ width: 160 }} />
        {limit != null && <div className="text-gray-500 fs-8 mt-2">Your account limit is {limit}%; higher values are held at it.</div>}
      </Modal>
    </>
  );
}

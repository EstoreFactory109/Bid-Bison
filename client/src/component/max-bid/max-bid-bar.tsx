import { Alert, Button, InputNumber, Modal, Popconfirm, Switch, Table, Tag } from "antd";
import { useCallback, useEffect, useState } from "react";
import { MakeApiCall } from "../../apis/make-api-call";
import { DisplayNotification } from "../../config";

/**
 * The account's max bid per ad type (backend: account_max_bids, services/max-bid.service.ts).
 *
 * Every bid Bid Bison sends is held at or under it (rules, AI strategies, Autopilot,
 * day-parting, manual and bulk edits, undo, new keywords). Bids that were already higher, or
 * were raised in the Amazon console, are listed here, with one button to lower them, and the
 * seller can ask for that to happen by itself after every daily sync.
 */

type AdType = "SP" | "SB" | "SD";
const AD_TYPES: AdType[] = ["SP", "SB", "SD"];
const AD_NAME: Record<AdType, string> = {
  SP: "Sponsored Products",
  SB: "Sponsored Brands",
  SD: "Sponsored Display",
};

interface OverRow {
  keyword_id: string;
  keyword: string | null;
  match_type: string | null;
  ad_type: AdType;
  campaign_name: string | null;
  ad_group_name: string | null;
  state: string | null;
  bid: number;
  max_bid: number;
}

interface Status {
  limits: Record<AdType, number | null> & { lower_existing: boolean };
  currency: string;
  min_bid: number | null;
  over_total: number;
  over_by_type: Record<AdType, number>;
  rows: OverRow[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const MaxBidBar = ({ marketplaceId, onChanged }: { marketplaceId: string | null; onChanged?: () => void }) => {
  const [status, setStatus] = useState<Status | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lowering, setLowering] = useState(false);
  const [form, setForm] = useState<Record<AdType, number | null> & { lower_existing: boolean }>({
    SP: null, SB: null, SD: null, lower_existing: true,
  });

  const load = useCallback(async () => {
    if (!marketplaceId) return;
    const res = await MakeApiCall(`max-bids?marketplace_id=${marketplaceId}`, "get", null, true);
    if (res?.status) setStatus(((res.data as any)?.data ?? null) as Status | null);
  }, [marketplaceId]);

  useEffect(() => {
    setStatus(null);
    load();
  }, [load]);

  if (!marketplaceId || !status) return null;
  const cur = status.currency || "";
  const money = (n: number | null | undefined) => (n == null ? "none" : `${cur}${Number(n).toFixed(2)}`);
  const hasMax = AD_TYPES.some((t) => status.limits[t] != null);

  const openEdit = () => {
    setForm({
      SP: status.limits.SP, SB: status.limits.SB, SD: status.limits.SD,
      lower_existing: hasMax ? status.limits.lower_existing : true,
    });
    setEditOpen(true);
  };

  const save = async () => {
    setSaving(true);
    const res = await MakeApiCall("max-bids", "put", {
      marketplace_id: marketplaceId,
      sp: form.SP, sb: form.SB, sd: form.SD,
      lower_existing: form.lower_existing,
    }, true);
    setSaving(false);
    if (!res?.status) {
      DisplayNotification("error", "Not saved", res?.message);
      return;
    }
    const lowered = (res.data as any)?.data?.lowered;
    DisplayNotification(lowered?.failed ? "warning" : "success", "Max bids saved", res?.message);
    setEditOpen(false);
    await load();
    if (lowered?.lowered) onChanged?.();
  };

  const lowerNow = async () => {
    setLowering(true);
    const res = await MakeApiCall("max-bids/lower", "post", { marketplace_id: marketplaceId }, true);
    setLowering(false);
    if (!res?.status) {
      DisplayNotification("error", "Bids not lowered", res?.message);
      return;
    }
    const r = (res.data as any)?.data;
    DisplayNotification(r?.failed ? "warning" : "success", "Bids lowered", res?.message);
    setListOpen(false);
    await load();
    onChanged?.();
  };

  const summary = AD_TYPES.filter((t) => status.over_by_type[t] > 0)
    .map((t) => `${status.over_by_type[t]} ${AD_NAME[t]}`)
    .join(", ");

  return (
    <div className="px-9 pt-2">
      <div className="d-flex flex-wrap align-items-center gap-3 fs-7 text-gray-700">
        <span className="fw-semibold">Max bid:</span>
        {hasMax ? (
          AD_TYPES.map((t) => (
            <Tag key={t} color={status.limits[t] != null ? "blue" : undefined}>
              {t} {money(status.limits[t])}
            </Tag>
          ))
        ) : (
          <span className="text-gray-500">not set, so bids have no upper limit</span>
        )}
        <Button size="small" onClick={openEdit}>{hasMax ? "Change" : "Set max bids"}</Button>
      </div>

      {status.over_total > 0 && (
        <Alert
          className="mt-3"
          type="warning"
          showIcon
          message={`${plural(status.over_total, "bid")} ${status.over_total === 1 ? "is" : "are"} above your max bid`}
          description={`${summary}. New changes from Bid Bison stay under the max, but these bids were set before or in the Amazon console.`}
          action={
            <div className="d-flex flex-column gap-2">
              <Button size="small" onClick={() => setListOpen(true)}>See them</Button>
              <Popconfirm
                title={`Lower ${plural(status.over_total, "bid")} to your max bid on Amazon?`}
                okText="Lower them"
                onConfirm={lowerNow}
              >
                <Button size="small" type="primary" loading={lowering}>Lower to the max</Button>
              </Popconfirm>
            </div>
          }
        />
      )}

      <Modal
        title="Max bids"
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        onOk={save}
        okText="Save"
        confirmLoading={saving}
        destroyOnClose
      >
        <p className="text-gray-600 fs-7">
          The highest bid Bid Bison will ever set, for each ad type. Rules, AI strategies,
          Autopilot, day-parting, your own edits and new keywords all stay at or under it.
          Leave a box empty for no limit. Sponsored Brands and Display campaigns billed per
          thousand impressions (vCPM) are not limited.
        </p>
        {AD_TYPES.map((t) => (
          <div key={t} className="d-flex align-items-center justify-content-between mb-3">
            <span>{AD_NAME[t]}</span>
            <InputNumber
              prefix={cur}
              min={status.min_bid ?? 0.01}
              step={0.01}
              precision={2}
              placeholder="No limit"
              value={form[t] ?? undefined}
              onChange={(v) => setForm({ ...form, [t]: v == null ? null : Number(v) })}
              style={{ width: 140 }}
            />
          </div>
        ))}
        <div className="d-flex align-items-start gap-3 mt-4">
          <Switch checked={form.lower_existing} onChange={(v) => setForm({ ...form, lower_existing: v })} />
          <span className="fs-7">
            Also lower bids that are already above the max: now, and after every daily sync
            (this catches bids raised in the Amazon console).
          </span>
        </div>
      </Modal>

      <Modal
        title={`${plural(status.over_total, "bid")} above your max bid`}
        open={listOpen}
        onCancel={() => setListOpen(false)}
        width={900}
        footer={[
          <Button key="close" onClick={() => setListOpen(false)}>Close</Button>,
          <Popconfirm
            key="lower"
            title={`Lower ${plural(status.over_total, "bid")} to your max bid on Amazon?`}
            okText="Lower them"
            onConfirm={lowerNow}
          >
            <Button type="primary" loading={lowering}>Lower all to the max</Button>
          </Popconfirm>,
        ]}
      >
        {status.over_total > status.rows.length && (
          <p className="text-gray-600 fs-7">Showing the {status.rows.length} highest. The button lowers all {status.over_total}.</p>
        )}
        <Table
          size="small"
          rowKey={(r: OverRow) => `${r.ad_type}-${r.keyword_id}`}
          dataSource={status.rows}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          scroll={{ x: 760 }}
          columns={[
            { title: "Keyword / target", dataIndex: "keyword", render: (v: string | null, r: OverRow) => (
              <span>{v || r.keyword_id}{r.match_type && <span className="text-gray-500"> ({String(r.match_type).toLowerCase()})</span>}</span>
            ) },
            { title: "Type", dataIndex: "ad_type", width: 70 },
            { title: "Campaign", dataIndex: "campaign_name", ellipsis: true },
            { title: "Bid", dataIndex: "bid", width: 90, render: (v: number) => <span className="text-danger fw-semibold">{money(v)}</span> },
            { title: "Max", dataIndex: "max_bid", width: 90, render: (v: number) => money(v) },
            { title: "Status", dataIndex: "state", width: 90, render: (v: string | null) => (v ? v.charAt(0) + v.slice(1).toLowerCase() : "") },
          ]}
        />
      </Modal>
    </div>
  );
};

export default MaxBidBar;

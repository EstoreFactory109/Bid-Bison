import { Alert, Button, InputNumber, Modal, Popconfirm, Switch, Table, Tag } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";
import { DisplayNotification } from "../../config";

/**
 * The account limits (backend: account_max_bids, services/max-bid.service.ts): the max bid per
 * ad type, the highest placement increase (Sponsored Products) and the highest daily campaign
 * budget per ad type.
 *
 * Every bid Bid Bison sends is held at or under the max bid (rules, AI strategies, Autopilot,
 * day-parting, manual and bulk edits, undo, new keywords). Bids, placements and budgets that
 * were already higher, or were raised in the Amazon console or by another tool, are listed
 * here, and the seller can ask for them to be brought back down after every sync. Changes
 * made outside Bid Bison in the last week are pointed out, with a link to them in History.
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

interface CampaignOver {
  campaign_id: string;
  campaign_name: string | null;
  ad_type: AdType;
  field: "budget" | "placement_top" | "placement_rest" | "placement_product";
  value: number;
  limit: number;
}

const FIELD_NAME: Record<CampaignOver["field"], string> = {
  budget: "Daily budget",
  placement_top: "Top of search placement",
  placement_rest: "Rest of search placement",
  placement_product: "Product pages placement",
};

interface Status {
  limits: Record<AdType, number | null> & { lower_existing: boolean; keep_winners?: boolean };
  other_limits?: { max_placement_pct: number | null; max_daily_budget: Record<AdType, number | null> } | null;
  campaigns_over?: CampaignOver[];
  outside?: { count: number; latest_at: number | null; by_field: Record<string, number> } | null;
  currency: string;
  min_bid: number | null;
  over_total: number;
  over_by_type: Record<AdType, number>;
  rows: OverRow[];
  /** Keywords above the max kept there because they sell at or under target (keep_winners). */
  winners_kept?: number;
}

/** The bids that would be above the max bids typed in the dialog (GET max-bids/preview, nothing saved). */
interface Preview {
  over_total: number;
  over_by_type: Record<AdType, number>;
  rows: OverRow[];
}

const overSummary = (byType: Record<AdType, number>) =>
  AD_TYPES.filter((t) => byType[t] > 0).map((t) => `${byType[t]} ${AD_NAME[t]}`).join(", ");

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const MaxBidBar = ({ marketplaceId, onChanged }: { marketplaceId: string | null; onChanged?: () => void }) => {
  const [status, setStatus] = useState<Status | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [campaignsOpen, setCampaignsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lowering, setLowering] = useState(false);
  // The list dialog shows either the saved max's bids or the dialog's typed values (preview).
  const [listSource, setListSource] = useState<"saved" | "preview">("saved");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const previewSeq = useRef(0);
  const [form, setForm] = useState<Record<AdType, number | null> & { lower_existing: boolean; keep_winners: boolean; placement: number | null; budget: Record<AdType, number | null> }>({
    SP: null, SB: null, SD: null, lower_existing: true, keep_winners: false, placement: null, budget: { SP: null, SB: null, SD: null },
  });

  const load = useCallback(async () => {
    if (!marketplaceId) return;
    const res = await MakeApiCall(`max-bids?marketplace_id=${marketplaceId}`, "get", null, true);
    if (res?.status) {
      setStatus(((res.data as any)?.data ?? null) as Status | null);
      setLoadFailed(false);
    } else {
      setLoadFailed(true);
    }
  }, [marketplaceId]);

  useEffect(() => {
    setStatus(null);
    setLoadFailed(false);
    load();
  }, [load]);

  // While the dialog is open, the bids above the typed max bids, so they can be seen BEFORE a
  // cap is saved. Debounced; an older answer never overwrites a newer one.
  useEffect(() => {
    if (!editOpen || !marketplaceId) return;
    const typed = AD_TYPES.filter((t) => form[t] != null);
    if (!typed.length) {
      previewSeq.current++;
      setPreview(null);
      setPreviewLoading(false);
      setPreviewFailed(false);
      return;
    }
    const seq = ++previewSeq.current;
    setPreviewLoading(true);
    const timer = setTimeout(async () => {
      const q = typed.map((t) => `&${t.toLowerCase()}=${encodeURIComponent(String(form[t]))}`).join("");
      const res = await MakeApiCall(`max-bids/preview?marketplace_id=${marketplaceId}${q}`, "get", null, true);
      if (seq !== previewSeq.current) return;
      setPreviewLoading(false);
      const data = res?.status ? (((res.data as any)?.data ?? null) as Preview | null) : null;
      setPreview(data);
      setPreviewFailed(!data);
    }, 400);
    return () => clearTimeout(timer);
  }, [editOpen, marketplaceId, form.SP, form.SB, form.SD]);

  if (marketplaceId && !status && loadFailed) {
    return <div className="text-muted fs-7 mb-4">Could not load your account limits. Please reload the page.</div>;
  }
  if (!marketplaceId || !status) return null;
  const cur = status.currency || "";
  const money = (n: number | null | undefined) => (n == null ? "none" : `${cur}${Number(n).toFixed(2)}`);
  const hasMax = AD_TYPES.some((t) => status.limits[t] != null);
  const placementLimit = status.other_limits?.max_placement_pct ?? null;
  const budgetLimits = status.other_limits?.max_daily_budget ?? { SP: null, SB: null, SD: null };
  const hasBudgetLimit = AD_TYPES.some((t) => budgetLimits[t] != null);
  const hasAnyLimit = hasMax || placementLimit != null || hasBudgetLimit;
  const campaignsOver = status.campaigns_over ?? [];
  const outside = status.outside ?? null;

  const openEdit = () => {
    setForm({
      SP: status.limits.SP, SB: status.limits.SB, SD: status.limits.SD,
      lower_existing: hasAnyLimit ? status.limits.lower_existing : true,
      keep_winners: Boolean(status.limits.keep_winners),
      placement: placementLimit, budget: { ...budgetLimits },
    });
    setEditOpen(true);
  };

  const save = async () => {
    setSaving(true);
    const res = await MakeApiCall("max-bids", "put", {
      marketplace_id: marketplaceId,
      sp: form.SP, sb: form.SB, sd: form.SD,
      lower_existing: form.lower_existing,
      keep_winners: form.lower_existing && form.keep_winners,
      max_placement_pct: form.placement,
      budget_sp: form.budget.SP, budget_sb: form.budget.SB, budget_sd: form.budget.SD,
    }, true);
    setSaving(false);
    if (!res?.status) {
      DisplayNotification("error", "Not saved", res?.message);
      return;
    }
    const lowered = (res.data as any)?.data?.lowered;
    DisplayNotification(lowered?.failed ? "warning" : "success", "Account limits saved", res?.message);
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

  const summary = overSummary(status.over_by_type);
  const openList = (source: "saved" | "preview") => {
    setListSource(source);
    setListOpen(true);
  };
  const listed = listSource === "preview" && preview ? preview : status;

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
          <span className="text-gray-500">not set, so bids have no upper limit. Type a max in "Set limits" to see which bids are above it before saving.</span>
        )}
        {placementLimit != null && <Tag color="blue">Placements up to {placementLimit}%</Tag>}
        {AD_TYPES.filter((t) => budgetLimits[t] != null).map((t) => (
          <Tag key={`b-${t}`} color="blue">{t} budget up to {money(budgetLimits[t])}</Tag>
        ))}
        <Button size="small" onClick={openEdit}>{hasAnyLimit ? "Change" : "Set limits"}</Button>
      </div>

      {outside != null && outside.count > 0 && (
        <Alert
          className="mt-3"
          type="info"
          showIcon
          message={`${plural(outside.count, "change")} ${outside.count === 1 ? "was" : "were"} made outside Bid Bison in the last 7 days`}
          description="Bids, budgets or placements changed in the Amazon console, by Amazon's budget rules or by another tool. Each one is in History with when it happened and the old and new value."
          action={<Link to="/history?who=outside"><Button size="small">See them in History</Button></Link>}
        />
      )}

      {campaignsOver.length > 0 && (
        <Alert
          className="mt-3"
          type="warning"
          showIcon
          message={`${plural(campaignsOver.length, "campaign setting")} ${campaignsOver.length === 1 ? "is" : "are"} above your limits`}
          description={status.limits.lower_existing
            ? "Bid Bison brings these back down after the next sync."
            : "Set in the Amazon console or by another tool. Turn on \"bring values above the limits back down\" to have Bid Bison fix them after every sync."}
          action={<Button size="small" onClick={() => setCampaignsOpen(true)}>See them</Button>}
        />
      )}

      {(status.winners_kept ?? 0) > 0 && (
        <Alert
          className="mt-3"
          type="info"
          showIcon
          message={`${plural(status.winners_kept ?? 0, "keyword")} above your max bid ${status.winners_kept === 1 ? "is" : "are"} kept there because ${status.winners_kept === 1 ? "it sells" : "they sell"} at or under your target ACoS`}
          description="Bid Bison will not raise them further. If one stops selling at target, it comes down 10% a day towards your max."
        />
      )}

      {status.over_total > 0 && (
        <Alert
          className="mt-3"
          type="warning"
          showIcon
          message={`${plural(status.over_total, "bid")} ${status.over_total === 1 ? "is" : "are"} above your max bid`}
          description={`${summary}. New changes from Bid Bison stay under the max, but these bids were set before or in the Amazon console.`}
          action={
            <div className="d-flex flex-column gap-2">
              <Button size="small" onClick={() => openList("saved")}>See them</Button>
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
        title="Account limits"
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
        {AD_TYPES.some((t) => form[t] != null) && (
          <div className="fs-7 mb-3">
            {previewLoading ? (
              <span className="text-gray-500">Checking your live bids...</span>
            ) : previewFailed || !preview ? (
              <span className="text-gray-500">Could not check your live bids against these values. You can still save.</span>
            ) : preview.over_total > 0 ? (
              <span className="text-warning">
                {plural(preview.over_total, "live bid")} {preview.over_total === 1 ? "is" : "are"} above these values ({overSummary(preview.over_by_type)}).{" "}
                <Button size="small" type="link" className="p-0" onClick={() => openList("preview")}>See them</Button>
              </span>
            ) : (
              <span className="text-success">No live bid is above these values.</span>
            )}
          </div>
        )}
        <div className="fw-semibold mt-5 mb-2">Placements (Sponsored Products)</div>
        <div className="d-flex align-items-center justify-content-between mb-3">
          <span className="fs-7 text-gray-600">Highest increase for top of search, rest of search and product pages</span>
          <InputNumber
            min={0}
            max={900}
            step={5}
            precision={0}
            addonAfter="%"
            placeholder="No limit"
            value={form.placement ?? undefined}
            onChange={(v) => setForm({ ...form, placement: v == null ? null : Number(v) })}
            style={{ width: 140 }}
          />
        </div>
        <div className="fw-semibold mt-4 mb-2">Daily budget per campaign</div>
        {AD_TYPES.map((t) => (
          <div key={`budget-${t}`} className="d-flex align-items-center justify-content-between mb-3">
            <span>{AD_NAME[t]}</span>
            <InputNumber
              prefix={cur}
              min={1}
              step={1}
              precision={2}
              placeholder="No limit"
              value={form.budget[t] ?? undefined}
              onChange={(v) => setForm({ ...form, budget: { ...form.budget, [t]: v == null ? null : Number(v) } })}
              style={{ width: 140 }}
            />
          </div>
        ))}
        <div className="d-flex align-items-start gap-3 mt-4">
          <Switch checked={form.lower_existing} onChange={(v) => setForm({ ...form, lower_existing: v })} />
          <span className="fs-7">
            Also bring bids, placements and budgets that are above the limits back down: now, and
            after every sync (this catches changes made in the Amazon console or by another tool).
          </span>
        </div>
        {form.lower_existing && (
          <div className="d-flex align-items-start gap-3 mt-3">
            <Switch checked={form.keep_winners} onChange={(v) => setForm({ ...form, keep_winners: v })} />
            <span className="fs-7">
              Keep keywords that sell at or under your target ACoS above the max bid. They are never
              raised further, and come down 10% a day towards the max if they stop selling at target.
            </span>
          </div>
        )}
      </Modal>

      <Modal
        title={`${plural(campaignsOver.length, "campaign setting")} above your limits`}
        open={campaignsOpen}
        onCancel={() => setCampaignsOpen(false)}
        width={800}
        footer={[<Button key="close" onClick={() => setCampaignsOpen(false)}>Close</Button>]}
      >
        <Table
          size="small"
          rowKey={(r: CampaignOver) => `${r.campaign_id}-${r.field}`}
          dataSource={campaignsOver}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          scroll={{ x: 640 }}
          columns={[
            { title: "Campaign", dataIndex: "campaign_name", ellipsis: true, render: (v: string | null, r: CampaignOver) => v || r.campaign_id },
            { title: "Type", dataIndex: "ad_type", width: 70 },
            { title: "Setting", dataIndex: "field", width: 200, render: (v: CampaignOver["field"]) => FIELD_NAME[v] },
            { title: "Now", dataIndex: "value", width: 100, render: (v: number, r: CampaignOver) => (
              <span className="text-danger fw-semibold">{r.field === "budget" ? money(v) : `${Math.round(v)}%`}</span>
            ) },
            { title: "Limit", dataIndex: "limit", width: 100, render: (v: number, r: CampaignOver) => (r.field === "budget" ? money(v) : `${Math.round(v)}%`) },
          ]}
        />
      </Modal>

      <Modal
        title={listSource === "preview"
          ? `${plural(listed.over_total, "bid")} above the max bids you typed`
          : `${plural(listed.over_total, "bid")} above your max bid`}
        open={listOpen}
        onCancel={() => setListOpen(false)}
        width={900}
        footer={listSource === "preview"
          ? [<Button key="close" onClick={() => setListOpen(false)}>Close</Button>]
          : [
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
        {listSource === "preview" && (
          <p className="text-gray-600 fs-7">
            Nothing is saved or changed yet. Save the limits with "bring values above the limits back down" on to lower these bids.
          </p>
        )}
        {listed.over_total > listed.rows.length && (
          <p className="text-gray-600 fs-7">
            Showing the {listed.rows.length} highest of {listed.over_total}.{listSource === "saved" ? ` The button lowers all ${listed.over_total}.` : ""}
          </p>
        )}
        <Table
          size="small"
          rowKey={(r: OverRow) => `${r.ad_type}-${r.keyword_id}`}
          dataSource={listed.rows}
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

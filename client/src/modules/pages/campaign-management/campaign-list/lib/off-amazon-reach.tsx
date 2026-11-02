import React, { useState } from "react";
import { Modal } from "react-bootstrap";
import { Radio, Tag, Tooltip } from "antd";
import { DisplayNotification } from "../../../../../config";
import { MakeApiCall } from "../../../../../apis/make-api-call";

/**
 * Sponsored Products "Adjust reach on and off Amazon" (backend utils/off-amazon.util.ts).
 * `off_amazon_reach` on each campaign row: "increase" (Amazon's default), "limit", or null
 * (not read yet, or not SP). Changing it is offered only when the list says
 * `off_amazon_writable` (the setting's shape is confirmed against Amazon).
 */
export type OffAmazonReach = "increase" | "limit";

export const REACH_LABEL: Record<OffAmazonReach, string> = {
  increase: "Increase reach",
  limit: "Limited to Amazon",
};

export const isSpCampaign = (c: any) => String(c?.ad_type ?? "").toUpperCase() === "SPONSORED_PRODUCTS";

/** The selected campaigns this setting applies to (Sponsored Products only). */
export function reachCampaignIds(selected: Array<string | number>, list: any[]): string[] {
  const sp = new Set((list ?? []).filter(isSpCampaign).map((c) => String(c?.campaign_id)));
  return [...new Set(selected.map(String))].filter((id) => sp.has(id));
}

export function ReachCell({ record, writable, onChange }: { record: any; writable: boolean; onChange: (id: string) => void }) {
  if (!isSpCampaign(record)) return <span className="text-muted">-</span>;
  const reach = record?.off_amazon_reach as OffAmazonReach | null | undefined;
  if (!reach) {
    return (
      <Tooltip title="Read on the next campaign sync.">
        <span className="text-muted">Not read yet</span>
      </Tooltip>
    );
  }
  const tag = (
    <Tag color={reach === "limit" ? "blue" : "default"} className="fw-bold">
      {REACH_LABEL[reach]}
    </Tag>
  );
  if (!writable) {
    return (
      <Tooltip title={reach === "limit" ? "Ads show on Amazon only." : "Amazon also shows these ads off Amazon (Amazon's default)."}>
        {tag}
      </Tooltip>
    );
  }
  return (
    <span role="button" onClick={() => onChange(String(record?.campaign_id))} title="Change">
      {tag}
    </span>
  );
}

export function OffAmazonReachModal({
  show, campaignIds, marketplaceId, onHide, onSuccess,
}: { show: boolean; campaignIds: string[]; marketplaceId: string; onHide: () => void; onSuccess: () => void }) {
  const [reach, setReach] = useState<OffAmazonReach>("limit");
  const [sending, setSending] = useState(false);

  const save = async () => {
    if (!campaignIds.length) return;
    setSending(true);
    const res = await MakeApiCall(
      "advertising/campaigns/off-amazon-reach",
      "put",
      { marketplace_id: marketplaceId, campaign_ids: campaignIds, reach },
      true,
    );
    setSending(false);
    if (res?.status) {
      DisplayNotification("success", "Success", (res?.data as any)?.message ?? "Updated.");
      onSuccess();
    } else {
      DisplayNotification("error", "Error", res?.message);
    }
  };

  return (
    <Modal show={show} onHide={onHide} centered>
      <Modal.Header closeButton>
        <Modal.Title>Off-Amazon reach</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="mb-3">
          {campaignIds.length} Sponsored Products campaign{campaignIds.length === 1 ? "" : "s"}. Placement
          adjustments do not apply off Amazon.
        </p>
        <Radio.Group value={reach} onChange={(e) => setReach(e.target.value)} className="d-grid gap-2">
          <Radio value="increase">Increase reach: show the ads on and off Amazon (Amazon's default)</Radio>
          <Radio value="limit">Limit reach to Amazon: show the ads on Amazon only</Radio>
        </Radio.Group>
      </Modal.Body>
      <Modal.Footer>
        <button className="btn btn-light-danger" onClick={onHide}>Cancel</button>
        <button className="btn btn-primary" disabled={sending || !campaignIds.length} onClick={save}>
          {sending ? "Saving..." : "Save"}
        </button>
      </Modal.Footer>
    </Modal>
  );
}

/** Whether the setting can be sent to Amazon yet (GET advertising/campaigns/off-amazon-reach). */
export function useOffAmazonWritable(): boolean {
  const [writable, setWritable] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    MakeApiCall("advertising/campaigns/off-amazon-reach", "get", null, true).then((res) => {
      if (live) setWritable((res?.data as any)?.data?.writable === true);
    });
    return () => { live = false; };
  }, []);
  return writable;
}

/** Campaign creation (SP): "Increase reach" is Amazon's default; hidden until it can be sent. */
export function ReachChoice({ value, onChange }: { value: OffAmazonReach | undefined; onChange: (v: OffAmazonReach) => void }) {
  const writable = useOffAmazonWritable();
  if (!writable) return null;
  return (
    <div className="col-md-12 mt-4">
      <label className="col-form-label fw-semibold fs-6">Off-Amazon reach</label>
      <Radio.Group value={value ?? "increase"} onChange={(e) => onChange(e.target.value)} className="d-grid gap-2">
        <Radio value="increase">Increase reach: show the ads on and off Amazon (Amazon's default)</Radio>
        <Radio value="limit">Limit reach to Amazon: show the ads on Amazon only</Radio>
      </Radio.Group>
    </div>
  );
}

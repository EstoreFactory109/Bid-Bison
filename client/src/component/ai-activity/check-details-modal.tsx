import { Empty, Modal, Skeleton, Tabs, Tag } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { dateTimeText, type AiCheck, type AiDecision } from "./use-ai-summary";

/**
 * One AI check, keyword by keyword: every bid it raised (old and new bid) and lowered, the
 * changes it held back and why (thin evidence, your own lower bid), the keywords with spend
 * and no sale yet and why they were left, what it kept because the last change worked, and
 * what it left alone while still measuring. Each row carries the plain-words reason the server
 * wrote. Keywords that were simply fine are only counted, not listed.
 */

export type Tab = "raised" | "lowered" | "held" | "watching" | "kept" | "measuring";

const TABS: Array<{ key: Tab; label: string; actions: AiDecision["action"][]; empty: string }> = [
  { key: "raised", label: "Raised", actions: ["raise"], empty: "The AI did not raise any bids in this check." },
  { key: "lowered", label: "Lowered", actions: ["lower"], empty: "The AI did not lower any bids in this check." },
  { key: "held", label: "Held back", actions: ["held"], empty: "No change was held back." },
  { key: "watching", label: "Spend, no sale yet", actions: ["watching"], empty: "No keyword with spend and no sale was left in this check." },
  { key: "kept", label: "Kept: working", actions: ["kept"], empty: "No earlier change had been shown to work yet." },
  { key: "measuring", label: "Measuring", actions: ["measuring"], empty: "No change was waiting on results." },
];

function Row({ d }: { d: AiDecision }) {
  const up = d.action === "raise";
  const bids = d.old_bid != null && d.new_bid != null
    ? `${d.old_bid} → ${d.new_bid}` : null;
  return (
    <div className="border-bottom border-gray-300 py-3">
      <div className="d-flex flex-wrap align-items-center gap-2">
        <span className="fw-semibold text-gray-900">{d.label || d.entity_id}</span>
        {d.match_type && <Tag className="m-0">{d.match_type.replace(/_/g, " ").toLowerCase()}</Tag>}
        {(d.action === "raise" || d.action === "lower") && (
          <Tag color={up ? "green" : "orange"} className="m-0">{up ? "▲ raised" : "▼ lowered"} {bids}</Tag>
        )}
      </div>
      {d.campaign_name && <div className="text-muted fs-8">{d.campaign_name}</div>}
      {d.reason && <div className="text-gray-700 fs-7 mt-1">{d.reason}</div>}
    </div>
  );
}

export default function CheckDetailsModal({
  open, check, marketplaceId, initialTab, onClose,
}: {
  open: boolean;
  /** Only `id` is required; the full check is read back from the server. */
  check: (Pick<AiCheck, "id"> & Partial<AiCheck>) | null;
  marketplaceId: string | null;
  initialTab?: Tab;
  onClose: () => void;
}) {
  const [decisions, setDecisions] = useState<AiDecision[] | null>(null);
  const [full, setFull] = useState<AiCheck | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab ?? "raised");

  useEffect(() => { if (open) setTab(initialTab ?? "raised"); }, [open, initialTab]);

  useEffect(() => {
    if (!open || !check || !marketplaceId) return;
    let live = true;
    setDecisions(null);
    setFull(null);
    (async () => {
      const res = await httpClient.get<any>(`ai-activity/checks/${check.id}`, { marketplace_id: marketplaceId }, true);
      if (!live) return;
      setDecisions(res.status ? ((res.data as any)?.data?.decisions ?? []) : []);
      setFull(res.status ? ((res.data as any)?.data?.check ?? null) : null);
    })();
    return () => { live = false; };
  }, [open, check?.id, marketplaceId]);

  const shown = full ?? (check as AiCheck | null);

  // Raised / lowered / kept / measuring come from the check; held and watching are counted
  // from the rows (older checks have none).
  const rowCount = (a: AiDecision["action"]) => (decisions ?? []).filter((d) => d.action === a).length;
  const counts: Record<Tab, number> = {
    raised: shown?.raised ?? 0,
    lowered: shown?.lowered ?? 0,
    held: shown?.held ?? rowCount("held"),
    watching: shown?.watching ?? rowCount("watching"),
    kept: shown?.kept ?? 0,
    measuring: shown?.measuring ?? 0,
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={760}
      title={shown?.at ? `AI check · ${dateTimeText(shown.at)}` : "AI check"}
    >
      {shown?.headline && <div className="text-gray-700 fs-6 mb-4">{shown.headline}</div>}
      {(shown?.skipped_campaigns?.length ?? 0) > 0 && (
        <div className="bg-light-warning rounded px-4 py-3 mb-4 fs-7 text-gray-800">
          <b>{shown!.skipped_campaigns!.length}</b> of {shown!.campaigns_in_scope} managed campaigns had nothing to check:
          <ul className="mb-0 mt-2 ps-5">
            {shown!.skipped_campaigns!.slice(0, 20).map((s) => (
              <li key={s.campaign_id}>{s.campaign_name || s.campaign_id}: {s.reason}</li>
            ))}
            {shown!.skipped_campaigns!.length > 20 && <li>and {shown!.skipped_campaigns!.length - 20} more</li>}
          </ul>
        </div>
      )}
      {shown && (shown.left_alone ?? 0) > 0 && (
        <div className="bg-light-success rounded px-4 py-3 mb-4 fs-7 text-gray-800">
          ✅ <b>{(shown.left_alone ?? 0).toLocaleString("en-US")}</b> keywords were already on track, so the AI looked and left them alone on purpose.
          {(counts.watching ?? 0) > 0 && <> Keywords with spend and no sale yet are listed under <b>Spend, no sale yet</b>, each with why the AI is waiting.</>}
        </div>
      )}
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as Tab)}
        items={TABS.filter((t) => counts[t.key] > 0 || t.key === "raised" || t.key === "lowered").map((t) => ({
          key: t.key,
          label: `${t.label} (${counts[t.key].toLocaleString("en-US")})`,
          children: decisions === null ? (
            <Skeleton active paragraph={{ rows: 4 }} />
          ) : (() => {
            const rows = decisions.filter((d) => t.actions.includes(d.action));
            return rows.length ? (
              <div style={{ maxHeight: 420, overflowY: "auto" }}>{rows.map((d) => <Row key={d.id} d={d} />)}</div>
            ) : <Empty description={t.empty} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
          })(),
        }))}
      />
    </Modal>
  );
}

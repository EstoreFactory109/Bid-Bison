import { Empty, Modal, Skeleton, Tabs, Tag } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { dateTimeText, type AiCheck, type AiDecision } from "./use-ai-summary";

/**
 * One AI check, keyword by keyword: what it adjusted, what it kept because the last change
 * worked, and what it left alone while still measuring. Each row carries the plain-words
 * reason the server wrote when it made the call. Keywords that were simply fine are only
 * counted (the card shows that number), not listed.
 */

type Tab = "changed" | "kept" | "measuring";

const TABS: Array<{ key: Tab; label: string; actions: AiDecision["action"][]; empty: string }> = [
  { key: "changed", label: "Adjusted", actions: ["raise", "lower"], empty: "The AI did not change any bids in this check." },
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
  check: AiCheck | null;
  marketplaceId: string | null;
  initialTab?: Tab;
  onClose: () => void;
}) {
  const [decisions, setDecisions] = useState<AiDecision[] | null>(null);
  const [tab, setTab] = useState<Tab>(initialTab ?? "changed");

  useEffect(() => { if (open) setTab(initialTab ?? "changed"); }, [open, initialTab]);

  useEffect(() => {
    if (!open || !check || !marketplaceId) return;
    let live = true;
    setDecisions(null);
    (async () => {
      const res = await httpClient.get<any>(`ai-activity/checks/${check.id}`, { marketplace_id: marketplaceId }, true);
      if (live) setDecisions(res.status ? ((res.data as any)?.data?.decisions ?? []) : []);
    })();
    return () => { live = false; };
  }, [open, check, marketplaceId]);

  const counts: Record<Tab, number> = {
    changed: check ? check.raised + check.lowered : 0,
    kept: check?.kept ?? 0,
    measuring: check?.measuring ?? 0,
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={760}
      title={check ? `AI check · ${dateTimeText(check.at)}` : "AI check"}
    >
      {check?.headline && <div className="text-gray-700 fs-6 mb-4">{check.headline}</div>}
      {check && check.left_alone > 0 && (
        <div className="bg-light-success rounded px-4 py-3 mb-4 fs-7 text-gray-800">
          ✅ <b>{check.left_alone.toLocaleString("en-US")}</b> keywords were already on track, so the AI looked and left them alone on purpose.
        </div>
      )}
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as Tab)}
        items={TABS.map((t) => ({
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

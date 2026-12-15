import { Empty, Modal, Skeleton, Tabs, Tag } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";
import { CHECK_GROUPS, heldSplit, visibleGroups, type GroupKey } from "./check-groups";
import { bucketsOf, dateTimeText, type AiCheck, type AiDecision } from "./use-ai-summary";

/**
 * One AI check, keyword by keyword, in the same groups as the report card's boxes (check-groups.ts):
 * every keyword is in exactly one tab, so the tabs add up to the number checked. Tabs with rows
 * list each keyword with the plain-words reason the server wrote (raised and lowered with old and
 * new bid, held back and why, spend with no sale yet and why, kept, measuring, did not go through
 * and why); the groups that are only counted (on track, your own changes, comparison group) say
 * what they mean.
 */

export type Tab = GroupKey;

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
        {d.action === "not_applied" && bids && <Tag className="m-0">not sent: {bids}</Tag>}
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

  const groups = shown ? bucketsOf(shown) : null;
  const tabs = groups ? visibleGroups(groups) : CHECK_GROUPS.filter((g) => g.always);
  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      width={760}
      title={shown?.at ? `AI check · ${dateTimeText(shown.at)}` : "AI check"}
    >
      {/* An older check's headline used overlapping groups that do not match the tabs: not shown. */}
      {shown?.headline && shown.groups_recorded !== false && <div className="text-gray-700 fs-6 mb-4">{shown.headline}</div>}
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
      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as Tab)}
        items={tabs.map((t) => {
          const count = groups?.[t.key] ?? 0;
          const split = t.key === "held" && groups ? heldSplit(groups) : "";
          return {
            key: t.key,
            label: `${t.tab} (${count.toLocaleString("en-US")})`,
            children: !t.actions.length ? (
              // Only counted, never listed: say what the group means.
              <div className="text-gray-700 fs-7 py-3">{t.about}</div>
            ) : decisions === null ? (
              <Skeleton active paragraph={{ rows: 4 }} />
            ) : (() => {
              const rows = decisions.filter((d) => t.actions.includes(d.action));
              if (!rows.length) return <Empty description={t.about} image={Empty.PRESENTED_IMAGE_SIMPLE} />;
              return (
                <>
                  {split && <div className="text-muted fs-7 mb-2">{split}</div>}
                  {rows.length < count && (
                    <div className="text-muted fs-7 mb-2">
                      Showing {rows.length.toLocaleString("en-US")} of {count.toLocaleString("en-US")}
                      {t.key === "watching" ? ", the ones with the most spend" : ""}.
                    </div>
                  )}
                  <div style={{ maxHeight: 420, overflowY: "auto" }}>{rows.map((d) => <Row key={d.id} d={d} />)}</div>
                </>
              );
            })(),
          };
        })}
      />
    </Modal>
  );
}

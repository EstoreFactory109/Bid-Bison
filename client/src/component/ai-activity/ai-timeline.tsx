import { Empty, Skeleton } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { httpClient } from "../../core/api/httpClient";
import { historyDayLink } from "../../modules/pages/history/lib/describe";
import CheckDetailsModal from "./check-details-modal";
import { dateTimeText, useAiSummary } from "./use-ai-summary";

/**
 * The AI's diary: every check, the day results for earlier changes came in, and the
 * keywords it found, the selling search terms it moved to manual campaigns and the wasted
 * ones it blocked. Newest first. A check opens keyword by keyword; a found / moved / blocked
 * line opens the History page on that day, where each of those changes is listed. This is where "the AI is learning" shows up: an old decision comes
 * back with its result.
 */

interface Item {
  at: number;
  /** moved: selling search terms moved from automatic to manual campaigns (not waste). */
  kind: "check" | "results" | "found" | "blocked" | "moved" | "failed";
  title: string;
  check_id: number | null;
}

const LOOK: Record<Item["kind"], { icon: string; tone: string }> = {
  check:   { icon: "🤖", tone: "primary" },
  results: { icon: "✅", tone: "success" },
  found:   { icon: "🔍", tone: "info" },
  blocked: { icon: "🛡️", tone: "warning" },
  moved:   { icon: "🌱", tone: "success" },
  failed:  { icon: "⚠️", tone: "danger" },
};

export default function AiTimeline({
  marketplaceId, limit = 30, refreshKey = 0,
}: {
  marketplaceId: string | null | undefined;
  limit?: number;
  refreshKey?: number;
}) {
  const { summary } = useAiSummary(marketplaceId, refreshKey);
  const [items, setItems] = useState<Item[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (!marketplaceId || !summary?.active) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("ai-activity/timeline", { marketplace_id: marketplaceId, limit }, true);
      if (live) setItems(res.status ? ((res.data as any)?.data ?? []) : []);
    })();
    return () => { live = false; };
  }, [marketplaceId, summary?.active, limit, refreshKey]);

  if (!marketplaceId || !summary?.active) return null;
  if (items === null) return <Skeleton active paragraph={{ rows: 4 }} />;
  if (!items.length) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="The AI's first check will appear here." />;
  }

  return (
    <>
      <div className="border border-gray-300 rounded">
        {items.map((it, i) => {
          const look = LOOK[it.kind];
          const toHistory = it.kind === "found" || it.kind === "blocked" || it.kind === "moved";
          const clickable = it.check_id != null || toHistory;
          const open = (): void => {
            if (it.check_id != null) setOpenId(it.check_id);
            else if (toHistory) navigate(historyDayLink(it.at));
          };
          return (
            <div
              key={`${it.kind}-${it.at}-${i}`}
              role={clickable ? "button" : undefined}
              title={toHistory ? "See these changes on the History page" : undefined}
              onClick={clickable ? open : undefined}
              className={`d-flex align-items-center gap-4 px-5 py-4${i === items.length - 1 ? "" : " border-bottom border-gray-300"}`}
              style={clickable ? { cursor: "pointer" } : undefined}
            >
              <div className="symbol symbol-40px flex-shrink-0">
                <span className={`symbol-label bg-light-${look.tone} fs-3`}>{look.icon}</span>
              </div>
              <div className="flex-grow-1 min-w-0 fs-6 text-gray-900">{it.title}</div>
              <span className="text-muted fs-7 flex-shrink-0">{dateTimeText(it.at)}</span>
            </div>
          );
        })}
      </div>
      <CheckDetailsModal
        open={openId !== null}
        check={openId !== null ? { id: openId } : null}
        marketplaceId={marketplaceId}
        onClose={() => setOpenId(null)}
      />
    </>
  );
}

/** The timeline in a card with a heading, for pages that have no tab to put it in. */
export function AiTimelineCard({ marketplaceId }: { marketplaceId: string | null | undefined }) {
  const { summary } = useAiSummary(marketplaceId);
  if (!marketplaceId || !summary?.active) return null;
  return (
    <div className="card mb-6">
      <div className="card-header border-0 pt-5">
        <h3 className="card-title fw-bold m-0">AI activity</h3>
      </div>
      <div className="card-body pt-2">
        <AiTimeline marketplaceId={marketplaceId} limit={15} />
      </div>
    </div>
  );
}

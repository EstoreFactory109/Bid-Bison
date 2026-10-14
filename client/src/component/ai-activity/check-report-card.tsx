import { Button } from "antd";
import { useState } from "react";
import CheckDetailsModal from "./check-details-modal";
import { dateTimeText, inText, useAiSummary } from "./use-ai-summary";

/**
 * The AI Check Report: the proof, every 48 hours, that the AI looked at the seller's account
 * and decided something — including the checks that changed nothing, which are shown as the
 * work they are ("left alone on purpose"). Every number is a count from a real check; with no
 * check yet the card says when the first one is due instead of showing zeros.
 *
 * Renders nothing when no AI strategy is switched on for the marketplace, so it never
 * promises work nothing is doing.
 */

type Tab = "changed" | "kept" | "measuring";

function Tile({
  icon, count, label, tone, onClick,
}: {
  icon: string; count: number; label: string; tone: string; onClick?: () => void;
}) {
  const body = (
    <>
      <div className="fs-2x fw-bold text-gray-900 lh-1">{count.toLocaleString("en-US")}</div>
      <div className="fs-7 text-gray-700 mt-2">{icon} {label}</div>
    </>
  );
  const cls = `rounded px-5 py-4 bg-light-${tone} flex-grow-1 text-start border-0`;
  return onClick && count > 0 ? (
    <button type="button" className={cls} style={{ minWidth: 170, cursor: "pointer" }} onClick={onClick}>{body}</button>
  ) : (
    <div className={cls} style={{ minWidth: 170 }}>{body}</div>
  );
}

export default function CheckReportCard({
  marketplaceId, refreshKey = 0,
}: {
  marketplaceId: string | null | undefined;
  refreshKey?: number;
}) {
  const { summary } = useAiSummary(marketplaceId, refreshKey);
  const [open, setOpen] = useState<Tab | null>(null);

  if (!marketplaceId || !summary || !summary.active) return null;
  const c = summary.last_check;
  const judged = c ? c.judged_worked + c.judged_flat + c.judged_worse : 0;

  return (
    <div className="card mb-6">
      <div className="card-header border-0 pt-5 flex-wrap gap-2">
        <h3 className="card-title fw-bold m-0">
          AI Check Report{c ? ` · ${dateTimeText(c.at)}` : ""}
        </h3>
        <span className="text-muted fs-7">
          {summary.running
            ? "AI is analysing your account now…"
            : summary.next_check_at ? `Next check ${inText(summary.next_check_at)}` : "Checks every 48 hours"}
        </span>
      </div>
      <div className="card-body pt-2">
        {!c ? (
          <div className="fs-6 text-gray-800">
            {summary.running
              ? "The AI is running its first check of your account right now."
              : `Your AI is set up and watching ${summary.active_strategies} ${summary.active_strategies === 1 ? "strategy" : "strategies"}. ` +
                (summary.next_check_at ? `Its first check is ${inText(summary.next_check_at)}.` : "Its first check is coming up.")}
            <div className="text-muted fs-7 mt-1">Every check, even one that changes nothing, will be reported here.</div>
          </div>
        ) : (
          <>
            <div className="fs-5 text-gray-900 mb-4">
              AI checked <b>{c.seen.toLocaleString("en-US")}</b> keywords
              {c.campaigns > 0 && <> across <b>{c.campaigns}</b> {c.campaigns === 1 ? "campaign" : "campaigns"}</>}.
            </div>
            <div className="d-flex flex-wrap gap-3 mb-4">
              <Tile icon="✅" count={c.left_alone} label="on track, left alone on purpose" tone="success" />
              <Tile
                icon="🔧" count={c.raised + c.lowered} tone="primary"
                label={`bids adjusted (${c.raised} up · ${c.lowered} down)`}
                onClick={() => setOpen("changed")}
              />
              <Tile icon="👍" count={c.kept} label="kept: last change is working" tone="success" onClick={() => setOpen("kept")} />
              <Tile icon="⏳" count={c.measuring} label="still measuring the last change" tone="warning" onClick={() => setOpen("measuring")} />
            </div>
            {c.headline && <div className="text-gray-700 fs-6">{c.headline}</div>}
            {judged > 0 && (
              <div className="text-gray-700 fs-6 mt-2">
                Results are in for <b>{judged}</b> earlier {judged === 1 ? "change" : "changes"}:{" "}
                <b className="text-success">{c.judged_worked} worked</b>
                {c.judged_flat > 0 && <>, {c.judged_flat} made little difference</>}
                {c.judged_worse > 0 && <>, {c.judged_worse} did not help and will be tried again</>}.
              </div>
            )}
            <div className="mt-4">
              <Button onClick={() => setOpen("changed")}>See every keyword</Button>
            </div>
          </>
        )}
      </div>
      <CheckDetailsModal
        open={open !== null}
        check={c}
        marketplaceId={marketplaceId ?? null}
        initialTab={open ?? undefined}
        onClose={() => setOpen(null)}
      />
    </div>
  );
}

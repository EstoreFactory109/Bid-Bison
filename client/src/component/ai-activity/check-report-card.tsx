import { Button } from "antd";
import { useState } from "react";
import CheckDetailsModal, { type Tab } from "./check-details-modal";
import { dateTimeText, inText, useAiSummary } from "./use-ai-summary";

/**
 * The AI Check Report: the proof, every 48 hours, that the AI looked at the seller's account
 * and decided something — including the checks that changed nothing, which are shown as the
 * work they are ("left alone on purpose"). Every number is a count from a real check; with no
 * check yet the card says when the first one is due instead of showing zeros.
 *
 * Renders nothing when no AI strategy is switched on for the marketplace, so it never
 * promises work nothing is doing. `embedded` drops the card chrome, for use inside a tab.
 */


const ACCENT: Record<string, string> = {
  success: "#17c653", primary: "#1b84ff", warning: "#f6c000", muted: "#99a1b7",
};

export function Stat({
  count, label, accent, onClick, sub,
}: {
  count: number | string; label: string; accent: keyof typeof ACCENT; onClick?: () => void; sub?: string;
}) {
  const clickable = Boolean(onClick);
  const body = (
    <>
      <div className="d-flex align-items-center gap-2 mb-1">
        <span className="rounded-circle flex-shrink-0" style={{ width: 8, height: 8, background: ACCENT[accent] }} />
        <span className="fs-7 text-gray-600">{label}</span>
      </div>
      <div className="fs-2 fw-bold text-gray-900 lh-1">
        {typeof count === "number" ? count.toLocaleString("en-US") : count}
      </div>
      {sub && <div className="fs-8 text-muted mt-2">{sub}</div>}
    </>
  );
  const cls = "border border-gray-300 rounded px-4 py-3 bg-body text-start flex-grow-1";
  const style = { minWidth: 150, flexBasis: 0 };
  return clickable ? (
    <button type="button" className={`${cls} btn-active-light`} style={{ ...style, cursor: "pointer" }} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className={cls} style={style}>{body}</div>
  );
}

export default function CheckReportCard({
  marketplaceId, refreshKey = 0, embedded = false,
}: {
  marketplaceId: string | null | undefined;
  refreshKey?: number;
  embedded?: boolean;
}) {
  const { summary } = useAiSummary(marketplaceId, refreshKey);
  const [open, setOpen] = useState<Tab | null>(null);

  if (!marketplaceId || !summary || !summary.active) return null;
  const c = summary.last_check;
  const judged = c ? c.judged_worked + c.judged_flat + c.judged_worse : 0;
  const when = summary.running
    ? "AI is analysing your account now…"
    : summary.next_check_at ? `Next check ${inText(summary.next_check_at)}` : "Checks every 48 hours";

  const body = !c ? (
    <div className="fs-6 text-gray-800">
      {summary.running
        ? "The AI is running its first check of your account right now."
        : `Your AI is set up and watching ${summary.active_strategies} ${summary.active_strategies === 1 ? "strategy" : "strategies"}. ` +
          (summary.next_check_at ? `Its first check is ${inText(summary.next_check_at)}.` : "Its first check is coming up.")}
      <div className="text-muted fs-7 mt-1">Every check, even one that changes nothing, will be reported here.</div>
    </div>
  ) : (
    <>
      <div className="fs-6 text-gray-800 mb-4">
        Checked <b>{c.seen.toLocaleString("en-US")}</b> keywords
        {c.campaigns > 0 && (c.campaigns_in_scope ?? 0) > c.campaigns ? (
          // Not every managed campaign could be looked at: say how many, and the details say why.
          <> across <b>{c.campaigns}</b> of {c.campaigns_in_scope} campaigns{" "}
            <a className="fs-7" onClick={() => setOpen("raised")} role="button">(why not all?)</a></>
        ) : c.campaigns > 0 && <> across <b>{c.campaigns}</b> {c.campaigns === 1 ? "campaign" : "campaigns"}</>}
        {embedded && <span className="text-muted"> · {dateTimeText(c.at)}</span>}
      </div>
      <div className="d-flex flex-wrap gap-3">
        <Stat accent="success" count={c.left_alone} label="On track, left alone" />
        <Stat
          accent="primary" count={c.raised}
          label="Bids raised"
          onClick={c.raised > 0 ? () => setOpen("raised") : undefined}
        />
        <Stat
          accent="primary" count={c.lowered}
          label="Bids lowered"
          onClick={c.lowered > 0 ? () => setOpen("lowered") : undefined}
        />
        {(c.watching ?? 0) > 0 && (
          <Stat accent="warning" count={c.watching ?? 0} label="Spend, no sale yet" onClick={() => setOpen("watching")} />
        )}
        <Stat accent="success" count={c.kept} label="Kept, it's working" onClick={c.kept > 0 ? () => setOpen("kept") : undefined} />
        <Stat accent="warning" count={c.measuring} label="Measuring last change" onClick={c.measuring > 0 ? () => setOpen("measuring") : undefined} />
      </div>
      <div className="d-flex flex-wrap align-items-center justify-content-between gap-3 mt-4">
        <div className="text-gray-700 fs-7">
          {judged > 0 ? (
            <>
              Results in for <b>{judged}</b> earlier {judged === 1 ? "change" : "changes"}:{" "}
              <b className="text-success">{c.judged_worked} worked</b>
              {c.judged_flat > 0 && <>, {c.judged_flat} made little difference or had too little data to tell</>}
              {c.judged_worse > 0 && <>, {c.judged_worse} will be tried again</>}.
            </>
          ) : (
            <span className="text-muted">The AI waits about a week to judge each change before touching that keyword again.</span>
          )}
        </div>
        <Button onClick={() => setOpen(c.raised > 0 || c.lowered === 0 ? "raised" : "lowered")}>See every keyword</Button>
      </div>
    </>
  );

  const modal = (
    <CheckDetailsModal
      open={open !== null}
      check={c}
      marketplaceId={marketplaceId ?? null}
      initialTab={open ?? undefined}
      onClose={() => setOpen(null)}
    />
  );

  if (embedded) return <div>{body}{modal}</div>;

  return (
    <div className="card mb-6">
      <div className="card-header border-0 pt-5 flex-wrap gap-2">
        <h3 className="card-title fw-bold m-0">
          AI Check Report{c ? ` · ${dateTimeText(c.at)}` : ""}
        </h3>
        <span className="text-muted fs-7">{when}</span>
      </div>
      <div className="card-body pt-2">{body}</div>
      {modal}
    </div>
  );
}

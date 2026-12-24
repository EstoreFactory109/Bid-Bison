import { Tooltip } from "antd";
import { useContext, useState } from "react";
import { useNavigate } from "react-router-dom";
import { GlobalContext } from "../../commonContext";
import CheckDetailsModal from "./check-details-modal";
import { agoText, inText, sellerMarketplaceOf, useAiSummary, type AiSummary } from "./use-ai-summary";
import { AUTOPILOT_PATH, approvalLines } from "./approval-notice";

/**
 * The small "AI is working" pill in the header, on every page. Green dot, when the AI last
 * checked, when it checks next; the dot pulses while a check is running. Click it to open the
 * last check keyword by keyword.
 *
 * Sellers only. One status, the same as the AI Check Report under it (aiPillState): "AI active"
 * whenever an AI strategy is switched on for the selected marketplace, with or without Autopilot
 * (Autopilot being off is said in the tooltip). The grey "AI / Autopilot is inactive" only when
 * no AI strategy is on and Autopilot is not running; clicking it opens the Autopilot page.
 * Autopilot on with no strategy running yet shows nothing.
 */

const PULSE_CSS = `
@keyframes ai-pill-pulse { 0% { box-shadow: 0 0 0 0 rgba(23,198,83,.55); } 70% { box-shadow: 0 0 0 7px rgba(23,198,83,0); } 100% { box-shadow: 0 0 0 0 rgba(23,198,83,0); } }
.ai-pill-dot--live { animation: ai-pill-pulse 1.6s infinite; }
`;

/**
 * The pill's one status. `active`: an AI strategy is switched on (it is checked every 48 hours,
 * Autopilot or not). `inactive`: no AI strategy and no Autopilot running. `hidden`: Autopilot is
 * on with nothing running yet (the Autopilot page says why). Pure.
 */
export function aiPillState(s: Pick<AiSummary, "active" | "autopilot_on" | "approval">): "approval" | "active" | "inactive" | "hidden" {
  // Ask me first with something waiting comes first: it is the one state the seller must act on.
  if (s.approval) return "approval";
  if (s.active) return "active";
  // An older server that does not send the flag: nothing, as before.
  return s.autopilot_on === false ? "inactive" : "hidden";
}

/** What the green pill's tooltip says; Autopilot being off is said here, not as the status. */
export function pillTooltip(s: Pick<AiSummary, "autopilot_on" | "last_check" | "active_strategies">): string {
  const n = s.active_strategies;
  const base = s.last_check
    ? "See what the AI did in its last check."
    : "The AI checks your strategies every 48 hours.";
  const running = `${n.toLocaleString("en-US")} AI ${n === 1 ? "strategy is" : "strategies are"} switched on.`;
  return s.autopilot_on === false
    ? `${base} ${running} Autopilot is off: your AI strategies run on their own.`
    : `${base} ${running}`;
}

export default function AiPill() {
  const ctx = useContext(GlobalContext) as any;
  const marketplaceId = sellerMarketplaceOf(ctx?.data);
  const { summary } = useAiSummary(marketplaceId);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (!marketplaceId || !summary) return null;
  const state = aiPillState(summary);
  if (state === "hidden") return null;
  // Waiting for the seller's OK (Ask me first): amber, and a click opens the Autopilot page.
  if (state === "approval") {
    return (
      <Tooltip title={`${approvalLines(summary.approval).join(" ")} Click to review it on the Autopilot page.`} placement="bottom">
        <button
          type="button"
          onClick={() => navigate(AUTOPILOT_PATH)}
          className="d-flex align-items-center gap-2 border-0 rounded-pill px-4 py-2 bg-light-warning text-gray-800 fs-7 fw-semibold"
          style={{ cursor: "pointer", whiteSpace: "nowrap" }}
        >
          <span className="rounded-circle flex-shrink-0" style={{ width: 9, height: 9, background: "#f6c000" }} />
          <span>Autopilot: approval needed</span>
        </button>
      </Tooltip>
    );
  }
  // Nothing running: grey dot, and a click opens the Autopilot page to start it.
  if (state === "inactive") {
    return (
      <Tooltip title="No AI strategy is switched on and Autopilot is not running. Click to open the Autopilot page." placement="bottom">
        <button
          type="button"
          onClick={() => navigate("/automation/autopilot")}
          className="d-flex align-items-center gap-2 border-0 rounded-pill px-4 py-2 bg-light text-gray-700 fs-7 fw-semibold"
          style={{ cursor: "pointer", whiteSpace: "nowrap" }}
        >
          <span className="rounded-circle flex-shrink-0" style={{ width: 9, height: 9, background: "#9aa0a6" }} />
          <span>AI / Autopilot is inactive</span>
        </button>
      </Tooltip>
    );
  }
  const c = summary.last_check;

  // A check that did not finish, or one more than a day late, is said plainly: a silent
  // missed day read as "AI active" while nothing was being changed.
  const problem = !summary.running && (summary.last_failed_at || summary.overdue);
  const text = summary.running
    ? "AI is analysing your account…"
    : summary.last_failed_at
      ? `Last check did not finish${summary.next_check_at ? ` · runs again ${inText(summary.next_check_at)}` : ""}`
    : summary.overdue && c
      ? `Check overdue, last ${agoText(c.at)}${summary.next_check_at ? ` · next ${inText(summary.next_check_at)}` : ""}`
    : c
      ? `Checked ${agoText(c.at)}${summary.next_check_at ? ` · next ${inText(summary.next_check_at)}` : ""}`
      : summary.next_check_at ? `First check ${inText(summary.next_check_at)}` : "Watching your campaigns";

  return (
    <>
      <style>{PULSE_CSS}</style>
      <Tooltip title={pillTooltip(summary)} placement="bottom">
        <button
          type="button"
          onClick={() => c && setOpen(true)}
          className={`d-flex align-items-center gap-2 border-0 rounded-pill px-4 py-2 ${problem ? "bg-light-warning" : "bg-light-success"} text-gray-800 fs-7 fw-semibold`}
          style={{ cursor: c ? "pointer" : "default", whiteSpace: "nowrap" }}
        >
          <span
            className={`rounded-circle flex-shrink-0 ${summary.running ? "ai-pill-dot--live" : ""}`}
            style={{ width: 9, height: 9, background: problem ? "#f6c000" : "#17c653" }}
          />
          <span>AI active</span>
          <span className="text-gray-600 d-none d-xl-inline">· {text}</span>
        </button>
      </Tooltip>
      <CheckDetailsModal open={open} check={c} marketplaceId={marketplaceId} onClose={() => setOpen(false)} />
    </>
  );
}

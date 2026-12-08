import { Tooltip } from "antd";
import { useContext, useState } from "react";
import { useNavigate } from "react-router-dom";
import { GlobalContext } from "../../commonContext";
import CheckDetailsModal from "./check-details-modal";
import { agoText, inText, useAiSummary } from "./use-ai-summary";

/**
 * The small "AI is working" pill in the header, on every page. Green dot, when the AI last
 * checked, when it checks next; the dot pulses while a check is running. Click it to open the
 * last check keyword by keyword.
 *
 * Sellers only. "Active" only when Autopilot is set up and an AI strategy is switched on for the
 * selected marketplace: a pill that said "active" with nothing running would be the one thing
 * here that is false. An account that has not set Autopilot up gets a grey dot and "AI /
 * Autopilot is inactive"; clicking it opens the Autopilot page.
 */

const PULSE_CSS = `
@keyframes ai-pill-pulse { 0% { box-shadow: 0 0 0 0 rgba(23,198,83,.55); } 70% { box-shadow: 0 0 0 7px rgba(23,198,83,0); } 100% { box-shadow: 0 0 0 0 rgba(23,198,83,0); } }
.ai-pill-dot--live { animation: ai-pill-pulse 1.6s infinite; }
`;

function marketplaceOf(raw: unknown): string | null {
  try {
    const acc = JSON.parse(String(raw ?? "null"));
    return acc?.marketplace_id ? String(acc.marketplace_id) : null;
  } catch {
    return null;
  }
}

export default function AiPill() {
  const ctx = useContext(GlobalContext) as any;
  const userType = String(ctx?.data?.user_type ?? localStorage.getItem("user_type") ?? "");
  const isSeller = userType === "3" || userType === "4";
  const marketplaceId = isSeller ? marketplaceOf(ctx?.data?.selected_account ?? localStorage.getItem("selected_account")) : null;
  const { summary } = useAiSummary(marketplaceId);
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();

  if (!marketplaceId || !summary) return null;
  // Autopilot not set up: grey dot, and a click opens the Autopilot page to start it.
  if (summary.autopilot_on === false) {
    return (
      <Tooltip title="Autopilot is not set up. Click to open the Autopilot page." placement="bottom">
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
  if (!summary.active) return null;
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
      <Tooltip title={c ? "See what the AI did in its last check" : "The AI checks your strategies every 48 hours"} placement="bottom">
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

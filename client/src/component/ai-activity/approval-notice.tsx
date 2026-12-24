import { useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../commonContext";
import { accountScopeOf } from "../../core/report/accountScope";
import { sellerMarketplaceOf, useAiSummary, type AiApproval } from "./use-ai-summary";

/**
 * "Ask me first" sellers: Autopilot waits for their OK, and until Dec 2026 only the Autopilot
 * page said so (plans sat staged for weeks). Three reminders, all from the one summary request
 * (useAiSummary shares it): the amber header pill (ai-pill.tsx), a dot on the sidebar's
 * Autopilot item (ApprovalDot) and a corner panel once a day (ApprovalPanel).
 */

export const AUTOPILOT_PATH = "/automation/autopilot";

/** The waiting items in plain words, one line each. Pure. */
export function approvalLines(a: AiApproval | null | undefined): string[] {
  if (!a) return [];
  const lines: string[] = [];
  if (a.plan) {
    const n = a.plan.campaigns;
    lines.push(`Autopilot has a plan for ${n == null ? "your campaigns" : `${n.toLocaleString("en-US")} campaign${n === 1 ? "" : "s"}`} waiting for your approval.`);
  }
  if (a.budget) lines.push("Your monthly budget needs your OK before Autopilot changes campaign budgets.");
  return lines;
}

/** The header account's approval state; null outside a seller session or while loading. */
export function useApproval(): AiApproval | null {
  const ctx = useContext(GlobalContext) as any;
  const { summary } = useAiSummary(sellerMarketplaceOf(ctx?.data));
  return summary?.approval ?? null;
}

/** A small red dot after the sidebar's Autopilot label while something waits. */
export function ApprovalDot() {
  const approval = useApproval();
  if (!approval) return null;
  return (
    <span
      title="Waiting for your approval"
      aria-label="Waiting for your approval"
      className="rounded-circle ms-2 flex-shrink-0"
      style={{ display: "inline-block", width: 8, height: 8, background: "#B3261E", verticalAlign: "middle" }}
    />
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/**
 * A panel in the top-right corner (the stock panel takes the bottom right), once a day per
 * account and marketplace; hidden on the Autopilot page itself, where the banner says it.
 */
export function ApprovalPanel() {
  const ctx = useContext(GlobalContext) as any;
  const navigate = useNavigate();
  const location = useLocation();
  const approval = useApproval();
  const marketplaceId = sellerMarketplaceOf(ctx?.data);
  const key = marketplaceId ? `autopilot_approval_hidden:${accountScopeOf(ctx?.data)}|${marketplaceId}` : "";
  const [hiddenKey, setHiddenKey] = useState<string | null>(null);

  // Read per account: switching accounts shows that account's state.
  useEffect(() => {
    try { setHiddenKey(key && localStorage.getItem(key) === today() ? key : null); } catch { setHiddenKey(null); }
  }, [key]);

  const lines = approvalLines(approval);
  if (!key || !lines.length || hiddenKey === key || location.pathname.startsWith(AUTOPILOT_PATH)) return null;

  const hideForToday = () => {
    try { localStorage.setItem(key, today()); } catch { /* hidden for this render anyway */ }
    setHiddenKey(key);
  };
  const review = () => { hideForToday(); navigate(AUTOPILOT_PATH); };

  return (
    <div
      role="dialog"
      aria-label="Autopilot is waiting for your approval"
      style={{
        position: "fixed", right: 24, top: 84, zIndex: 1000, width: 380, maxWidth: "calc(100vw - 32px)",
        background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", borderLeft: "4px solid #B3261E",
        borderRadius: 8, boxShadow: "0 8px 28px rgba(0,0,0,0.18)",
      }}
    >
      <div className="d-flex align-items-start justify-content-between gap-3 px-5 pt-4 pb-1">
        <div className="fw-bold fs-6" style={{ color: "var(--color-text-primary)" }}>Autopilot is waiting for you</div>
        <button type="button" className="btn btn-sm btn-icon btn-active-light" aria-label="Hide until tomorrow" onClick={hideForToday}>
          <i className="ki-outline ki-cross fs-2" />
        </button>
      </div>
      <div className="px-5 pb-2">
        {lines.map((l) => <p key={l} className="fs-7 text-gray-700 mb-2">{l}</p>)}
        <p className="fs-8 text-muted mb-2">You chose "Ask me first", so nothing changes on Amazon until you approve.</p>
      </div>
      <div className="d-flex justify-content-end gap-4 px-5 py-3" style={{ borderTop: "1px solid var(--color-border)" }}>
        <button type="button" className="btn btn-sm btn-light" onClick={hideForToday}>Later</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={review}>Review</button>
      </div>
    </div>
  );
}

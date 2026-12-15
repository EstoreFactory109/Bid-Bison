import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { safeJsonParse } from "../../../config";
import { isAdminSession } from "../../../core/auth/adminSession";
import { ESF_URL, signOutEverywhere } from "../../../core/auth/esfSession";

/**
 * eStore Factory clients wait here until their first Amazon fetch has arrived (GET onboarding/status `firstFetch`),
 * so they never land on empty pages. Checked on load, every 30 minutes and when the tab is shown again.
 * Staff inside an account and everyone not signed in through eStore Factory are never held.
 */
export type FirstFetch = { state: "loading" | "ready" | "delayed"; done: number; total: number };

const RECHECK_MS = 30 * 60 * 1000;

function isEsfClientSession(): boolean {
  const user = safeJsonParse(localStorage.getItem("user_data"), {}) as { login_source?: string };
  return user?.login_source === "esf" && !isAdminSession();
}

/** null = not held (ready, not an eStore Factory client, or the check failed: never lock out on an error). */
export function useFirstFetchHold(enabled: boolean): FirstFetch | null {
  const [hold, setHold] = useState<FirstFetch | null>(null);
  useEffect(() => {
    if (!enabled || !isEsfClientSession()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const check = async () => {
      if (finished) return;
      clearTimeout(timer);
      try {
        const res = (await MakeApiCall("onboarding/status", "get", null, true)) as any;
        const f = res?.data?.data?.firstFetch as FirstFetch | null | undefined;
        if (cancelled) return;
        if (!f || f.state === "ready") { finished = true; setHold(null); return; }
        setHold(f);
      } catch {
        if (!cancelled) setHold(null);
      }
      if (!cancelled) timer = setTimeout(check, RECHECK_MS);
    };
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    void check();
    return () => { cancelled = true; clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [enabled]);
  return hold;
}

const DataLoading = ({ status }: { status: FirstFetch }) => {
  const supportEmail = "support@bidbison.com";
  const delayed = status.state === "delayed";
  const pct = status.total > 0 ? Math.min(100, Math.round((status.done / status.total) * 100)) : 0;
  return (
    <div
      style={{
        position: "fixed", inset: 0, zIndex: 2000, display: "flex", alignItems: "center", justifyContent: "center", padding: 24,
        background: "linear-gradient(135deg, var(--color-primary, #4b3fb5) 0%, var(--color-primary-active, #2f2680) 100%)",
      }}
    >
      <div style={{ maxWidth: 520, width: "100%", background: "rgba(255,255,255,0.98)", borderRadius: 20, boxShadow: "0 25px 50px rgba(0,0,0,0.28)", padding: "40px 32px", textAlign: "center" }}>
        <h2 className="fw-bold mb-3" style={{ fontSize: 24 }}>
          {delayed ? "Loading is taking longer than usual" : "We're loading your Amazon data"}
        </h2>
        <p className="text-muted mb-4" style={{ fontSize: 15, lineHeight: 1.6 }}>
          {delayed
            ? "Your Amazon data is taking longer than usual to arrive. Please contact support and we'll sort it out."
            : "Your campaigns, keywords and orders for the last two months are on their way. This usually takes a few hours. Bid Bison opens as soon as they're in; you can close this page and come back later."}
        </p>
        {!delayed && status.total > 0 && (
          <div className="mb-4" role="status" aria-live="polite">
            <div style={{ height: 8, borderRadius: 8, background: "#eceaf7", overflow: "hidden" }}>
              <div style={{ width: `${pct}%`, height: "100%", background: "var(--color-primary, #4b3fb5)", transition: "width .4s" }} />
            </div>
            <div className="text-muted mt-2" style={{ fontSize: 13 }}>
              {status.done.toLocaleString()} of {status.total.toLocaleString()} reports loaded
            </div>
          </div>
        )}
        <div className="d-flex gap-2 justify-content-center flex-wrap">
          {ESF_URL && (
            <a className="btn btn-primary" href={`${ESF_URL}/service-selection/`}>Back to eStore Factory</a>
          )}
          {delayed && (
            <a className="btn btn-light" href={`mailto:${supportEmail}?subject=${encodeURIComponent("My Amazon data is not loading")}`}>Contact support</a>
          )}
          <button type="button" className="btn btn-light" onClick={() => void signOutEverywhere()}>Sign out</button>
        </div>
      </div>
    </div>
  );
};

export default DataLoading;

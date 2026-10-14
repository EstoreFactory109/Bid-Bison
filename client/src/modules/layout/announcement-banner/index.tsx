import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CloseOutlined } from "@ant-design/icons";
import { MakeApiCall } from "../../../apis/make-api-call";
import { hasAuthToken } from "../../../core/auth/tokenStorage";
import { safeJsonParse } from "../../../config";
import { useAiRetention } from "../../../component/ai-activity/ai-retention";

// Bump the suffix whenever the message changes and dismissed users should see it
// again. v3: replaced the fixed "billing begins September 1" notice with a live
// per-account trial countdown, once real billing went in.
const DISMISS_KEY = "announcement_trial_countdown_v3";
const CSS_VAR = "--announcement-banner-height";

interface TrialState {
  daysLeft: number;
  hasPaymentMethod: boolean;
}

const AnnouncementBanner = () => {
  const [dismissed, setDismissed] = useState(
    () => localStorage.getItem(DISMISS_KEY) === "1"
  );
  const [trial, setTrial] = useState<TrialState | null>(null);
  // What the AI has done so far; null (and the plain message) until it has done something real.
  const ai = useAiRetention(trial !== null);
  const barRef = useRef<HTMLDivElement>(null);

  // Only signed-in accounts that are actually mid-trial have anything to say
  // here, so the check is cheap and skipped entirely for everyone else.
  useEffect(() => {
    if (dismissed || !hasAuthToken()) return;
    const userData = safeJsonParse(localStorage.getItem("user_data"));
    if (String(userData?.stripe_status ?? "").toLowerCase() !== "trialing") return;

    let cancelled = false;
    (MakeApiCall("subscription/details", "get", null, true) as Promise<any>)
      .then((res) => {
        if (cancelled || !res?.status) return;
        const data = res?.data ?? {};
        const trialEnd = data?.subscription_details?.trial_end;
        if (!trialEnd) return;
        setTrial({
          daysLeft: Math.max(0, Math.ceil((trialEnd * 1000 - Date.now()) / 86400000)),
          hasPaymentMethod: data?.has_payment_method === true,
        });
      })
      .catch(() => {
        /* the banner is informational — silence is the right failure mode */
      });
    return () => {
      cancelled = true;
    };
  }, [dismissed]);

  const visible = !dismissed && trial !== null;

  useEffect(() => {
    const el = barRef.current;
    if (!visible || !el) {
      document.documentElement.style.setProperty(CSS_VAR, "0px");
      return;
    }

    const setHeight = () =>
      document.documentElement.style.setProperty(CSS_VAR, `${el.offsetHeight}px`);
    setHeight();

    const observer = new ResizeObserver(setHeight);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty(CSS_VAR, "0px");
    };
  }, [visible]);

  if (!visible || !trial) return null;

  const dayLabel =
    trial.daysLeft === 0
      ? "today"
      : trial.daysLeft === 1
      ? "tomorrow"
      : `in ${trial.daysLeft} days`;

  return (
    <div
      ref={barRef}
      role="banner"
      style={{
        position: "relative",
        zIndex: 1200,
        width: "100%",
        background:
          "linear-gradient(90deg, var(--color-primary) 0%, var(--color-primary-active) 100%)",
        color: "#fff",
        padding: "8px 40px 8px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexWrap: "wrap",
        gap: "6px",
        fontSize: "13px",
        lineHeight: 1.4,
        textAlign: "center",
      }}
    >
      <span>
        {ai ? (
          <>
            <strong>Your free trial ends {dayLabel}.</strong> Your AI has run {ai.checks.toLocaleString("en-US")}{" "}
            {ai.checks === 1 ? "check" : "checks"}
            {ai.saved.amount > 0 && <>, stopped {ai.currency}{Math.round(ai.saved.amount).toLocaleString("en-US")} of wasted spend</>}
            {ai.keywords_managed > 0 && <> and is watching {ai.keywords_managed.toLocaleString("en-US")} keywords</>}.{" "}
            {trial.hasPaymentMethod ? "It keeps going automatically." : "Add a payment method to keep it running."}
          </>
        ) : trial.hasPaymentMethod ? (
          <>
            <strong>Your free trial ends {dayLabel}.</strong> Your subscription
            starts automatically — no action needed.
          </>
        ) : (
          <>
            <strong>Your free trial ends {dayLabel}.</strong> Add a payment
            method to keep your access — nothing is charged until then.
          </>
        )}
      </span>
      <Link
        to="/subscription-plan"
        style={{
          color: "#fff",
          fontWeight: 600,
          textDecoration: "underline",
          whiteSpace: "nowrap",
        }}
      >
        {trial.hasPaymentMethod ? "Manage Plan" : "Add Payment Method"}
      </Link>
      <button
        onClick={() => {
          localStorage.setItem(DISMISS_KEY, "1");
          setDismissed(true);
        }}
        aria-label="Dismiss announcement"
        style={{
          position: "absolute",
          right: "10px",
          top: "50%",
          transform: "translateY(-50%)",
          background: "transparent",
          border: "none",
          color: "#fff",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          padding: "4px",
        }}
      >
        <CloseOutlined style={{ fontSize: "12px" }} />
      </button>
    </div>
  );
};

export default AnnouncementBanner;

import React from "react";
import { useNavigate } from "react-router-dom";
import { signOutEverywhere } from "../../../core/auth/esfSession";
import { safeJsonParse } from "../../../config";
import { AiRetentionPanel, useAiRetention } from "../../../component/ai-activity/ai-retention";

/**
 * Full-screen lockout shown when a seller's subscription is no longer live —
 * most often a free trial that ended without a payment method, which Stripe
 * resolves by pausing the subscription.
 *
 * Unlike <AgencyInactive/>, this has a real self-serve way out: pick a plan.
 * Data and settings are untouched; only product access is paused.
 */
const SubscriptionLocked = () => {
  const navigate = useNavigate();
  const supportEmail = "support@bidbison.com";
  const ai = useAiRetention();

  const userData = safeJsonParse(localStorage.getItem("user_data"));
  const status = String(userData?.stripe_status ?? "").toLowerCase();

  const { title, message } =
    status === "past_due"
      ? {
          title: "Payment Failed",
          message:
            "We couldn't charge your card for this billing period. Update your payment method to restore access.",
        }
      : status === "paused"
      ? {
          title: "Your Free Trial Has Ended",
          // Also shown when a card was added but the first payment has not gone through,
          // so the copy points to Billing rather than asking for a card again.
          message:
            "Go to Billing to add a payment method, or to complete the payment for the card you already added. Your campaigns, rules and history are all still here, nothing has been deleted.",
        }
      : status === "canceled" || status === "inactive" || status === "canceling"
      ? {
          title: "Subscription Ended",
          message:
            "Your subscription has ended. Choose a plan to pick up exactly where you left off.",
        }
      : {
          // No status at all — signed up while card collection was required and
          // never completed checkout, so there was never a trial to end.
          title: "Choose a Plan to Get Started",
          message:
            "Pick a plan to unlock the platform. Every plan starts with a free trial, and you can cancel any time before it ends.",
        };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        background:
          "linear-gradient(135deg, var(--color-primary, #4b3fb5) 0%, var(--color-primary-active, #2f2680) 100%)",
      }}
    >
      <div
        style={{
          maxWidth: 520,
          width: "100%",
          background: "rgba(255,255,255,0.98)",
          borderRadius: 20,
          boxShadow: "0 25px 50px rgba(0,0,0,0.28)",
          padding: "40px 32px",
          textAlign: "center",
        }}
      >
        <div
          className="d-inline-flex align-items-center justify-content-center rounded-circle mb-4"
          style={{
            width: 80,
            height: 80,
            background: "rgba(232,160,32,0.14)",
          }}
        >
          <i className="fas fa-crown" style={{ fontSize: "2rem", color: "#E8A020" }} />
        </div>

        <h3 className="fw-bold mb-3" style={{ fontSize: "1.6rem", color: "#1f1f1f" }}>
          {title}
        </h3>

        <p className="mb-2 fs-5" style={{ color: "#444" }}>
          {message}
        </p>
        {ai && (
          <div className="my-4">
            <AiRetentionPanel
              data={ai}
              heading={`Don't lose your AI: it was watching ${ai.keywords_managed.toLocaleString("en-US")} keywords for you`}
            />
            <div className="fs-8 mt-2" style={{ color: "#777" }}>
              Its 48-hour checks are paused until you pick a plan. Nothing it learned is deleted.
            </div>
          </div>
        )}
        <p className="mb-5" style={{ color: "#777", fontSize: "0.95rem" }}>
          Plans start at $49/month. Upgrade, downgrade or cancel any time.
        </p>

        <div className="d-flex flex-column flex-sm-row gap-3 justify-content-center">
          <button
            type="button"
            className="btn btn-primary fw-bold px-5 py-3"
            style={{ borderRadius: 50 }}
            onClick={() => navigate("/subscription-plan")}
          >
            <i className={`fas ${status === "paused" || status === "past_due" ? "fa-credit-card" : "fa-rocket"} me-2`} />
            {status === "paused" || status === "past_due" ? "Go to Billing" : "Choose a Plan"}
          </button>
          <button
            type="button"
            className="btn btn-light fw-bold px-5 py-3"
            style={{ borderRadius: 50 }}
            onClick={async () => {
              // Common login: signs out of eStore Factory (every app) and goes to its sign-in page.
              if (await signOutEverywhere()) return;
              navigate("/sign-in", { replace: true });
            }}
          >
            Sign Out
          </button>
        </div>

        <p className="mt-5 mb-0" style={{ color: "#94A3B8", fontSize: "0.85rem" }}>
          Questions?{" "}
          <a href={`mailto:${supportEmail}`} style={{ fontWeight: 600 }}>
            {supportEmail}
          </a>
        </p>
      </div>
    </div>
  );
};

export default SubscriptionLocked;

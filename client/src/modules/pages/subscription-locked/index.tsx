import { Modal } from "antd";
import { useNavigate } from "react-router-dom";
import { safeJsonParse } from "../../../config";
import { AiRetentionPanel, useAiRetention } from "../../../component/ai-activity/ai-retention";

/**
 * "Add a card" dialog. Viewing is free for everyone (Dec 2026): it is not a lockout any more.
 * PageIndex opens it when the server refuses a change (bids, budgets, campaigns, automation,
 * B Mate's change cards) with 403 SUBSCRIPTION_REQUIRED; closing it leaves the seller on the
 * page they were reading.
 */
const SubscriptionLocked = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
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
            "We couldn't charge your card for this billing period. Update your payment method to make changes. Your data stays free to view.",
        }
      : status === "paused"
      ? {
          title: "Add a Card to Make Changes",
          // Also shown when a card was added but the first payment has not gone through,
          // so the copy points to Billing rather than asking for a card again.
          message:
            "Viewing your data is free. To change bids, budgets or campaigns, or to run automation, go to Billing to add a payment method or complete the payment for the card you already added.",
        }
      : {
          title: "Add a Card to Make Changes",
          message:
            "Viewing your data is free. Changing bids, budgets or campaigns, running Autopilot, AI strategies or rules, and B Mate's changes need a plan. Every plan starts with a free trial, and you can cancel any time before it ends.",
        };

  const isBilling = status === "paused" || status === "past_due";
  return (
    <Modal open={open} onCancel={onClose} footer={null} centered width={520} destroyOnClose>
      <div style={{ textAlign: "center", padding: "16px 8px" }}>
        <div
          className="d-inline-flex align-items-center justify-content-center rounded-circle mb-4"
          style={{ width: 72, height: 72, background: "rgba(232,160,32,0.14)" }}
        >
          <i className="fas fa-crown" style={{ fontSize: "1.8rem", color: "#E8A020" }} />
        </div>
        <h3 className="fw-bold mb-3" style={{ fontSize: "1.4rem", color: "#1f1f1f" }}>
          {title}
        </h3>
        <p className="mb-2 fs-6" style={{ color: "#444" }}>
          {message}
        </p>
        {ai && (
          <div className="my-4">
            <AiRetentionPanel
              data={ai}
              heading={`Your AI was watching ${ai.keywords_managed.toLocaleString("en-US")} keywords for you`}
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
            onClick={() => {
              onClose();
              navigate("/subscription-plan");
            }}
          >
            <i className={`fas ${isBilling ? "fa-credit-card" : "fa-rocket"} me-2`} />
            {isBilling ? "Go to Billing" : "Choose a Plan"}
          </button>
          <button type="button" className="btn btn-light fw-bold px-5 py-3" style={{ borderRadius: 50 }} onClick={onClose}>
            Keep viewing
          </button>
        </div>
        <p className="mt-5 mb-0" style={{ color: "#94A3B8", fontSize: "0.85rem" }}>
          Questions?{" "}
          <a href={`mailto:${supportEmail}`} style={{ fontWeight: 600 }}>
            {supportEmail}
          </a>
        </p>
      </div>
    </Modal>
  );
};

export default SubscriptionLocked;

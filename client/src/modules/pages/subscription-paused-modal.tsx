import React, { useContext, useState } from "react";
import { Button, Modal } from "antd";
import dayjs from "dayjs";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../config";
import { GlobalContext } from "../../commonContext";

interface Props {
  open: boolean;
  /** Unix seconds the pause ends. */
  pausedUntil: number | null;
  onResumed: () => void;
}

/**
 * Shown over every page while the seller has paused their subscription. It cannot
 * be dismissed: the only ways out are resuming, or the pause running out. The
 * page behind stays visible so they can still see their data.
 */
const SubscriptionPausedModal = ({ open, pausedUntil, onResumed }: Props) => {
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [resuming, setResuming] = useState(false);

  const handleResume = async () => {
    try {
      setResuming(true);
      const res = (await MakeApiCall("subscription/resume", "post", null, true)) as any;
      if (!res?.status) {
        DisplayNotification("error", "Error", res?.message || "Could not resume your subscription");
        return;
      }
      const fresh = res?.data?.user_data ?? res?.data?.data?.user_data;
      const stored = safeJsonParse(localStorage.getItem("user_data"), {});
      // Server rows don't carry these client-side fields; keep them.
      const merged = {
        ...stored,
        ...(fresh ?? {}),
        subscription_paused_until: null,
        login_source: stored?.login_source,
        agency_state: stored?.agency_state,
      };
      localStorage.setItem("user_data", JSON.stringify(merged));
      contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(merged) });
      DisplayNotification("success", "Welcome back", "Your subscription and automations are running again.");
      onResumed();
    } catch (error) {
      console.error("Error resuming subscription:", error);
      DisplayNotification("error", "Error", "Something went wrong. Please try again.");
    } finally {
      setResuming(false);
    }
  };

  return (
    <Modal
      open={open}
      closable={false}
      maskClosable={false}
      keyboard={false}
      centered
      title="Your subscription is paused"
      footer={[
        <Button key="billing" onClick={() => navigate("/subscription-plan")}>
          Manage billing
        </Button>,
        <Button key="resume" type="primary" loading={resuming} onClick={handleResume}>
          Resume subscription now
        </Button>,
      ]}
    >
      <p className="mb-3">
        {pausedUntil
          ? `Billing is paused until ${dayjs(pausedUntil * 1000).format("MMM DD, YYYY")}, when your subscription resumes automatically.`
          : "Billing is paused."}
      </p>
      <p className="mb-0 text-muted">
        While paused, your rules, day-parting, keyword harvesting and Autopilot don&apos;t
        make any changes to your Amazon campaigns. Your reports keep updating, so
        everything is current the moment you resume.
      </p>
    </Modal>
  );
};

export default SubscriptionPausedModal;

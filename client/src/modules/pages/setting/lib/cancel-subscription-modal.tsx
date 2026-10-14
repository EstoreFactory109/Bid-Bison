import React, { useState } from "react";
import { Modal, Radio, Select } from "antd";
import dayjs from "dayjs";
import { AiRetentionPanel, useAiRetention } from "../../../../component/ai-activity/ai-retention";

const PAUSE_OPTIONS = [30, 60, 90];

const CancelSubscriptionModal = ({
  open,
  onClose,
  cancelReason,
  onChangeCancelReason,
  canceling,
  onSubmit,
  cancelReasons,
  // True while the subscription is still in trial: cancelling ends it outright,
  // because there is no paid period left for the customer to use up.
  revokesNow,
  // `pause` from GET subscription/details: { can_pause, pauses_remaining, reason }.
  pause = null,
  onPause = (_days: number) => {},
  pausing = false,
}) => {
  const [pauseDays, setPauseDays] = useState(30);
  const ai = useAiRetention(open);
  const canPause = pause?.can_pause === true;

  return (
    <Modal
      title="Cancel Subscription"
      open={open}
      onCancel={onClose}
      footer={[
        <button key="cancel" className="btn btn-light" onClick={onClose}>
          Keep Subscription
        </button>,
        <button
          key="submit"
          className="btn btn-danger"
          loading={canceling}
          onClick={onSubmit}
          disabled={!cancelReason}
        >
          {canceling ? "Cancelling..." : "Cancel Subscription"}
        </button>,
      ]}
    >
      <div className="mb-4">
        {ai && (
          <div className="mb-5">
            <AiRetentionPanel data={ai} heading="Before you go: here is what your AI is doing for you" />
            <div className="text-muted small mt-2">
              {revokesNow
                ? "Cancelling ends your trial now, and the AI's 48-hour checks stop."
                : "The AI keeps checking until the end of your billing period, then its 48-hour checks stop."}
            </div>
          </div>
        )}
        {canPause && (
          <div className="border rounded p-4 mb-5" style={{ background: "var(--bs-light, #f8f9fa)" }}>
            <div className="fw-bold mb-1">Need a break instead?</div>
            <p className="text-muted mb-3">
              Pause your subscription and you won't be billed while it's paused.
              Your reports keep updating; automations stop changing your campaigns
              until you resume.
            </p>
            <Radio.Group
              value={pauseDays}
              onChange={(e) => setPauseDays(e.target.value)}
              optionType="button"
              buttonStyle="solid"
              options={PAUSE_OPTIONS.map((d) => ({ label: `${d} days`, value: d }))}
            />
            <div className="text-muted small mt-3">
              Billing resumes automatically on{" "}
              {dayjs().add(pauseDays, "day").format("MMM DD, YYYY")}. You can resume
              any time before that. You have {pause.pauses_remaining} of 3 pauses
              left (up to 3 in any 12 months).
            </div>
            <button
              type="button"
              className="btn btn-primary mt-4"
              onClick={() => onPause(pauseDays)}
              disabled={pausing || canceling}
            >
              {pausing ? "Pausing..." : `Pause for ${pauseDays} days`}
            </button>
          </div>
        )}
        {pause?.reason === "limit_reached" && (
          <div className="alert alert-secondary mb-4">
            You've already paused 3 times in the last 12 months, so pausing isn't
            available right now.
          </div>
        )}
        <p className="text-muted mb-3">
          {canPause ? "Or, if you'd rather cancel: we're sorry to see you go. " : "We're sorry to see you go. "}
          Please let us know why you're cancelling your subscription.
        </p>
        <div className="mb-3">
          <label className="form-label fw-semibold">
            Reason for cancellation:
          </label>
          <Select
            placeholder="Select a reason"
            value={cancelReason}
            onChange={onChangeCancelReason}
            style={{ width: "100%" }}
            options={(cancelReasons || []).map((reason) => ({
              label: reason,
              value: reason,
            }))}
          />
        </div>
        {revokesNow ? (
          <div className="alert alert-danger">
            <i className="fas fa-exclamation-triangle me-2"></i>
            <strong>Heads up:</strong> You are still on a free trial, so there is
            no paid period left to use. Cancelling ends your trial and removes
            access to Bid Bison immediately. You will not be charged.
          </div>
        ) : (
          <div className="alert alert-warning">
            <i className="fas fa-exclamation-triangle me-2"></i>
            <strong>Note:</strong> Your subscription will remain active until the
            end of your current billing period.
          </div>
        )}
      </div>
    </Modal>
  );
};

export default CancelSubscriptionModal;

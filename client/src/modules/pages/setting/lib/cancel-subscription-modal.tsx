import React from "react";
import { Modal, Select } from "antd";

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
}) => {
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
        <p className="text-muted mb-3">
          We're sorry to see you go. Please let us know why you're cancelling
          your subscription.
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

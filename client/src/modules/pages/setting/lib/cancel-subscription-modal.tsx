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
        <div className="alert alert-warning">
          <i className="fas fa-exclamation-triangle me-2"></i>
          <strong>Note:</strong> Your subscription will remain active until the
          end of your current billing period.
        </div>
      </div>
    </Modal>
  );
};

export default CancelSubscriptionModal;

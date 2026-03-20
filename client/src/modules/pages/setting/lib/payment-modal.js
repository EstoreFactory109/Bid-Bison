import React from "react";
import { Modal } from "react-bootstrap";

const PaymentModal = (props) => {
  const { show, onHide, stripe_price_id } = props;
  return (
    <>
      <Modal show={show} onHide={onHide} size="lg" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>Payment Modal</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p>Payment Modal</p>
          {stripe_price_id && (
            <div className="mt-3">
              <div className="fw-semibold">Selected Price ID:</div>
              <div className="text-muted">{stripe_price_id}</div>
            </div>
          )}
        </Modal.Body>
      </Modal>
    </>
  );
};

export default PaymentModal;

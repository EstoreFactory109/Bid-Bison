import { Alert, Checkbox, Col, Input, Row, Select, message } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";

export default function (props) {
  const { show, onHide, selectedCamp } = props;
  Object?.entries(selectedCamp)?.map((d, i) => {
    console.log(Object.values(d?.[1])?.[0], "-d");
  });

  return (
    <>
      <Modal
        show={show}
        onHide={() => {
          onHide();
        }}
        size="md"
        centered
        backdrop="static"
      >
        <Modal.Header closeButton>
          <Modal.Title>Campaigns List</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <>
            <div className="row">
              {Object?.entries(selectedCamp)?.map((d, i) => {
                return (
                  <>
                    <div className="col-12">
                      <label className="fw-bold fs-6">
                        {Object.values(d?.[1])?.[0]}
                      </label>
                    </div>
                    <div className="separator separator-dashed my-3" />
                  </>
                );
              })}
            </div>
          </>
        </Modal.Body>
        <Modal.Footer>
          <div>
            <button
              className="btn btn-light-danger me-2"
              onClick={() => {
                onHide();
              }}
            >
              Cancel
            </button>
          </div>
        </Modal.Footer>
      </Modal>
    </>
  );
}

import { Modal } from "react-bootstrap";
import React, { useState } from "react";
import {
  DatePicker,
  Input,
  InputNumber,
  message,
  Radio,
  Select,
  Tag,
} from "antd";
import { DateFormat, DisplayNotification } from "../../../../../config";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import dayjs from "dayjs";
import moment from "moment";

export default function (props) {
  const {
    show,
    onHide,
    operationType,
    selectedKeyword,
    setLoading,
    onSuccess,
    selected_marketplace,
  } = props;
  const [sending, setSending] = useState(false);
  const [selectedStatus, setSelectedStatus] = useState("PAUSED");
  const [keywordBid, setKeywordBid] = useState("");

  console.log(selectedKeyword, "-------selectedKeyword");
  const UpdateCampaignStatusAction = async (data) => {
    const response = await MakeApiCall(
      `advertising/update-bulk-campaign`,
      `put`,
      data,
      true
    );
    if (response?.status) {
      setLoading(true);
      setTimeout(() => {
        setSending(false);
        onSuccess();
        DisplayNotification("success", "Success", response?.message);
      }, [5000]);
    } else {
      setSending(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <Modal show={show} onHide={onHide} size="md" centered backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>Update Keyword</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div>
          {operationType === "status" && (
            <div className="row">
              <div className="col-12 mb-4">
                <label className="fw-bold fs-6">Keyword Status</label>
              </div>
              <div className="col-12 mb-7">
                <Radio.Group
                  name="radiogroup"
                  //   defaultValue={"PAUSED"}
                  value={selectedStatus}
                  onChange={(e) => {
                    setSelectedStatus(e.target.value);
                  }}
                >
                  <Radio value={"ENABLED"}>
                    <Tag className="fw-bolder" color={"green"}>
                      ENABLED
                    </Tag>
                  </Radio>
                  <Radio value={"PAUSED"}>
                    <Tag className="fw-bolder" color={"orange"}>
                      PAUSED
                    </Tag>
                  </Radio>
                </Radio.Group>
              </div>
            </div>
          )}
          {operationType === "bid" && (
            <div className="row">
              <div className="col-12 col-md-6 mb-4">
                <label className="fw-bold fs-6">Bid</label>{" "}
                <InputNumber
                  placeholder="Enter Bid"
                  changeOnWheel
                  className="w-100 mt-1"
                  onChange={(e) => {
                    setKeywordBid(e);
                  }}
                  size="large"
                />
              </div>
            </div>
          )}
        </div>
      </Modal.Body>
      <Modal.Footer>
        <button
          type="button"
          class="btn btn-light-danger fs-7"
          onClick={onHide}
        >
          Close
        </button>
        <button
          type="button"
          class="btn btn-primary fs-7"
          disabled={sending}
          onClick={() => {
            const spList = selectedKeyword?.filter(
              (keyword) => keyword?.campaign_type === "SPONSORED_PRODUCTS"
            );
            const sbList = selectedKeyword?.filter(
              (keyword) => keyword?.campaign_type === "SPONSORED_BRANDS"
            );
            const data = {
              marketplace_id: selected_marketplace,
              sp_keyword_id: spList?.map((d) => d?.keyword_id)?.join(", "),
              sb_keyword_id: sbList?.map((d) => d?.keyword_id)?.join(", "),
            };
            if (operationType === "status") {
              data.keyword_state = selectedStatus;
            }
            if (operationType === "bid") {
              data.keyword_bid = keywordBid;
            }
            setSending(true);
            console.log(data, "-----data");
            UpdateCampaignStatusAction(data);
          }}
        >
          Update
          {sending && (
            <span className="spinner-border spinner-border-sm align-middle ms-2" />
          )}
        </button>
      </Modal.Footer>
    </Modal>
  );
}

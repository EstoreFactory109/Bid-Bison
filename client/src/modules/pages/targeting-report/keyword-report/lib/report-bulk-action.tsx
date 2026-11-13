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
import { amazonSetBidSkippedNote, isAmazonSetBid } from "../../../../../component/amazon-set-bid/amazon-set-bid";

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

  // Same routes and row shape as the pencil edit on one row (it sent keyword ids to the
  // campaign bulk route, which answered "marketplace_id and campaigns[] are required").
  // 100 rows per request, like Amazon's own batches.
  // SD rows whose bid Amazon sets (cost control rule) are left out of a bid change: Amazon
  // refuses it. Their status can still be changed.
  const amazonSetCount = (selectedKeyword ?? []).filter((k: any) => k?.keyword_id && isAmazonSetBid(k)).length;

  const UpdateKeywordsAction = async (kind: "bid" | "status") => {
    const rows = (selectedKeyword ?? []).filter((k: any) => k?.keyword_id && (kind !== "bid" || !isAmazonSetBid(k)));
    const leftOut = kind === "bid" ? amazonSetCount : 0;
    if (!rows.length) {
      DisplayNotification("error", "Error", leftOut ? amazonSetBidSkippedNote(leftOut) : "Select at least one keyword.");
      return;
    }
    const bid = Number(keywordBid);
    if (kind === "bid" && !(bid > 0)) {
      DisplayNotification("error", "Error", "Enter a bid greater than 0.");
      return;
    }
    setSending(true);
    let applied = 0;
    let failed = 0;
    let firstError = "";
    for (let i = 0; i < rows.length; i += 100) {
      const updates = rows.slice(i, i + 100).map((k: any) => ({
        keyword_id: k.keyword_id,
        campaign_type: k.campaign_type,
        targeting_type: k.targeting_type,
        ...(k.ad_group_id ? { ad_group_id: k.ad_group_id } : {}),
        ...(kind === "bid" ? { bid } : { state: selectedStatus }),
      }));
      const response: any = await MakeApiCall(
        kind === "bid" ? "advertising/keyword-targeting/update-bid" : "advertising/keyword-targeting/update-state",
        "put",
        { marketplace_id: selected_marketplace, updates },
        true
      );
      const result = response?.data?.data;
      if (!response?.status) {
        failed += updates.length;
        firstError = firstError || response?.message || "Amazon did not accept the change.";
        continue;
      }
      applied += Number(result?.affected_count ?? updates.length);
      failed += Number(result?.failed_count ?? 0);
      const err = (result?.actions ?? []).find((a: any) => a?.status === "failed")?.error;
      if (err && !firstError) firstError = err;
    }
    setSending(false);
    if (applied) {
      setLoading(true);
      onSuccess();
    }
    const note = leftOut ? ` ${amazonSetBidSkippedNote(leftOut)}` : "";
    if (failed) {
      DisplayNotification(applied ? "warning" : "error", applied ? "Partly updated" : "Error",
        `${applied} updated, ${failed} not updated${firstError ? `: ${firstError}` : "."}${note}`);
    } else {
      DisplayNotification("success", "Success", `${applied} keyword${applied === 1 ? "" : "s"} updated on Amazon.${note}`);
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
              {amazonSetCount > 0 && (
                <div className="col-12 text-muted fs-7" data-testid="amazon-set-bid-note">
                  {amazonSetBidSkippedNote(amazonSetCount)}
                </div>
              )}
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
            void UpdateKeywordsAction(operationType === "bid" ? "bid" : "status");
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

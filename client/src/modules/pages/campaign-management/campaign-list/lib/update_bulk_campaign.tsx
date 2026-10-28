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
    selectedCampaign,
    campaignList,
    setLoading,
    onSuccess,
    portfolioList,
    selected_marketplace,
  } = props;
  const [sending, setSending] = useState(false);
  const [selectedStatus, setSelectedStatus] = useState("PAUSED");
  const [budgetValue, setBudgetValue] = useState("");
  const [selectedBudgetType, setSelectedBudgetType] = useState(null);
  const [selectedPortfolio, setSelectedPortfolio] = useState(null);
  const [endDate, setEndDate] = useState(dayjs());
  const portfolioOptions = Array.isArray(portfolioList)
    ? portfolioList.map((d) => ({
        label: d?.name,
        value: d?.portfolioId,
      }))
    : [];

  // The bulk route wants { marketplace_id, campaigns: [{ campaign_id, ... }] }; this used to
  // send the old { ids, campaign_status } shape and was refused every time. 100 per request
  // (the route's limit).
  // "Increase by 10%" etc. are worked out per campaign from its current budget. They used to be
  // sent as Amazon's budget type with the typed number as the budget, so every campaign's
  // budget became that number (SD/TV) or the change was refused (SP).
  const budgetOf = (id: string): number | null => {
    const c = (campaignList ?? []).find((d: any) => String(d?.campaign_id) === id);
    const n = Number(c?.budget_amount);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const newBudget = (current: number | null, op: string, value: number): number | null => {
    if (op === "set_budget") return value;
    if (current == null) return null;
    const next =
      op === "increase_budget_by_per" ? current * (1 + value / 100)
      : op === "decrease_budget_by_per" ? current * (1 - value / 100)
      : op === "increase_budget_by_value" ? current + value
      : op === "decrease_budget_by_value" ? current - value
      : value;
    return Math.round(next * 100) / 100;
  };

  const UpdateCampaignStatusAction = async (change: Record<string, unknown>) => {
    const ids: string[] = (selectedCampaign ?? []).map((c: any) => String(c?.campaign_id ?? c)).filter(Boolean);
    if (!ids.length) {
      setSending(false);
      DisplayNotification("error", "Error", "Select at least one campaign.");
      return;
    }
    let applied = 0;
    let failed = 0;
    let firstError = "";
    const { budget_op, ...rest } = change as { budget_op?: string } & Record<string, unknown>;
    const rows: Array<Record<string, unknown>> = [];
    for (const campaign_id of ids) {
      if (!budget_op) { rows.push({ campaign_id, ...rest }); continue; }
      const budget = newBudget(budgetOf(campaign_id), budget_op, Number(rest.budget));
      if (budget == null || !(budget > 0)) {
        failed += 1;
        firstError = firstError || "the new budget would be 0 or less, or the current budget is unknown";
        continue;
      }
      rows.push({ campaign_id, budget });
    }
    for (let i = 0; i < rows.length; i += 100) {
      const campaigns = rows.slice(i, i + 100);
      const response: any = await MakeApiCall(
        `advertising/update-bulk-campaign`,
        `put`,
        { marketplace_id: selected_marketplace, campaigns },
        true
      );
      const result = response?.data?.data;
      if (!response?.status) {
        failed += campaigns.length;
        firstError = firstError || response?.message || "Amazon did not accept the change.";
        continue;
      }
      applied += Number(result?.affected_count ?? campaigns.length);
      failed += Number(result?.failed_count ?? 0);
      const err = (result?.actions ?? []).find((a: any) => a?.status === "failed")?.error;
      if (err && !firstError) firstError = err;
    }
    setSending(false);
    if (applied) {
      setLoading(true);
      onSuccess();
    }
    if (failed) {
      DisplayNotification(applied ? "warning" : "error", applied ? "Partly updated" : "Error",
        `${applied} updated, ${failed} not updated${firstError ? `: ${firstError}` : "."}`);
    } else {
      DisplayNotification("success", "Success", `${applied} campaign${applied === 1 ? "" : "s"} updated on Amazon.`);
    }
  };

  return (
    <Modal show={show} onHide={onHide} size="md" centered backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>Update Campaign</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div>
          {operationType === "status" && (
            <div className="row">
              <div className="col-12 mb-4">
                <label className="fw-bold fs-6">Campaign Status</label>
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
          {operationType === "budget" && (
            <div className="row">
              <div className="col-12 col-md-6 mb-4">
                <label className="fw-bold fs-6">Budget</label>{" "}
                <InputNumber
                  placeholder="Enter Budget"
                  changeOnWheel
                  className="w-100 mt-1"
                  onChange={(e) => {
                    setBudgetValue(e);
                  }}
                  size="large"
                />
              </div>
              <div className="col-12 col-md-6  mb-4">
                <label className="fw-bold fs-6">Budget Type</label>{" "}
                <Select
                  placeholder="Select Budget Type"
                  className="w-100 mt-1"
                  getPopupContainer={(triggerNode) => triggerNode.parentNode}
                  onChange={(e) => {
                    setSelectedBudgetType(e);
                  }}
                  size="large"
                  options={[
                    {
                      label: "Increase Budget %",
                      value: "increase_budget_by_per",
                    },
                    {
                      label: "Increase Budget by Value",
                      value: "increase_budget_by_value",
                    },
                    { label: "Set Budget", value: "set_budget" },
                    {
                      label: "Decrease Budget %",
                      value: "decrease_budget_by_per",
                    },
                    {
                      label: "Decrease Budget by Value",
                      value: "decrease_budget_by_value",
                    },
                  ]}
                />
              </div>
            </div>
          )}
          {operationType === "move_to_portfolio" && (
            <div className="row">
              <div className="col-12 mb-7">
                <label className="fw-bold fs-6">Portfolio</label>
                <Select
                  className="w-100 mt-1"
                  getPopupContainer={(triggerNode) => triggerNode.parentNode}
                  size="large"
                  placeholder="Select Portfolio"
                  onChange={(e) => {
                    setSelectedPortfolio(e);
                  }}
                  value={selectedPortfolio}
                  options={portfolioOptions}
                />
              </div>
            </div>
          )}
          {operationType === "end_date" && (
            <div className="row">
              <div className="col-12 mb-7">
                <label className="fw-bold fs-6">End Date</label>
                <DatePicker
                  getPopupContainer={(triggerNode) => triggerNode.parentNode}
                  format={DateFormat}
                  onChange={(date, dateString) => {
                    setEndDate(date);
                  }}
                  style={{ width: "100%" }}
                  size="large"
                  className="ant_common_input"
                  value={endDate ? dayjs(endDate) : null}
                />
              </div>
            </div>
          )}
          {operationType === "remove_portfolio" && (
            <div className="row">
              <div className="col-12 mb-7">
                <label className="fw-bold fs-4">Remove Portfolio</label>
                <div className="w-100 mt-4 text-danger fs-5 fw-bold">
                  Are you sure to remove selected campaign from portfolio?
                </div>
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
            const change: Record<string, unknown> = {};
            if (operationType === "status") change.state = selectedStatus;
            if (operationType === "budget") {
              if (!(Number(budgetValue) > 0)) {
                DisplayNotification("error", "Error", "Enter a budget greater than 0.");
                return;
              }
              change.budget = Number(budgetValue);
              change.budget_op = selectedBudgetType || "set_budget";
            }
            if (operationType === "move_to_portfolio") {
              if (!selectedPortfolio) {
                DisplayNotification("error", "Error", "Choose a portfolio.");
                return;
              }
              change.portfolio_id = String(selectedPortfolio);
            }
            if (operationType === "remove_portfolio") change.portfolio_id = null;
            if (operationType === "end_date") {
              if (!endDate) {
                DisplayNotification("error", "Error", "Choose an end date.");
                return;
              }
              change.end_date = moment(endDate.$d).format("YYYY-MM-DD");
            }
            setSending(true);
            void UpdateCampaignStatusAction(change);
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

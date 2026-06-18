import { DatePicker, Input, Select, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DateFormat, DisplayNotification } from "../../../../../config";
import dayjs from "dayjs";
import moment from "moment";
import { CampaignRowAutomationCell, RowRuleOption } from "./campaign-row-automation";

export default function ({
  show,
  onHide,
  onSuccess,
  data,
  portfolioList,
  selected_marketplace,
  selected_currency_sign,
  automationOptions,
  automationOptionsLoading,
}: {
  show: boolean;
  onHide: () => void;
  onSuccess?: () => void;
  data: any;
  portfolioList: any[];
  selected_marketplace: string;
  selected_currency_sign: string;
  automationOptions?: RowRuleOption[];
  automationOptionsLoading?: boolean;
}) {
  const portfolioOptions = Array.isArray(portfolioList)
    ? portfolioList.map((d) => ({ label: d?.name, value: `${d?.portfolioId}` }))
    : [];

  const [sending, setSending] = useState(false);
  const [campaignData, setCampaignData] = useState({
    new_budget: "",
    portfolio_id: null as string | null,
    start_date: "",
    end_date: null as string | null,
    name: "",
    state: "",
    bidding_strategy: "",
    top_of_search_placement: "",
    product_pages_placement: "",
    advertising_type: "",
  });

  useEffect(() => {
    if (Object.entries(data).length > 0) {
      setCampaignData({
        new_budget: data?.budget_amount,
        portfolio_id: data?.portfolio_id,
        start_date: data?.start_date,
        end_date: data?.end_date || null,
        name: data?.campaign_name,
        state: data?.state,
        bidding_strategy: data?.bid_strategy,
        top_of_search_placement: data?.top_of_search_placement,
        product_pages_placement: data?.product_pages_placement,
        advertising_type: data?.advertising_type,
      });
    }
  }, [data]);

  const isPaused = campaignData.state === "PAUSED";

  const set = (key: string, value: any) =>
    setCampaignData((prev) => ({ ...prev, [key]: value }));

  const UpdateCampaign = async () => {
    const response = await MakeApiCall(
      `advertising/update-campaign`,
      `PUT`,
      {
        campaign_id: data?.campaign_id,
        marketplace_id: selected_marketplace,
        campaign_name: isPaused ? undefined : campaignData.name,
        state: campaignData.state,
        budget: !isPaused && campaignData.new_budget ? Number(campaignData.new_budget) : undefined,
        end_date: !isPaused && campaignData.end_date ? campaignData.end_date : undefined,
        bid_strategy: !isPaused && campaignData.bidding_strategy ? campaignData.bidding_strategy : undefined,
        top_of_search_placement: !isPaused && campaignData.top_of_search_placement !== ""
          ? Number(campaignData.top_of_search_placement)
          : undefined,
        product_pages_placement: !isPaused && campaignData.product_pages_placement !== ""
          ? Number(campaignData.product_pages_placement)
          : undefined,
        portfolio_id: !isPaused && campaignData.portfolio_id ? campaignData.portfolio_id : undefined,
      },
      true
    );
    setSending(false);
    if (response?.status) {
      DisplayNotification("success", "Success", response?.message || "Campaign updated successfully.");
      onSuccess?.();
      onHide();
    } else {
      DisplayNotification("error", "Error", response?.message || "Something went wrong.");
    }
  };

  const canSubmit =
    !sending &&
    !!campaignData.state &&
    (isPaused || (
      !!campaignData.name &&
      !!campaignData.new_budget &&
      !!campaignData.start_date &&
      !!campaignData.bidding_strategy &&
      campaignData.top_of_search_placement !== "" &&
      campaignData.product_pages_placement !== ""
    ));

  return (
    <Modal show={show} onHide={onHide} size="lg" centered backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>Edit Campaign</Modal.Title>
      </Modal.Header>

      <Modal.Body>
        <div className="row">
          {/* Status — drives disabled state for all other fields */}
          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Status</label>
            <Select
              style={{ width: "100%" }}
              getPopupContainer={(t) => t.parentNode}
              value={campaignData.state}
              size="large"
              onChange={(v) => set("state", v)}
              options={[
                { label: "Enabled", value: "ENABLED" },
                { label: "Paused", value: "PAUSED" },
              ]}
            />
            {isPaused && (
              <div className="text-warning mt-1" style={{ fontSize: "11px" }}>
                All other settings are locked while paused.
              </div>
            )}
          </div>

          <div className="col-8 mb-5">
            <label className="fw-bold fs-6 required">Campaign Name</label>
            <Input
              style={{ width: "100%" }}
              value={campaignData.name}
              disabled={isPaused}
              onChange={(e) => set("name", e.target.value)}
              size="large"
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Budget</label>
            <Input
              value={campaignData.new_budget}
              disabled={isPaused}
              onChange={(e) => {
                const clean = e.target.value.split(".").join("");
                if (/^[0-9]+$/.test(clean) || e.target.value === "") {
                  set("new_budget", e.target.value);
                }
              }}
              addonBefore={<span className="fw-bolder fs-5">{selected_currency_sign}</span>}
              size="large"
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Start Date</label>
            <DatePicker
              format={DateFormat}
              style={{ width: "100%" }}
              size="large"
              className="ant_common_input"
              value={campaignData.start_date ? dayjs(campaignData.start_date) : null}
              disabled
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6">End Date</label>
            <DatePicker
              format={DateFormat}
              getPopupContainer={(t) => t.parentNode}
              disabled={isPaused}
              onChange={(date) =>
                set("end_date", date ? moment(date.$d).format("YYYY-MM-DD") : null)
              }
              style={{ width: "100%" }}
              size="large"
              className="ant_common_input"
              value={campaignData.end_date ? dayjs(campaignData.end_date) : null}
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Bidding Strategy</label>
            <Select
              getPopupContainer={(t) => t.parentNode}
              value={campaignData.bidding_strategy}
              disabled={isPaused}
              options={[
                { label: "Dynamic bids-down only", value: "LEGACY_FOR_SALES" },
                { label: "Dynamic bids-up and down", value: "AUTO_FOR_SALES" },
                { label: "Fixed bid", value: "MANUAL" },
              ]}
              onChange={(v) => set("bidding_strategy", v)}
              size="large"
              style={{ width: "100%" }}
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6">Portfolio</label>
            <Select
              style={{ width: "100%" }}
              size="large"
              disabled={isPaused}
              getPopupContainer={(t) => t.parentNode}
              value={campaignData.portfolio_id}
              placeholder="Select Portfolio"
              onChange={(v) => set("portfolio_id", v)}
              options={portfolioOptions}
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Top of Search (First Page)</label>
            <Input
              value={campaignData.top_of_search_placement}
              disabled={isPaused}
              onChange={(e) => {
                const clean = e.target.value.split(".").join("");
                if (/^[0-9]+$/.test(clean) || e.target.value === "") {
                  set("top_of_search_placement", e.target.value);
                }
              }}
              addonAfter={<span className="fw-bolder fs-5">%</span>}
              size="large"
            />
          </div>

          <div className="col-4 mb-5">
            <label className="fw-bold fs-6 required">Product Pages</label>
            <Input
              value={campaignData.product_pages_placement}
              disabled={isPaused}
              onChange={(e) => {
                const clean = e.target.value.split(".").join("");
                if (/^[0-9]+$/.test(clean) || e.target.value === "") {
                  set("product_pages_placement", e.target.value);
                }
              }}
              addonAfter={<span className="fw-bolder fs-5">%</span>}
              size="large"
            />
          </div>
        </div>

        {/* AI Strategies & Rules */}
        <div className="border-top pt-4 mt-2">
          <div className="fw-bold fs-6 mb-3">AI Strategies &amp; Rules</div>
          <CampaignRowAutomationCell
            campaign={data}
            options={automationOptions || []}
            optionsLoading={automationOptionsLoading || false}
            marketplace_id={selected_marketplace}
          />
        </div>
      </Modal.Body>

      <Modal.Footer>
        <button type="button" className="btn btn-light-danger fs-7" onClick={onHide}>
          Close
        </button>
        <Tooltip title={isPaused ? "Only status will be updated — other fields are locked while paused." : ""}>
          <span>
            <button
              type="button"
              className="btn btn-primary fs-7"
              disabled={!canSubmit}
              onClick={() => { setSending(true); UpdateCampaign(); }}
            >
              Submit
              {sending && <span className="spinner-border spinner-border-sm align-middle ms-2" />}
            </button>
          </span>
        </Tooltip>
      </Modal.Footer>
    </Modal>
  );
}

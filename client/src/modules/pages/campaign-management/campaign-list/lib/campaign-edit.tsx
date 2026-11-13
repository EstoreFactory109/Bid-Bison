import { ConfigProvider, DatePicker, Input, Modal as AntModal, Select, Switch, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DateFormat, DisplayNotification } from "../../../../../config";
import dayjs from "dayjs";
import { RowRuleOption } from "./campaign-row-automation";
import { useStrategyOwner, withOwnerChoice } from "../../../ai-strategies/lib/strategy-conflict-modal";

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

  // Automation section state
  const [autoOn, setAutoOn] = useState(false);
  const [autoSelected, setAutoSelected] = useState<RowRuleOption | null>(null);
  const [autoApplying, setAutoApplying] = useState(false);
  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [targetAcos, setTargetAcos] = useState("");
  const [breakEven, setBreakEven] = useState("");

  useEffect(() => {
    if (Object.entries(data).length > 0) {
      setCampaignData({
        new_budget: data?.budget_amount ?? "",
        portfolio_id: data?.portfolio_id ?? null,
        start_date: data?.start_date ?? "",
        end_date: data?.end_date || null,
        name: data?.campaign_name ?? "",
        state: data?.state ?? "",
        bidding_strategy: data?.bid_strategy ?? "",
        top_of_search_placement: data?.top_of_search_placement != null ? String(data.top_of_search_placement) : "",
        product_pages_placement: data?.product_pages_placement != null ? String(data.product_pages_placement) : "",
        advertising_type: data?.advertising_type ?? "",
      });
      // reset automation on new campaign
      setAutoOn(false);
      setAutoSelected(null);
    }
  }, [data]);

  const isPaused = campaignData.state === "PAUSED";
  const set = (key: string, value: any) =>
    setCampaignData((prev) => ({ ...prev, [key]: value }));
  const modalContainer = (t: HTMLElement) =>
    (t.closest(".modal-body") as HTMLElement) ?? document.body;

  // Automation helpers
  const campaignAdType = String(data?.ad_type || data?.advertising_type || "").toUpperCase();
  const filteredAutoOptions = (automationOptions || []).filter(
    (o) => !o.adType || String(o.adType).toUpperCase() === campaignAdType
  );

  const strategyOwner = useStrategyOwner();
  const doApplyRule = async () => {
    if (!autoSelected) return;
    setAutoApplying(true);
    const url = `rule-management/${autoSelected.raw?.id}/add-campaigns`;
    const campaigns = { [data.campaign_id]: data.campaign_name || data.campaign_id };
    const first = await MakeApiCall(url, "post", { campaigns }, true);
    const response = await withOwnerChoice(strategyOwner.ask, first, `"${autoSelected.raw?.name ?? "this strategy"}"`,
      [String(data.campaign_id)], (_keep, take) => MakeApiCall(url, "post", { campaigns, take_over_campaign_ids: take }, true));
    setAutoApplying(false);
    if (!response) return;
    if (response?.status) {
      DisplayNotification("success", "Applied", "Rule applied to campaign.");
      setAutoSelected(null);
      setAutoOn(false);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const doApplyPreset = async () => {
    const acos = Number(targetAcos);
    if (!acos || acos <= 0) {
      DisplayNotification("error", "Error", "Please enter a valid Target ACoS.");
      return;
    }
    if (autoSelected?.needsBreakEven && (!breakEven || Number(breakEven) <= 0)) {
      DisplayNotification("error", "Error", "This strategy requires a Break-even ACoS.");
      return;
    }
    setAutoApplying(true);
    const presetBody = {
      preset_key: autoSelected?.raw?.key,
      marketplace_id: selected_marketplace,
      campaigns: [{ campaign_id: data.campaign_id, campaign_name: data.campaign_name }],
      target_acos: acos,
      break_even: breakEven ? Number(breakEven) : undefined,
      activate: true,
      run_now: false,
    };
    const first = await MakeApiCall("rule-presets/bulk-apply", "post", presetBody, true);
    const response = await withOwnerChoice(strategyOwner.ask, first, `"${autoSelected?.raw?.name ?? "this strategy"}"`,
      [String(data.campaign_id)],
      (_keep, take) => MakeApiCall("rule-presets/bulk-apply", "post", { ...presetBody, take_over_campaign_ids: take }, true));
    setAutoApplying(false);
    if (!response) return;
    setAutoModalOpen(false);
    setTargetAcos("");
    setBreakEven("");
    if (response?.status) {
      DisplayNotification("success", "Applied", "AI Strategy applied to campaign.");
      setAutoSelected(null);
      setAutoOn(false);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const handleAutoApply = () => {
    if (!autoSelected) return;
    if (autoSelected.kind === "preset") setAutoModalOpen(true);
    else doApplyRule();
  };

  // Campaign update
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
          ? Number(campaignData.top_of_search_placement) : undefined,
        product_pages_placement: !isPaused && campaignData.product_pages_placement !== ""
          ? Number(campaignData.product_pages_placement) : undefined,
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
    (isPaused || (!!campaignData.name && !!campaignData.new_budget));

  return (
    <>
      {strategyOwner.modal}
      <Modal show={show} onHide={onHide} size="lg" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>Edit Campaign</Modal.Title>
        </Modal.Header>

        <Modal.Body>
          <ConfigProvider theme={{ token: { zIndexPopupBase: 1060 } }}>
            <div className="row">
              {/* Status — drives disabled state for all other fields */}
              <div className="col-4 mb-5">
                <label className="fw-bold fs-6 required">Status</label>
                <Select
                  style={{ width: "100%" }}
                  value={campaignData.state}
                  size="large"
                  getPopupContainer={modalContainer}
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
                    const clean = e.target.value.replace(/\./g, "");
                    if (/^[0-9]+$/.test(clean) || e.target.value === "") set("new_budget", e.target.value);
                  }}
                  prefix={<span className="fw-bolder fs-5">{selected_currency_sign}</span>}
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
                  disabled={isPaused}
                  getPopupContainer={modalContainer}
                  onChange={(date) => set("end_date", date ? date.format("YYYY-MM-DD") : null)}
                  style={{ width: "100%" }}
                  size="large"
                  className="ant_common_input"
                  value={campaignData.end_date ? dayjs(campaignData.end_date) : null}
                />
              </div>

              <div className="col-4 mb-5">
                <label className="fw-bold fs-6 required">Bidding Strategy</label>
                <Select
                  value={campaignData.bidding_strategy}
                  disabled={isPaused}
                  getPopupContainer={modalContainer}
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
                  getPopupContainer={modalContainer}
                  value={campaignData.portfolio_id}
                  placeholder="Select Portfolio"
                  onChange={(v) => set("portfolio_id", v)}
                  options={portfolioOptions}
                />
              </div>

              <div className="col-4 mb-5">
                <label className="fw-bold fs-6">Top of Search (First Page)</label>
                <Input
                  value={campaignData.top_of_search_placement}
                  disabled={isPaused}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/\./g, "");
                    if (/^[0-9]+$/.test(clean) || e.target.value === "") set("top_of_search_placement", e.target.value);
                  }}
                  suffix={<span className="fw-bolder fs-5">%</span>}
                  size="large"
                />
              </div>

              <div className="col-4 mb-5">
                <label className="fw-bold fs-6">Product Pages</label>
                <Input
                  value={campaignData.product_pages_placement}
                  disabled={isPaused}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/\./g, "");
                    if (/^[0-9]+$/.test(clean) || e.target.value === "") set("product_pages_placement", e.target.value);
                  }}
                  suffix={<span className="fw-bolder fs-5">%</span>}
                  size="large"
                />
              </div>

              {/* AI Strategies & Rules — inline beside Product Pages */}
              <div className="col-8 mb-5">
                <label className="fw-bold fs-6 d-block mb-2">AI Strategies &amp; Rules</label>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Switch checked={autoOn} onChange={(v) => { setAutoOn(v); if (!v) setAutoSelected(null); }} />
                  {autoOn && (
                    <>
                      <Select
                        size="large"
                        style={{ flex: 1, minWidth: 0 }}
                        placeholder="Select a strategy or rule…"
                        popupMatchSelectWidth={false}
                        loading={automationOptionsLoading}
                        value={autoSelected?.value ?? null}
                        getPopupContainer={(t) => (t.closest(".modal-body") as HTMLElement) ?? document.body}
                        onChange={(val) =>
                          setAutoSelected(filteredAutoOptions.find((o) => o.value === val) ?? null)
                        }
                        options={[
                          {
                            label: "Your Strategies",
                            options: filteredAutoOptions
                              .filter((o) => o.kind === "strategy")
                              .map((o) => ({ value: o.value, label: o.label })),
                          },
                          {
                            label: "AI Strategies",
                            options: filteredAutoOptions
                              .filter((o) => o.kind === "preset")
                              .map((o) => ({ value: o.value, label: o.label })),
                          },
                          {
                            label: "My Rules",
                            options: filteredAutoOptions
                              .filter((o) => o.kind === "rule")
                              .map((o) => ({ value: o.value, label: o.label })),
                          },
                        ]}
                        allowClear
                        onClear={() => setAutoSelected(null)}
                      />
                      <Tooltip title={!autoSelected ? "Choose a strategy or rule first" : ""}>
                        <span>
                          <button
                            className="btn btn-primary"
                            style={{ flexShrink: 0 }}
                            disabled={autoApplying || !autoSelected}
                            onClick={handleAutoApply}
                          >
                            {autoApplying ? "Applying…" : "Apply"}
                          </button>
                        </span>
                      </Tooltip>
                    </>
                  )}
                </div>
              </div>
            </div>
          </ConfigProvider>
        </Modal.Body>

        <Modal.Footer>
          <button type="button" className="btn btn-light-danger fs-7" onClick={onHide}>
            Close
          </button>
          <Tooltip title={isPaused ? "Only status will be updated, other fields are locked while paused." : ""}>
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

      {/* Target ACoS modal for preset strategies */}
      <AntModal
        open={autoModalOpen}
        title={`Apply: ${autoSelected?.label ?? ""}`}
        onCancel={() => { setAutoModalOpen(false); setTargetAcos(""); setBreakEven(""); }}
        onOk={doApplyPreset}
        okText={autoApplying ? "Applying…" : "Apply"}
        okButtonProps={{ disabled: autoApplying, loading: autoApplying }}
        width={380}
      >
        <div className="mb-3">
          <label className="form-label fw-semibold">
            Target ACoS (%)<span className="text-danger"> *</span>
          </label>
          <Input
            size="large"
            type="number"
            min={1}
            max={200}
            placeholder="e.g. 25"
            value={targetAcos}
            onChange={(e) => setTargetAcos(e.target.value)}
            suffix="%"
          />
        </div>
        {autoSelected?.needsBreakEven && (
          <div className="mb-3">
            <label className="form-label fw-semibold">
              Break-even ACoS (%)<span className="text-danger"> *</span>
            </label>
            <Input
              size="large"
              type="number"
              min={1}
              max={200}
              placeholder="e.g. 35"
              value={breakEven}
              onChange={(e) => setBreakEven(e.target.value)}
              suffix="%"
            />
          </div>
        )}
      </AntModal>
    </>
  );
}

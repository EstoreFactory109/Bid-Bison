import { InputNumber, Modal, Select, Switch } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

/**
 * Setup modal for an AI Strategy.
 * The user picks ONE campaign, enters their Target ACoS (required), and optionally a
 * Break-even ACoS (only for presets that need it) + advanced floor/ceiling. On submit it
 * POSTs to /rule-presets/apply. Created INACTIVE by default so the user can preview first,
 * unless "Activate immediately" is on.
 */
const SetupStrategyModal = (props) => {
  const {
    show,
    onHide,
    onSuccess,
    preset,
    marketplaceId,
    marketplaceName,
    campaignList = [],
    currencySign = "$",
  } = props;

  const [campaignId, setCampaignId] = useState(null);
  const [targetAcos, setTargetAcos] = useState(null);
  const [breakEven, setBreakEven] = useState(null);
  const [bidFloor, setBidFloor] = useState(null);
  const [bidCeiling, setBidCeiling] = useState(null);
  const [activate, setActivate] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (show && preset) {
      setCampaignId(null);
      setTargetAcos(null);
      setBreakEven(null);
      setBidFloor(preset?.default_bid_floor ?? 0.2);
      setBidCeiling(preset?.default_bid_ceiling ?? 2.5);
      setActivate(false);
    }
  }, [show, preset]);

  const campaignOptions = (campaignList || []).map((c) => ({
    label: c?.campaign_name || c?.campaign_id,
    value: c?.campaign_id,
  }));

  const selectedCampaign = (campaignList || []).find(
    (c) => c?.campaign_id === campaignId
  );

  const submit = async () => {
    if (!campaignId) {
      DisplayNotification("error", "Error", "Please select a campaign.");
      return;
    }
    if (targetAcos === null || targetAcos === undefined || Number(targetAcos) <= 0) {
      DisplayNotification(
        "error",
        "Error",
        "Target ACoS is required to start the automation."
      );
      return;
    }
    if (preset?.needs_break_even && (breakEven === null || Number(breakEven) <= 0)) {
      DisplayNotification(
        "error",
        "Error",
        "This strategy requires a valid Break-even ACoS."
      );
      return;
    }
    if (Number(bidCeiling) <= Number(bidFloor)) {
      DisplayNotification(
        "error",
        "Error",
        "Bid ceiling must be greater than bid floor."
      );
      return;
    }

    setSubmitting(true);
    const body = {
      preset_key: preset?.key,
      marketplace_id: marketplaceId,
      marketplace_name: marketplaceName,
      campaign_id: campaignId,
      campaign_name: selectedCampaign?.campaign_name || campaignId,
      target_acos: Number(targetAcos),
      break_even: preset?.needs_break_even ? Number(breakEven) : undefined,
      bid_floor: Number(bidFloor),
      bid_ceiling: Number(bidCeiling),
      activate,
    };

    const response = await MakeApiCall("rule-presets/apply", "post", body, true);
    setSubmitting(false);

    if (response?.status) {
      DisplayNotification("success", "Success", response?.message);
      const newId = response?.data?.data?.id;
      onSuccess && onSuccess(newId, activate);
      onHide && onHide();
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <Modal
      title={preset?.name ? `Set up: ${preset?.name}` : "Set up AI Strategy"}
      open={show}
      onCancel={onHide}
      onOk={submit}
      okText={activate ? "Create & Activate" : "Create Strategy"}
      confirmLoading={submitting}
      width={640}
      destroyOnClose
    >
      {preset?.description && (
        <div className="text-muted mb-4">{preset?.description}</div>
      )}

      <div className="mb-4">
        <label className="fs-7 fw-bold mb-1 d-block required">Campaign</label>
        <Select
          className="w-100"
          size="large"
          showSearch
          optionFilterProp="label"
          placeholder="Select a campaign for this strategy"
          options={campaignOptions}
          value={campaignId}
          onChange={(v) => setCampaignId(v)}
        />
      </div>

      <div className="row">
        <div className="col-md-6 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">
            Target ACoS (%)
          </label>
          <InputNumber
            className="w-100"
            size="large"
            min={0}
            max={100}
            step={1}
            placeholder="e.g. 25"
            value={targetAcos}
            onChange={(v) => setTargetAcos(v)}
          />
          <div className="text-muted fs-8 mt-1">
            Required — the automation can't start without it.
          </div>
        </div>

        {preset?.needs_break_even && (
          <div className="col-md-6 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block required">
              Break-even ACoS (%)
            </label>
            <InputNumber
              className="w-100"
              size="large"
              min={0}
              max={100}
              step={1}
              placeholder="e.g. 40"
              value={breakEven}
              onChange={(v) => setBreakEven(v)}
            />
          </div>
        )}
      </div>

      <div className="row">
        <div className="col-md-6 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block">
            Bid floor ({currencySign})
          </label>
          <InputNumber
            className="w-100"
            size="large"
            min={0.02}
            step={0.05}
            value={bidFloor}
            onChange={(v) => setBidFloor(v)}
          />
        </div>
        <div className="col-md-6 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block">
            Bid ceiling ({currencySign})
          </label>
          <InputNumber
            className="w-100"
            size="large"
            min={0.05}
            step={0.05}
            value={bidCeiling}
            onChange={(v) => setBidCeiling(v)}
          />
        </div>
      </div>

      <div className="d-flex align-items-center justify-content-between border-top pt-4">
        <div>
          <div className="fw-bold">Activate immediately</div>
          <div className="text-muted fs-8">
            Leave off to create it paused and preview the impact first (recommended).
          </div>
        </div>
        <Switch checked={activate} onChange={(v) => setActivate(v)} />
      </div>
    </Modal>
  );
};

export default SetupStrategyModal;

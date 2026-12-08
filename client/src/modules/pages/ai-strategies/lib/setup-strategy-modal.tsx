import { Checkbox, Input, InputNumber, Modal, Switch, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import { useStrategyOwner } from "./strategy-conflict-modal";
import { conflictOf } from "./strategy-conflict";
import { clashingOwners, ownerTag, useCampaignOwners } from "./campaign-owners";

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

  const [selectedIds, setSelectedIds] = useState([]);
  const [search, setSearch] = useState("");
  const [targetAcos, setTargetAcos] = useState(null);
  const [breakEven, setBreakEven] = useState(null);
  const [bidFloor, setBidFloor] = useState(null);
  const [bidCeiling, setBidCeiling] = useState(null);
  // Strategies are always created active now; this switch only controls whether the
  // first evaluation runs right away or waits for the next scheduled (daily) run.
  const [runNow, setRunNow] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (show && preset) {
      setSelectedIds([]);
      setSearch("");
      setTargetAcos(null);
      setBreakEven(null);
      // Empty = worked out on the server in this marketplace's currency (Amazon's minimum and
      // the account's own click costs). The preset defaults are dollar figures: Rs 2.50 as an
      // Indian ceiling cut a Rs 8 bid to Rs 2.50.
      setBidFloor(null);
      setBidCeiling(null);
      setRunNow(false);
    }
  }, [show, preset]);

  const filteredCampaigns = (campaignList || []).filter((c) => {
    const name = (c?.campaign_name || c?.campaign_id || "").toLowerCase();
    return name.includes(search.toLowerCase());
  });

  // Campaigns another strategy, Autopilot or a Rule Book bid rule already runs: shown with
  // where they are, left out of "Select all". Autopilot's cannot be picked (it would put them
  // back); the others can be ticked by hand, and saving then asks which should run them.
  const owners = useCampaignOwners(show ? marketplaceId : undefined);
  const ownersOf = (id) => clashingOwners(owners, id, "strategy");
  const isAutopilot = (id) => ownersOf(id).some((o) => o.autopilot);
  const takenCount = (campaignList || []).filter((c) => ownersOf(c?.campaign_id).length).length;

  const allFilteredIds = filteredCampaigns.map((c) => c?.campaign_id).filter((id) => !ownersOf(id).length);
  const allChecked =
    allFilteredIds.length > 0 &&
    allFilteredIds.every((id) => selectedIds.includes(id));
  const indeterminate =
    !allChecked && allFilteredIds.some((id) => selectedIds.includes(id));

  const toggleAll = () => {
    if (allChecked) {
      // Clearing clears every shown campaign, hand-ticked ones too.
      const shown = filteredCampaigns.map((c) => c?.campaign_id);
      setSelectedIds((prev) => prev.filter((id) => !shown.includes(id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...allFilteredIds])]);
    }
  };

  const toggleOne = (campaignId) => {
    // Autopilot's campaigns cannot be ticked, but one ticked before the owners loaded can be unticked.
    if (isAutopilot(campaignId) && !selectedIds.includes(campaignId)) return;
    setSelectedIds((prev) =>
      prev.includes(campaignId)
        ? prev.filter((id) => id !== campaignId)
        : [...prev, campaignId]
    );
  };

  const submit = async () => {
    if (selectedIds.length === 0) {
      DisplayNotification("error", "Error", "Please select at least one campaign.");
      return;
    }
    if (targetAcos === null || targetAcos === undefined || Number(targetAcos) <= 0) {
      DisplayNotification("error", "Error", "Target ACoS is required to start the automation.");
      return;
    }
    if (preset?.needs_break_even && (breakEven === null || Number(breakEven) <= 0)) {
      DisplayNotification("error", "Error", "This strategy requires a valid Break-even ACoS.");
      return;
    }
    if (bidFloor != null && bidCeiling != null && Number(bidCeiling) <= Number(bidFloor)) {
      DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
      return;
    }

    setSubmitting(true);

    // Create ONE consolidated strategy covering all selected campaigns (backend fans out
    // over campaign_list). Previously this looped one /rule-presets/apply per campaign,
    // creating a separate strategy per campaign.
    let campaigns = selectedIds.map((cid) => {
      const campaign = (campaignList || []).find((c) => c?.campaign_id === cid);
      return { campaign_id: cid, campaign_name: campaign?.campaign_name || cid };
    });

    const body = {
      preset_key: preset?.key,
      marketplace_id: marketplaceId,
      marketplace_name: marketplaceName,
      campaigns,
      target_acos: Number(targetAcos),
      break_even: preset?.needs_break_even ? Number(breakEven) : undefined,
      bid_floor: bidFloor != null ? Number(bidFloor) : undefined,
      bid_ceiling: bidCeiling != null ? Number(bidCeiling) : undefined,
      activate: true,
      run_now: runNow,
    };

    let response: any = await MakeApiCall("rule-presets/bulk-apply", "post", body, true);
    const conflict = conflictOf(response);
    if (conflict) {
      // Some campaigns already have a switched-on strategy: ask which should run each one.
      const choice = await owner.ask(conflict, `"${preset?.name ?? "this strategy"}"`);
      if (!choice) { setSubmitting(false); return; }
      campaigns = campaigns.filter((c) => !choice.keepElsewhere.includes(c.campaign_id));
      if (!campaigns.length) {
        setSubmitting(false);
        DisplayNotification("info", "Nothing changed", "Every chosen campaign stays with the strategy that runs it now.");
        return;
      }
      response = await MakeApiCall("rule-presets/bulk-apply", "post", { ...body, campaigns, take_over_campaign_ids: choice.takeOver }, true);
    }
    setSubmitting(false);

    if (response?.status) {
      const newId =
        response?.data?.data?.master_id ?? response?.data?.data?.ids?.[0] ?? null;
      const count = response?.data?.data?.campaigns ?? campaigns.length;
      DisplayNotification(
        "success",
        "Success",
        `Strategy applied to ${count} campaign${count > 1 ? "s" : ""}.`
      );
      // Second arg = "ran immediately". When deferred (runNow=false) the parent offers
      // a preview of what the now-active strategy will do at its next scheduled run.
      onSuccess && onSuccess(newId, runNow);
      onHide && onHide();
    } else {
      DisplayNotification("error", "Error", response?.message || "Failed to apply strategy.");
    }
  };

  const owner = useStrategyOwner();
  const okLabel = runNow ? "Create & Run Now" : "Create & Activate";
  const okText = selectedIds.length > 1 ? `${okLabel} (${selectedIds.length})` : okLabel;

  return (
    <>
    {owner.modal}
    <Modal
      title={preset?.name ? `Set up: ${preset?.name}` : "Set up AI Strategy"}
      open={show}
      onCancel={onHide}
      onOk={submit}
      okText={okText}
      confirmLoading={submitting}
      width={640}
      destroyOnClose
    >
      {preset?.description && (
        <div className="text-muted mb-4">{preset?.description}</div>
      )}

      <div className="mb-4">
        <label className="fs-7 fw-bold mb-2 d-block required">Campaigns</label>
        <Input
          size="large"
          placeholder="Search campaigns…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          allowClear
          className="mb-2"
        />
        {takenCount > 0 && (
          <div className="text-muted fs-8 mb-2">
            {takenCount} campaign{takenCount === 1 ? " is" : "s are"} already run by another strategy or rule and {takenCount === 1 ? "is" : "are"} left out of "Select all".
            You can still tick one; you will be asked which should run it.
          </div>
        )}
        <div className="border rounded" style={{ overflow: "hidden" }}>
          {/* Select-all header */}
          <div
            className="d-flex align-items-center gap-2 px-3 py-2 border-bottom"
            style={{ cursor: "pointer" }}
            onClick={toggleAll}
          >
            <Checkbox
              indeterminate={indeterminate}
              checked={allChecked}
              onClick={(e) => e.stopPropagation()}
              onChange={toggleAll}
            />
            <span className="fs-7 fw-bold text-muted">
              {selectedIds.length > 0
                ? `${selectedIds.length} of ${(campaignList || []).length} selected`
                : takenCount > 0 ? "Select all without a strategy" : "Select all"}
            </span>
          </div>
          {/* Campaign rows */}
          <div style={{ maxHeight: 220, overflowY: "auto" }}>
            {filteredCampaigns.length === 0 ? (
              <div className="text-center text-muted py-4 fs-7">No campaigns found</div>
            ) : (
              filteredCampaigns.map((c) => {
                const taken = ownersOf(c?.campaign_id);
                const locked = taken.some((o) => o.autopilot) && !selectedIds.includes(c?.campaign_id);
                return (
                  <div
                    key={c?.campaign_id}
                    className="d-flex align-items-center gap-2 px-3 py-2"
                    style={{ cursor: locked ? "not-allowed" : "pointer", borderBottom: "1px solid var(--bs-border-color, #f0f0f0)", opacity: locked ? 0.6 : 1 }}
                    onClick={() => toggleOne(c?.campaign_id)}
                  >
                    <Checkbox
                      checked={selectedIds.includes(c?.campaign_id)}
                      disabled={locked}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleOne(c?.campaign_id)}
                    />
                    <span className="fs-7">{c?.campaign_name || c?.campaign_id}</span>
                    {taken.map((o) => (
                      <Tooltip
                        key={o.id}
                        title={o.autopilot
                          ? "Autopilot runs this campaign. To run it yourself, leave its product out of Autopilot on the Autopilot page."
                          : `${o.kind === "rule" ? "The Rule Book rule" : "The AI strategy"} "${o.name}" sets its bids now. Tick it to move it here; you will be asked first.`}
                      >
                        <Tag color={o.autopilot ? "purple" : o.kind === "rule" ? "blue" : "orange"} style={{ marginRight: 0 }}>{ownerTag(o)}</Tag>
                      </Tooltip>
                    ))}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="col-md-6 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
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
            Required, the automation can't start without it.
          </div>
        </div>

        {preset?.needs_break_even && (
          <div className="col-md-6 mb-4">
            <label className="fs-7 fw-bold mb-1 d-block required">Break-even ACoS (%)</label>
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
          <label className="fs-7 fw-bold mb-1 d-block">Bid floor ({currencySign})</label>
          <InputNumber
            className="w-100"
            size="large"
            min={0.02}
            step={0.05}
            precision={2}
            placeholder="Automatic"
            value={bidFloor}
            onChange={(v) => setBidFloor(v)}
          />
        </div>
        <div className="col-md-6 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block">Bid ceiling ({currencySign})</label>
          <InputNumber
            className="w-100"
            size="large"
            step={0.05}
            precision={2}
            placeholder="Automatic"
            value={bidCeiling}
            onChange={(v) => setBidCeiling(v)}
          />
        </div>
        <div className="col-12 text-muted fs-8 mb-4" style={{ marginTop: -8 }}>
          Leave empty and they are set for you: the floor is Amazon's minimum here, the ceiling comes from what your clicks cost.
        </div>
      </div>

      <div className="d-flex align-items-center justify-content-between border-top pt-4">
        <div>
          <div className="fw-bold">Run immediately</div>
          <div className="text-muted fs-8">
            The strategy is active either way. Leave off to start it at the next scheduled
            run (recommended); turn on to evaluate right now.
          </div>
        </div>
        <Switch checked={runNow} onChange={(v) => setRunNow(v)} />
      </div>
    </Modal>
    </>
  );
};

export default SetupStrategyModal;

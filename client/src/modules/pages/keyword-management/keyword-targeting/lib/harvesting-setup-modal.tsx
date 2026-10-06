import { InputNumber, Modal, Segmented, Select, Switch } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../../config";

/**
 * Sets up automatic harvesting without leaving the page it happens on.
 *
 * This used to be a button that navigated to the Autopilot page and left the seller there
 * to work out what to do next — which is not setting something up, it is relocating the
 * problem. The stock-rules page opens a dialog in place; this does the same.
 *
 * It asks for the CORE Autopilot settings too when they are missing. Harvesting is driven
 * by the weekly plan, so switching it on while Autopilot itself is off would save a
 * preference that can never take effect — and the seller would have been told "saved".
 *
 * UNITS: target ACoS is a PERCENT. Bid floor and ceiling are the MARKETPLACE'S currency.
 */
const HarvestingSetupModal = ({
  open,
  onClose,
  onSaved,
  marketplaceId,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  marketplaceId: string | null;
  settings: any;
}) => {
  // Autopilot already running? Then this dialog is only about harvesting.
  const autopilotOn = (settings?.mode ?? "off") !== "off";

  const [mode, setMode] = useState<string>("auto");
  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  const [bidFloor, setBidFloor] = useState<number | null>(null);
  const [bidCeiling, setBidCeiling] = useState<number | null>(null);

  const [harvesting, setHarvesting] = useState(true);
  const [minClicks, setMinClicks] = useState<number | null>(10);
  const [acosMultiple, setAcosMultiple] = useState<number | null>(1);
  const [negation, setNegation] = useState(true);
  const [negClicks, setNegClicks] = useState<number | null>(15);
  const [negMatch, setNegMatch] = useState<"NEGATIVE_EXACT" | "NEGATIVE_PHRASE">("NEGATIVE_EXACT");
  const [saving, setSaving] = useState(false);

  const minBid: number | null = settings?.min_bid ?? null;
  const decimals: number = settings?.bid_decimals ?? 2;
  const sign: string = settings?.bid_currency ?? "";

  useEffect(() => {
    if (!open) return;
    setMode(settings?.mode && settings.mode !== "off" ? settings.mode : "auto");
    setTargetAcos(settings?.target_acos ?? null);
    setBidFloor(settings?.bid_floor ?? null);
    setBidCeiling(settings?.bid_ceiling ?? null);
    setHarvesting(settings?.harvesting_enabled !== false);
    setMinClicks(settings?.harvest_min_clicks ?? 10);
    setAcosMultiple(settings?.harvest_max_acos_multiple ?? 1);
    setNegation(settings?.negation_enabled !== false);
    setNegClicks(settings?.negation_min_clicks_no_sale ?? 15);
    setNegMatch(settings?.negation_match_type ?? "NEGATIVE_EXACT");
  }, [open, settings]);

  const save = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Select a marketplace first.");
      return;
    }
    // Only validated when this dialog is the thing switching Autopilot on. Editing
    // thresholds on an account that is already running must not demand them again.
    if (!autopilotOn) {
      if (!targetAcos || targetAcos <= 0) {
        DisplayNotification("error", "Error", "Target ACoS is required — a percentage, e.g. 30 for 30%.");
        return;
      }
      if (!bidFloor || !bidCeiling || bidCeiling <= bidFloor) {
        DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
        return;
      }
      if (minBid != null && bidFloor < minBid) {
        DisplayNotification("error", "Error", `Bid floor must be at least ${sign}${minBid} on this marketplace.`);
        return;
      }
    }

    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      ...(autopilotOn ? {} : { mode, target_acos: targetAcos, bid_floor: bidFloor, bid_ceiling: bidCeiling }),
      harvesting_enabled: harvesting,
      harvest_min_clicks: harvesting ? minClicks : null,
      harvest_max_acos_multiple: harvesting ? acosMultiple : null,
      negation_enabled: negation,
      negation_min_clicks_no_sale: negation ? negClicks : null,
      negation_match_type: negation ? negMatch : null,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message ?? "Could not save.");
      return;
    }
    DisplayNotification(
      "success",
      "Saved",
      autopilotOn
        ? "Harvesting settings updated. They apply from your next plan."
        : "Automatic harvesting is on. It starts with your first plan.",
    );
    onSaved();
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={760}
      title="Set up automatic harvesting"
      okText={saving ? "Saving…" : "Save"}
      onOk={save}
      confirmLoading={saving}
    >
      {!autopilotOn && (
        <>
          {/* Said plainly rather than hidden: harvesting rides on the weekly plan, so there
              is no version of this that works with Autopilot switched off. */}
          <div className="alert alert-light-primary py-3 px-4 fs-8 mb-5">
            Automatic harvesting runs as part of Autopilot's weekly plan, so switching it on
            also switches Autopilot on for this marketplace. It needs your target ACoS and
            the range bids are allowed to move in.
          </div>

          <div className="mb-5">
            <label className="fs-7 fw-bold mb-2 d-block">How should Autopilot work?</label>
            <Segmented
              block
              value={mode}
              onChange={(v) => setMode(String(v))}
              options={[
                { value: "suggest", label: "Prepare a plan, I'll approve it" },
                { value: "auto", label: "Apply it for me" },
              ]}
            />
          </div>

          <div className="row mb-5">
            <div className="col-md-4">
              <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
              <InputNumber className="w-100" size="large" min={0} max={1000}
                placeholder="e.g. 30" value={targetAcos} onChange={(v) => setTargetAcos(v as number)} />
            </div>
            <div className="col-md-4">
              <label className="fs-7 fw-bold mb-1 d-block required">Bid floor ({sign})</label>
              <InputNumber className="w-100" size="large" precision={decimals}
                min={minBid ?? (decimals === 0 ? 1 : 0.01)} step={decimals === 0 ? 1 : 0.05}
                placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"}
                value={bidFloor} onChange={(v) => setBidFloor(v as number)} />
            </div>
            <div className="col-md-4">
              <label className="fs-7 fw-bold mb-1 d-block required">Bid ceiling ({sign})</label>
              <InputNumber className="w-100" size="large" precision={decimals}
                min={minBid ?? (decimals === 0 ? 1 : 0.01)} step={decimals === 0 ? 1 : 0.05}
                placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"}
                value={bidCeiling} onChange={(v) => setBidCeiling(v as number)} />
            </div>
          </div>

          <div className="separator separator-dashed mb-5" />
        </>
      )}

      <div className="d-flex align-items-center gap-3 mb-4">
        <Switch checked={harvesting} onChange={setHarvesting} />
        <span className="fs-7 fw-bold">Promote search terms that are converting</span>
      </div>
      {harvesting && (
        <div className="row mb-5">
          <div className="col-md-5">
            <label className="fs-7 fw-bold mb-1 d-block">Promote after at least</label>
            <InputNumber className="w-100" size="large" min={1} max={500} addonAfter="clicks"
              value={minClicks} onChange={(v) => setMinClicks(v as number)} />
          </div>
          <div className="col-md-5">
            <label className="fs-7 fw-bold mb-1 d-block">Only if ACoS is under</label>
            <InputNumber className="w-100" size="large" min={0.1} max={5} step={0.1} addonAfter="× target"
              value={acosMultiple} onChange={(v) => setAcosMultiple(v as number)} />
            <div className="text-muted fs-8 mt-1">
              1.0 means "at or under your target ACoS". A term must also have made a sale.
            </div>
          </div>
        </div>
      )}

      <div className="d-flex align-items-center gap-3 mb-4">
        <Switch checked={negation} onChange={setNegation} />
        <span className="fs-7 fw-bold">Negate search terms that never convert</span>
      </div>
      {negation && (
        <div className="row">
          <div className="col-md-5">
            <label className="fs-7 fw-bold mb-1 d-block">Negate after</label>
            <InputNumber className="w-100" size="large" min={1} max={500} addonAfter="clicks, no sale"
              value={negClicks} onChange={(v) => setNegClicks(v as number)} />
          </div>
          <div className="col-md-7">
            <label className="fs-7 fw-bold mb-1 d-block">Match type</label>
            <Select className="w-100" size="large" value={negMatch} onChange={setNegMatch}
              options={[
                { value: "NEGATIVE_EXACT", label: "Negative exact — blocks only that term" },
                { value: "NEGATIVE_PHRASE", label: "Negative phrase — blocks it and anything containing it" },
              ]} />
          </div>
        </div>
      )}
    </Modal>
  );
};

export default HarvestingSetupModal;

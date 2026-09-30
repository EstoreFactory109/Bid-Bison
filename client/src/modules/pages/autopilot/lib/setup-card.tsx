import { Button, InputNumber, Segmented, Select, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * The three numbers and the mode. This is the entire configuration surface of Autopilot —
 * everything else the product does from here is automatic.
 *
 * UNITS: Target ACoS and Break-even ACoS are PERCENT (30 means 30%). Bid floor and ceiling
 * are currency. The backend stores them the same way; do not divide by 100 anywhere.
 *
 * `max_bid_change_pct` is intentionally NOT exposed. The column exists, but no code path
 * reads it — preset tiers carry fixed percentages — so a control for it would be a promise
 * the system does not keep.
 */

const MODES = [
  { value: "off",     label: "Off" },
  { value: "suggest", label: "Suggest" },
  { value: "auto",    label: "Automatic" },
];

const MODE_HELP: Record<string, string> = {
  // Says explicitly that Off stops the running strategies too. The seller cannot see that
  // Autopilot's strategies keep working independently once created, so "Autopilot makes no
  // changes" would have read as a promise the old behaviour did not keep.
  off:     "Autopilot stops planning, and switches off the strategies it had running. Your own rules and strategies are untouched.",
  suggest: "Autopilot prepares a plan and waits for you to approve it. Nothing reaches Amazon until you do. Recommended to start with.",
  auto:    "Autopilot applies its plan without asking. You get a summary afterwards.",
};

const SetupCard = ({
  marketplaceId,
  currencySign,
  settings,
  onSaved,
}: {
  marketplaceId: string | null;
  currencySign: string;
  settings: any;
  onSaved: (next: any) => void;
}) => {
  const [mode, setMode] = useState<string>("off");
  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [bidFloor, setBidFloor] = useState<number | null>(0.2);
  const [bidCeiling, setBidCeiling] = useState<number | null>(2.5);
  const [aggressiveness, setAggressiveness] = useState<string>("balanced");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMode(settings?.mode ?? "off");
    setTargetAcos(settings?.target_acos ?? null);
    setBreakEven(settings?.break_even_acos ?? null);
    setBidFloor(settings?.bid_floor ?? 0.2);
    setBidCeiling(settings?.bid_ceiling ?? 2.5);
    setAggressiveness(settings?.aggressiveness ?? "balanced");
  }, [settings, marketplaceId]);

  const save = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Select a marketplace first.");
      return;
    }

    // Client-side checks mirror the server's, so the seller gets the message immediately
    // rather than after a round trip. The server remains authoritative.
    if (mode !== "off") {
      if (!targetAcos || targetAcos <= 0) {
        DisplayNotification("error", "Error", "Target ACoS is required — a percentage, e.g. 30 for 30%.");
        return;
      }
      if (!bidFloor || !bidCeiling || bidCeiling <= bidFloor) {
        DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
        return;
      }
    }

    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      mode,
      target_acos: targetAcos,
      break_even_acos: breakEven ?? null,
      bid_floor: bidFloor,
      bid_ceiling: bidCeiling,
      aggressiveness,
    }, true);

    if (res.status) {
      const next = (res.data as any)?.data ?? null;
      DisplayNotification(
        "success",
        "Saved",
        mode === "off"
          ? "Autopilot is off. The strategies it was running have been switched off too."
          : "Autopilot is on. The first plan arrives within a day.",
      );
      onSaved(next);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setSaving(false);
  };

  return (
    <div>
      <div className="mb-6">
        <label className="fs-7 fw-bold mb-2 d-block">Mode</label>
        <Segmented
          options={MODES}
          value={mode}
          onChange={(v) => setMode(String(v))}
        />
        <div className="text-muted fs-8 mt-2">{MODE_HELP[mode]}</div>
      </div>

      <div className="row">
        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
          <InputNumber
            className="w-100"
            size="large"
            min={0}
            max={1000}
            step={1}
            placeholder="e.g. 30"
            value={targetAcos}
            onChange={(v) => setTargetAcos(v as number)}
          />
          <div className="text-muted fs-8 mt-1">The ACoS every strategy is measured against.</div>
        </div>

        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block">
            Break-even ACoS (%){" "}
            <Tooltip title="Optional. Only needed for the Liquidate strategy, which Autopilot will not use without it.">
              <i className="fas fa-circle-info text-muted ms-1" />
            </Tooltip>
          </label>
          <InputNumber
            className="w-100"
            size="large"
            min={0}
            max={1000}
            step={1}
            placeholder="optional"
            value={breakEven}
            onChange={(v) => setBreakEven(v as number)}
          />
          <div className="text-muted fs-8 mt-1">Unlocks stock-clearing strategies.</div>
        </div>

        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">Bid floor ({currencySign})</label>
          <InputNumber
            className="w-100"
            size="large"
            min={0.02}
            step={0.05}
            value={bidFloor}
            onChange={(v) => setBidFloor(v as number)}
          />
          <div className="text-muted fs-8 mt-1">No bid goes below this.</div>
        </div>

        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">Bid ceiling ({currencySign})</label>
          <InputNumber
            className="w-100"
            size="large"
            min={0.05}
            step={0.05}
            value={bidCeiling}
            onChange={(v) => setBidCeiling(v as number)}
          />
          <div className="text-muted fs-8 mt-1">No bid goes above this.</div>
        </div>
      </div>

      <div className="row align-items-end">
        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block">Approach</label>
          <Select
            className="w-100"
            size="large"
            value={aggressiveness}
            onChange={setAggressiveness}
            options={[
              { value: "conservative", label: "Conservative" },
              { value: "balanced",     label: "Balanced" },
              { value: "aggressive",   label: "Aggressive" },
            ]}
          />
        </div>
        <div className="col-md-9 mb-4 text-md-end">
          <Button type="primary" size="large" loading={saving} onClick={save}>
            Save
          </Button>
        </div>
      </div>

      {mode === "auto" && (
        <div className="alert alert-warning d-flex flex-column mt-2">
          <span className="fw-bold">Automatic mode changes bids without asking.</span>
          <span className="fs-7">
            Autopilot stops itself and emails you if spend rises sharply while ACoS gets worse.
            You can pause it at any time from the button above.
          </span>
        </div>
      )}
    </div>
  );
};

export default SetupCard;

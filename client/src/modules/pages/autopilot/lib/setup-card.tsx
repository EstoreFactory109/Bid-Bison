import { Button, InputNumber, Segmented, Select, Switch, Tooltip } from "antd";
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

/**
 * Ordered so the thing most sellers want sits where the eye lands, and "Off" is a
 * deliberate move away from it rather than the starting point.
 */
const MODES = [
  { value: "auto",    label: "Automatic" },
  { value: "suggest", label: "Suggest" },
  { value: "off",     label: "Off" },
];

/**
 * What an account that has never been configured starts on.
 *
 * "Automatic", not "Off". A seller who opens this page has come to switch bid management
 * on; starting them on Off meant the form they then filled in did nothing until they also
 * noticed a toggle they had no reason to look at. Nothing is written until Save, and Save
 * still refuses a non-off mode without a target ACoS and a bid range — so this changes
 * which answer is pre-selected, not what gets saved without being asked for.
 *
 * An account that has explicitly chosen Off keeps it: `settings.mode` is only absent when
 * no settings row exists.
 */
const DEFAULT_MODE = "auto";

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
  const [mode, setMode] = useState<string>(DEFAULT_MODE);
  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  // Both start EMPTY, and stay empty until the seller types a figure or the server sends
  // one back. They used to be seeded with 0.2 / 2.5, which reads as "these are the values"
  // rather than "fill these in" — and a seller who accepted them without noticing had the
  // bounds on every bid Autopilot sets chosen for them, in a currency (theirs, whatever the
  // marketplace uses) where those two numbers may not mean anything sensible at all.
  const [bidFloor, setBidFloor] = useState<number | null>(null);
  const [bidCeiling, setBidCeiling] = useState<number | null>(null);
  const [aggressiveness, setAggressiveness] = useState<string>("balanced");
  const [daypartingEnabled, setDaypartingEnabled] = useState(false);
  const [minMult, setMinMult] = useState<number | null>(0.6);
  const [maxMult, setMaxMult] = useState<number | null>(1.4);
  const [saving, setSaving] = useState(false);

  // The lowest bid we will set, denominated in the MARKETPLACE'S currency — ¥2 in Japan,
  // ₹1 in India, $0.02 in the US — so the server sends the figure for the marketplace in
  // view rather than the form assuming dollars. Null means we do not know that
  // marketplace's currency; the form then just asks for a positive number instead of
  // naming a wrong one.
  //
  // The copy below says "must be at least", never "Amazon's minimum is": the table in
  // bid-limits.util.ts is our own floor, set at or above Amazon's, and several of its rows
  // are rounded up rather than confirmed. Quoting them as Amazon's published figures would
  // state something we have not verified.
  const minBid: number | null = settings?.min_bid ?? null;
  const decimals: number = settings?.bid_decimals ?? 2;
  const currencyCode: string = settings?.bid_currency ?? "";
  const step = decimals === 0 ? 1 : 0.05;
  // A currency with no minor unit (yen) cannot take a fractional bid at all.
  const inputFloor = minBid ?? (decimals === 0 ? 1 : 0.01);

  useEffect(() => {
    setMode(settings?.mode ?? DEFAULT_MODE);
    setTargetAcos(settings?.target_acos ?? null);
    setBreakEven(settings?.break_even_acos ?? null);
    setBidFloor(settings?.bid_floor ?? null);
    setBidCeiling(settings?.bid_ceiling ?? null);
    setAggressiveness(settings?.aggressiveness ?? "balanced");
    setDaypartingEnabled(Boolean(settings?.dayparting_enabled));
    setMinMult(settings?.dayparting_min_mult ?? 0.6);
    setMaxMult(settings?.dayparting_max_mult ?? 1.4);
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
      if (minBid != null && bidFloor < minBid) {
        DisplayNotification(
          "error",
          "Error",
          `Bid floor must be at least ${currencySign}${minBid} on this marketplace.`,
        );
        return;
      }
      if (decimals === 0 && (!Number.isInteger(bidFloor) || !Number.isInteger(bidCeiling))) {
        DisplayNotification("error", "Error", "This marketplace's currency has no decimals — use whole numbers.");
        return;
      }
    }
    if (daypartingEnabled && (!minMult || !maxMult || minMult > 1 || maxMult < 1)) {
      DisplayNotification("error", "Error", "Day-parting limits must be a minimum of 1 or less and a maximum of 1 or more.");
      return;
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
      dayparting_enabled: daypartingEnabled,
      dayparting_min_mult: minMult,
      dayparting_max_mult: maxMult,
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

      {/*
        Shown only for a currency with no minor unit — today that is JPY. Said once here
        rather than twice under the two inputs, because it is one fact about the whole
        marketplace: every bid Autopilot causes on it is a whole number, including the ones
        the rules work out later from the floor and ceiling entered below.
      */}
      {decimals === 0 && (
        <div className="alert alert-warning d-flex align-items-center py-3 px-4 mb-6">
          <i className="ki-outline ki-information-5 fs-2 me-3" />
          <div className="fs-7">
            <span className="fw-bold">{currencyCode || "This marketplace's currency"} has no decimals.</span>{" "}
            Enter whole numbers only — {currencySign}2, not {currencySign}2.50. Every bid Autopilot
            sets here is rounded to a whole {currencyCode || "unit"}.
          </div>
        </div>
      )}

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
            min={inputFloor}
            step={step}
            precision={decimals}
            placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"}
            value={bidFloor}
            onChange={(v) => setBidFloor(v as number)}
          />
          <div className="text-muted fs-8 mt-1">
            No bid goes below this.
            {minBid != null && ` Must be at least ${currencySign}${minBid} on this marketplace.`}
          </div>
        </div>

        <div className="col-md-3 mb-4">
          <label className="fs-7 fw-bold mb-1 d-block required">Bid ceiling ({currencySign})</label>
          <InputNumber
            className="w-100"
            size="large"
            min={inputFloor}
            step={step}
            precision={decimals}
            placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"}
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

      <div className="border rounded p-5 mb-4">
        <div className="d-flex align-items-center justify-content-between flex-wrap gap-3">
          <div>
            <div className="fs-6 fw-bold">Day-parting autopilot</div>
            <div className="text-muted fs-8">
              Learns which hours convert best for each Sponsored Products campaign and adjusts bids by
              hour. Needs about two weeks of hourly data before the first plan.
            </div>
          </div>
          <Switch checked={daypartingEnabled} onChange={setDaypartingEnabled} />
        </div>
        {daypartingEnabled && (
          <div className="row mt-4">
            <div className="col-md-3 mb-2">
              <label className="fs-7 fw-bold mb-1 d-block">Lowest multiplier</label>
              <InputNumber
                className="w-100" min={0.1} max={1} step={0.05}
                value={minMult} onChange={(v) => setMinMult(v as number)}
              />
              <div className="text-muted fs-8 mt-1">0.6 = weakest hours bid at 60% of normal.</div>
            </div>
            <div className="col-md-3 mb-2">
              <label className="fs-7 fw-bold mb-1 d-block">Highest multiplier</label>
              <InputNumber
                className="w-100" min={1} max={3} step={0.05}
                value={maxMult} onChange={(v) => setMaxMult(v as number)}
              />
              <div className="text-muted fs-8 mt-1">
                1.4 = best hours bid up to 140%, never above the bid ceiling.
              </div>
            </div>
          </div>
        )}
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

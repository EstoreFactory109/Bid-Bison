import { InputNumber, Modal, Segmented, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * The four numbers Bid Bison needs before it can choose strategies for itself.
 *
 * A dialog rather than a form sitting open on the page. Laid out flat it was five inputs and
 * five captions in a row, directly above a table of strategies and a table of plans — the
 * page read as a settings screen with some lists attached, and was indistinguishable from
 * the manual rule book it is meant to be the alternative to. One button that says what it
 * does, and the inputs when you ask for them.
 *
 * UNITS: Target ACoS and Break-even ACoS are PERCENT (30 means 30%). Bid floor and ceiling
 * are the MARKETPLACE'S currency — never converted, never assumed to be dollars.
 */

const APPROACHES = [
  { value: "conservative", label: "Conservative" },
  { value: "balanced",     label: "Balanced" },
  { value: "aggressive",   label: "Aggressive" },
];

const APPROACH_HELP: Record<string, string> = {
  conservative: "Smaller bid moves, held longer. Slower to react, and slower to overshoot.",
  balanced:     "The default. Moves at the pace most accounts do best on.",
  aggressive:   "Larger bid moves, sooner. Finds the ceiling faster, and spends more doing it.",
};

const AiSettingsModal = ({
  open,
  onClose,
  onSaved,
  marketplaceId,
  currencySign,
  settings,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (next: any) => void;
  marketplaceId: string | null;
  currencySign: string;
  settings: any;
}) => {
  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [bidFloor, setBidFloor] = useState<number | null>(null);
  const [bidCeiling, setBidCeiling] = useState<number | null>(null);
  const [aggressiveness, setAggressiveness] = useState<string>("balanced");
  const [saving, setSaving] = useState(false);

  // The lowest bid we will set, in the MARKETPLACE'S currency — ¥2 in Japan, ₹1 in India,
  // $0.02 in the US. Null means we do not know that marketplace's currency, and the form
  // then asks for a positive number rather than naming a wrong minimum.
  //
  // The copy says "must be at least", never "Amazon's minimum is": the table behind this is
  // our own floor, set at or above Amazon's, with several rows rounded up rather than
  // confirmed against their console.
  const minBid: number | null = settings?.min_bid ?? null;
  const decimals: number = settings?.bid_decimals ?? 2;
  const currencyCode: string = settings?.bid_currency ?? "";
  const step = decimals === 0 ? 1 : 0.05;
  // A currency with no minor unit (yen) cannot take a fractional bid at all.
  const inputFloor = minBid ?? (decimals === 0 ? 1 : 0.01);

  // Re-seeded every time it opens, so a dialog closed without saving does not keep the
  // half-typed figures the seller walked away from.
  useEffect(() => {
    if (!open) return;
    setTargetAcos(settings?.target_acos ?? null);
    setBreakEven(settings?.break_even_acos ?? null);
    setBidFloor(settings?.bid_floor ?? null);
    setBidCeiling(settings?.bid_ceiling ?? null);
    setAggressiveness(settings?.aggressiveness ?? "balanced");
  }, [open, settings]);

  const save = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Select a marketplace first.");
      return;
    }
    // Mirrors the server's checks, so the message arrives immediately rather than after a
    // round trip. The server stays authoritative.
    if (!targetAcos || targetAcos <= 0) {
      DisplayNotification("error", "Error", "Target ACoS is required — a percentage, e.g. 30 for 30%.");
      return;
    }
    if (!bidFloor || !bidCeiling || bidCeiling <= bidFloor) {
      DisplayNotification("error", "Error", "Bid ceiling must be greater than bid floor.");
      return;
    }
    if (minBid != null && bidFloor < minBid) {
      DisplayNotification("error", "Error", `Bid floor must be at least ${currencySign}${minBid} on this marketplace.`);
      return;
    }
    if (decimals === 0 && (!Number.isInteger(bidFloor) || !Number.isInteger(bidCeiling))) {
      DisplayNotification("error", "Error", "This marketplace's currency has no decimals — use whole numbers.");
      return;
    }

    setSaving(true);
    // `mode` is deliberately NOT sent. It belongs to the switch on the Autopilot page, and
    // posting it back from here would re-assert whatever value this dialog happened to load
    // — undoing a seller who switched Autopilot off in another tab.
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      target_acos: targetAcos,
      break_even_acos: breakEven ?? null,
      bid_floor: bidFloor,
      bid_ceiling: bidCeiling,
      aggressiveness,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification(
      "success",
      "Saved",
      "Bid Bison will plan within these limits. Your strategies appear here as they are created.",
    );
    onSaved((res.data as any)?.data ?? null);
    onClose();
  };

  const isOff = (settings?.mode ?? "off") === "off";

  return (
    <Modal
      open={open}
      onCancel={onClose}
      onOk={save}
      confirmLoading={saving}
      okText={saving ? "Saving…" : "Save"}
      width={720}
      title="Let our AI write your bid rules"
    >
      <p className="text-muted fs-7 mb-5">
        Give it the result you want and the range bids may move in. It reads each campaign's
        recent performance, picks a strategy for it, and keeps it current — writing the rules
        you would otherwise build one at a time.
      </p>

      {/*
        Shown only for a currency with no minor unit — today that is JPY. Said once here
        rather than twice under the two inputs, because it is one fact about the whole
        marketplace: every bid this causes on it is a whole number, including the ones the
        rules work out later from the floor and ceiling below.
      */}
      {decimals === 0 && (
        <div className="alert alert-warning d-flex align-items-center py-3 px-4 mb-5">
          <i className="ki-outline ki-information-5 fs-2 me-3" />
          <div className="fs-7">
            <span className="fw-bold">{currencyCode || "This marketplace's currency"} has no decimals.</span>{" "}
            Enter whole numbers only — {currencySign}2, not {currencySign}2.50.
          </div>
        </div>
      )}

      <div className="row g-5 mb-2">
        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block required">Target ACoS (%)</label>
          <InputNumber
            className="w-100" size="large" min={0} max={1000} step={1}
            placeholder="e.g. 30" value={targetAcos}
            onChange={(v) => setTargetAcos(v as number)}
          />
          <div className="text-muted fs-8 mt-2">Every strategy is measured against this.</div>
        </div>

        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block">
            Break-even ACoS (%){" "}
            <Tooltip title="Optional. Only needed for the Liquidate strategy, which will not be used without it.">
              <i className="fas fa-circle-info text-muted ms-1" />
            </Tooltip>
          </label>
          <InputNumber
            className="w-100" size="large" min={0} max={1000} step={1}
            placeholder="optional" value={breakEven}
            onChange={(v) => setBreakEven(v as number)}
          />
          <div className="text-muted fs-8 mt-2">Unlocks stock-clearing strategies.</div>
        </div>

        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block required">Bid floor ({currencySign})</label>
          <InputNumber
            className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
            placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"}
            value={bidFloor} onChange={(v) => setBidFloor(v as number)}
          />
          <div className="text-muted fs-8 mt-2">
            No bid goes below this.
            {minBid != null && ` Must be at least ${currencySign}${minBid} here.`}
          </div>
        </div>

        <div className="col-md-6">
          <label className="fs-7 fw-bold mb-2 d-block required">Bid ceiling ({currencySign})</label>
          <InputNumber
            className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
            placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"}
            value={bidCeiling} onChange={(v) => setBidCeiling(v as number)}
          />
          <div className="text-muted fs-8 mt-2">No bid goes above this.</div>
        </div>
      </div>

      <div className="separator separator-dashed my-5" />

      <label className="fs-7 fw-bold mb-2 d-block">How hard should it push?</label>
      <Segmented
        block
        options={APPROACHES}
        value={aggressiveness}
        onChange={(v) => setAggressiveness(String(v))}
      />
      <div className="text-muted fs-8 mt-2">{APPROACH_HELP[aggressiveness]}</div>

      {isOff && (
        // Saying it here rather than letting the seller fill this in, press Save, and watch
        // nothing happen. The switch is on another page and they have no reason to know that.
        <div className="alert alert-light-primary py-3 px-4 fs-8 mt-5 mb-0">
          These are saved either way, but automatic planning is currently switched off. Turn
          it on from the <strong>Autopilot</strong> page when you are ready.
        </div>
      )}
    </Modal>
  );
};

export default AiSettingsModal;

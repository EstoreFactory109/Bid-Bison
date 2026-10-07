import { Button, Segmented } from "antd";
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * The switch, and nothing else.
 *
 * This card used to carry the target ACoS, the bid floor and ceiling and the approach as
 * well — five inputs sitting permanently open above everything else on the page, which made
 * the screen read as a settings form rather than as a switch. They moved into a dialog,
 * opened from here or from the Bid strategies card below.
 *
 * What is left is the one question this card exists to answer: should Bid Bison manage bids,
 * and may it act without asking.
 *
 * `max_bid_change_pct` remains intentionally unexposed. The column exists, but no code path
 * reads it — preset tiers carry fixed percentages — so a control for it would be a promise
 * the system does not keep.
 */

/**
 * Ordered so the thing most sellers want sits where the eye lands, and "Off" is a
 * deliberate move away from it rather than the starting point.
 *
 * "Manual" rather than "Suggest" as the label: it is what the seller is choosing to do,
 * not what the software is choosing to do, and it matches the wording the onboarding step
 * uses for the same choice.
 */
const MODES = [
  { value: "auto",    label: "Automatic" },
  { value: "suggest", label: "Manual approval" },
  { value: "off",     label: "Off" },
];

/**
 * What an account that has never been configured starts on.
 *
 * "Automatic", not "Off". A seller who opens this page has come to switch bid management
 * on; starting them on Off meant the choice they then made did nothing until they also
 * noticed a toggle they had no reason to look at. Nothing is written until Save.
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
  settings,
  onSaved,
  onOpenTargets,
}: {
  marketplaceId: string | null;
  settings: any;
  onSaved: (next: any) => void;
  /** Opens the targets dialog, which the page owns. */
  onOpenTargets: () => void;
}) => {
  const [mode, setMode] = useState<string>(DEFAULT_MODE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setMode(settings?.mode ?? DEFAULT_MODE);
  }, [settings, marketplaceId]);

  // Autopilot cannot plan without a target ACoS and a bid range. Checked here so the seller
  // is told BEFORE they switch it on, rather than by a server error naming fields that are
  // behind a dialog they have not opened.
  const configured = Boolean(settings?.target_acos && settings?.bid_floor && settings?.bid_ceiling);

  const save = async () => {
    if (!marketplaceId) {
      DisplayNotification("error", "Error", "Select a marketplace first.");
      return;
    }
    if (mode !== "off" && !configured) {
      DisplayNotification(
        "error",
        "Set your targets first",
        "Autopilot needs a target ACoS and a bid range before it can plan.",
      );
      // Opened for them rather than left as an instruction — the dialog is one click away
      // and they have already said what they want to happen.
      onOpenTargets();
      return;
    }

    setSaving(true);
    // Only `mode` is sent. Everything else on the settings row belongs to other screens, and
    // echoing this component's copy of it back would overwrite a change made elsewhere with
    // whatever was loaded when this page opened.
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      mode,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message);
      return;
    }
    DisplayNotification(
      "success",
      "Saved",
      mode === "off"
        ? "Autopilot is off. The strategies it was running have been switched off too."
        : "Autopilot is on. The first plan arrives within a day.",
    );
    onSaved((res.data as any)?.data ?? null);
  };

  return (
    <div>
      <div className="mb-5">
        <label className="fs-7 fw-bold mb-2 d-block">How should Bid Bison manage your bids?</label>
        <Segmented
          options={MODES}
          value={mode}
          onChange={(v) => setMode(String(v))}
        />
        <div className="text-muted fs-8 mt-2">{MODE_HELP[mode]}</div>
      </div>

      {!configured && (
        <div className="alert alert-light-primary d-flex flex-column py-4 px-4 mb-5">
          <span className="fw-bold">Your bid limits are not set yet.</span>
          <span className="fs-7">
            Autopilot needs a target ACoS and the range bids may move in before it can plan
            anything.
          </span>
          <div className="mt-3">
            <Button size="small" type="primary" onClick={onOpenTargets}>
              Set your targets
            </Button>
          </div>
        </div>
      )}

      <div className="d-flex align-items-center gap-3">
        <Button type="primary" size="large" loading={saving} onClick={save}>
          Save
        </Button>
        {configured && (
          <span className="text-muted fs-8">
            Target ACoS {settings.target_acos}% · bids between {settings.bid_floor} and{" "}
            {settings.bid_ceiling}.{" "}
            <button
              type="button"
              className="btn btn-link p-0 align-baseline fs-8"
              onClick={onOpenTargets}
            >
              Change
            </button>
          </span>
        )}
      </div>

      {mode === "auto" && (
        <div className="alert alert-warning d-flex flex-column mt-5 mb-0">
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

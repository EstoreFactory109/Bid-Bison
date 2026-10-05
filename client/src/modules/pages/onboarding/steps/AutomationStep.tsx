import { Spin } from "antd";
import { useEffect, useState } from "react";
import AutomationSetupForm, {
  emptyAutomationValue,
  validateAutomation,
  type AutomationFormValue,
} from "../../../../component/automation-setup/automation-setup-form";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * Onboarding step: "run this yourself, or let it run itself?"
 *
 * Placed after the ad profile is chosen and before the plan is picked. After, because the
 * settings are per marketplace and the profile is what fixes which marketplace this is.
 * Before, because the answer shapes what the seller is paying for, and asking afterwards
 * reads as an upsell rather than a setup question.
 *
 * It never blocks the wizard. If the automation endpoints are unavailable — platform switch
 * off, account outside the pilot, network — the step reports "manual" and lets the seller
 * through. A setup wizard that strands someone on an optional question is worse than one
 * that skips it.
 */
const AutomationStep = ({
  marketplaceId,
  onContinue,
}: {
  marketplaceId: string;
  onContinue: () => void;
}) => {
  const [value, setValue] = useState<AutomationFormValue>(emptyAutomationValue());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [available, setAvailable] = useState(true);
  const [currencySign, setCurrencySign] = useState("$");
  const [minBid, setMinBid] = useState<number | null>(null);
  const [decimals, setDecimals] = useState(2);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [status, settings] = await Promise.all([
        httpClient.get<any>("onboarding/automation", undefined, true).catch(() => null),
        // Autopilot's own settings endpoint carries this marketplace's bid floor, its
        // currency precision and its symbol — the same figures the Autopilot page uses, so
        // the two cannot disagree about what a valid bid is here.
        marketplaceId
          ? httpClient.get<any>("autopilot/settings", { marketplace_id: marketplaceId }, true).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (cancelled) return;

      const s = (status?.data as any)?.data;
      if (s && s.available === false) setAvailable(false);

      const a = (settings?.data as any)?.data;
      if (a) {
        setMinBid(a.min_bid ?? null);
        setDecimals(a.bid_decimals ?? 2);
        if (a.bid_currency) setCurrencySign(a.bid_currency);
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [marketplaceId]);

  const submit = async () => {
    const problem = validateAutomation(value, minBid, decimals);
    if (problem) {
      DisplayNotification("error", "Error", problem);
      return;
    }

    setSaving(true);
    const res = await httpClient.post<any>("onboarding/automation", {
      ...value,
      marketplace_id: marketplaceId,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", res.message || "Could not save your choice.");
      return;
    }

    const data = (res.data as any)?.data;
    for (const w of data?.warnings ?? []) DisplayNotification("warning", "Heads up", w);
    DisplayNotification(
      "success",
      "Saved",
      value.choice === "auto"
        ? "Automation is on. Your first plan is being prepared."
        : "You're set up to manage campaigns yourself.",
    );
    onContinue();
  };

  if (loading) {
    return <div className="text-center py-10"><Spin /></div>;
  }

  // Not available to this account yet — say so plainly and move on rather than showing a
  // form whose Save would be refused by the server.
  if (!available) {
    return (
      <div>
        <div className="alert alert-light-primary py-4 px-4 fs-7">
          Automated bid management is still in limited beta and is not open on your account
          yet. You can set up rules yourself from the Automation menu, and we'll let you
          know when automation becomes available.
        </div>
        <div className="d-flex justify-content-end mt-6">
          <button className="btn btn-primary" onClick={onContinue}>Continue</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <AutomationSetupForm
        value={value}
        onChange={setValue}
        currencySign={currencySign}
        minBid={minBid}
        decimals={decimals}
      />
      <div className="d-flex justify-content-end mt-6">
        <button className="btn btn-primary" disabled={saving} onClick={submit}>
          {saving ? "Saving…" : "Continue"}
        </button>
      </div>
    </div>
  );
};

export default AutomationStep;

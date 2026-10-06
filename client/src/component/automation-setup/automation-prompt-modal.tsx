import { Modal } from "antd";
import { useEffect, useState } from "react";
import AutomationSetupForm, {
  emptyAutomationValue,
  validateAutomation,
  type AutomationFormValue,
} from "./automation-setup-form";
import { httpClient } from "../../core/api/httpClient";
import { DisplayNotification, GetMarketplaceDropdown, getPreferredMarketplaceId } from "../../config";

/**
 * The same question the onboarding wizard asks, for accounts that signed up before the
 * wizard asked it.
 *
 * Shown ONCE. `should_prompt` is false the moment an answer is recorded, including a
 * decline — a seller who said "I'll do it myself" and is asked again on the next login
 * learns to dismiss dialogs without reading them, which is exactly the habit that makes
 * the beta disclaimer worthless.
 *
 * Dismissing without answering is not an answer, but it is a signal. Closing the dialog
 * snoozes it for 24 hours rather than recording a decision — reappearing on the next page
 * someone opens is how a prompt teaches people to close it without reading, which would
 * defeat the beta disclaimer it carries. Only the two buttons record an answer.
 */
const AutomationPromptModal = () => {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<AutomationFormValue>(emptyAutomationValue());
  const [saving, setSaving] = useState(false);
  const [marketplaceId, setMarketplaceId] = useState("");
  const [currencySign, setCurrencySign] = useState("$");
  const [minBid, setMinBid] = useState<number | null>(null);
  const [decimals, setDecimals] = useState(2);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await httpClient.get<any>("onboarding/automation", undefined, true).catch(() => null);
      const d = (res?.data as any)?.data;
      if (cancelled || !d?.should_prompt) return;

      // Same bootstrap the Autopilot page uses, so the marketplace, its currency and its
      // bid floor are resolved identically in both places.
      const marketplace = await GetMarketplaceDropdown().catch(() => null);
      const list = marketplace?.marketplace_list || [];
      if (cancelled || !list.length) return;   // nothing connected yet — nothing to configure

      const mkt = getPreferredMarketplaceId(list) ?? "";
      setMarketplaceId(mkt);
      setCurrencySign(marketplace?.currency_list?.[mkt] || "$");
      if (mkt) {
        const s = await httpClient
          .get<any>("autopilot/settings", { marketplace_id: mkt }, true)
          .catch(() => null);
        const a = (s?.data as any)?.data;
        if (!cancelled && a) {
          setMinBid(a.min_bid ?? null);
          setDecimals(a.bid_decimals ?? 2);
        }
      }
      if (!cancelled) setOpen(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const save = async (choice: "auto" | "manual") => {
    const next = { ...value, choice };
    const problem = validateAutomation(next, minBid, decimals);
    if (problem) {
      DisplayNotification("error", "Error", problem);
      return;
    }

    setSaving(true);
    const res = await httpClient.post<any>("onboarding/automation", {
      ...next,
      marketplace_id: marketplaceId,
    }, true);
    setSaving(false);

    if (!res.status) {
      DisplayNotification("error", "Error", res.message || "Could not save your choice.");
      return;
    }
    for (const w of ((res.data as any)?.data?.warnings ?? [])) {
      DisplayNotification("warning", "Heads up", w);
    }
    DisplayNotification(
      "success",
      "Saved",
      choice === "auto"
        ? "Automation is on. Your first plan is being prepared."
        : "Nothing has changed — you're still managing campaigns yourself.",
    );
    setOpen(false);
  };

  return (
    <Modal
      open={open}
      title="New: let Bid Bison run your ads"
      width={860}
      onCancel={() => {
        setOpen(false);
        // Fire-and-forget: the dialog is already gone, and a failed snooze only means it
        // asks again sooner, which is the safe direction to fail in.
        httpClient.post("onboarding/automation/snooze", {}, true).catch(() => { /* asks again sooner */ });
      }}
      maskClosable={false}
      footer={[
        <button key="manual" className="btn btn-light me-2" disabled={saving} onClick={() => save("manual")}>
          I'll keep managing it myself
        </button>,
        <button
          key="auto"
          className="btn btn-primary"
          disabled={saving || !value.accepted_beta_terms}
          onClick={() => save("auto")}
        >
          {saving ? "Saving…" : "Turn automation on"}
        </button>,
      ]}
    >
      <p className="text-muted fs-7 mb-6">
        Bid Bison can now manage bids, harvest new keywords and pause ads for products
        running low on stock — on its own, every week. Set it up below, or carry on exactly
        as you are.
      </p>
      {/* The two footer buttons ARE the manual/automate choice, so the form's own switch
          is hidden. Rendered, it was a control that appeared to work and did nothing: the
          modal rewrote the choice it set on every change. */}
      <AutomationSetupForm
        hideChoice
        value={{ ...value, choice: "auto" }}
        onChange={(v) => setValue({ ...v, choice: value.choice })}
        currencySign={currencySign}
        minBid={minBid}
        decimals={decimals}
      />
    </Modal>
  );
};

export default AutomationPromptModal;

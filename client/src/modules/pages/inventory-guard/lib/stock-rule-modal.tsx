import { Input, Radio, Select, Switch, Tooltip } from "antd";
import ProductMultiSelect from "../../../../component/product-multi-select";
import React, { useEffect, useMemo, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import {
  bandsFromSaved, bandsPayload, bandsProblem, DEFAULT_BANDS, onNumberChange, StockActionChoice, StockBandsEditor, StockScopeFields,
  takenWarning, useStockTaken, type BandInput,
} from "./stock-rule-fields";

// The bands check lives with the shared fields; re-exported for the callers and tests that import it from here.
export { bandsProblem };

/**
 * Create / edit one stock rule.
 *
 * Deliberately not the Rule Book modal. That form asks for an ad type, a rule
 * type, a schedule, a targeting scope, an action and a time period — and for a
 * stock rule five of those have exactly one valid answer, so it spent its first
 * screen disabling its own fields. Everything fixed is set here in code and
 * stated in one line of text; what is left is what a seller actually decides:
 *
 *   - when to pause  (days of stock cover)
 *   - when to resume (days of stock cover)
 *   - which products (campaigns, or an explicit ASIN list)
 *
 * The payload is still an ordinary master rule with one 'products' sub-rule, so
 * the same worker, logs and history serve both tabs. `rule_type: "inventory"` on
 * the master is what keeps the two lists apart.
 */

/**
 * Defaults for a NEW rule only (an edited rule shows what it has saved), the same as the
 * server's DEFAULT_STOCK_* in utils/stock-rule.util.ts: bids to 75% under 30 days of stock,
 * 50% under 14, pause under 7, ads back at 10.
 */
/** Days of cover below which ads come down. */
const DEFAULT_PAUSE_DAYS = "7";
/** Days of cover at which they go back on. Above the pause level, so a product hovering on the line does not flip. */
const DEFAULT_RESUME_DAYS = "10";

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const StockRuleModal = ({
  show,
  onHide,
  onSuccess,
  rule,
  campaignList,
  advertisedAsinList,
  asinListFailed,
  marketplaceId,
  marketplaceName,
}: any) => {
  const isEdit = Boolean(rule?.id);

  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [autoRun, setAutoRun] = useState(true);
  const [pauseDays, setPauseDays] = useState(DEFAULT_PAUSE_DAYS);
  // Editing a rule whose saved pause level cannot be read (so it pauses nothing).
  const [missingLevel, setMissingLevel] = useState(false);
  const [resumeDays, setResumeDays] = useState(DEFAULT_RESUME_DAYS);
  const [campaignIds, setCampaignIds] = useState<string[]>([]);
  const [asins, setAsins] = useState<string[]>([]);
  // "all" is the default because running out of stock is not something that only
  // happens inside the campaigns someone remembered to tick. Narrowing is offered
  // for the seller who genuinely wants one brand or one set of products covered.
  const [scope, setScope] = useState<"all" | "some">("all");
  // The scope the edited rule was saved with: a rule already on every product may go back to it.
  const [savedScope, setSavedScope] = useState<"all" | "some" | null>(null);
  // Max bid by days of stock (Sponsored Products): e.g. 5 to 10 days at most 0.13, 10+ days 0.18.
  const [bands, setBands] = useState<BandInput[]>([]);
  // What happens when stock runs low: pause the ads, or only hold their bids under the bands
  // (That Mouse: "drop the max bid to 8p under 2 weeks of stock instead of turning ads off").
  const [action, setAction] = useState<"pause" | "cap">("pause");
  // One stock rule per product: what the other rules already watch.
  const taken = useStockTaken(marketplaceId, rule?.id, show);
  const warning = takenWarning(taken);
  const everythingTaken = !!taken?.all_rules.length;
  // A new rule cannot be on every product while another rule exists: start it limited.
  useEffect(() => {
    if (show && !isEdit && warning) setScope("some");
  }, [show, isEdit, warning]);

  // Prefill. An existing rule keeps exactly one 'products' sub-rule; its criteria
  // hold the pause level and its negative_criteria the resume level, which is how
  // the worker reads them too.
  useEffect(() => {
    if (!show) return;

    if (!isEdit) {
      setName("");
      setAutoRun(true);
      setPauseDays(DEFAULT_PAUSE_DAYS);
      setMissingLevel(false);
      setResumeDays(DEFAULT_RESUME_DAYS);
      setCampaignIds([]);
      setAsins([]);
      setScope("all");
      setSavedScope(null);
      setBands(DEFAULT_BANDS);
      setAction("pause");
      return;
    }

    const sub = (rule?.sub_rule_list || [])[0] || {};
    const parse = (v: any) => {
      if (Array.isArray(v)) return v;
      try { return JSON.parse(v || "[]"); } catch { return []; }
    };
    const findDays = (rows: any[]) =>
      rows.find((c) => c?.attribute === "days_of_stock")?.value;

    setName(rule?.name || "");
    setAutoRun(rule?.rule_mode !== "manual");
    // No silent default when editing: a level the rule does not have must not be shown as
    // 14 days (the list said "-" while this form said 14, for a rule that paused nothing).
    const pause = findDays(parse(sub?.criteria));
    setPauseDays(pause === undefined || pause === null || pause === "" ? "" : String(pause));
    setMissingLevel(pause === undefined || pause === null || pause === "");
    const resume = findDays(parse(sub?.negative_criteria));
    setResumeDays(resume === undefined || resume === null ? "" : String(resume));
    setAsins(parse(sub?.asin_included).map((a: any) => String(a).toUpperCase()));

    const cl = sub?.filtered_by?.campaign_list;
    const storedCampaigns = Array.isArray(cl)
      ? cl.map((c: any) => String(c?.campaign_id)).filter(Boolean)
      : sub?.campaign_list && typeof sub.campaign_list === "object"
      ? Object.keys(sub.campaign_list)
      : [];
    setCampaignIds(storedCampaigns);

    const fb = (() => {
      if (sub?.filtered_by && typeof sub.filtered_by === "object") return sub.filtered_by;
      try { return JSON.parse(sub?.filtered_by || "{}"); } catch { return {}; }
    })();
    const storedBands = Array.isArray(fb?.max_bid_bands) ? fb.max_bid_bands : [];
    setBands(bandsFromSaved(storedBands));

    const storedAsins = parse(sub?.asin_included);
    setScope(storedCampaigns.length || storedAsins.length ? "some" : "all");
    setSavedScope(storedCampaigns.length || storedAsins.length ? "some" : "all");
    const capOnly = (pause === undefined || pause === null || pause === "") && storedBands.length > 0;
    setAction(capOnly ? "cap" : "pause");
    if (capOnly) { setMissingLevel(false); setPauseDays(DEFAULT_PAUSE_DAYS); setResumeDays(DEFAULT_RESUME_DAYS); }
  }, [show, rule?.id]);

  const campaignOptions = useMemo(
    () =>
      (Array.isArray(campaignList) ? campaignList : []).map((c: any) => ({
        value: String(c?.campaign_id),
        label: c?.campaign_name || String(c?.campaign_id),
      })),
    [campaignList]
  );

  const pauseNum = num(pauseDays);
  const resumeNum = resumeDays === "" ? null : num(resumeDays);
  const overlaps = pauseNum !== null && resumeNum !== null && resumeNum <= pauseNum;

  const save = async () => {
    if (!name.trim()) return DisplayNotification("error", "Error", "Give the rule a name");
    if (action === "pause" && (pauseNum === null || pauseNum <= 0)) {
      return DisplayNotification("error", "Error", "Enter the days of stock to pause at");
    }
    if (action === "cap" && !bands.length) {
      return DisplayNotification("error", "Error", "Add at least one max bid band, for example 0 to 14 days at most 0.08");
    }
    const bandError = bandsProblem(bands);
    if (bandError) return DisplayNotification("error", "Error", bandError);
    if (scope === "some" && !campaignIds.length && !asins.length) {
      return DisplayNotification(
        "error",
        "Error",
        "Pick the campaigns or ASINs to limit this rule to, or switch it back to every product"
      );
    }

    // Ad type, rule type, schedule and time period are all fixed for a stock rule,
    // so they are sent as constants rather than asked for:
    //   advertising_type  the guard covers SP and SD itself, from the product
    //   schedule_type     days of cover is a daily measure, and the two-day
    //                     anti-jitter wait counts runs, not calendar days
    //   time_periods      the 14-day sales window the backend applies by default
    // An account-wide rule is saved with NO campaigns and NO ASINs — that empty
    // scope is what the worker reads as "every advertised product in this
    // marketplace", so it must not be filled in with whatever was picked before
    // the seller switched back to All.
    const campaignMap: Record<string, string> = {};
    if (scope === "some") {
      for (const id of campaignIds) {
        campaignMap[id] = campaignOptions.find((o) => o.value === id)?.label || id;
      }
    }
    const asinsToSave = scope === "some" ? asins : [];

    const payload = {
      name: name.trim(),
      rule_type: "inventory",
      advertising_type: "SPONSORED_PRODUCTS",
      rule_mode: autoRun ? "auto-run" : "manual",
      rule_status: rule?.rule_status || "ACTIVE",
      schedule_type: "daily",
      marketplace_id: marketplaceId,
      marketplace_name: marketplaceName,
      campaign_list: {},
      sub_rules: [
        {
          rule_name: name.trim(),
          rule_type: "products",
          bid_change_type: "paused",
          campaign_list: campaignMap,
          asin_included: asinsToSave,
          // Bids only: no pause level, so nothing is paused (and what the rule paused before
          // is switched back on by its next run).
          criteria: action === "cap" ? [] : [{ attribute: "days_of_stock", operator: "<", value: pauseNum }],
          negative_criteria:
            action === "cap" || resumeNum === null
              ? []
              : [{ attribute: "days_of_stock", operator: ">=", value: resumeNum }],
          // The bands ride in filtered_by, which a stock rule does not otherwise use.
          filtered_by: bands.length ? { max_bid_bands: bandsPayload(bands) } : [],
          time_periods: [],
        },
      ],
    };

    setSaving(true);
    const response = await MakeApiCall(
      isEdit ? `rule-management/update-rule/${rule.id}` : `rule-management/create-rule`,
      isEdit ? "put" : "post",
      payload,
      true
    );
    setSaving(false);

    if (response?.status) {
      DisplayNotification("success", "Success", response?.message);
      onSuccess?.();
      onHide();
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <Modal show={show} onHide={onHide} size="lg" centered scrollable backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>{isEdit ? "Edit stock rule" : "New stock rule"}</Modal.Title>
      </Modal.Header>

      <Modal.Body id="stock-rule-modal-body">
        {warning && (
          <div className="alert alert-light-warning py-3 px-4 fs-8 mb-5" style={{ borderRadius: 6 }}>
            <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
            {warning}
          </div>
        )}
        {missingLevel && (
          <div className="alert alert-light-danger py-3 px-4 fs-8 mb-5" style={{ borderRadius: 6 }}>
            This rule has no pause level saved that Bid Bison can read, so it has not been
            pausing anything. Enter the level below and save.
          </div>
        )}
        <div className="alert alert-light-primary py-3 px-4 fs-8 mb-5" style={{ borderRadius: 6 }}>
          <div className="fw-bolder mb-1">
            <i className="ki-outline ki-box fs-5 me-2" />
            How this rule works
          </div>
          Days of stock = units in stock &divide; average units sold per day over the
          last 14 days. Days the product was out of stock, or when this rule had its
          ads paused, are left out of that average, those days measure
          unavailability, not demand.
          <br />
          It runs <strong>once a day</strong> and follows the{" "}
          <strong>product</strong>, not an ad type: when one runs low, every ad for it
          is paused across <strong>Sponsored Products and Sponsored Display</strong>,
          in any campaign. Only the ads this rule paused are ever switched back on, so
          anything you paused yourself stays paused. Sponsored Brands is not included
         , its ads carry several products in one creative, with no way to
          withdraw a single one.
        </div>

        <div className="row g-5 mb-5">
          <div className="col-12 col-md-8">
            <label className="fw-bolder mb-1 text-primary">
              Rule name <span className="text-danger">*</span>
            </label>
            <Input
              size="large"
              placeholder="e.g. Pause ads on low stock"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="col-12 col-md-4">
            <label className="fw-bolder mb-1 text-primary d-block">Run automatically</label>
            <div className="d-flex align-items-center" style={{ height: 40 }}>
              <Switch checked={autoRun} onChange={setAutoRun} />
              <span className="ms-3 text-muted fs-8">
                {autoRun ? "Checked daily" : "Only when you press Run"}
              </span>
            </div>
          </div>
        </div>

        <div className="separator separator-dashed my-5" />

        <StockActionChoice action={action} onChange={setAction} />

        {action === "pause" && (
        <div className="row g-5 mb-2">
          <div className="col-12 col-md-6">
            <label className="fw-bolder mb-1 text-primary">
              Pause when days of stock fall below <span className="text-danger">*</span>
            </label>
            <Input
              size="large"
              suffix="days"
              placeholder={DEFAULT_PAUSE_DAYS}
              value={pauseDays}
              onChange={onNumberChange(setPauseDays)}
            />
            <div className="text-muted fs-8 mt-1">
              A product is paused only after it stays below this for{" "}
              <strong>two days running</strong>, so one large order cannot switch its
              ads off.
            </div>
          </div>

          <div className="col-12 col-md-6">
            <label className="fw-bolder mb-1 text-primary">
              Re-enable when days of stock reach{" "}
              <span className="text-muted fw-normal">(optional)</span>
            </label>
            <Input
              size="large"
              suffix="days"
              placeholder={DEFAULT_RESUME_DAYS}
              value={resumeDays}
              onChange={onNumberChange(setResumeDays)}
            />
            <div className={`fs-8 mt-1 ${overlaps ? "text-warning" : "text-muted"}`}>
              {resumeDays === ""
                ? "Left empty, ads come back as soon as stock is no longer below the pause level."
                : overlaps
                ? `Not above your pause level of ${pauseDays} days, so ads will come back as soon as stock clears that level, set a higher number to make them wait for a real recovery.`
                : `Ads stay off between ${pauseDays} and ${resumeDays} days of stock, so a product hovering on the line will not switch on and off.`}
            </div>
          </div>
        </div>
        )}

        <div className="separator separator-dashed my-5" />

        <StockBandsEditor bands={bands} setBands={setBands} action={action} pauseDays={pauseDays} popupContainerId="stock-rule-modal-body" />

        <div className="separator separator-dashed my-5" />

        <StockScopeFields
          scope={scope} setScope={setScope} campaignIds={campaignIds} setCampaignIds={setCampaignIds} asins={asins} setAsins={setAsins}
          campaignOptions={campaignOptions} advertisedAsinList={advertisedAsinList} asinListFailed={!!asinListFailed}
          popupContainerId="stock-rule-modal-body"
          taken={taken}
          allowAll={isEdit && savedScope === "all"}
          onRefused={(list) => DisplayNotification("warning", "Already in another stock rule",
            `${list.join(", ")} ${list.length === 1 ? "is" : "are"} already in another stock rule and ${list.length === 1 ? "was" : "were"} not added.`)}
        />
      </Modal.Body>

      <Modal.Footer>
        <button className="btn btn-light-danger fs-7" onClick={onHide} disabled={saving}>
          Close
        </button>
        <Tooltip title={marketplaceName ? `Saves for ${marketplaceName}` : ""}>
          <button className="btn btn-primary fs-7" onClick={save} disabled={saving || (!isEdit && everythingTaken)}>
            {saving ? (
              <span className="indicator-progress" style={{ display: "block" }}>
                Please wait...
                <span className="spinner-border spinner-border-sm align-middle ms-2" />
              </span>
            ) : (
              <span>{isEdit ? "Save changes" : "Create rule"}</span>
            )}
          </button>
        </Tooltip>
      </Modal.Footer>
    </Modal>
  );
};

export default StockRuleModal;

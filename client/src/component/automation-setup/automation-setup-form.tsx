import { Checkbox, InputNumber, Segmented, Select, Switch } from "antd";
import { useState } from "react";
import BetaBadge from "../beta-badge";

/**
 * The automation question, and the three settings behind it.
 *
 * ONE component, two places: the onboarding wizard (between picking an ad profile and
 * choosing a plan) and the one-time prompt shown to accounts that signed up before the step
 * existed. They must ask for exactly the same things — two forms would drift, and a seller
 * who answered in the popup would end up configured differently from one who answered in
 * the wizard.
 *
 * There are TWO answers, not three. "Prepare a plan and wait for me to approve it" exists
 * in the product, but it is not offered here: a seller who picks "automate it" during setup
 * and is quietly given a mode where nothing reaches Amazon until they find and press an
 * approve button has not been given what they asked for, and has no reason to go looking.
 *
 * UNITS: target ACoS is a PERCENT (30 means 30%). Bid floor and ceiling are in the
 * MARKETPLACE'S own currency — a German seller typing 2.5 means €2.50, and nothing converts
 * it. Days of stock are days of cover, not units in hand.
 */

export const AUTOMATION_DISCLAIMER =
  "Autopilot, automated keyword harvesting and stock rules are currently in beta. " +
  "They act on your live campaigns, and the AI can make mistakes. You can switch any of " +
  "them off at any time from the Automation menu.";

export interface AutomationFormValue {
  choice: "auto" | "manual";
  accepted_beta_terms: boolean;
  target_acos: number | null;
  bid_floor: number | null;
  bid_ceiling: number | null;
  harvesting_enabled: boolean;
  harvest_min_clicks: number | null;
  harvest_max_acos_multiple: number | null;
  negation_enabled: boolean;
  negation_min_clicks_no_sale: number | null;
  negation_match_type: "NEGATIVE_EXACT" | "NEGATIVE_PHRASE";
  stock_rules_enabled: boolean;
  stock_pause_below_days: number | null;
  stock_resume_at_days: number | null;
}

export const emptyAutomationValue = (): AutomationFormValue => ({
  choice: "manual",
  accepted_beta_terms: false,
  // Bid floor and ceiling start EMPTY on purpose. They bound every bid the system will set,
  // in a currency that is not always dollars, so a prefilled 0.20 / 2.50 would be the
  // product choosing how much the seller pays per click.
  target_acos: null,
  bid_floor: null,
  bid_ceiling: null,
  harvesting_enabled: true,
  harvest_min_clicks: 10,
  harvest_max_acos_multiple: 1,
  negation_enabled: true,
  negation_min_clicks_no_sale: 15,
  negation_match_type: "NEGATIVE_EXACT",
  stock_rules_enabled: true,
  stock_pause_below_days: 14,
  stock_resume_at_days: 21,
});

/** Mirrors the server's checks so the seller hears about a problem before they submit. */
export function validateAutomation(
  v: AutomationFormValue,
  minBid: number | null,
  decimals: number,
): string | null {
  if (v.choice === "manual") return null;
  if (!v.target_acos || v.target_acos <= 0) {
    return "Target ACoS is required — a percentage, e.g. 30 for 30%.";
  }
  if (!v.bid_floor || !v.bid_ceiling) return "Enter both a bid floor and a bid ceiling.";
  if (v.bid_ceiling <= v.bid_floor) return "Bid ceiling must be greater than bid floor.";
  if (minBid != null && v.bid_floor < minBid) {
    return `Bid floor must be at least ${minBid} on this marketplace.`;
  }
  if (decimals === 0 && (!Number.isInteger(v.bid_floor) || !Number.isInteger(v.bid_ceiling))) {
    return "This marketplace's currency has no decimals — use whole numbers.";
  }
  if (v.stock_rules_enabled && (!v.stock_pause_below_days || v.stock_pause_below_days <= 0)) {
    return "Enter how many days of stock should trigger a pause.";
  }
  if (!v.accepted_beta_terms) return "Please accept the beta terms to continue.";
  return null;
}

const Section = ({
  title, hint, beta = false, children,
}: { title: string; hint: string; beta?: boolean; children: React.ReactNode }) => (
  <div className="mb-8">
    <div className="fw-bold fs-6 mb-1">{title}{beta && <BetaBadge />}</div>
    <div className="text-muted fs-8 mb-4">{hint}</div>
    {children}
  </div>
);

const AutomationSetupForm = ({
  value,
  onChange,
  currencySign = "$",
  minBid = null,
  decimals = 2,
  hideChoice = false,
}: {
  value: AutomationFormValue;
  onChange: (next: AutomationFormValue) => void;
  currencySign?: string;
  minBid?: number | null;
  decimals?: number;
  /**
   * Hides the manual/automate switch. The one-time prompt puts that choice on its two
   * footer buttons instead; showing a second control for the same decision meant clicking
   * it did nothing, because the modal overrides the value it sets.
   */
  hideChoice?: boolean;
}) => {
  const [touched, setTouched] = useState(false);
  const set = <K extends keyof AutomationFormValue>(k: K, v: AutomationFormValue[K]) => {
    setTouched(true);
    onChange({ ...value, [k]: v });
  };

  const step = decimals === 0 ? 1 : 0.05;
  const inputFloor = minBid ?? (decimals === 0 ? 1 : 0.01);

  return (
    <div>
      {!hideChoice && (
        <>
          <Segmented
            block
            size="large"
            value={value.choice}
            onChange={(v) => set("choice", v as "auto" | "manual")}
            options={[
              { value: "manual", label: "I'll manage it myself" },
              { value: "auto", label: "Automate it for me" },
            ]}
          />
          <div className="text-muted fs-8 mt-2 mb-6">
            {value.choice === "manual"
              ? "You set bids, keywords and budgets yourself. Everything below stays off, and you can switch it on later from the Automation menu."
              : "Bid Bison manages bids, harvests new keywords and pauses ads for products running low on stock. A new plan is prepared and applied every week."}
          </div>
        </>
      )}

      {value.choice === "auto" && (
        <>
          <Section
            beta
            title="Autopilot bids"
            hint="Autopilot keeps your campaigns near this ACoS, and never bids outside the range you set."
          >
            <div className="row">
              <div className="col-md-4 mb-4">
                <label className="fs-7 fw-bold mb-1 d-block required">Target ACoS (%)</label>
                <InputNumber
                  className="w-100" size="large" min={0} max={1000} step={1}
                  placeholder="e.g. 30"
                  value={value.target_acos}
                  onChange={(v) => set("target_acos", v as number)}
                />
              </div>
              <div className="col-md-4 mb-4">
                <label className="fs-7 fw-bold mb-1 d-block required">Bid floor ({currencySign})</label>
                <InputNumber
                  className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
                  placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"}
                  value={value.bid_floor}
                  onChange={(v) => set("bid_floor", v as number)}
                />
                <div className="text-muted fs-8 mt-1">
                  No bid goes below this.
                  {minBid != null && ` Must be at least ${currencySign}${minBid} here.`}
                </div>
              </div>
              <div className="col-md-4 mb-4">
                <label className="fs-7 fw-bold mb-1 d-block required">Bid ceiling ({currencySign})</label>
                <InputNumber
                  className="w-100" size="large" min={inputFloor} step={step} precision={decimals}
                  placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"}
                  value={value.bid_ceiling}
                  onChange={(v) => set("bid_ceiling", v as number)}
                />
                <div className="text-muted fs-8 mt-1">No bid goes above this.</div>
              </div>
            </div>
          </Section>

          <Section
            beta
            title="Keyword harvesting"
            hint="Promotes search terms that are already converting into proper keywords, and negates the ones burning clicks without a sale."
          >
            {/* Said here because the gap is invisible otherwise: harvesting needs campaigns
                and search-term data to work from, so nothing happens on the day you switch
                it on. A seller who expects it to start immediately concludes it is broken. */}
            <div className="alert alert-light-primary py-3 px-4 fs-8 mb-4">
              This starts with your first weekly plan — it needs a few days of search-term
              data before it can promote or negate anything. Until then you can still harvest
              by hand from <strong>Keyword Management → Keyword Harvesting</strong>.
            </div>
            <div className="d-flex align-items-center gap-3 mb-4">
              <Switch checked={value.harvesting_enabled} onChange={(v) => set("harvesting_enabled", v)} />
              <span className="fs-7">Harvest new keywords automatically</span>
            </div>
            {value.harvesting_enabled && (
              <div className="row">
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block">Promote after at least</label>
                  <InputNumber
                    className="w-100" size="large" min={5} max={100}
                    value={value.harvest_min_clicks}
                    onChange={(v) => set("harvest_min_clicks", v as number)}
                    addonAfter="clicks"
                  />
                </div>
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block">Only if ACoS is under</label>
                  <InputNumber
                    className="w-100" size="large" min={0.5} max={2} step={0.1}
                    value={value.harvest_max_acos_multiple}
                    onChange={(v) => set("harvest_max_acos_multiple", v as number)}
                    addonAfter="× target"
                  />
                  <div className="text-muted fs-8 mt-1">
                    1.0 means "at or under your target ACoS".
                  </div>
                </div>
              </div>
            )}

            <div className="d-flex align-items-center gap-3 mb-4">
              <Switch checked={value.negation_enabled} onChange={(v) => set("negation_enabled", v)} />
              <span className="fs-7">Negate search terms that never convert</span>
            </div>
            {value.negation_enabled && (
              <div className="row">
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block">Negate after</label>
                  <InputNumber
                    className="w-100" size="large" min={5} max={200}
                    value={value.negation_min_clicks_no_sale}
                    onChange={(v) => set("negation_min_clicks_no_sale", v as number)}
                    addonAfter="clicks, no sale"
                  />
                </div>
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block">Match type</label>
                  <Select
                    className="w-100" size="large"
                    value={value.negation_match_type}
                    onChange={(v) => set("negation_match_type", v)}
                    options={[
                      { value: "NEGATIVE_EXACT", label: "Negative exact — blocks only that term" },
                      { value: "NEGATIVE_PHRASE", label: "Negative phrase — blocks the term and anything containing it" },
                    ]}
                  />
                </div>
              </div>
            )}
          </Section>

          <Section
            beta
            title="Stock rules"
            hint="Stops paying for ads on a product that is about to run out, and brings them back when it is restocked."
          >
            <div className="d-flex align-items-center gap-3 mb-4">
              <Switch checked={value.stock_rules_enabled} onChange={(v) => set("stock_rules_enabled", v)} />
              <span className="fs-7">Pause ads for products running low</span>
            </div>
            {value.stock_rules_enabled && (
              <div className="row">
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block required">Pause below</label>
                  <InputNumber
                    className="w-100" size="large" min={1} max={365}
                    value={value.stock_pause_below_days}
                    onChange={(v) => set("stock_pause_below_days", v as number)}
                    addonAfter="days of stock"
                  />
                  <div className="text-muted fs-8 mt-1">
                    Days of cover at your current sales rate — not units left. A product is
                    paused only after two days running below this, so one large order
                    cannot switch its ads off.
                  </div>
                </div>
                <div className="col-md-4 mb-4">
                  <label className="fs-7 fw-bold mb-1 d-block">
                    Bring ads back at <span className="text-muted fw-normal">(optional)</span>
                  </label>
                  <InputNumber
                    className="w-100" size="large" min={1} max={365}
                    value={value.stock_resume_at_days}
                    onChange={(v) => set("stock_resume_at_days", v as number)}
                    addonAfter="days of stock"
                  />
                  <div className="text-muted fs-8 mt-1">
                    Leave empty and ads return as soon as stock clears the pause level.
                  </div>
                </div>
              </div>
            )}
          </Section>

          {/* The disclaimer is a gate, not a footnote: nothing is written until it is
              ticked, and the server refuses the request without it. */}
          <div className="alert alert-warning d-flex align-items-start py-4 px-4">
            <i className="ki-outline ki-information-5 fs-2 me-3 mt-1" />
            <div>
              <div className="fs-7 mb-3">{AUTOMATION_DISCLAIMER}</div>
              <Checkbox
                checked={value.accepted_beta_terms}
                onChange={(e) => set("accepted_beta_terms", e.target.checked)}
              >
                <span className="fs-7 fw-bold">
                  I understand these features are in beta and act on my live campaigns.
                </span>
              </Checkbox>
              {touched && !value.accepted_beta_terms && (
                <div className="text-danger fs-8 mt-2">
                  Required before automation can be switched on.
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default AutomationSetupForm;

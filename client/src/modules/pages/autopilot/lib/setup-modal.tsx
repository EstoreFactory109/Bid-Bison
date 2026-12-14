import { Button, Checkbox, Collapse, InputNumber, Modal, Radio, Select, Steps, Switch } from "antd";
import ProductMultiSelect from "../../../../component/product-multi-select";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import BetaBadge from "../../../../component/beta-badge";
import {
  AUTOMATION_DISCLAIMER,
  emptyAutomationValue,
  type AutomationFormValue,
} from "../../../../component/automation-setup/automation-setup-form";
import { useStockRuleLists } from "../../inventory-guard/lib/use-stock-rule-lists";
import {
  bandsFromSaved, bandsPayload, bandsProblem, DEFAULT_BANDS, StockActionChoice, StockBandsEditor, StockScopeFields,
  type BandInput,
} from "../../inventory-guard/lib/stock-rule-fields";
import GoalStep, { emptyGoal, goalFromSettings, goalPayload, goalProblem, type GoalValue } from "./goal-step";

/**
 * Setting Autopilot up, one question at a time.
 *
 * This used to be a step in the onboarding wizard, asked before any data existed. It now
 * opens from the "your data has arrived" email (/automation/autopilot?setup=1) and from the
 * Autopilot page, when there is something for the AI to work with.
 *
 *   1. Goal           what the seller wants (ACoS, ROAS, TACoS, growth, clearing), notes, rules
 *   2. Bid strategy   target ACoS, bid limits (AI-set by default), monthly budget
 *   3. Stock rules    pause ads before a product runs out, bring them back after
 *   4. Keywords       harvest converting search terms, block ones that never sell
 *   5. Start          which products, approve first or not, the beta terms
 *
 * Saved in one call (POST onboarding/automation), so a seller who stops half-way has
 * changed nothing.
 *
 * "Change settings" opens the same dialog with `settings` (Autopilot already on): every step
 * is filled with what is saved, the beta terms are not asked again, and it saves through
 * PUT autopilot/settings (stock levels included). It used to be a shorter three-question form
 * without the stock and keyword steps.
 */

type StepKey = 0 | 1 | 2 | 3 | 4;

/** The words for Autopilot's modes, the same everywhere a seller sees them. */
export const MODE_LABEL: Record<string, string> = {
  suggest: "Ask me first",
  auto: "Do it for me",
  off: "Off",
};

/**
 * "Pause campaigns when the monthly cap is reached". Off by default: at the cap the campaigns
 * then run on Amazon's minimum daily budget until the 1st instead of stopping.
 */
export function PauseAtCapChoice({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="mt-2" style={{ maxWidth: 360 }}>
      <Checkbox checked={checked} onChange={(e) => onChange(e.target.checked)}>
        Pause campaigns when the monthly cap is reached
      </Checkbox>
      <div className="text-muted fs-8 mt-1">
        {checked
          ? "At the cap, Autopilot's campaigns are switched off until the 1st. They get no clicks or sales in that time: each day is about 3% of a normal month's ad sales."
          : "At the cap, Autopilot's campaigns keep running on the smallest daily budget Amazon allows until the 1st, and we email you. Sales drop to a small share of normal, but they do not stop completely."}
      </div>
    </div>
  );
}

/** How the monthly budget works and what it can cost in sales, shown under the budget field. */
function MonthlyBudgetHelp() {
  return (
    <div className="mt-2" style={{ maxWidth: 520 }}>
      <div className="fw-semibold">How it works</div>
      <ul className="ps-4 mb-2">
        <li>Each morning Autopilot divides what is left of the month by the days left, and sets every campaign's daily budget on Amazon.</li>
        <li>Campaigns that sell well get more. Campaigns whose products are low on stock get less, and out of stock ones only the smallest budget.</li>
        <li>5% is held back, because ad reports arrive about a day late.</li>
        <li>With "Do it for me", part of each day is kept back. If a campaign that sells well is about to run out of budget, it gets more from that day's share, never above your monthly budget.</li>
        <li>From 90% spent, the AI stops raising bids until the 1st.</li>
      </ul>
      <div className="fw-semibold">What it can cost in sales</div>
      <ul className="ps-4 mb-0">
        <li>A monthly budget below your usual spend lowers ad sales by about the same percent. A budget 10% lower means roughly 10% fewer ad sales, 25% lower roughly 25%, 50% lower roughly half.</li>
        <li>A budget close to your usual spend costs little: a few percent at most, near the end of the month.</li>
        <li>If the budget is used up and campaigns are paused, they sell nothing until the 1st. Each paused day is about 3% of a normal month's ad sales.</li>
      </ul>
    </div>
  );
}

const STEP_ITEMS = [
  { title: "Goal" },
  { title: "Bid strategy" },
  { title: "Stock rules" },
  { title: "Keywords" },
  { title: "Start" },
];

const Choice = ({
  active, onClick, title, hint, badge,
}: { active: boolean; onClick: () => void; title: string; hint: string; badge?: string }) => (
  <div
    role="button"
    tabIndex={0}
    onClick={onClick}
    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onClick(); }}
    className={`rounded border px-4 py-3 flex-grow-1 ${active ? "border-primary bg-light-primary" : "border-gray-300"}`}
    style={{ cursor: "pointer", minWidth: 220, flexBasis: 0 }}
  >
    <div className="d-flex align-items-center gap-2">
      <Radio checked={active} />
      <span className="fs-6 fw-semibold text-gray-900">{title}</span>
      {badge && <span className="badge badge-light-success">{badge}</span>}
    </div>
    <div className="text-muted fs-7 ms-6">{hint}</div>
  </div>
);

const Field = ({ label, hint, required, children }: { label: string; hint?: React.ReactNode; required?: boolean; children: React.ReactNode }) => (
  <div className="mb-5">
    <div className={`fw-semibold mb-1 ${required ? "required" : ""}`}>{label}</div>
    {children}
    {hint && <div className="text-muted fs-8 mt-1">{hint}</div>}
  </div>
);

const Toggle = ({ checked, onChange, title, hint }: { checked: boolean; onChange: (v: boolean) => void; title: string; hint: string }) => (
  <div className="d-flex align-items-start gap-3 mb-4">
    <Switch checked={checked} onChange={onChange} className="mt-1" />
    <div>
      <div className="fs-6 fw-semibold text-gray-900">{title}</div>
      <div className="text-muted fs-7">{hint}</div>
    </div>
  </div>
);

/** The stock rule GET autopilot/settings carries (Autopilot's own, else the seller's for every product). */
interface StockRuleInfo {
  id: number;
  name: string;
  owned: boolean;
  rule_status: string;
  pause_below_days: number | null;
  resume_at_days: number | null;
  /** The Stock Rules page's other options. */
  scope?: "all" | "some";
  campaigns?: Array<{ id: string; name: string }>;
  asins?: string[];
  max_bid_bands?: any[];
  action?: "pause" | "cap";
}

/** What the Stock step holds beyond the two day levels: what to do, which products, the bid bands. */
interface StockExtra {
  action: "pause" | "cap";
  scope: "all" | "some";
  campaignIds: string[];
  asins: string[];
  bands: BandInput[];
}

/** The stock step as it is on opening a saved setup, or the defaults of a new rule. */
function stockExtraFromRule(rule: StockRuleInfo | null | undefined): StockExtra {
  if (!rule) return { action: "pause", scope: "all", campaignIds: [], asins: [], bands: DEFAULT_BANDS.map((b) => ({ ...b })) };
  return {
    action: rule.action === "cap" ? "cap" : "pause",
    scope: rule.scope === "some" ? "some" : "all",
    campaignIds: (rule.campaigns ?? []).map((c) => String(c.id)),
    asins: rule.asins ?? [],
    bands: bandsFromSaved(rule.max_bid_bands),
  };
}

/** The stock answers, compared to tell whether Change settings should rewrite the rule. */
const stockKey = (v: AutomationFormValue, x: StockExtra): string =>
  JSON.stringify([v.stock_rules_enabled, v.stock_pause_below_days, v.stock_resume_at_days, x]);

/** The saved settings as the form's value, for Change settings. */
function valueFromSettings(st: any): AutomationFormValue {
  const d = emptyAutomationValue();
  const rule: StockRuleInfo | null | undefined = st?.stock_rule;
  const ownOn = !!rule && rule.owned && rule.rule_status === "ACTIVE";
  // A seller's own all-products rule is shown and edited here too (its levels), so it is "on".
  const sellerOn = !!rule && !rule.owned;
  return {
    ...d,
    mode: st?.mode === "auto" ? "auto" : "suggest",
    accepted_beta_terms: true,
    target_acos: st?.target_acos ?? null,
    bid_floor: st?.bid_floor ?? null,
    bid_ceiling: st?.bid_ceiling ?? null,
    monthly_budget_cap: st?.monthly_budget_cap ?? null,
    included_asins: Array.isArray(st?.included_asins) ? st.included_asins : [],
    harvesting_enabled: st?.harvesting_enabled ?? d.harvesting_enabled,
    harvest_min_clicks: st?.harvest_min_clicks ?? d.harvest_min_clicks,
    harvest_max_acos_multiple: st?.harvest_max_acos_multiple ?? d.harvest_max_acos_multiple,
    negation_enabled: st?.negation_enabled ?? d.negation_enabled,
    negation_min_clicks_no_sale: st?.negation_min_clicks_no_sale ?? d.negation_min_clicks_no_sale,
    negation_match_type: st?.negation_match_type ?? d.negation_match_type,
    stock_rules_enabled: ownOn || sellerOn,
    // A rule switched off keeps its levels, so switching it back on shows them.
    stock_pause_below_days: rule ? rule.pause_below_days ?? d.stock_pause_below_days : d.stock_pause_below_days,
    stock_resume_at_days: rule ? rule.resume_at_days : d.stock_resume_at_days,
  };
}

export default function AutopilotSetupModal({
  open, marketplaceId, currencySign, onClose, onDone, settings, v2Enabled = false,
}: {
  open: boolean;
  marketplaceId: string | null;
  currencySign: string;
  /** Closed without finishing. */
  onClose: () => void;
  /** Autopilot was switched on, or (Change settings) the settings were saved: the saved settings. */
  onDone: (saved?: any) => void;
  /** Change settings: the saved settings (Autopilot already on). Left out = first set-up. */
  settings?: any;
  /** An admin opened Autopilot goals for this account: goals other than ACoS, rules and levers. Off = the ACoS-only setup. */
  v2Enabled?: boolean;
}) {
  const editing = settings?.mode === "suggest" || settings?.mode === "auto";
  // Undefined = the stock rule could not be read; a seller's own rule is changed on its page.
  const stockRule: StockRuleInfo | null | undefined = editing ? settings?.stock_rule : null;
  // The seller's own all-products rule is editable here too: its levels change in place (the
  // Stock Rules page still holds its other settings). Only an unreadable rule is left alone.
  const stockEditable = !editing || stockRule !== undefined;
  const sellerStockRule = editing && !!stockRule && !stockRule.owned ? stockRule : null;
  const [step, setStep] = useState<StepKey>(0);
  const [v, setV] = useState<AutomationFormValue>(emptyAutomationValue());
  const [ownLimits, setOwnLimits] = useState(false);
  const [capOn, setCapOn] = useState(true);
  const [pauseAtCap, setPauseAtCap] = useState(false);
  const [suggestedCap, setSuggestedCap] = useState<number | null>(null);
  const [scope, setScope] = useState<"all" | "some">("all");
  const [minBid, setMinBid] = useState<number | null>(null);
  const [decimals, setDecimals] = useState(2);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [push, setPush] = useState<string>("balanced");
  // Change settings: the stock answers as opened, so the rule is only rewritten when the seller
  // changed them (a "bids only" rule has no pause level; saving the form's default over it
  // would start pausing products).
  const [stockAtOpen, setStockAtOpen] = useState("");
  const [stock, setStock] = useState<StockExtra>(stockExtraFromRule(null));
  const setStockPart = (patch: Partial<StockExtra>) => setStock((p) => ({ ...p, ...patch }));
  const [saving, setSaving] = useState(false);
  // Prompt v2: the seller's goal and rules (Goal step).
  const [goal, setGoal] = useState<GoalValue>(emptyGoal());

  const set = <K extends keyof AutomationFormValue>(k: K, val: AutomationFormValue[K]) => setV((p) => ({ ...p, [k]: val }));

  // Fresh every time it opens: the marketplace's bid minimum and last month's ad spend.
  useEffect(() => {
    if (!open || !marketplaceId) return;
    setStep(0);
    if (editing) {
      const next = valueFromSettings(settings);
      setV(next);
      // The limits in use now, shown as they are: picking "Let the AI set them" works them out again.
      setOwnLimits(next.bid_floor != null && next.bid_ceiling != null);
      setCapOn(next.monthly_budget_cap != null);
      setPauseAtCap(settings?.pause_at_cap === true);
      setScope(next.included_asins.length ? "some" : "all");
      setBreakEven(settings?.break_even_acos ?? null);
      setPush(settings?.aggressiveness ?? "balanced");
      const extra = stockExtraFromRule(settings?.stock_rule);
      setStock(extra);
      setStockAtOpen(stockKey(next, extra));
      setGoal(goalFromSettings(settings));
    } else {
      setGoal(emptyGoal());
      setStock(stockExtraFromRule(null));
      setV(emptyAutomationValue());
      setOwnLimits(false);
      setCapOn(true);
      setPauseAtCap(false);
      setScope("all");
      setBreakEven(null);
      setPush("balanced");
    }
    let live = true;
    (async () => {
      const [s, k] = await Promise.all([
        httpClient.get<any>("autopilot/settings", { marketplace_id: marketplaceId }, true).catch(() => null),
        httpClient.get<any>("autopilot/kpis", { marketplace_id: marketplaceId }, true).catch(() => null),
      ]);
      if (!live) return;
      const a = (s?.data as any)?.data;
      if (a) {
        setMinBid(a.min_bid ?? null);
        setDecimals(a.bid_decimals ?? 2);
      }
      const spend = Number((k as any)?.data?.data?.last_30?.spend ?? 0);
      if (spend > 0) {
        const rounded = spend >= 100 ? Math.round(spend / 10) * 10 : Math.ceil(spend);
        setSuggestedCap(rounded);
        setV((p) => (p.monthly_budget_cap == null ? { ...p, monthly_budget_cap: rounded } : p));
      }
    })();
    return () => { live = false; };
  }, [open, marketplaceId]);

  const lists = useStockRuleLists(marketplaceId, open && (scope === "some" || step === 0 || step === 2));

  // Campaigns to pick for the stock rule; the saved ones stay named even before the list loads.
  const stockCampaignOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const c of settings?.stock_rule?.campaigns ?? []) byId.set(String(c.id), c.name || String(c.id));
    for (const c of Array.isArray(lists.campaignList) ? lists.campaignList : []) {
      byId.set(String(c?.campaign_id), c?.campaign_name || String(c?.campaign_id));
    }
    return [...byId].map(([value, label]) => ({ value, label }));
  }, [lists.campaignList, settings]);

  const bidStep = decimals === 0 ? 1 : 0.05;

  /** The first thing stopping this step, in words the seller can act on. */
  const problemFor = (s: StepKey): string | null => {
    if (s === 0) return v2Enabled ? goalProblem(goal, breakEven) : null;
    if (s === 1) {
      if (!(v.target_acos && v.target_acos > 0)) return "Type your target ACoS.";
      if (ownLimits) {
        if (!v.bid_floor || !v.bid_ceiling) return "Type both a lowest and a highest bid, or let the AI set them.";
        if (v.bid_ceiling <= v.bid_floor) return "The highest bid must be more than the lowest bid.";
        if (minBid != null && v.bid_floor < minBid) return `The lowest bid must be at least ${currencySign}${minBid} on this marketplace.`;
        if (decimals === 0 && (!Number.isInteger(v.bid_floor) || !Number.isInteger(v.bid_ceiling))) {
          return "This marketplace's currency has no decimals. Use whole numbers.";
        }
      }
      if (capOn && !(v.monthly_budget_cap && v.monthly_budget_cap > 0)) return "Type your monthly budget, or switch it off.";
    }
    if (s === 2 && stockEditable && v.stock_rules_enabled) {
      if (stock.action === "pause") {
        if (!(v.stock_pause_below_days && v.stock_pause_below_days > 0)) return "Type how many days of stock should pause the ads.";
        if (v.stock_resume_at_days != null && v.stock_resume_at_days <= v.stock_pause_below_days) {
          return "Ads must come back at more days of stock than they pause at.";
        }
      }
      if (stock.action === "cap" && !stock.bands.length) return "Add at least one max bid band, or choose to pause the ads.";
      const bp = bandsProblem(stock.bands);
      if (bp) return bp;
      if (!sellerStockRule && stock.scope === "some" && !stock.campaignIds.length && !stock.asins.length) {
        return "Pick at least one campaign or ASIN for the stock rule, or choose every product.";
      }
    }
    if (s === 4) {
      if (scope === "some" && !v.included_asins.length) return "Pick at least one product, or choose \"All my products\".";
      if (!editing && !v.accepted_beta_terms) return "Tick the box to accept the beta terms.";
    }
    return null;
  };
  const problem = problemFor(step);
  // Change settings can jump between steps, so a save checks every step, not only this one.
  const saveProblem = editing ? (([0, 1, 2, 3, 4] as StepKey[]).map(problemFor).find(Boolean) ?? null) : problem;
  const stockChanged = stockKey(v, stock) !== stockAtOpen;

  /** The Stock Rules page's other options, sent with the levels (a seller's own rule keeps its products). */
  const stockExtras = () => {
    if (!v.stock_rules_enabled) return {};
    const names = new Map(stockCampaignOptions.map((o) => [o.value, o.label]));
    return {
      stock_action: stock.action,
      stock_bands: bandsPayload(stock.bands),
      ...(sellerStockRule ? {} : {
        stock_scope: stock.scope,
        stock_campaigns: stock.scope === "some" ? stock.campaignIds.map((id) => ({ id, name: names.get(id) ?? id })) : [],
        stock_asins: stock.scope === "some" ? stock.asins : [],
      }),
    };
  };

  /** Change settings: the same answers, saved over the current settings. */
  const saveChanges = async () => {
    if (!marketplaceId || saveProblem) return;
    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      mode: v.mode,
      target_acos: v.target_acos,
      ...(ownLimits ? { bid_floor: v.bid_floor, bid_ceiling: v.bid_ceiling } : { ai_bid_limits: true }),
      break_even_acos: breakEven,
      aggressiveness: push,
      monthly_budget_cap: capOn ? v.monthly_budget_cap : null,
      pause_at_cap: capOn ? pauseAtCap : false,
      included_asins: scope === "some" ? v.included_asins : [],
      harvesting_enabled: v.harvesting_enabled,
      harvest_min_clicks: v.harvest_min_clicks,
      harvest_max_acos_multiple: v.harvest_max_acos_multiple,
      negation_enabled: v.negation_enabled,
      negation_min_clicks_no_sale: v.negation_min_clicks_no_sale,
      negation_match_type: v.negation_match_type,
      ...(v2Enabled ? goalPayload(goal) : {}),
      ...(stockEditable && stockChanged ? {
        stock_rules_enabled: v.stock_rules_enabled,
        stock_pause_below_days: v.stock_pause_below_days,
        stock_resume_at_days: v.stock_resume_at_days,
        ...stockExtras(),
      } : {}),
    }, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Could not save", (res as any)?.message || "Please try again.");
      return;
    }
    const saved = (res.data as any)?.data ?? null;
    for (const w of (saved?.warnings ?? [])) DisplayNotification("warning", "Heads up", w);
    DisplayNotification("success", "Saved", "Your changes are saved.");
    onDone(saved);
  };

  const start = async () => {
    if (!marketplaceId || problem) return;
    setSaving(true);
    const res = await httpClient.post<any>("onboarding/automation", {
      ...v,
      choice: "auto",
      marketplace_id: marketplaceId,
      bid_floor: ownLimits ? v.bid_floor : null,
      bid_ceiling: ownLimits ? v.bid_ceiling : null,
      monthly_budget_cap: capOn ? v.monthly_budget_cap : null,
      pause_at_cap: capOn ? pauseAtCap : false,
      included_asins: scope === "some" ? v.included_asins : [],
      stock_resume_at_days: v.stock_rules_enabled ? v.stock_resume_at_days : null,
      ...stockExtras(),
      break_even_acos: breakEven,
      aggressiveness: push,
      ...(v2Enabled ? goalPayload(goal) : {}),
    }, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Could not start Autopilot", (res as any)?.message || "Please try again.");
      return;
    }
    for (const w of ((res.data as any)?.data?.warnings ?? [])) DisplayNotification("warning", "Heads up", w);
    DisplayNotification(
      "success",
      "Autopilot is on",
      v.mode === "suggest"
        ? "It is preparing its first plan. You will be asked to approve it before anything changes."
        : "It is preparing its first plan and will start adjusting your bids.",
    );
    onDone();
  };

  const body = (() => {
    if (step === 0 && !v2Enabled) {
      const saved = settings?.goal_type && settings.goal_type !== "ACOS";
      return (
        <div className="text-gray-800">
          <div className="fw-bold mb-2">Your goal</div>
          <div className="fs-7">
            Autopilot works to the target ACoS you set on the next step.
            {saved ? " The goal saved earlier on this account keeps running as it is." : ""}
          </div>
        </div>
      );
    }
    if (step === 0) {
      return (
        <GoalStep
          value={goal} onChange={setGoal} marketplaceId={marketplaceId} currencySign={currencySign}
          products={Array.isArray(lists.asinList) ? lists.asinList : []} productsLoading={lists.loading}
          onRoasTarget={(acos) => set("target_acos", acos)}
        />
      );
    }
    if (step === 1) {
      return (
        <>
          <Field
            label="Target ACoS" required
            hint="How much you are happy to spend on ads for every 100 you sell. Lower means cheaper sales. Most sellers pick 20 to 35%."
          >
            <InputNumber size="large" min={1} max={300} suffix="%" placeholder="e.g. 25" style={{ width: 180 }}
              value={v.target_acos} onChange={(x) => set("target_acos", x == null ? null : Number(x))} />
          </Field>

          <Field label="Bid limits">
            <div className="d-flex flex-wrap gap-3">
              <Choice active={!ownLimits} onClick={() => setOwnLimits(false)} badge="Recommended"
                title="Let the AI set them"
                hint="Lowest bid is Amazon's minimum here, highest is 3 times your average cost per click. Every bid stays inside." />
              <Choice active={ownLimits} onClick={() => setOwnLimits(true)}
                title="I'll set my own" hint="Choose the lowest and highest bid the AI may use." />
            </div>
            {ownLimits && (
              <div className="d-flex flex-wrap gap-5 mt-4">
                <div>
                  <div className="fs-7 fw-semibold mb-1">Lowest bid</div>
                  <InputNumber size="large" min={minBid ?? 0.01} step={bidStep} precision={decimals} prefix={currencySign}
                    placeholder={decimals === 0 ? "e.g. 20" : "e.g. 0.20"} style={{ width: 170 }}
                    value={v.bid_floor} onChange={(x) => set("bid_floor", x == null ? null : Number(x))} />
                  {minBid != null && <div className="text-muted fs-8 mt-1">At least {currencySign}{minBid} here.</div>}
                </div>
                <div>
                  <div className="fs-7 fw-semibold mb-1">Highest bid</div>
                  <InputNumber size="large" min={minBid ?? 0.01} step={bidStep} precision={decimals} prefix={currencySign}
                    placeholder={decimals === 0 ? "e.g. 250" : "e.g. 2.50"} style={{ width: 170 }}
                    value={v.bid_ceiling} onChange={(x) => set("bid_ceiling", x == null ? null : Number(x))} />
                </div>
              </div>
            )}
          </Field>

          <Field
            label="Monthly ad budget"
            hint={capOn
              ? <>Autopilot spreads this over the month and stops before going over.{suggestedCap != null && ` You spent about ${currencySign}${suggestedCap.toLocaleString()} on ads in the last 30 days.`}
                <MonthlyBudgetHelp /></>
              : "No limit: Autopilot works toward your target ACoS without a monthly cap."}
          >
            <div className="d-flex align-items-center gap-3">
              <Switch checked={capOn} onChange={setCapOn} />
              {capOn ? (
                <InputNumber size="large" min={1} prefix={currencySign} placeholder="e.g. 3000" style={{ width: 200 }}
                  value={v.monthly_budget_cap} onChange={(x) => set("monthly_budget_cap", x == null ? null : Number(x))} />
              ) : (
                <span className="text-muted fs-7">No limit</span>
              )}
            </div>
            {capOn && <PauseAtCapChoice checked={pauseAtCap} onChange={setPauseAtCap} />}
          </Field>

          <Collapse
            ghost
            items={[{
              key: "adv",
              label: <span className="text-muted">Advanced (optional, we pick good values for you)</span>,
              children: (
                <div className="d-flex flex-wrap gap-5">
                  <div>
                    <div className="fw-semibold mb-1">Break-even ACoS</div>
                    <InputNumber min={1} max={300} suffix="%" placeholder="Not set" value={breakEven}
                      onChange={(x) => setBreakEven(x == null ? null : Number(x))} style={{ width: 150 }} />
                  </div>
                  <div>
                    <div className="fw-semibold mb-1">How hard should it push?</div>
                    <Select value={push} onChange={setPush} style={{ width: 170 }} options={[
                      { value: "conservative", label: "Gently" },
                      { value: "balanced", label: "Normal" },
                      { value: "aggressive", label: "Hard" },
                    ]} />
                  </div>
                </div>
              ),
            }]}
          />
        </>
      );
    }

    if (step === 2) {
      if (!stockEditable) {
        return (
          <div className="alert alert-light-primary py-3 px-4 fs-7 mb-0">
            Your stock rule could not be read just now, so it is left as it is. You can change it on the <a href="/automation/stock-rules">Stock Rules page</a>.
          </div>
        );
      }
      return (
        <>
          {sellerStockRule ? (
            <div className="alert alert-light-primary py-3 px-4 fs-7 mb-4">
              Your stock rule <b>"{sellerStockRule.name}"</b> already covers every product, so Autopilot uses it. Change what it does here;
              the products it covers stay on the <a href="/automation/stock-rules">Stock Rules page</a>.
            </div>
          ) : (
            <Toggle
              checked={v.stock_rules_enabled}
              onChange={(x) => set("stock_rules_enabled", x)}
              title="Stock rule for products running low"
              hint="Stops paying for clicks on a product that is about to sell out, and brings the ads back once it is restocked, or only lowers the max bid. The same options as the Stock Rules page."
            />
          )}
          {v.stock_rules_enabled && (
            <div id="autopilot-stock-step" className="ms-sm-12 mt-4">
              <StockActionChoice action={stock.action} onChange={(action) => setStockPart({ action })} />
              {stock.action === "pause" && (
                <div className="d-flex flex-wrap gap-5 mb-5">
                  <Field label="Pause below" required hint="Days of stock left at your current sales rate. Paused only after two days below this, so one big order cannot switch ads off.">
                    <InputNumber size="large" min={1} max={365} style={{ width: 210 }} addonAfter="days of stock"
                      value={v.stock_pause_below_days} onChange={(x) => set("stock_pause_below_days", x == null ? null : Number(x))} />
                  </Field>
                  <Field label="Bring ads back at" hint="Optional. Empty means as soon as stock is above the pause level.">
                    <InputNumber size="large" min={1} max={365} style={{ width: 210 }} addonAfter="days of stock"
                      value={v.stock_resume_at_days} onChange={(x) => set("stock_resume_at_days", x == null ? null : Number(x))} />
                  </Field>
                </div>
              )}
              <StockBandsEditor
                bands={stock.bands} setBands={(bands) => setStockPart({ bands })} action={stock.action}
                pauseDays={v.stock_pause_below_days == null ? "" : String(v.stock_pause_below_days)}
                popupContainerId="autopilot-stock-step"
              />
              {!sellerStockRule && (
                <div className="mt-5">
                  <StockScopeFields
                    scope={stock.scope} setScope={(s2) => setStockPart({ scope: s2 })}
                    campaignIds={stock.campaignIds} setCampaignIds={(campaignIds) => setStockPart({ campaignIds })}
                    asins={stock.asins} setAsins={(asins) => setStockPart({ asins })}
                    campaignOptions={stockCampaignOptions}
                    advertisedAsinList={Array.isArray(lists.asinList) ? lists.asinList : []}
                    asinListFailed={!!lists.asinListFailed}
                    popupContainerId="autopilot-stock-step"
                  />
                </div>
              )}
            </div>
          )}
        </>
      );
    }

    if (step === 3) {
      return (
        <>
          <div className="alert alert-light-primary py-3 px-4 fs-7 mb-5">
            Both start with Autopilot's first weekly plan, once there are a few days of search-term data to work from.
          </div>
          <Toggle
            checked={v.harvesting_enabled}
            onChange={(x) => set("harvesting_enabled", x)}
            title="Add new keywords that already sell"
            hint="Search terms that are converting become proper keywords with their own bid."
          />
          {v.harvesting_enabled && (
            <div className="d-flex flex-wrap gap-5 ms-sm-12">
              <Field label="After at least">
                <InputNumber size="large" min={5} max={100} style={{ width: 170 }} addonAfter="clicks"
                  value={v.harvest_min_clicks} onChange={(x) => set("harvest_min_clicks", x == null ? null : Number(x))} />
              </Field>
              <Field label="Only if ACoS is under" hint='1.0 means "at or under your target".'>
                <InputNumber size="large" min={0.5} max={2} step={0.1} style={{ width: 170 }} addonAfter="× target"
                  value={v.harvest_max_acos_multiple} onChange={(x) => set("harvest_max_acos_multiple", x == null ? null : Number(x))} />
              </Field>
            </div>
          )}

          <Toggle
            checked={v.negation_enabled}
            onChange={(x) => set("negation_enabled", x)}
            title="Block search terms that never sell"
            hint="Adds them as negative keywords so they stop costing you."
          />
          {v.negation_enabled && (
            <div className="d-flex flex-wrap gap-5 ms-sm-12">
              <Field label="Block after">
                <InputNumber size="large" min={5} max={200} style={{ width: 210 }} addonAfter="clicks, no sale"
                  value={v.negation_min_clicks_no_sale} onChange={(x) => set("negation_min_clicks_no_sale", x == null ? null : Number(x))} />
              </Field>
              <Field label="How">
                <Select size="large" style={{ width: 300 }} value={v.negation_match_type}
                  onChange={(x) => set("negation_match_type", x)}
                  options={[
                    { value: "NEGATIVE_EXACT", label: "Exact: block only that term (safer)" },
                    { value: "NEGATIVE_PHRASE", label: "Phrase: block it and anything containing it" },
                  ]} />
              </Field>
            </div>
          )}
        </>
      );
    }

    return (
      <>
        <Field label="What should Autopilot look after?">
          <div className="d-flex flex-wrap gap-3">
            <Choice active={scope === "all"} onClick={() => setScope("all")} title="All my products" hint="Every campaign with recent data." />
            <Choice active={scope === "some"} onClick={() => setScope("some")} title="Only these products" hint="Only campaigns advertising the products you pick." />
          </div>
          {scope === "some" && (
            <ProductMultiSelect
              className="mt-3"
              products={Array.isArray(lists.asinList) ? lists.asinList : []}
              loading={lists.loading}
              value={v.included_asins}
              onChange={(x) => set("included_asins", x)}
            />
          )}
        </Field>

        <Field label="How should it work?">
          <div className="d-flex flex-wrap gap-3">
            <Choice active={v.mode === "suggest"} onClick={() => set("mode", "suggest")} badge="Best to start"
              title="Ask me first" hint="It prepares each plan and waits for your OK. Nothing changes until you say yes." />
            <Choice active={v.mode === "auto"} onClick={() => set("mode", "auto")}
              title="Do it for me" hint="It makes the changes itself and shows you what it did." />
          </div>
        </Field>

        <div className="rounded bg-light px-4 py-3 mb-5 fs-7 text-gray-800">
          <div className="fw-bold mb-1">{editing ? "Your settings" : "You are switching on"}</div>
          {v2Enabled && <div>Goal: <b>{goal.goal_type === "ACOS" ? "ACoS target" : goal.goal_type === "ROAS" ? `ROAS ${goal.goal_value ?? "?"}x` : goal.goal_type === "TACOS" ? `TACoS ${goal.goal_value ?? "?"}%` : goal.goal_type === "SALES_GROWTH" ? `grow sales ${goal.goal_value ?? "?"}% a month` : "clear stock"}</b>
            {goal.do_not_advertise.length ? <>, {goal.do_not_advertise.length} products not advertised</> : null}
            {goal.protected_campaigns.length ? <>, {goal.protected_campaigns.length} campaigns left alone</> : null}
            {goal.product_overrides.length ? <>, {goal.product_overrides.length} product rules</> : null}.</div>}
          <div>Bids toward <b>{v.target_acos}% ACoS</b>, {ownLimits ? <>between <b>{currencySign}{v.bid_floor}</b> and <b>{currencySign}{v.bid_ceiling}</b></> : "within limits the AI sets"}
            {capOn && v.monthly_budget_cap ? <>, up to <b>{currencySign}{Number(v.monthly_budget_cap).toLocaleString()}</b> a month</> : ", no monthly limit"}.</div>
          <div>Stock rules: <b>{!stockEditable ? (stockRule ? `your rule "${stockRule.name}"` : "unchanged") : v.stock_rules_enabled ? (stock.action === "cap" ? "only lowers max bids" : `pause below ${v.stock_pause_below_days} days of stock${v.stock_resume_at_days != null ? `, back on at ${v.stock_resume_at_days}` : ""}`) + (!sellerStockRule && stock.scope === "some" ? ", chosen products" : "") : "off"}</b>.</div>
          <div>Keywords: <b>{[v.harvesting_enabled && "add winners", v.negation_enabled && "block non-sellers"].filter(Boolean).join(" and ") || "off"}</b>.</div>
        </div>

        {!editing && (
          <div className="alert alert-warning py-3 px-4 mb-0">
            <div className="fs-7 mb-2">{AUTOMATION_DISCLAIMER}</div>
            <Checkbox checked={v.accepted_beta_terms} onChange={(e) => set("accepted_beta_terms", e.target.checked)}>
              <span className="fs-7 fw-bold">I understand these features are in beta and act on my live campaigns.</span>
            </Checkbox>
          </div>
        )}
      </>
    );
  })();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      maskClosable={false}
      width={760}
      title={<span className="d-flex align-items-center gap-2">{editing ? "Change Autopilot settings" : "Set up AI Autopilot"} <BetaBadge /></span>}
      footer={
        <div className="d-flex align-items-center justify-content-between gap-3">
          <span className="text-warning fs-7 text-start">{step === 4 ? saveProblem : problem}</span>
          <div className="d-flex gap-2">
            {step > 0 && <Button onClick={() => setStep((step - 1) as StepKey)} disabled={saving}>Back</Button>}
            {step < 4 ? (
              <Button type="primary" disabled={!!problem} onClick={() => setStep((step + 1) as StepKey)}>Next</Button>
            ) : (
              <Button type="primary" loading={saving} disabled={!!(step === 4 ? saveProblem : problem) || !marketplaceId} onClick={editing ? saveChanges : start}>
                {editing ? "Save changes" : "Start Autopilot"}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <Steps
        current={step} size="small" items={STEP_ITEMS} className="mb-7 mt-2"
        // Changing one thing should not mean walking through every step: a saved setup can jump.
        onChange={editing ? (n) => setStep(n as StepKey) : undefined}
      />
      {body}
    </Modal>
  );
}

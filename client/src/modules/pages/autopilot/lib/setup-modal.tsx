import { Button, Checkbox, InputNumber, Modal, Radio, Select, Steps, Switch } from "antd";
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

/**
 * Setting Autopilot up, one question at a time.
 *
 * This used to be a step in the onboarding wizard, asked before any data existed. It now
 * opens from the "your data has arrived" email (/automation/autopilot?setup=1) and from the
 * Autopilot page, when there is something for the AI to work with.
 *
 *   1. Bid strategy   target ACoS, bid limits (AI-set by default), monthly budget
 *   2. Stock rules    pause ads before a product runs out, bring them back after
 *   3. Keywords       harvest converting search terms, block ones that never sell
 *   4. Start          which products, approve first or not, the beta terms
 *
 * Saved in one call (POST onboarding/automation), so a seller who stops half-way has
 * changed nothing.
 */

type StepKey = 0 | 1 | 2 | 3;

const STEP_ITEMS = [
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

export default function AutopilotSetupModal({
  open, marketplaceId, currencySign, onClose, onDone,
}: {
  open: boolean;
  marketplaceId: string | null;
  currencySign: string;
  /** Closed without finishing. */
  onClose: () => void;
  /** Autopilot was switched on. */
  onDone: () => void;
}) {
  const [step, setStep] = useState<StepKey>(0);
  const [v, setV] = useState<AutomationFormValue>(emptyAutomationValue());
  const [ownLimits, setOwnLimits] = useState(false);
  const [capOn, setCapOn] = useState(true);
  const [suggestedCap, setSuggestedCap] = useState<number | null>(null);
  const [scope, setScope] = useState<"all" | "some">("all");
  const [minBid, setMinBid] = useState<number | null>(null);
  const [decimals, setDecimals] = useState(2);
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof AutomationFormValue>(k: K, val: AutomationFormValue[K]) => setV((p) => ({ ...p, [k]: val }));

  // Fresh every time it opens: the marketplace's bid minimum and last month's ad spend.
  useEffect(() => {
    if (!open || !marketplaceId) return;
    setStep(0);
    setV(emptyAutomationValue());
    setOwnLimits(false);
    setCapOn(true);
    setScope("all");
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

  const lists = useStockRuleLists(marketplaceId, open && scope === "some");
  const asinOptions = useMemo(
    () => (Array.isArray(lists.asinList) ? lists.asinList : []).map((a: any) => {
      const asin = String(a?.asin ?? "").trim().toUpperCase();
      const title = String(a?.title ?? "").trim();
      return { value: asin, label: title ? `${asin} - ${title}` : asin };
    }),
    [lists.asinList],
  );

  const bidStep = decimals === 0 ? 1 : 0.05;

  /** The first thing stopping this step, in words the seller can act on. */
  const problemFor = (s: StepKey): string | null => {
    if (s === 0) {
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
    if (s === 1 && v.stock_rules_enabled && !(v.stock_pause_below_days && v.stock_pause_below_days > 0)) {
      return "Type how many days of stock should pause the ads.";
    }
    if (s === 3) {
      if (scope === "some" && !v.included_asins.length) return "Pick at least one product, or choose \"All my products\".";
      if (!v.accepted_beta_terms) return "Tick the box to accept the beta terms.";
    }
    return null;
  };
  const problem = problemFor(step);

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
      included_asins: scope === "some" ? v.included_asins : [],
      stock_resume_at_days: v.stock_rules_enabled ? v.stock_resume_at_days : null,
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
    if (step === 0) {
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
              ? <>Autopilot spreads this over the month and stops before going over.{suggestedCap != null && ` You spent about ${currencySign}${suggestedCap.toLocaleString()} on ads in the last 30 days.`}</>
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
          </Field>
        </>
      );
    }

    if (step === 1) {
      return (
        <>
          <Toggle
            checked={v.stock_rules_enabled}
            onChange={(x) => set("stock_rules_enabled", x)}
            title="Pause ads for products running low"
            hint="Stops paying for clicks on a product that is about to sell out, and brings the ads back once it is restocked."
          />
          {v.stock_rules_enabled && (
            <div className="d-flex flex-wrap gap-5 ms-sm-12">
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
        </>
      );
    }

    if (step === 2) {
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
            <Select
              mode="tags" allowClear size="large" className="mt-3" style={{ width: "100%" }}
              maxTagCount="responsive" tokenSeparators={[",", " ", "\n", "\t"]}
              placeholder="Pick, type or paste ASINs" optionFilterProp="label"
              loading={lists.loading} options={asinOptions} value={v.included_asins}
              onChange={(x: string[]) => set("included_asins", (x || []).map((a) => String(a ?? "").trim().toUpperCase()).filter(Boolean))}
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
          <div className="fw-bold mb-1">You are switching on</div>
          <div>Bids toward <b>{v.target_acos}% ACoS</b>, {ownLimits ? <>between <b>{currencySign}{v.bid_floor}</b> and <b>{currencySign}{v.bid_ceiling}</b></> : "within limits the AI sets"}
            {capOn && v.monthly_budget_cap ? <>, up to <b>{currencySign}{Number(v.monthly_budget_cap).toLocaleString()}</b> a month</> : ", no monthly limit"}.</div>
          <div>Stock rules: <b>{v.stock_rules_enabled ? `pause below ${v.stock_pause_below_days} days of stock` : "off"}</b>.</div>
          <div>Keywords: <b>{[v.harvesting_enabled && "add winners", v.negation_enabled && "block non-sellers"].filter(Boolean).join(" and ") || "off"}</b>.</div>
        </div>

        <div className="alert alert-warning py-3 px-4 mb-0">
          <div className="fs-7 mb-2">{AUTOMATION_DISCLAIMER}</div>
          <Checkbox checked={v.accepted_beta_terms} onChange={(e) => set("accepted_beta_terms", e.target.checked)}>
            <span className="fs-7 fw-bold">I understand these features are in beta and act on my live campaigns.</span>
          </Checkbox>
        </div>
      </>
    );
  })();

  return (
    <Modal
      open={open}
      onCancel={onClose}
      maskClosable={false}
      width={760}
      title={<span className="d-flex align-items-center gap-2">Set up AI Autopilot <BetaBadge /></span>}
      footer={
        <div className="d-flex align-items-center justify-content-between gap-3">
          <span className="text-warning fs-7 text-start">{problem}</span>
          <div className="d-flex gap-2">
            {step > 0 && <Button onClick={() => setStep((step - 1) as StepKey)} disabled={saving}>Back</Button>}
            {step < 3 ? (
              <Button type="primary" disabled={!!problem} onClick={() => setStep((step + 1) as StepKey)}>Next</Button>
            ) : (
              <Button type="primary" loading={saving} disabled={!!problem || !marketplaceId} onClick={start}>Start Autopilot</Button>
            )}
          </div>
        </div>
      }
    >
      <Steps current={step} size="small" items={STEP_ITEMS} className="mb-7 mt-2" />
      {body}
    </Modal>
  );
}

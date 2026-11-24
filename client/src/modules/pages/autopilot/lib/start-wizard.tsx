import { Button, Checkbox, Collapse, InputNumber, Radio, Select, Switch } from "antd";
import ProductMultiSelect from "../../../../component/product-multi-select";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";
import { useStockRuleLists } from "../../inventory-guard/lib/use-stock-rule-lists";

/**
 * Starting Autopilot in three questions — written for someone who has never run an ad.
 *
 *   1. What should it look after?   All my products / Only these products
 *   2. What is your goal?           Target ACoS, and (optional) a monthly budget
 *   3. How should it work?          Ask me first / Do it for me
 *
 * Everything else (bid floor and ceiling, how hard to push, break-even ACoS) has a sensible
 * default and sits under "Advanced": the server picks the floor and ceiling from the
 * marketplace minimum and the account's own click costs when they are left blank.
 *
 * The same component edits the settings later ("Change settings"), so the words a seller
 * learned when starting are the words they see when changing.
 */

type Mode = "suggest" | "auto";

export const MODE_LABEL: Record<string, string> = {
  suggest: "Ask me first",
  auto: "Do it for me",
  off: "Off",
};

const Step = ({ n, title, hint, children }: { n: number; title: string; hint?: string; children: React.ReactNode }) => (
  <div className="d-flex gap-4 mb-7">
    <div
      className="d-flex align-items-center justify-content-center rounded-circle bg-primary text-white fw-bold flex-shrink-0"
      style={{ width: 34, height: 34 }}
    >
      {n}
    </div>
    <div className="flex-grow-1">
      <div className="fs-5 fw-bold text-gray-900">{title}</div>
      {hint && <div className="text-muted fs-7 mb-3">{hint}</div>}
      {children}
    </div>
  </div>
);

const ChoiceCard = ({
  active, onClick, title, hint, badge,
}: { active: boolean; onClick: () => void; title: string; hint: string; badge?: string }) => (
  <div
    role="button"
    tabIndex={0}
    onClick={onClick}
    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onClick(); }}
    className={`rounded border px-4 py-3 flex-grow-1 ${active ? "border-primary bg-light-primary" : "border-gray-300"}`}
    style={{ cursor: "pointer", minWidth: 220 }}
  >
    <div className="d-flex align-items-center gap-2">
      <Radio checked={active} />
      <span className="fs-6 fw-semibold text-gray-900">{title}</span>
      {badge && <span className="badge badge-light-success">{badge}</span>}
    </div>
    <div className="text-muted fs-7 ms-6">{hint}</div>
  </div>
);

export default function StartWizard({
  marketplaceId, settings, currencySign, onSaved, onCancel,
}: {
  marketplaceId: string | null;
  settings: any;
  currencySign: string;
  onSaved: (next: any) => void;
  /** Present when shown in a dialog for "Change settings". */
  onCancel?: () => void;
}) {
  const alreadyOn = settings?.mode === "suggest" || settings?.mode === "auto";

  const [scope, setScope] = useState<"all" | "some">("all");
  const [asins, setAsins] = useState<string[]>([]);
  const [targetAcos, setTargetAcos] = useState<number | null>(null);
  // On by default: a first-time seller is asked for a monthly limit unless they switch it off.
  const [capOn, setCapOn] = useState(true);
  // What the account spent on ads in the last 30 days — the suggested monthly budget.
  const [suggestedCap, setSuggestedCap] = useState<number | null>(null);
  const [cap, setCap] = useState<number | null>(null);
  // At the cap: pause the campaigns (on) or keep them on the minimum budget (off, the default).
  const [pauseAtCap, setPauseAtCap] = useState(false);
  const [mode, setMode] = useState<Mode>("suggest");
  const [floor, setFloor] = useState<number | null>(null);
  const [ceiling, setCeiling] = useState<number | null>(null);
  const [breakEven, setBreakEven] = useState<number | null>(null);
  const [push, setPush] = useState<string>("balanced");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const included: string[] = Array.isArray(settings?.included_asins) ? settings.included_asins : [];
    setScope(included.length ? "some" : "all");
    setAsins(included);
    setTargetAcos(settings?.target_acos ?? null);
    // A seller who already started Autopilot without a cap chose "No limit"; respect that.
    // Everyone else starts with the cap switched on.
    setCapOn(settings?.monthly_budget_cap != null || !alreadyOn);
    setCap(settings?.monthly_budget_cap ?? null);
    setPauseAtCap(settings?.pause_at_cap === true);
    setMode(settings?.mode === "auto" ? "auto" : "suggest");
    setFloor(settings?.bid_floor ?? null);
    setCeiling(settings?.bid_ceiling ?? null);
    setBreakEven(settings?.break_even_acos ?? null);
    setPush(settings?.aggressiveness ?? "balanced");
  }, [settings]);

  // Suggest last 30 days' ad spend as the monthly budget, so the box is never a blank guess.
  useEffect(() => {
    if (!marketplaceId || settings?.monthly_budget_cap != null) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("autopilot/kpis", { marketplace_id: marketplaceId }, true);
      const spend = Number((res as any)?.data?.data?.last_30?.spend ?? 0);
      if (!live || !(spend > 0)) return;
      const rounded = spend >= 100 ? Math.round(spend / 10) * 10 : Math.ceil(spend);
      setSuggestedCap(rounded);
      setCap((c) => (c == null ? rounded : c));
    })();
    return () => { live = false; };
  }, [marketplaceId, settings?.monthly_budget_cap]);

  // The product list is only fetched once the seller says "only these products".
  const lists = useStockRuleLists(marketplaceId, scope === "some");

  const problems: string[] = [];
  if (!(targetAcos && targetAcos > 0)) problems.push("Type your target ACoS in step 2.");
  if (scope === "some" && !asins.length) problems.push("Pick at least one product in step 1, or choose \"All my products\".");
  if (capOn && !(cap && cap > 0)) problems.push("Type your monthly budget, or switch it off.");

  const save = async () => {
    if (!marketplaceId || problems.length) return;
    setSaving(true);
    const res = await httpClient.put<any>("autopilot/settings", {
      marketplace_id: marketplaceId,
      mode,
      target_acos: targetAcos,
      included_asins: scope === "some" ? asins : [],
      monthly_budget_cap: capOn ? cap : null,
      pause_at_cap: capOn ? pauseAtCap : false,
      aggressiveness: push,
      ...(floor != null ? { bid_floor: floor } : {}),
      ...(ceiling != null ? { bid_ceiling: ceiling } : {}),
      break_even_acos: breakEven,
    }, true);
    setSaving(false);
    if (!res.status) {
      DisplayNotification("error", "Could not save", (res as any)?.message || "Please try again.");
      return;
    }
    DisplayNotification(
      "success",
      alreadyOn ? "Saved" : "Autopilot started",
      alreadyOn ? "Your changes are saved." : "It is looking at your campaigns now. You can watch its progress at the top of this page.",
    );
    onSaved((res.data as any)?.data ?? null);
  };

  return (
    <div>
      <Step n={1} title="What should Autopilot look after?">
        <div className="d-flex flex-wrap gap-3">
          <ChoiceCard active={scope === "all"} onClick={() => setScope("all")} title="All my products" hint="Every campaign with recent data." />
          <ChoiceCard active={scope === "some"} onClick={() => setScope("some")} title="Only these products" hint="Only campaigns that advertise the products you pick." />
        </div>
        {scope === "some" && (
          <div className="mt-3">
            <ProductMultiSelect
              products={Array.isArray(lists.asinList) ? lists.asinList : []}
              loading={lists.loading}
              value={asins}
              onChange={setAsins}
            />
          </div>
        )}
      </Step>

      <Step
        n={2}
        title="What is your goal?"
        hint="ACoS is how much you spend on ads for every 100 you sell. Lower means cheaper sales. Most sellers pick 20–35%."
      >
        <div className="d-flex flex-wrap gap-6 align-items-start">
          <div>
            <div className="fw-semibold mb-1">Target ACoS</div>
            <InputNumber size="large" min={1} max={300} suffix="%" placeholder="e.g. 25" value={targetAcos}
              onChange={(v) => setTargetAcos(v == null ? null : Number(v))} style={{ width: 160 }} />
          </div>
          <div>
            <div className="fw-semibold mb-1 d-flex align-items-center gap-2">
              Monthly budget <Switch size="small" checked={capOn} onChange={setCapOn} />
              <span className="text-muted fs-8 fw-normal">{capOn ? "On" : "No limit"}</span>
            </div>
            {capOn ? (
              <>
                <InputNumber size="large" min={1} prefix={currencySign} placeholder="e.g. 3000" value={cap}
                  onChange={(v) => setCap(v == null ? null : Number(v))} style={{ width: 200 }} />
                <div className="text-muted fs-8 mt-1" style={{ maxWidth: 320 }}>
                  Autopilot spreads this over the month and stops before going over.
                  {suggestedCap != null && ` You spent about ${currencySign}${suggestedCap.toLocaleString()} on ads in the last 30 days.`}
                </div>
                <PauseAtCapChoice checked={pauseAtCap} onChange={setPauseAtCap} />
              </>
            ) : (
              <div className="text-muted fs-8" style={{ maxWidth: 320 }}>
                Switch on to set the most Autopilot's campaigns may spend each month.
              </div>
            )}
          </div>
        </div>
      </Step>

      <Step n={3} title="How should it work?">
        <div className="d-flex flex-wrap gap-3">
          <ChoiceCard active={mode === "suggest"} onClick={() => setMode("suggest")} title={MODE_LABEL.suggest}
            hint="It makes a plan and waits for your OK. Nothing changes until you say yes." badge="Best to start" />
          <ChoiceCard active={mode === "auto"} onClick={() => setMode("auto")} title={MODE_LABEL.auto}
            hint="It makes the changes itself and tells you what it did." />
        </div>
      </Step>

      <Collapse
        ghost
        className="mb-5"
        items={[{
          key: "adv",
          label: <span className="text-muted">Advanced (optional, we pick good values for you)</span>,
          children: (
            <div className="d-flex flex-wrap gap-5">
              <div>
                <div className="fw-semibold mb-1">Lowest bid</div>
                <InputNumber min={0.01} step={0.05} prefix={currencySign} placeholder="Automatic" value={floor}
                  onChange={(v) => setFloor(v == null ? null : Number(v))} style={{ width: 150 }} />
              </div>
              <div>
                <div className="fw-semibold mb-1">Highest bid</div>
                <InputNumber min={0.01} step={0.05} prefix={currencySign} placeholder="Automatic" value={ceiling}
                  onChange={(v) => setCeiling(v == null ? null : Number(v))} style={{ width: 150 }} />
              </div>
              <div>
                <div className="fw-semibold mb-1">Break-even ACoS</div>
                <InputNumber min={1} max={300} suffix="%" placeholder="Not set" value={breakEven}
                  onChange={(v) => setBreakEven(v == null ? null : Number(v))} style={{ width: 150 }} />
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

      {problems.length > 0 && (
        <div className="text-warning fs-7 mb-3">{problems[0]}</div>
      )}
      <div className="d-flex gap-3">
        <Button type="primary" size="large" loading={saving} disabled={problems.length > 0 || !marketplaceId} onClick={save}>
          {alreadyOn ? "Save changes" : "Start Autopilot"}
        </Button>
        {onCancel && <Button size="large" onClick={onCancel} disabled={saving}>Cancel</Button>}
      </div>
    </div>
  );
}

/**
 * "Pause campaigns when the monthly cap is reached". Off by default: at the cap the campaigns
 * then run on Amazon's minimum daily budget until the 1st instead of stopping. Shared with the
 * setup dialog.
 */
export function PauseAtCapChoice({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="mt-2" style={{ maxWidth: 360 }}>
      <Checkbox checked={checked} onChange={(e) => onChange(e.target.checked)}>
        Pause campaigns when the monthly cap is reached
      </Checkbox>
      <div className="text-muted fs-8 mt-1">
        {checked
          ? "At the cap, Autopilot's campaigns stop until the 1st."
          : "At the cap, Autopilot's campaigns keep running on the smallest daily budget Amazon allows until the 1st, and we email you."}
      </div>
    </div>
  );
}

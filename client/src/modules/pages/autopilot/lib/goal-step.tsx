/**
 * Autopilot's "Goal" step (prompt v2): what the seller wants (ACoS, ROAS, TACoS, more sales or
 * clearing stock), notes for the AI, coming events, and the hard rules it must respect:
 * products not to advertise, campaigns not to touch, and per-product target / bid cap /
 * priority / clearing. Code turns the goal into the ACoS the engine works to; the server
 * checks every field again (utils/autopilot-goal.util.ts).
 */
import { Button, Checkbox, Collapse, DatePicker, Input, InputNumber, Select, Switch, Table } from "antd";
import dayjs from "dayjs";
import { useEffect, useMemo, useState } from "react";
import ProductMultiSelect from "../../../../component/product-multi-select";
import { httpClient } from "../../../../core/api/httpClient";

export type GoalType = "ACOS" | "ROAS" | "TACOS" | "SALES_GROWTH" | "CLEAR_STOCK";
export interface ProductOverride { asin: string; target_acos?: number | null; bid_ceiling?: number | null; priority?: "HIGH" | "NORMAL" | "LOW" | null; clear_stock?: boolean }
export interface UpcomingEvent { name: string; start: string; end: string }

export interface GoalValue {
  goal_type: GoalType;
  goal_value: number | null;
  growth_max_acos: number | null;
  client_notes: string;
  upcoming_events: UpcomingEvent[];
  do_not_advertise: string[];
  protected_campaigns: string[];
  product_overrides: ProductOverride[];
  lock_days: number;
  growth_step_pct: number;
  // Phase 2 levers (off by default)
  allow_budget_changes: boolean;
  allow_placement_changes: boolean;
  allow_new_campaigns: boolean;
  max_budget_step_pct: number;
  max_placement_step_pct: number;
  new_campaign_daily_budget: number | null;
}

export const emptyGoal = (): GoalValue => ({
  goal_type: "ACOS", goal_value: null, growth_max_acos: null, client_notes: "", upcoming_events: [],
  do_not_advertise: [], protected_campaigns: [], product_overrides: [], lock_days: 3, growth_step_pct: 10,
  allow_budget_changes: false, allow_placement_changes: false, allow_new_campaigns: false,
  max_budget_step_pct: 20, max_placement_step_pct: 20, new_campaign_daily_budget: null,
});

/** The saved settings as the step's value. */
export const goalFromSettings = (st: any): GoalValue => ({
  ...emptyGoal(),
  goal_type: (st?.goal_type as GoalType) || "ACOS",
  goal_value: st?.goal_value ?? null,
  growth_max_acos: st?.growth_max_acos ?? null,
  client_notes: st?.client_notes ?? "",
  upcoming_events: Array.isArray(st?.upcoming_events) ? st.upcoming_events : [],
  do_not_advertise: Array.isArray(st?.do_not_advertise) ? st.do_not_advertise : [],
  protected_campaigns: Array.isArray(st?.protected_campaigns) ? st.protected_campaigns.map(String) : [],
  product_overrides: Array.isArray(st?.product_overrides) ? st.product_overrides : [],
  lock_days: st?.lock_days ?? 3,
  growth_step_pct: st?.growth_step_pct ?? 10,
  allow_budget_changes: st?.allow_budget_changes === true,
  allow_placement_changes: st?.allow_placement_changes === true,
  allow_new_campaigns: st?.allow_new_campaigns === true,
  max_budget_step_pct: st?.max_budget_step_pct ?? 20,
  max_placement_step_pct: st?.max_placement_step_pct ?? 20,
  new_campaign_daily_budget: st?.new_campaign_daily_budget ?? null,
});

/** What the saved request carries for the goal. */
export const goalPayload = (g: GoalValue) => ({
  goal_type: g.goal_type,
  goal_value: g.goal_type === "ACOS" || g.goal_type === "CLEAR_STOCK" ? null : g.goal_value,
  growth_max_acos: g.goal_type === "SALES_GROWTH" ? g.growth_max_acos : null,
  client_notes: g.client_notes.trim() || null,
  upcoming_events: g.upcoming_events.filter((e) => e.name.trim() && e.start && e.end),
  do_not_advertise: g.do_not_advertise,
  protected_campaigns: g.protected_campaigns,
  product_overrides: g.product_overrides,
  lock_days: g.lock_days,
  growth_step_pct: g.growth_step_pct,
  allow_budget_changes: g.allow_budget_changes,
  allow_placement_changes: g.allow_placement_changes,
  allow_new_campaigns: g.allow_new_campaigns,
  max_budget_step_pct: g.max_budget_step_pct,
  max_placement_step_pct: g.max_placement_step_pct,
  new_campaign_daily_budget: g.new_campaign_daily_budget,
});

/** The first thing stopping this step (the server checks the rest). */
export function goalProblem(g: GoalValue, breakEven: number | null): string | null {
  if ((g.goal_type === "ROAS" || g.goal_type === "TACOS" || g.goal_type === "SALES_GROWTH") && !(g.goal_value && g.goal_value > 0)) {
    return g.goal_type === "ROAS" ? "Type your ROAS goal." : g.goal_type === "TACOS" ? "Type your TACoS goal." : "Type how much you want sales to grow each month.";
  }
  if (g.goal_type === "SALES_GROWTH" && g.growth_max_acos == null && breakEven == null) return "Type the highest ACoS you accept while growing.";
  if (g.goal_type === "CLEAR_STOCK" && breakEven == null) return "Clearing stock needs your break-even ACoS (next step, under Advanced).";
  if (g.upcoming_events.some((e) => !e.name.trim() || !e.start || !e.end)) return "Give every event a name and dates, or remove it.";
  return null;
}

const GOALS: Array<{ key: GoalType; title: string; hint: string }> = [
  { key: "ACOS", title: "ACoS target", hint: "Keep ad spend at a share of ad sales (set on the next step)." },
  { key: "ROAS", title: "ROAS target", hint: "Ad sales for every unit spent, for example 3x." },
  { key: "TACOS", title: "TACoS target", hint: "Ad spend as a share of ALL sales, organic included." },
  { key: "SALES_GROWTH", title: "Grow sales", hint: "More sales each month, up to an ACoS you accept." },
  { key: "CLEAR_STOCK", title: "Clear stock", hint: "Sell marked products down, up to break-even." },
];

const Label = ({ children, hint }: { children: React.ReactNode; hint?: string }) => (
  <div className="mb-1"><span className="fw-semibold">{children}</span>{hint && <div className="text-muted fs-8">{hint}</div>}</div>
);

export default function GoalStep({
  value, onChange, marketplaceId, currencySign, products, productsLoading, onRoasTarget,
}: {
  value: GoalValue;
  onChange: (g: GoalValue) => void;
  marketplaceId: string | null;
  currencySign: string;
  products: any[];
  productsLoading: boolean;
  /** A ROAS goal also fills the target ACoS (100 / ROAS), which the next step still shows. */
  onRoasTarget: (acos: number) => void;
}) {
  const set = <K extends keyof GoalValue>(k: K, v: GoalValue[K]) => onChange({ ...value, [k]: v });
  const [campaigns, setCampaigns] = useState<Array<{ value: string; label: string }>>([]);

  useEffect(() => {
    if (!marketplaceId) return;
    let live = true;
    void httpClient.get<any>("advertising/get-all-campaigns", { marketplace_id: marketplaceId }, true).then((res) => {
      if (!live || !res.status) return;
      const body = (res.data as any)?.data ?? res.data;
      const list: any[] = Array.isArray(body) ? body : (body?.records ?? []);
      setCampaigns(list.filter((c) => c?.campaign_id).map((c) => ({ value: String(c.campaign_id), label: String(c.campaign_name ?? c.campaign_id) })));
    });
    return () => { live = false; };
  }, [marketplaceId]);

  const overrideAsins = useMemo(() => value.product_overrides.map((o) => o.asin), [value.product_overrides]);
  const setOverrideAsins = (asins: string[]) => {
    const keep = new Map(value.product_overrides.map((o) => [o.asin, o]));
    set("product_overrides", asins.map((a) => keep.get(a) ?? { asin: a, target_acos: null, bid_ceiling: null, priority: null, clear_stock: false }));
  };
  const patchOverride = (asin: string, patch: Partial<ProductOverride>) =>
    set("product_overrides", value.product_overrides.map((o) => (o.asin === asin ? { ...o, ...patch } : o)));

  const unit = value.goal_type === "ROAS" ? "x" : "%";

  return (
    <>
      <Label hint="This decides everything else Autopilot does.">What is your goal?</Label>
      <Select
        className="w-100 mb-2" size="large" value={value.goal_type}
        onChange={(t: GoalType) => onChange({ ...value, goal_type: t, goal_value: null })}
        options={GOALS.map((g) => ({ value: g.key, label: g.title }))}
      />
      <div className="text-muted fs-7 mb-4">{GOALS.find((g) => g.key === value.goal_type)?.hint}</div>

      {(value.goal_type === "ROAS" || value.goal_type === "TACOS" || value.goal_type === "SALES_GROWTH") && (
        <div className="mb-4">
          <Label hint={value.goal_type === "SALES_GROWTH" ? "Sales growth a month you are aiming for." : undefined}>
            {value.goal_type === "ROAS" ? "ROAS goal" : value.goal_type === "TACOS" ? "TACoS goal" : "Growth goal"}
          </Label>
          <InputNumber
            min={0.1} max={value.goal_type === "ROAS" ? 100 : 1000} step={value.goal_type === "ROAS" ? 0.5 : 1} addonAfter={unit}
            value={value.goal_value} style={{ width: 180 }}
            onChange={(v) => {
              const n = v == null ? null : Number(v);
              set("goal_value", n);
              if (value.goal_type === "ROAS" && n && n > 0) onRoasTarget(Math.round((100 / n) * 10) / 10);
            }}
          />
          {value.goal_type === "ROAS" && value.goal_value ? <div className="text-muted fs-8 mt-1">That is about {Math.round((100 / value.goal_value) * 10) / 10}% ACoS.</div> : null}
          {value.goal_type === "TACOS" && <div className="text-muted fs-8 mt-1">The ACoS target then moves with your total sales; total sales come from your orders report.</div>}
        </div>
      )}
      {value.goal_type === "SALES_GROWTH" && (
        <div className="mb-4">
          <Label hint="Leave empty to use 90% of your break-even ACoS.">Highest ACoS you accept while growing</Label>
          <InputNumber min={1} max={1000} addonAfter="%" value={value.growth_max_acos} style={{ width: 180 }} onChange={(v) => set("growth_max_acos", v == null ? null : Number(v))} />
        </div>
      )}
      {value.goal_type === "CLEAR_STOCK" && (
        <div className="text-muted fs-7 mb-4">Mark the products to clear under "Product rules" below. They are worked to your break-even ACoS; the rest keep the normal target.</div>
      )}

      <div className="mb-4">
        <Label hint={'For example "client wants more sales" or "defensive, keep ACoS tight". The AI reads this.'}>Notes for the AI</Label>
        <Input.TextArea rows={2} maxLength={1000} value={value.client_notes} onChange={(e) => set("client_notes", e.target.value)} />
      </div>

      <Collapse
        size="small"
        items={[{
          key: "rules",
          label: "Rules and events (optional)",
          children: (
            <>
              <div className="mb-4">
                <Label hint="Autopilot never scales them and never proposes a campaign for them.">Products not to advertise</Label>
                <ProductMultiSelect products={products} loading={productsLoading} value={value.do_not_advertise} onChange={(x) => set("do_not_advertise", x)} />
              </div>
              <div className="mb-4">
                <Label hint="Autopilot leaves these campaigns exactly as they are.">Campaigns not to touch</Label>
                <Select
                  mode="multiple" className="w-100" showSearch optionFilterProp="label" placeholder="Pick campaigns"
                  value={value.protected_campaigns} onChange={(x: string[]) => set("protected_campaigns", x)} options={campaigns}
                />
              </div>
              <div className="mb-4">
                <Label hint={`Its own target ACoS, its own highest bid (${currencySign}), priority, or marked for clearing.`}>Product rules</Label>
                <ProductMultiSelect products={products} loading={productsLoading} value={overrideAsins} onChange={setOverrideAsins} placeholder="Pick products to give their own rule" />
                {!!value.product_overrides.length && (
                  <Table<ProductOverride>
                    className="mt-2" size="small" rowKey="asin" pagination={false} dataSource={value.product_overrides}
                    columns={[
                      { title: "Product", dataIndex: "asin" },
                      { title: "Target ACoS", render: (_, o) => <InputNumber min={1} max={1000} addonAfter="%" style={{ width: 120 }} value={o.target_acos ?? null} onChange={(v) => patchOverride(o.asin, { target_acos: v == null ? null : Number(v) })} /> },
                      { title: "Highest bid", render: (_, o) => <InputNumber min={0.01} step={0.05} style={{ width: 110 }} value={o.bid_ceiling ?? null} onChange={(v) => patchOverride(o.asin, { bid_ceiling: v == null ? null : Number(v) })} /> },
                      {
                        title: "Priority",
                        render: (_, o) => (
                          <Select style={{ width: 110 }} value={o.priority ?? "NORMAL"} onChange={(p) => patchOverride(o.asin, { priority: p })}
                            options={[{ value: "HIGH", label: "High" }, { value: "NORMAL", label: "Normal" }, { value: "LOW", label: "Low" }]} />
                        ),
                      },
                      ...(value.goal_type === "CLEAR_STOCK" ? [{
                        title: "Clear", render: (_: unknown, o: ProductOverride) => <Checkbox checked={!!o.clear_stock} onChange={(e) => patchOverride(o.asin, { clear_stock: e.target.checked })} />,
                      }] : []),
                    ]}
                  />
                )}
              </div>
              <div className="mb-4">
                <Label hint="Prime Day, BFCM, your own peak season. The AI will not cut a campaign that carries an event for last month's numbers.">Events in the next 30 days</Label>
                {value.upcoming_events.map((e, i) => (
                  <div key={i} className="d-flex gap-2 mb-2">
                    <Input placeholder="Name" style={{ maxWidth: 200 }} value={e.name}
                      onChange={(x) => set("upcoming_events", value.upcoming_events.map((y, j) => (j === i ? { ...y, name: x.target.value } : y)))} />
                    <DatePicker.RangePicker
                      value={e.start && e.end ? [dayjs(e.start), dayjs(e.end)] : null}
                      onChange={(r) => set("upcoming_events", value.upcoming_events.map((y, j) => (j === i ? { ...y, start: r?.[0]?.format("YYYY-MM-DD") ?? "", end: r?.[1]?.format("YYYY-MM-DD") ?? "" } : y)))}
                    />
                    <Button onClick={() => set("upcoming_events", value.upcoming_events.filter((_, j) => j !== i))}>Remove</Button>
                  </div>
                ))}
                <Button size="small" onClick={() => set("upcoming_events", [...value.upcoming_events, { name: "", start: "", end: "" }])}>Add event</Button>
              </div>
              <div className="d-flex flex-wrap gap-5">
                <div>
                  <Label hint="After you or another tool change a campaign, Autopilot leaves it alone this long.">Hands off after an outside change</Label>
                  <InputNumber min={0} max={14} addonAfter="days" value={value.lock_days} onChange={(v) => set("lock_days", v == null ? 3 : Number(v))} />
                </div>
                <div>
                  <Label hint="When the goal is met and budget is left, total spend may rise this much a month.">Growth step</Label>
                  <InputNumber min={0} max={50} addonAfter="%" value={value.growth_step_pct} onChange={(v) => set("growth_step_pct", v == null ? 10 : Number(v))} />
                </div>
              </div>
            </>
          ),
        }, {
          key: "levers",
          label: "More than bids: budgets, placements, new campaigns (optional)",
          children: (
            <>
              <div className="text-muted fs-7 mb-3">
                Off by default. Each change still has to pass Autopilot's checks (your goal, the monthly budget, the largest step below),
                and a new campaign is never created without your OK in the plan.
              </div>
              <div className="d-flex align-items-start gap-3 mb-3">
                <Switch checked={value.allow_budget_changes} onChange={(v) => set("allow_budget_changes", v)} className="mt-1" />
                <div>
                  <div className="fw-semibold">Change daily budgets</div>
                  <div className="text-muted fs-8">Raise winners that run out of budget, lower ones far over target. While a monthly budget is set, the monthly pacer looks after budgets instead.</div>
                  {value.allow_budget_changes && (
                    <InputNumber className="mt-2" min={1} max={100} addonBefore="Largest step" addonAfter="%" value={value.max_budget_step_pct}
                      onChange={(v) => set("max_budget_step_pct", v == null ? 20 : Number(v))} />
                  )}
                </div>
              </div>
              <div className="d-flex align-items-start gap-3 mb-3">
                <Switch checked={value.allow_placement_changes} onChange={(v) => set("allow_placement_changes", v)} className="mt-1" />
                <div>
                  <div className="fw-semibold">Change placement modifiers</div>
                  <div className="text-muted fs-8">Top of search, rest of search and product pages, on Sponsored Products campaigns with enough clicks. This also lets each AI check move the Top of search boost. Off: Bid Bison never changes your placements.</div>
                  {value.allow_placement_changes && (
                    <InputNumber className="mt-2" min={1} max={100} addonBefore="Largest step" addonAfter="points" value={value.max_placement_step_pct}
                      onChange={(v) => set("max_placement_step_pct", v == null ? 20 : Number(v))} />
                  )}
                </div>
              </div>
              <div className="d-flex align-items-start gap-3">
                <Switch checked={value.allow_new_campaigns} onChange={(v) => set("allow_new_campaigns", v)} className="mt-1" />
                <div>
                  <div className="fw-semibold">Propose new campaigns</div>
                  <div className="text-muted fs-8">For products in stock with no campaign, and for search terms that sell in automatic campaigns but have no manual campaign. You approve each one.</div>
                  {value.allow_new_campaigns && (
                    <InputNumber className="mt-2" min={0.01} addonBefore="Daily budget up to" addonAfter={currencySign} placeholder="Your usual budget"
                      value={value.new_campaign_daily_budget} onChange={(v) => set("new_campaign_daily_budget", v == null ? null : Number(v))} />
                  )}
                </div>
              </div>
            </>
          ),
        }]}
      />
    </>
  );
}

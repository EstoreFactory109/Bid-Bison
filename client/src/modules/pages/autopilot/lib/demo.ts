/**
 * Autopilot's demo fixtures.
 *
 * Registered with the app-wide demo gate in `core/demo/demo-mode.ts`, which answers every
 * request from here when the address carries `?demo=…` and lets nothing reach the network.
 * This file holds DATA and the paths it answers; it does no transport of its own — an
 * earlier version exported its own apiGet/apiPost wrappers for components to import instead
 * of httpClient, which only worked as long as every author remembered to use them.
 *
 * SCENARIOS. `full` is a mature account with four weeks of history. `new` is the one that
 * actually needs looking at: connected, switched on, and with nothing to show yet — which is
 * what a real seller stares at for their first week, and the state most likely to ship
 * without anyone having seen it.
 *
 * The numbers are deliberately specific rather than round. A screen full of 100s and 1,000s
 * hides exactly what this is for: column widths, thousands separators, and a percentage that
 * needs a sign in front of it.
 */

import { registerDemo, demoOk, type DemoRequest } from "../../../../core/demo/demo-mode";

const nowSec = Math.floor(Date.now() / 1000);
const daysAgo = (n: number): number => nowSec - n * 86_400;

/** Monday of the week containing `ymd`, as the server computes it. */
function weekStartOf(d: Date): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
  return x.toISOString().slice(0, 10);
}
const addDays = (ymd: string, n: number): string => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const THIS_WEEK = weekStartOf(new Date());

const SETTINGS = {
  marketplace_id: "ATVPDKIKX0DER",
  mode: "auto",
  target_acos: 28,
  break_even_acos: 42,
  bid_floor: 0.22,
  bid_ceiling: 2.4,
  aggressiveness: "balanced",
  harvesting_enabled: true,
  harvest_min_clicks: 12,
  harvest_max_acos_multiple: 1.1,
  negation_enabled: true,
  negation_min_clicks_no_sale: 18,
  negation_match_type: "NEGATIVE_EXACT",
  dayparting_enabled: true,
  last_planned_at: daysAgo(2),
  paused_at: null,
  paused_reason: null,
  platform_enabled: true,
  min_bid: 0.02,
  bid_decimals: 2,
  bid_currency: "$",
  plan_weekday_label: "Monday",
  included_asins: [],
  monthly_budget_cap: 6000,
  stock_rule: { id: 402, name: "Stock guard (by Bid Bison AI)", owned: true, rule_status: "ACTIVE", pause_below_days: 7, resume_at_days: 10 },
};

const AUTOMATION = {
  harvest: { id: 418, status: "ACTIVE", applied: 147, harvested: 61, blocked: 86, previewed: 0, lastRun: daysAgo(1) },
  stock: { id: 402, status: "ACTIVE", pauseBelowDays: 14, resumeAtDays: 21 },
  strategies: { active: 4 },
};

const PLANS = [
  {
    id: 912, status: "staged", source: "ai", trigger: "manual", error: null, rejections: "[]",
    created_at: daysAgo(0) - 3_600, assignment_count: 87,
    summary: "Scaled 14 campaigns that are converting under target, pulled back 23 that have drifted above it, and left 9 alone pending more clicks.",
    harvest_enabled: true, harvest_min_clicks: 12, harvest_acos_multiple: 1.1, harvest_campaigns: 34,
    negation_enabled: true, negation_min_clicks: 18, negation_match_type: "NEGATIVE_EXACT",
  },
  {
    id: 908, status: "applied", source: "ai", trigger: "weekly", error: null,
    rejections: '[{"code":"CHURN_GUARD"},{"code":"AD_TYPE_MISMATCH"},{"code":"CHURN_GUARD"}]',
    created_at: daysAgo(2), assignment_count: 84,
    summary: "Held most of the account steady and moved 11 strong performers onto Scale Winners.",
    harvest_enabled: true, harvest_min_clicks: 12, harvest_acos_multiple: 1.1, harvest_campaigns: 31,
    negation_enabled: true, negation_min_clicks: 18, negation_match_type: "NEGATIVE_EXACT",
  },
  {
    id: 901, status: "superseded", source: "rule_based", trigger: "manual", error: null, rejections: "[]",
    created_at: daysAgo(9), assignment_count: 79,
    summary: null,
    harvest_enabled: true, harvest_min_clicks: 10, harvest_acos_multiple: 1, harvest_campaigns: 28,
    negation_enabled: false, negation_min_clicks: null, negation_match_type: null,
  },
  {
    id: 894, status: "failed", source: "rule_based", trigger: "weekly",
    error: "The AI planner was unavailable and the fallback found no campaign with enough data.",
    rejections: "[]", created_at: daysAgo(16), assignment_count: null, summary: null,
    harvest_enabled: null, harvest_min_clicks: null, harvest_acos_multiple: null, harvest_campaigns: null,
    negation_enabled: null, negation_min_clicks: null, negation_match_type: null,
  },
];

/** Four weeks of history per feature, so the pager has something to page through. */
function historyWeeks(feature: string): any[] {
  const week = (back: number, rows: any[]) => ({
    week_start: addDays(THIS_WEEK, -7 * back),
    week_end: addDays(THIS_WEEK, -7 * back + 6),
    rows,
  });

  const row = (id: number, scope: number, name: string, over: Record<string, unknown>) => ({
    id, feature, week_start: addDays(THIS_WEEK, 0), scope_id: scope, scope_name: name,
    changes_applied: 0, changes_failed: 0, entities_touched: 0,
    bid_increases: 0, bid_decreases: 0, avg_bid_change_pct: null, budget_changes: 0,
    keywords_added: 0, keywords_negated: 0, entities_paused: 0, entities_enabled: 0,
    undone_at: null, undone_entities: 0, ...over,
  });

  if (feature === "bid") {
    return [
      week(0, [
        row(1, 771, "Scale Winners, Pour Fuel on What Works (by Bid Bison AI)", {
          changes_applied: 368, entities_touched: 289, bid_increases: 312, bid_decreases: 49,
          budget_changes: 7, avg_bid_change_pct: 11.4,
        }),
        row(2, 772, "Reduce ACoS, Rein In the Bleeders (by Bid Bison AI)", {
          changes_applied: 341, changes_failed: 12, entities_touched: 298,
          bid_increases: 0, bid_decreases: 341, avg_bid_change_pct: -13.8,
        }),
        row(3, 605, "Soft-top summer push, my own rule", {
          changes_applied: 146, entities_touched: 131, bid_decreases: 146,
          avg_bid_change_pct: -9.2, undone_at: daysAgo(1), undone_entities: 131,
        }),
      ]),
      week(1, [
        row(4, 771, "Scale Winners, Pour Fuel on What Works (by Bid Bison AI)", {
          changes_applied: 294, entities_touched: 241, bid_increases: 277, bid_decreases: 17,
          avg_bid_change_pct: 9.6,
        }),
        row(5, 772, "Reduce ACoS, Rein In the Bleeders (by Bid Bison AI)", {
          changes_applied: 188, entities_touched: 170, bid_decreases: 188, avg_bid_change_pct: -16.1,
        }),
      ]),
      week(2, [
        row(6, 771, "Scale Winners, Pour Fuel on What Works (by Bid Bison AI)", {
          changes_applied: 412, entities_touched: 337, bid_increases: 365, bid_decreases: 47,
          budget_changes: 3, avg_bid_change_pct: 12.8,
        }),
      ]),
      week(3, [
        row(7, 771, "Scale Winners, Pour Fuel on What Works (by Bid Bison AI)", {
          changes_applied: 58, entities_touched: 51, bid_increases: 58, avg_bid_change_pct: 7.1,
        }),
      ]),
    ];
  }

  if (feature === "dayparting") {
    return [
      week(0, [
        row(11, 23, "Jeep Soft Tops, SP Exact", {
          changes_applied: 5488, entities_touched: 392, bid_increases: 2744, bid_decreases: 2744,
          avg_bid_change_pct: -0.4,
        }),
        row(12, 24, "Racks, SP Broad", {
          changes_applied: 3920, entities_touched: 280, bid_increases: 1960, bid_decreases: 1960,
          avg_bid_change_pct: -0.2,
        }),
      ]),
      week(1, [
        row(13, 23, "Jeep Soft Tops, SP Exact", {
          changes_applied: 5460, entities_touched: 390, bid_increases: 2730, bid_decreases: 2730,
          avg_bid_change_pct: -0.4,
        }),
      ]),
    ];
  }

  if (feature === "harvesting") {
    return [
      week(0, [
        row(21, 418, "Keyword harvesting (by Bid Bison AI)", {
          changes_applied: 63, entities_touched: 63, keywords_added: 41, keywords_negated: 22,
        }),
      ]),
      week(1, [
        row(22, 418, "Keyword harvesting (by Bid Bison AI)", {
          changes_applied: 38, entities_touched: 38, keywords_added: 19, keywords_negated: 19,
        }),
      ]),
      week(2, [
        row(23, 418, "Keyword harvesting (by Bid Bison AI)", {
          changes_applied: 46, changes_failed: 4, entities_touched: 46,
          keywords_added: 31, keywords_negated: 15,
        }),
      ]),
    ];
  }

  // stock
  return [
    week(0, [
      row(31, 402, "Stock guard (by Bid Bison AI)", {
        changes_applied: 9, entities_touched: 9, entities_paused: 6, entities_enabled: 3,
      }),
    ]),
    week(2, [
      row(32, 402, "Stock guard (by Bid Bison AI)", {
        changes_applied: 4, entities_touched: 4, entities_paused: 4,
      }),
    ]),
  ];
}

/** One plan in full, for the Review dialog: the same shape getPlanById returns. */
const PLAN_DETAIL = {
  ...PLANS[0],
  marketplace_id: "ATVPDKIKX0DER",
  applied_master_ids: [771, 772],
  superseded_master_ids: [766],
  model: "gpt-4o-mini",
  input_tokens: 8412,
  output_tokens: 1967,
  staged_at: daysAgo(0) - 3_500,
  applied_at: null,
  validated_plan: JSON.stringify({
    summary: PLANS[0]!.summary,
    assignments: [
      { campaignId: "c-4471", presetKey: "scale_winners", confidence: "high", source: "ai",
        reason: "ACoS 19% against a 28% target across 41 orders, room to buy more of this." },
      { campaignId: "c-4478", presetKey: "reduce_acos", confidence: "high", source: "ai",
        reason: "ACoS 46% and climbing for three weeks; spend is outrunning the sales." },
      { campaignId: "c-4502", presetKey: "maintain_acos", confidence: "medium", source: "ai",
        reason: "Sitting within a point of target. Nothing to fix." },
      { campaignId: "c-4510", presetKey: "new_launch", confidence: "medium", source: "rule_based",
        reason: "31 days old with 6 orders, still gathering data." },
    ],
    harvesting: { enabled: true, campaignIds: ["c-4471", "c-4502"], minClicks: 12, maxAcosMultiple: 1.1 },
    negation: { enabled: true, minClicksNoSale: 18, matchType: "NEGATIVE_EXACT" },
    notes: ["Nine campaigns were left alone, too few clicks this window to tell anything from."],
  }),
  rejections: PLANS[0]!.rejections,
};

/** Dry-run rows for the Review dialog's preview table. */
const DRY_RUN_ROWS = [
  { id: 1, campaign_name: "Jeep Soft Tops, SP Exact", keyword_text: "jeep soft top", match_type: "EXACT", old_bid: 0.31, new_bid: 0.36, display_change_text: "G1 Lots of room, push hard: +15%", status: "dry_run" },
  { id: 2, campaign_name: "Jeep Soft Tops, SP Exact", keyword_text: "jk soft top replacement", match_type: "PHRASE", old_bid: 0.95, new_bid: 1.01, display_change_text: "G2 Some room, push gently: +6%", status: "dry_run" },
  { id: 3, campaign_name: "Racks, SP Broad", keyword_text: "wrangler roof rack", match_type: "BROAD", old_bid: 0.78, new_bid: 0.90, display_change_text: "G1 Lots of room, push hard: +15%", status: "dry_run" },
  { id: 4, campaign_name: "Summer Tops, SP Exact", keyword_text: "bikini top jeep", match_type: "EXACT", old_bid: 0.25, new_bid: 0.22, display_change_text: "G3 Trim laggards: -12%", status: "dry_run" },
];

const UNDO_REASON: Record<string, string | null> = {
  bid: null,
  dayparting: null,
  harvesting:
    "Harvesting adds keywords and negatives rather than changing a value, so there is nothing to restore. Pause or remove them on the Keyword Harvesting page.",
  stock:
    "Stock rules pause ads while a product is running out and bring them back on their own once it is restocked. Switch the rule off to stop that.",
};

const UNDO_PREVIEW = {
  feature: "bid",
  week_start: THIS_WEEK,
  scope_id: 771,
  scope_name: "Scale Winners, Pour Fuel on What Works (by Bid Bison AI)",
  currency: "$",
  supported: true,
  unavailable_reason: null,
  restorable: 238,
  unrestorable: 9,
  already_original: 4,
  sample: [
    { label: "jeep soft top", campaign_name: "Jeep Soft Tops, SP Exact", current: "$0.52", original: "$0.31" },
    { label: "wrangler roof rack", campaign_name: "Racks, SP Broad", current: "$1.14", original: "$0.78" },
    { label: "jk soft top replacement", campaign_name: "Jeep Soft Tops, SP Phrase", current: "$0.89", original: "$0.95" },
    { label: "bikini top jeep", campaign_name: "Summer Tops, SP Exact", current: "$0.41", original: "$0.25" },
    { label: "tj soft top black", campaign_name: "Jeep Soft Tops, SP Broad", current: "$0.67", original: "$0.44" },
  ],
};

const PERFORMANCE = {
  available: true,
  automation_started_on: new Date(nowSec * 1000 - 62 * 86_400_000).toISOString().slice(0, 10),
  days_compared: 62,
  before: { spend: 14340.18, sales: 41206.44, orders: 712, clicks: 18944, acos: 34.8, roas: 2.87 },
  after:  { spend: 14331.07, sales: 52884.91, orders: 918, clicks: 19106, acos: 27.1, roas: 3.69 },
  change: { acos: -22.1, spend: -0.1, sales: 28.3, roas: 28.6 },
};

const dayLabel = (daysAgo: number): string =>
  new Date((nowSec - daysAgo * 86_400) * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** The shape httpClient hands back, so callers need no special case. */
const ok = (payload: unknown) => ({ status: true as const, data: { data: payload }, message: "" });

/**
 * Routes one GET to its demo payload.
 *
 * Matched on the path prefix rather than an exact string, because two of these carry an id
 * in the middle and one carries a query the caller built. An unmatched path returns an empty
 * success rather than throwing: a demo that breaks the page it is demonstrating is worse
 * than one with a gap in it.
 */
function demoGet(path: string, params?: Record<string, unknown>): ReturnType<typeof ok> {
  if (path === "autopilot/settings") return ok(SETTINGS);
  if (path === "autopilot/automation") return ok(AUTOMATION);
  if (path === "autopilot/plans") return ok({ rows: PLANS, total: PLANS.length });

  if (path === "autopilot/history/performance") return ok(PERFORMANCE);

  if (path === "autopilot/history") {
    const feature = String(params?.["feature"] ?? "bid");
    const page = Math.max(1, Number(params?.["page"] ?? 1) || 1);
    const all = historyWeeks(feature);
    return ok({
      weeks: all.slice(page - 1, page),
      total_weeks: all.length,
      page,
      undo_unavailable_reason: UNDO_REASON[feature] ?? null,
      dayparting_undo_stops_schedule: false,
    });
  }

  if (/^autopilot\/history\/\d+\/undo-preview$/.test(path)) {
    return ok({ ...UNDO_PREVIEW, dayparting_undo_stops_schedule: false });
  }

  if (/^autopilot\/plans\/\d+$/.test(path)) return ok(PLAN_DETAIL);

  // The Review dialog reads its preview rows through the ordinary rule-log endpoint, so the
  // demo has to answer that one too or the dialog polls a real account and finds nothing.
  if (path === "rule-management/get-applied-rule-logs") {
    return ok({ records: DRY_RUN_ROWS, pagination: { totalCount: DRY_RUN_ROWS.length } });
  }

  return ok(null);
}

// ── registration ─────────────────────────────────────────────────────────────

/**
 * `new` answers a handful of paths with an untouched account and declines the rest, so the
 * gate's own "no sample data" message never appears for a screen that simply has nothing in
 * it yet — an empty history is a state, not a missing fixture.
 */
const NEW_SETTINGS = {
  ...SETTINGS,
  mode: "off",
  last_planned_at: null,
  harvest_min_clicks: null,
  harvest_max_acos_multiple: null,
  negation_min_clicks_no_sale: null,
  target_acos: null,
  break_even_acos: null,
  bid_floor: null,
  bid_ceiling: null,
  included_asins: [],
  monthly_budget_cap: null,
};

const NEW_AUTOMATION = { harvest: null, stock: null, strategies: { active: 0 } };

function answer(req: DemoRequest) {
  const fresh = req.scenario !== "full";

  if (req.path === "autopilot/settings") return demoOk(fresh ? NEW_SETTINGS : SETTINGS);
  if (req.path === "autopilot/automation") return demoOk(fresh ? NEW_AUTOMATION : AUTOMATION);
  if (req.path === "autopilot/plans") {
    return demoOk(fresh ? { rows: [], total: 0 } : { rows: PLANS, total: PLANS.length });
  }

  if (req.path === "autopilot/history/performance") {
    return demoOk(
      fresh
        ? { available: false, reason: "Automation has not changed anything yet, so there is nothing to compare." }
        : PERFORMANCE,
    );
  }

  if (req.path === "autopilot/history") {
    const feature = String(req.params?.["feature"] ?? "bid");
    const page = Math.max(1, Number(req.params?.["page"] ?? 1) || 1);
    const all = fresh ? [] : historyWeeks(feature);
    return demoOk({
      weeks: all.slice(page - 1, page),
      total_weeks: all.length,
      page,
      undo_unavailable_reason: UNDO_REASON[feature] ?? null,
      dayparting_undo_stops_schedule: false,
    });
  }

  if (/^autopilot\/history\/\d+\/undo-preview$/.test(req.path)) {
    return demoOk({ ...UNDO_PREVIEW, dayparting_undo_stops_schedule: false });
  }

  if (/^autopilot\/plans\/\d+$/.test(req.path)) return demoOk(PLAN_DETAIL);

  // The Review dialog reads its preview rows through the ordinary rule-log endpoint, so the
  // fixtures have to answer that one too or the dialog polls and finds nothing.
  if (req.path === "rule-management/get-applied-rule-logs") {
    return demoOk({ records: fresh ? [] : DRY_RUN_ROWS, pagination: { totalCount: fresh ? 0 : DRY_RUN_ROWS.length } });
  }

  // ── the redesigned page: status, KPIs, outcomes, timeline, monthly budget ──
  if (req.path === "autopilot/status") {
    return demoOk(fresh
      ? { state: "off", tone: "grey", title: "Autopilot is off.", detail: "Follow the 3 steps below to start it.", plan_id: null, changes_so_far: 0, data_progress: null }
      : { state: "running", tone: "green", title: "Autopilot is running.",
          detail: `Last checked ${dayLabel(2)}. Next check ${dayLabel(-5)}. 1,284 changes so far.`,
          plan_id: 41, changes_so_far: 1284, data_progress: null });
  }
  if (req.path === "autopilot/kpis") {
    const zero = { spend: 0, sales: 0, orders: 0, acos: null, roas: null };
    return demoOk(fresh
      ? { currency: "$", target_acos: null, monthly_budget_cap: null, this_month: zero, last_30: zero, prev_30: zero }
      : {
          currency: "$", target_acos: 28, monthly_budget_cap: 6000,
          this_month: { spend: 2384.1, sales: 9120.4, orders: 301, acos: 26.1, roas: 3.83 },
          last_30: { spend: 5602.4, sales: 21480.9, orders: 712, acos: 26.1, roas: 3.83 },
          prev_30: { spend: 5710.2, sales: 17208.3, orders: 588, acos: 33.2, roas: 3.01 },
          data_through: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
        });
  }
  if (req.path === "autopilot/budget") {
    return demoOk(fresh
      ? { enabled: false, live: false, cap: null, currency: "$", pace: null, managed_campaigns: 0 }
      : { enabled: true, live: false, cap: 6000, currency: "$", managed_campaigns: 38,
          pace: { spent: 2384.1, remaining: 3315.9, daysLeft: 19, allowedToday: 174.52, status: "on_track" } });
  }
  if (req.path === "autopilot/outcomes") {
    return demoOk(fresh
      ? { currency: "$", wasted_spend_stopped: { amount: 0, terms: 0 }, keywords_found: { count: 0, sales_since: 0, orders_since: 0 },
          bids: { lowered: 0, raised: 0, avg_cut_pct: null }, performance: { available: false, reason: "Automation has not changed anything yet." } }
      : { currency: "$", wasted_spend_stopped: { amount: 1240.35, terms: 86 }, keywords_found: { count: 47, sales_since: 6210.4, orders_since: 203 },
          bids: { lowered: 412, raised: 233, avg_cut_pct: 14 }, performance: PERFORMANCE });
  }
  if (req.path === "autopilot/timeline") {
    const at = (daysAgo: number, h: number) => nowSec - daysAgo * 86_400 - h * 3600;
    return demoOk(fresh ? [] : [
      { at: at(0, 2), kind: "budget_paced", plan_id: null, message: "Practice run, nothing was changed: Spent $2,384.10 of $6,000.00 this month. On track. Today's budget is $174.52, shared across 38 campaign(s)." },
      { at: at(1, 5), kind: "changes", plan_id: null, message: "Bid Bison raised 22 bids, lowered 41 bids, blocked 6 search terms." },
      { at: at(2, 3), kind: "applied", plan_id: 41, message: "Autopilot started 4 strategy(ies) on 38 campaign(s). Bid changes begin with the next AI check (every 48 hours)." },
      { at: at(2, 4), kind: "plan_ready", plan_id: 41, message: "Autopilot made a plan for 38 campaign(s)." },
      { at: at(3, 6), kind: "changes", plan_id: null, message: "Bid Bison raised 18 bids, lowered 37 bids, added 5 keywords." },
      { at: at(9, 1), kind: "settings_changed", plan_id: null, message: "You changed Autopilot: monthly budget 6000." },
      { at: at(12, 2), kind: "waiting_for_data", plan_id: null, message: "Autopilot is on and waiting for your Amazon data. It will try again every few hours." },
      { at: at(12, 3), kind: "started", plan_id: null, message: "You started Autopilot (Ask me first, target ACoS 28%, all products)." },
    ]);
  }

  return undefined;
}

registerDemo("autopilot", [
  {
    // Everything under /autopilot, plus the one shared endpoint the Review dialog borrows.
    match: /^(autopilot\/|rule-management\/get-applied-rule-logs$)/,
    methods: ["get"],
    handler: answer,
  },
]);

/** The marketplace the demo pretends to be on, when the account has none to offer. */
export const DEMO_MARKETPLACE = {
  marketplace_id: "ATVPDKIKX0DER",
  marketplace: "Amazon.com",
  country: "United States",
};

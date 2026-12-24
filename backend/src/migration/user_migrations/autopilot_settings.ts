import {
  bigint,
  float,
  int,
  mysqlTable,
  text,
  tinyint,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * Per-marketplace Autopilot configuration — the three numbers a seller supplies plus the
 * guardrails the planner must respect.
 *
 * UNITS (the single most likely source of a 100x bug, so it is stated here and repeated
 * in every consumer):
 *   - `target_acos` and `break_even_acos` are PERCENT. 30 means 30%, not 0.30.
 *     This matches the engine: rule-evaluation.worker.ts computes acos as
 *     (SUM(cost) / SUM(sales14d)) * 100, and the client renders `${target_acos}%`.
 *   - `bid_floor` and `bid_ceiling` are CURRENCY, in the marketplace's own currency.
 *
 * `mode` drives everything:
 *   'off'     — no planning, no writes. The weekly sweep short-circuits on this.
 *   'suggest' — a plan is generated and staged INACTIVE for the seller to review.
 *   'auto'    — a plan is generated, staged, run past the spend circuit breaker, activated.
 *
 * `paused_at` is the kill switch and is checked independently of `mode`, so a circuit-breaker
 * trip can stop an account without destroying the seller's chosen configuration.
 *
 * One row per marketplace, enforced by the unique index. Deliberately NOT keyed on
 * profile_id as well: nothing in Phase 1 reads it, and a composite unique over a nullable
 * column silently permits duplicate rows that the upsert would then fan out over.
 *
 * `max_bid_change_pct` is stored but NOT enforced anywhere: preset tiers carry fixed
 * percentages and no code path consults a per-user cap. The column exists so enforcing it
 * later needs no migration; it must not be surfaced as a control until something reads it.
 */
export const autopilotSettings = mysqlTable(
  'autopilot_settings',
  {
    id:                  int('id').primaryKey().autoincrement(),
    marketplace_id:      varchar('marketplace_id', { length: 50 }).notNull(),
    // 'off' | 'suggest' | 'auto'
    mode:                varchar('mode', { length: 16 }).default('off'),
    // PERCENT — see the units note above.
    target_acos:         float('target_acos'),
    // PERCENT. Required only by the `liquidate` preset; null otherwise.
    break_even_acos:     float('break_even_acos'),
    // CURRENCY. Defaults mirror PRESET_DEFAULT_BID_FLOOR / _CEILING in config/rule-presets.ts.
    bid_floor:           float('bid_floor').default(0.2),
    bid_ceiling:         float('bid_ceiling').default(2.5),
    // 'conservative' | 'balanced' | 'aggressive' — steers the planner, never a hard bound.
    aggressiveness:      varchar('aggressiveness', { length: 16 }).default('balanced'),
    // Hard cap on how many campaigns one plan may touch.
    // A safety valve against a runaway plan, NOT a coverage limit. It was 200, which on a
    // large account silently truncated the plan below the number of live campaigns — and
    // Autopilot is meant to cover all of them.
    max_actions_per_run: int('max_actions_per_run').default(10000),
    // Stored, not enforced. See the note above before wiring a UI control to this.
    max_bid_change_pct:  float('max_bid_change_pct').default(25),
    // JSON array of campaign_id the planner must never assign a strategy to.
    excluded_campaigns:  text('excluded_campaigns'),
    harvesting_enabled:  tinyint('harvesting_enabled').default(1),
    negation_enabled:    tinyint('negation_enabled').default(1),
    // The seller's own harvesting and negation thresholds, captured at onboarding.
    //
    // These used to exist only inside a generated plan, where the model proposed them and
    // the guard clamped them into range — so a seller who stated what they wanted had
    // nowhere to put it, and the figure changed every week. When set here they are the
    // seller's instruction and the plan is built to match them.
    harvest_min_clicks:         int('harvest_min_clicks'),
    harvest_max_acos_multiple:  float('harvest_max_acos_multiple'),
    negation_min_clicks_no_sale: int('negation_min_clicks_no_sale'),
    negation_match_type:        varchar('negation_match_type', { length: 32 }),
    // Day-parting autopilot. Needs Amazon Marketing Stream hourly data (ams_* tables) —
    // Amazon's day-granular reports cannot supply an hourly pattern.
    dayparting_enabled:  tinyint('dayparting_enabled').default(0),
    // Bounds on any multiplier the day-parting autopilot writes.
    dayparting_min_mult: float('dayparting_min_mult').default(0.6),
    dayparting_max_mult: float('dayparting_max_mult').default(1.4),
    dayparting_last_planned_at: bigint('dayparting_last_planned_at', { mode: 'number' }),
    // JSON array of ASINs. Empty / null = every product. When set, Autopilot only looks after
    // the campaigns that advertise at least one of these products.
    included_asins:      text('included_asins'),
    // CURRENCY. The most the seller wants Autopilot's campaigns to spend in a calendar month.
    // Null = no cap. The budget pacer spreads it across the month (budget-pacer.service.ts).
    monthly_budget_cap:  float('monthly_budget_cap'),
    // 1 = pause the managed campaigns when the cap is reached (until the 1st). 0 (default) =
    // drop their budgets to Amazon's minimum instead, so they keep a trickle of sales.
    pause_at_cap:        tinyint('pause_at_cap').default(0),
    // The month (YYYY-MM, UTC) in which 90% of the cap was spent: AI bid raises stop for the
    // rest of it. Read by autopilotRepository.raisesStopped; a new month clears it by itself.
    budget_raises_month: varchar('budget_raises_month', { length: 7 }),
    // Spend safety check (utils/autopilot-guard.util.ts nextSafety): 'raises_stopped' or
    // 'paused', when it started, the first daily check that found the numbers clear again,
    // and what tripped it (JSON: spend_up_pct, acos, prior_acos, target_acos, reason).
    safety_state:        varchar('safety_state', { length: 16 }),
    safety_since:        bigint('safety_since', { mode: 'number' }),
    safety_clear_since:  bigint('safety_clear_since', { mode: 'number' }),
    safety_detail:       text('safety_detail'),
    // Autopilot's OWN latch. Never share the first-analysis email's latch: the two features
    // must not be able to suppress each other.
    last_planned_at:     bigint('last_planned_at', { mode: 'number' }),
    // Kill switch. Non-null means "stop", whatever `mode` says.
    paused_at:           bigint('paused_at', { mode: 'number' }),
    paused_reason:       varchar('paused_reason', { length: 255 }),
    // ── Prompt v2: the seller's goal and rules (utils/autopilot-goal.util.ts) ──
    // ACOS | ROAS | TACOS | SALES_GROWTH | CLEAR_STOCK. ACOS (default) = target_acos, as before.
    goal_type:           varchar('goal_type', { length: 16 }).default('ACOS'),
    // The goal in its own unit (ROAS 3, TACoS 12%, growth 10% a month). Null = target_acos.
    goal_value:          float('goal_value'),
    // SALES_GROWTH: the highest ACoS the seller accepts while growing (PERCENT).
    growth_max_acos:     float('growth_max_acos'),
    client_notes:        text('client_notes'),
    // JSON [{ name, start, end }] (YYYY-MM-DD).
    upcoming_events:     text('upcoming_events'),
    // JSON array of ASINs the seller does not want advertised.
    do_not_advertise:    text('do_not_advertise'),
    // JSON array of campaign ids Autopilot must leave alone.
    protected_campaigns: text('protected_campaigns'),
    // JSON [{ asin, target_acos?, bid_ceiling?, priority?, clear_stock? }].
    product_overrides:   text('product_overrides'),
    // Days a campaign stays locked after a change made outside Autopilot.
    lock_days:           int('lock_days').default(3),
    // GROW mode: how much total spend may rise in a month, %.
    growth_step_pct:     float('growth_step_pct').default(10),
    // Prompt v2 Phase 2 levers, off by default. Amazon is only changed with
    // AUTOPILOT_LEVERS_LIVE=true; new campaigns always wait for a person's click.
    allow_budget_changes:      tinyint('allow_budget_changes').default(0),
    allow_placement_changes:   tinyint('allow_placement_changes').default(0),
    allow_new_campaigns:       tinyint('allow_new_campaigns').default(0),
    max_budget_step_pct:       float('max_budget_step_pct').default(20),
    max_placement_step_pct:    float('max_placement_step_pct').default(20),
    new_campaign_daily_budget: float('new_campaign_daily_budget'),
    // JSON array of the master ids of the "Cut Wasted Spend (Autopilot)" strategies that run while an
    // Ask me first plan waits (autopilotWasteGuardService). Owned by Autopilot like a plan's strategies.
    waste_guard_ids:           text('waste_guard_ids'),
    created_at:          bigint('created_at', { mode: 'number' }),
    updated_at:          bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_autopilot_settings_marketplace').on(table.marketplace_id),
  ],
);

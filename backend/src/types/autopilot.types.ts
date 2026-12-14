/**
 * autopilot.types.ts — shared shapes for the Autopilot planner.
 *
 * UNITS, once, for everything in this file:
 *   - every ACoS figure (`targetAcos`, `breakEven`, `acos`, `acos7d`, `acos30d`) is PERCENT.
 *     30 means 30%. This matches the engine, which computes acos as
 *     (SUM(cost) / SUM(sales14d)) * 100 in rule-evaluation.worker.ts.
 *   - `bidFloor` / `bidCeiling` are CURRENCY, in the marketplace's own currency.
 *
 * Nothing here has runtime behaviour — these are interfaces only, so the guard and prompt
 * utils can stay importable without dragging in a database.
 */

import type { KpiSnapshot } from './advertising.types.js';

export type AutopilotMode = 'off' | 'suggest' | 'auto';
export type Aggressiveness = 'conservative' | 'balanced' | 'aggressive';
export type PlanTrigger = 'weekly' | 'first' | 'manual';
export type PlanSource = 'ai' | 'rule_based';
export type PlanStatus = 'pending' | 'staged' | 'applied' | 'discarded' | 'failed' | 'superseded';
export type AdType = 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';

/** The seller's goal (prompt v2). ACOS is the default and behaves as Autopilot always did. */
export type GoalType = 'ACOS' | 'ROAS' | 'TACOS' | 'SALES_GROWTH' | 'CLEAR_STOCK';
export const GOAL_TYPES: readonly GoalType[] = ['ACOS', 'ROAS', 'TACOS', 'SALES_GROWTH', 'CLEAR_STOCK'];
export type ProductPriority = 'HIGH' | 'NORMAL' | 'LOW';

/** A seller rule for one product: its own target / bid cap / priority, or marked for clearing. */
export interface ProductOverride {
  asin:         string;
  target_acos?: number | null;   // PERCENT
  bid_ceiling?: number | null;   // CURRENCY
  priority?:    ProductPriority | null;
  clear_stock?: boolean;
}

export interface UpcomingEvent { name: string; start: string; end: string }   // YYYY-MM-DD

export type GoalStatus = 'MET' | 'CLOSE' | 'MISSED';
export type BudgetStatus = 'UNDER' | 'ON_PACE' | 'OVER' | 'NO_LIMIT';
export type AccountMode = 'PROTECT' | 'HOLD' | 'GROW';
export type LockReason = 'OUTSIDE_CHANGE' | 'PROTECTED' | 'DO_NOT_ADVERTISE' | 'MEASURING';
export type ChangeResult = 'WORKED' | 'NO_DIFFERENCE' | 'WORSE' | 'MEASURING';

/** Prompt v2, account block: computed by code (utils/autopilot-goal.util.ts), read by the planner. */
export interface PlanGoalBlock {
  goalType:            GoalType;
  goalValue:           number | null;
  effectiveTargetAcos: number;
  /** Why the target fell back (no TACoS data...), or null. */
  targetNote:          string | null;
  goalActual30d:       number | null;
  goalActual7d:        number | null;
  goalStatus:          GoalStatus;
  monthlyBudget:       number | null;
  spendMtd:            number;
  daysLeft:            number;
  projectedMonthSpend: number | null;
  budgetStatus:        BudgetStatus;
  mode:                AccountMode;
  /** Store sales (orders report) and ad sales, last 30 days; TACoS %. Null = not known. */
  totalSales30d:       number | null;
  adSales30d:          number;
  tacos30d:            number | null;
  growthStepPct:       number;
  lockDays:            number;
  clientNotes:         string | null;
  upcomingEvents:      UpcomingEvent[];
  doNotAdvertise:      string[];
  /** Phase 2 levers, from the seller's switches (budget changes stay off while a monthly cap is paced). */
  allowBudgetChanges:    boolean;
  allowPlacementChanges: boolean;
  allowNewCampaigns:     boolean;
  /** Why a lever the seller switched on is off for this plan, or null. */
  leverNote?:            string | null;
  maxBudgetStepPct?:     number;
  maxPlacementStepPct?:  number;
  newCampaignDailyBudget?: number | null;
  /** Growth lists, sent only while new campaigns are allowed. */
  uncoveredProducts?:    UncoveredProduct[];
  orphanWinners?:        OrphanWinner[];
}

/** An in-stock product with no campaign at all. */
export interface UncoveredProduct { asin: string; title: string | null; stock: number; stock_days: number | null; price: number | null; sales_30d: number | null }

/** A search term or ASIN that sold in an automatic campaign with no manual campaign for its product. */
export interface OrphanWinner { term: string; is_asin: boolean; source_campaign_id: string; asin: string | null; clicks: number; orders: number; acos: number | null }

/** Prompt v2 Phase 2 outputs (checked by utils/autopilot-levers.util.ts). */
export type PlacementName = 'TOP' | 'REST' | 'PRODUCT_PAGE';
// `campaignName` / `oldDailyBudget` are filled in by the guard for the review screen (the model never writes them).
export interface PlanBudgetChange { campaignId: string; newDailyBudget: number; reason: string; campaignName?: string; oldDailyBudget?: number }
export interface PlanPlacementChange { campaignId: string; placement: PlacementName; newModifier: number; reason: string; campaignName?: string }
export interface PlanNewCampaign {
  asin: string;
  type: 'EXACT' | 'PRODUCT_TARGET' | 'AUTO';
  seeds: string[];
  dailyBudget: number;
  reason: string;
  /** Set once a person approved it and Amazon created it. */
  created_campaign_id?: string | null;
  created_at?: number | null;
}

/** Prompt v2, per campaign: what code knows about it beyond the 30-day numbers. */
export interface CampaignV2 {
  target_acos:   number;
  bid_ceiling:   number | null;
  priority:      ProductPriority | null;
  match_type:    string | null;
  asins:         Array<{ asin: string; stock_days: number | null; price: number | null; product_tacos: number | null; priority: ProductPriority | null }>;
  cvr_30d:       number | null;
  cvr_7d:        number | null;
  cpc_30d:       number | null;
  out_of_budget_days_7d: number | null;
  placements:    Array<{ placement: 'TOP' | 'REST' | 'PRODUCT_PAGE'; clicks: number; spend: number; sales: number; acos: number | null; modifier: number | null }>;
  last_ai_change: { at: string; raised: number; lowered: number; result: ChangeResult } | null;
  locked:        LockReason | null;
}

/** A row of `autopilot_settings`, as the service sees it. */
export interface AutopilotSettings {
  id?:                  number;
  marketplace_id:       string;
  mode:                 AutopilotMode;
  target_acos:          number | null;      // PERCENT
  break_even_acos:      number | null;      // PERCENT
  // Null until the seller has entered them. There is no house default: a bid floor and
  // ceiling are the two numbers that bound every bid Autopilot causes, and guessing them
  // on the seller's behalf is guessing what they are willing to pay per click.
  bid_floor:            number | null;      // CURRENCY
  bid_ceiling:          number | null;      // CURRENCY
  aggressiveness:       Aggressiveness;
  max_actions_per_run:  number;
  max_bid_change_pct:   number;             // stored, not enforced
  excluded_campaigns:   string[];
  harvesting_enabled:   boolean;
  negation_enabled:     boolean;
  // Null means "not stated" — the planner then falls back to its own defaults. A number
  // here is the seller's own instruction and is not re-decided each week.
  harvest_min_clicks:          number | null;
  harvest_max_acos_multiple:   number | null;
  negation_min_clicks_no_sale: number | null;
  negation_match_type:         string | null;
  dayparting_enabled:   boolean;
  dayparting_min_mult:  number;
  dayparting_max_mult:  number;
  dayparting_last_planned_at: number | null;
  last_planned_at:      number | null;
  paused_at:            number | null;
  paused_reason:        string | null;
  /** ASINs Autopilot looks after. Empty = every product. */
  included_asins:       string[];
  /** CURRENCY per calendar month, or null for no cap. */
  monthly_budget_cap:   number | null;
  /** Pause the managed campaigns at the cap (true) or drop them to the minimum budget (false, default). */
  pause_at_cap?:        boolean;
  /** YYYY-MM in which 90% of the cap was spent: AI raises stop for that month. */
  budget_raises_month?: string | null;
  /** Spend safety check (utils/autopilot-guard.util.ts). */
  safety_state?:        'raises_stopped' | 'paused' | null;
  safety_since?:        number | null;
  safety_clear_since?:  number | null;
  safety_detail?:       SafetyDetail | null;
  created_at?:          number | null;
  // ── Prompt v2: the seller's goal and rules ──
  goal_type?:           GoalType;
  /** In the goal's own unit: ACoS % / ROAS x / TACoS % / sales growth % a month. Null = target_acos (ACOS). */
  goal_value?:          number | null;
  /** SALES_GROWTH: the highest ACoS the seller accepts while growing (PERCENT). */
  growth_max_acos?:     number | null;
  client_notes?:        string | null;
  upcoming_events?:     UpcomingEvent[];
  /** ASINs the seller does not want advertised. */
  do_not_advertise?:    string[];
  /** Campaign ids Autopilot must leave alone. */
  protected_campaigns?: string[];
  product_overrides?:   ProductOverride[];
  /** Days a campaign stays locked after a change made outside Autopilot. */
  lock_days?:           number;
  /** GROW mode: how much total spend may rise in a month, %. */
  growth_step_pct?:     number;
  // ── Prompt v2 Phase 2: the levers beyond bid strategies (off by default) ──
  allow_budget_changes?:      boolean;
  allow_placement_changes?:   boolean;
  /** Also a client rule: "no new campaigns". */
  allow_new_campaigns?:       boolean;
  /** Largest single budget change, % of the current daily budget. */
  max_budget_step_pct?:       number;
  /** Largest single placement change, percentage points. */
  max_placement_step_pct?:    number;
  /** Daily budget cap of a proposed campaign (CURRENCY); null = the account's median campaign budget. */
  new_campaign_daily_budget?: number | null;
}

/** What tripped the spend safety check, for the banner and the emails. ACoS in percent. */
export interface SafetyDetail {
  spend_up_pct: number | null;
  acos: number | null;
  prior_acos: number | null;
  target_acos: number | null;
  reason: string;
}

/** One campaign as the planner sees it. Never keyword-level — that is the whole cost story. */
export interface AutopilotCampaignSnapshot {
  campaignId:   string;
  campaignName: string;
  adType:       AdType;
  state:        string;
  dailyBudget:  number;
  /**
   * Days since the campaign started, or null when unknown.
   *
   * Load-bearing: without it the planner cannot tell "this campaign is losing money" from
   * "this campaign is nine days old and has not accumulated conversions yet", and will
   * liquidate new launches. Null is distinct from 0 — see ageDaysFrom() in
   * autopilot.service.ts for why unknown must never read as young.
   */
  ageDays:      number | null;
  metrics:      KpiSnapshot;
  trend: {
    acos7d:        number;   // PERCENT
    acos30d:       number;   // PERCENT
    spendTrendPct: number;   // % change in spend, last 7d vs prior 7d
  };
  /** The Autopilot strategy currently on this campaign, if any. Drives the churn guard. */
  currentStrategy: { presetKey: string; appliedAt: number } | null;
  /** Deferred to Phase 3 — always null for now. It is what makes the loop self-correcting. */
  lastPlanOutcome: { acosBefore: number; acosAfter: number } | null;
  /** Prompt v2 fields; absent on snapshots stored before v2. */
  v2?: CampaignV2;
}

export interface AutopilotSnapshot {
  marketplaceId: string;
  currency:      string;
  settings: {
    targetAcos:     number;           // PERCENT
    breakEven:      number | null;    // PERCENT
    bidFloor:       number;           // CURRENCY
    bidCeiling:     number;           // CURRENCY
    aggressiveness: Aggressiveness;
  };
  dateRange: { start: string; end: string };
  account:   KpiSnapshot;
  campaigns: AutopilotCampaignSnapshot[];
  /** Prompt v2 account block; absent on snapshots stored before v2. */
  goal?:     PlanGoalBlock;
}

export interface PlanAssignment {
  campaignId: string;
  presetKey:  string;
  reason:     string;
  confidence: 'low' | 'medium' | 'high';
  /**
   * Who chose this preset. The model only ever sees the top MAX_PROMPT_CAMPAIGNS campaigns
   * by spend; every other live campaign is covered by the deterministic planner. Without
   * this field the two are indistinguishable in the stored plan, and any measurement of how
   * well the MODEL is doing would be diluted by the thresholds' own work.
   */
  source?:    'ai' | 'rule_based';
}

export interface PlanHarvesting {
  enabled:         boolean;
  campaignIds:     string[];
  minClicks:       number;
  maxAcosMultiple: number;   // multiple of target ACoS, e.g. 1.2
}

export interface PlanNegation {
  enabled:         boolean;
  minClicksNoSale: number;
  matchType:       'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE';
}

/** Prompt v2: something advertising cannot fix, for a person. */
export interface PlanFlag {
  campaignId: string | null;
  asin:       string | null;
  type:       string;
  message:    string;
}

export interface AutopilotPlan {
  summary:     string;
  assignments: PlanAssignment[];
  harvesting:  PlanHarvesting;
  negation:    PlanNegation;
  notes:       string[];
  /** Prompt v2; absent on plans made before it. */
  flags?:      PlanFlag[];
  /** Prompt v2 Phase 2; absent or empty unless the seller allowed the lever. */
  budget_changes?:    PlanBudgetChange[];
  placement_changes?: PlanPlacementChange[];
  new_campaigns?:     PlanNewCampaign[];
}

export const REJECTION_CODES = [
  'SCHEMA_INVALID',
  'UNKNOWN_CAMPAIGN',
  'CAMPAIGN_EXCLUDED',
  'CAMPAIGN_NOT_ELIGIBLE',
  'CAMPAIGN_MANUALLY_MANAGED',
  'CAMPAIGN_RULE_MANAGED',
  'CAMPAIGN_LOCKED',
  'LEVER_OFF',
  'LEVER_INVALID',
  'LEVER_LIMIT',
  'CONTRADICTS_METRICS',
  'UNKNOWN_PRESET',
  'AD_TYPE_MISMATCH',
  'BREAK_EVEN_REQUIRED',
  'DUPLICATE_CAMPAIGN',
  'ACTION_CAP',
  'CHURN_GUARD',
  'VALUE_CLAMPED',
  'SETTINGS_INVALID',
] as const;

export type RejectionCode = typeof REJECTION_CODES[number];

export interface Rejection {
  code:        RejectionCode;
  campaignId?: string;
  field?:      string;
  detail:      string;
}

/**
 * Everything the guard needs, as plain data. No clock, no database, no logger —
 * that is what lets the guard be tested with zero mocks.
 */
export interface GuardContext {
  campaigns: Array<{
    campaignId:             string;
    adType:                 AdType;
    /** ENABLED | PAUSED | ARCHIVED. Only ENABLED campaigns may be assigned a strategy. */
    state:                  string;
    currentPresetKey:       string | null;
    currentPresetAppliedAt: number | null;
    // ── the numbers the semantic check reasons about ──
    /** PERCENT, 30-day. */
    acos:                   number;
    orders:                 number;
    ageDays:                number | null;
    /**
     * What the deterministic planner would have chosen for this campaign.
     *
     * Carried as data so the guard can substitute it when the model's choice contradicts
     * the campaign's own numbers — the guard stays free of any dependency on the planner,
     * and the plan can never come out worse than thresholds alone would have produced.
     */
    fallbackPresetKey:      string | null;
    /** Prompt v2: why the campaign must be left alone (outside change, protected...), or null. */
    locked?:                string | null;
    /** Prompt v2: this campaign's own target ACoS (product rules); else the account's. PERCENT. */
    targetAcos?:            number;
    /** Prompt v2 Phase 2: current daily budget and placement figures, for the lever checks. */
    dailyBudget?:           number;
    placements?:            Partial<Record<PlacementName, { clicks: number; modifier: number | null }>>;
  }>;
  /** Prompt v2 Phase 2: what the lever checks need (utils/autopilot-levers.util.ts). Absent = levers off. */
  levers?: import('../utils/autopilot-levers.util.js').LeverContext;
  /** PERCENT. The account's target, which every contradiction is measured against. */
  targetAcos:          number;
  excludedCampaignIds: string[];
  /**
   * Campaigns already covered by a strategy the seller applied by hand from the AI
   * Strategies page. Kept separate from excludedCampaignIds so the rejection says which
   * of the two reasons applied — they look identical in effect and mean different things.
   */
  manuallyManagedCampaignIds?: string[];
  /**
   * Campaigns whose bids a switched-on Rule Book bid rule of the seller's sets (one strategy
   * per lever): Autopilot leaves them alone rather than override the seller's rule.
   */
  ruleManagedCampaignIds?: string[];
  breakEvenAcos:       number | null;
  maxActionsPerRun:    number;
  bidFloor:            number;
  bidCeiling:          number;
  /** Injected, never read from the clock, so churn-guard boundaries are testable exactly. */
  now:                 number;
  churnWindowDays?:    number;
  /**
   * When true, the guard adds a deterministic assignment for every eligible campaign the
   * plan left out, so a run covers EVERY live campaign rather than only the ones the model
   * was shown. Off by default: validatePlan's job is to judge what it was given, and the
   * unit tests depend on it not inventing work of its own.
   */
  fillCoverage?:       boolean;
}

export interface GuardResult {
  ok:         boolean;
  plan:       AutopilotPlan | null;
  rejections: Rejection[];
}

/** Job payload for the `autopilot` queue. */
export interface AutopilotJobData {
  userId:        string;
  dbName:        string;
  marketplaceId: string;
  trigger:       PlanTrigger;
  /**
   * 'plan' (default) builds a plan; 'pace' runs the monthly budget pacer; 'topup' is one of the
   * pacer's afternoon checks (budgetPacerService.topUp), queued by the morning run.
   */
  task?:         'plan' | 'pace' | 'topup';
  /** How many times a plan has been retried while waiting for the account's first data. */
  attempt?:      number;
}

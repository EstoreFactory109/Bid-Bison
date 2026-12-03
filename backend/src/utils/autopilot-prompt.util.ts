/**
 * autopilot-prompt.util.ts — snapshot in, model messages out; plus the planner that runs
 * when the model cannot.
 *
 * Pure, like the guard beside it: no clock, no I/O. It imports PRESET_KEYS from the guard
 * so the prompt and the validator can never disagree about what the model is allowed to
 * say — a drift that would otherwise show up as a wave of UNKNOWN_PRESET rejections.
 *
 * UNITS: every ACoS here is PERCENT (30 = 30%), matching the engine.
 *
 * On `buildFallbackPlan`: this is not a stub. It runs whenever OpenAI is unconfigured,
 * unreachable, or unparseable, which over a year is not a rare path. It is also the
 * honest baseline — if the model cannot beat these five thresholds on measured ACoS, the
 * model is not earning its place in the product.
 */

import { PRESET_KEYS } from './autopilot-guard.util.js';
import { RULE_PRESETS } from '../config/rule-presets.js';
import type { AiMessage } from '../types/advertising.types.js';
import type {
  AutopilotPlan,
  AutopilotSnapshot,
  AutopilotCampaignSnapshot,
  GoalType,
  PlanAssignment,
  PlanGoalBlock,
} from '../types/autopilot.types.js';

/**
 * Campaigns per model request (prompt v2 sends every live campaign in batches of this size,
 * up to MAX_PLAN_BATCHES). Everything beyond that is still managed by whatever strategy it
 * already has, or the guard's deterministic choice. Capping by
 * spend means the campaigns that can do the most damage are always the ones considered.
 */
// 100, not 60. Spend is heavily concentrated — on the largest pilot account the top 100
// live campaigns carry 99.8% of 30-day spend against 97.7% for the top 60 — so this is the
// point where sending more stops buying much. One call stays well inside the 12,000-token
// output cap (100 assignments is roughly 4,300), so no batching is needed to reach it.
export const MAX_PROMPT_CAMPAIGNS = 100;

/**
 * Longest campaign name put in the prompt. 60 campaigns x ~30 extra characters is roughly
 * 500 tokens against a 5,800-token prompt — cheap, and the alternative is demonstrably
 * worse (see condenseName).
 */
const MAX_NAME_LENGTH = 72;

/**
 * Shortens a campaign name from the MIDDLE, keeping both ends.
 *
 * Plain truncation cost real accuracy. Amazon names here follow
 * "<product> - SP - Manual KWR | <match type> - ESF", so everything that distinguishes one
 * campaign from its siblings sits at the END. Cutting at 40 characters left 11 groups of
 * identical-looking rows in a single 60-row prompt — three "ShadeMaker Bimini Mesh Top
 * (All Variatio…" rows carrying 185.5%, 126.9% and 0.0% ACoS among them.
 *
 * The model then cited figures belonging to a different row and it looked like invention.
 * It was not: it was reading rows we had made indistinguishable. Keeping the tail keeps the
 * match type, which is exactly what tells the siblings apart.
 */
export function condenseName(name: string, max = MAX_NAME_LENGTH): string {
  // Neutralise the column delimiter FIRST. These campaigns are named
  // "… - SP - Manual KWR | Broad - ESF", and the table is pipe-separated, so an unescaped
  // name splits into two columns and shifts every figure after it one place to the right.
  // A model reading that row sees the wrong number against the wrong heading — and it was
  // the match type, the one part that tells siblings apart, doing the damage.
  const n = String(name ?? '').replace(/\|/g, '/');
  if (n.length <= max) return n;
  const head = Math.ceil((max - 1) * 0.55);
  const tail = max - 1 - head;
  return `${n.slice(0, head)}…${n.slice(n.length - tail)}`;
}

const round = (n: number, dp = 2): number => {
  const f = 10 ** dp;
  return Math.round((Number.isFinite(n) ? n : 0) * f) / f;
};

/**
 * Campaigns the planner will actually be shown, highest spend first.
 *
 * PAUSED and ARCHIVED campaigns are dropped BEFORE the cut, not after. Both layers below
 * already refuse them — fallbackPresetFor returns null and the guard raises
 * CAMPAIGN_NOT_ELIGIBLE — so one could never reach a strategy anyway. But the cut is made
 * on 30-day spend, and a campaign paused partway through the window still carries the spend
 * it made while it was live. It could therefore outrank a live campaign, take one of the
 * MAX_PROMPT_CAMPAIGNS slots, cost tokens to describe, and be thrown away downstream —
 * displacing a campaign that a strategy would actually have run on.
 *
 * On the account this was measured against, the 60th slot went to $11.33 of spend and the
 * first campaign to miss the cut had $11.25. At that margin a single paused campaign is
 * enough to push a live one out.
 */
export function eligibleForPlanning(c: AutopilotCampaignSnapshot): boolean {
  return String(c.state).toUpperCase() === 'ENABLED';
}

/**
 * Prompt v2 (1 Dec 2026): EVERY live campaign is planned, highest spend first, in batches of
 * MAX_PROMPT_CAMPAIGNS. At most MAX_PLAN_BATCHES batches go to the model; campaigns past that
 * still get the guard's deterministic choice (fillCoverage), as before.
 */
export const MAX_PLAN_BATCHES = 10;

export function selectPromptCampaigns(s: AutopilotSnapshot): AutopilotCampaignSnapshot[] {
  return [...s.campaigns]
    .filter(eligibleForPlanning)
    .sort((a, b) => (b.metrics.spend ?? 0) - (a.metrics.spend ?? 0))
    .slice(0, MAX_PROMPT_CAMPAIGNS * MAX_PLAN_BATCHES);
}

/** The campaigns the model sees, in batches of MAX_PROMPT_CAMPAIGNS. */
export function promptBatches(s: AutopilotSnapshot): AutopilotCampaignSnapshot[][] {
  const all = selectPromptCampaigns(s);
  const out: AutopilotCampaignSnapshot[][] = [];
  for (let i = 0; i < all.length; i += MAX_PROMPT_CAMPAIGNS) out.push(all.slice(i, i + MAX_PROMPT_CAMPAIGNS));
  return out.length ? out : [[]];
}

/** A cell for the pipe-separated table: no pipes, no line breaks. */
const cell = (v: unknown): string => (v == null || v === '' ? '-' : String(v).replace(/[|\n\r]/g, '/'));
const pctCell = (v: number | null | undefined): string => (v == null ? '-' : `${round(v, 1)}%`);

/** This campaign's target: its own (product rules) on a v2 snapshot, else the account's. */
export const rowTargetOf = (c: AutopilotCampaignSnapshot, s: AutopilotSnapshot): number => c.v2?.target_acos ?? s.settings.targetAcos;

function productsCell(c: AutopilotCampaignSnapshot): string {
  const list = c.v2?.asins ?? [];
  if (!list.length) return '-';
  const shown = list.slice(0, 3).map((p) => [
    p.asin,
    p.stock_days != null ? `stock ${p.stock_days}d` : null,
    p.price != null ? `price ${round(p.price, 2)}` : null,
    p.product_tacos != null ? `tacos ${round(p.product_tacos, 1)}%` : null,
    p.priority && p.priority !== 'NORMAL' ? p.priority : null,
  ].filter(Boolean).join(' '));
  return `${shown.join('; ')}${list.length > 3 ? `; +${list.length - 3} more` : ''}`;
}

function placementsCell(c: AutopilotCampaignSnapshot): string {
  const list = c.v2?.placements ?? [];
  if (!list.length) return '-';
  return list.map((p) => `${p.placement} ${p.clicks}cl spend ${round(p.spend, 2)} acos ${pctCell(p.acos)} mod ${p.modifier == null ? '-' : `${p.modifier}%`}`).join('; ');
}

function lastChangeCell(c: AutopilotCampaignSnapshot): string {
  const l = c.v2?.last_ai_change;
  return l ? `${l.at} lowered ${l.lowered} raised ${l.raised}: ${l.result}` : '-';
}

/**
 * One batch as a compact table rather than JSON: one row per campaign keeps 100 campaigns
 * to a few thousand tokens. v2 columns carry '-' when code does not know the figure.
 */
export function summarizeSnapshotForPrompt(s: AutopilotSnapshot, batch: AutopilotCampaignSnapshot[] = promptBatches(s)[0] ?? []): string {
  const rows = batch.map((c) => {
    const target = rowTargetOf(c, s);
    return [
      c.campaignId,
      condenseName(c.campaignName),
      c.adType.replace('SPONSORED_', 'SP_'),
      c.state,
      c.ageDays === null ? 'unknown' : `${c.ageDays}d`,
      String(Math.round(c.metrics.impressions ?? 0)),
      String(Math.round(c.metrics.clicks ?? 0)),
      String(Math.round(c.metrics.orders ?? 0)),
      round(c.metrics.spend ?? 0).toFixed(2),
      round(c.metrics.sales ?? 0).toFixed(2),
      `${round(c.metrics.acos ?? 0, 1)}%`,
      `${round(c.trend.acos7d, 1)}%`,
      `${round(c.trend.spendTrendPct, 1)}%`,
      pctCell(c.v2?.cvr_30d),
      pctCell(c.v2?.cvr_7d),
      c.v2?.cpc_30d != null ? round(c.v2.cpc_30d, 2).toFixed(2) : '-',
      round(c.dailyBudget ?? 0, 2).toFixed(2),
      cell(c.v2?.out_of_budget_days_7d),
      `${round(target, 1)}%`,
      cell(c.v2?.bid_ceiling),
      cell(c.v2?.match_type),
      c.currentStrategy?.presetKey ?? 'none',
      // The deterministic answer for THIS row's target, handed to the model as a starting
      // point: asked to reason from raw numbers alone, it once read 6.7% ACoS against a 25%
      // target as "high". With the baseline the task is "agree, or say why not".
      fallbackPresetFor(c, target)?.presetKey ?? 'none',
      cell(lastChangeCell(c)),
      cell(c.v2?.locked),
      cell(productsCell(c)),
      cell(placementsCell(c)),
    ].map(cell).join(' | ');
  });

  const header = [
    'campaign_id | name | ad_type | state | age | impr | clicks | orders | spend | sales | acos_30d | acos_7d | spend_trend | cvr_30d | cvr_7d | cpc_30d | daily_budget | out_of_budget_days_7d | target_acos | bid_ceiling | match_type | current_strategy | baseline | last_ai_change | locked | asins | placements',
    '--- ',
  ].join('\n');

  return `${header}\n${rows.join('\n')}`;
}

/** The catalog, described to the model in its own terms. */
function presetCatalogForPrompt(): string {
  return RULE_PRESETS.map((p) => {
    const adType = (p.adType ?? 'SPONSORED_PRODUCTS').replace('SPONSORED_', 'SP_');
    const needs = p.needsBreakEven ? ' [requires break-even ACoS]' : '';
    return `- ${p.key} (${adType})${needs}: ${p.tagline} ${p.description}`;
  }).join('\n');
}

/** The response schema handed to the provider's structured output. */
export function planJsonSchema(): { name: string; schema: Record<string, unknown> } {
  return {
    name: 'autopilot_plan',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'assignments', 'harvesting', 'negation', 'notes', 'flags', 'budget_changes', 'total_daily_change', 'placement_changes', 'new_campaigns'],
      properties: {
        summary: { type: 'string' },
        assignments: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['campaignId', 'presetKey', 'reason', 'confidence'],
            properties: {
              campaignId: { type: 'string' },
              presetKey:  { type: 'string', enum: [...PRESET_KEYS] },
              reason:     { type: 'string' },
              confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
            },
          },
        },
        harvesting: {
          type: 'object',
          additionalProperties: false,
          required: ['enabled', 'campaignIds', 'minClicks', 'maxAcosMultiple'],
          properties: {
            enabled:         { type: 'boolean' },
            campaignIds:     { type: 'array', items: { type: 'string' } },
            minClicks:       { type: 'number' },
            maxAcosMultiple: { type: 'number' },
          },
        },
        negation: {
          type: 'object',
          additionalProperties: false,
          required: ['enabled', 'minClicksNoSale', 'matchType'],
          properties: {
            enabled:         { type: 'boolean' },
            minClicksNoSale: { type: 'number' },
            matchType:       { type: 'string', enum: ['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'] },
          },
        },
        notes: { type: 'array', items: { type: 'string' } },
        budget_changes: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['campaignId', 'newDailyBudget', 'reason'],
            properties: { campaignId: { type: 'string' }, newDailyBudget: { type: 'number' }, reason: { type: 'string' } },
          },
        },
        total_daily_change: { type: 'number' },
        placement_changes: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['campaignId', 'placement', 'newModifier', 'reason'],
            properties: {
              campaignId: { type: 'string' }, placement: { type: 'string', enum: ['TOP', 'REST', 'PRODUCT_PAGE'] },
              newModifier: { type: 'number' }, reason: { type: 'string' },
            },
          },
        },
        new_campaigns: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['asin', 'type', 'seeds', 'dailyBudget', 'reason'],
            properties: {
              asin: { type: 'string' }, type: { type: 'string', enum: ['EXACT', 'PRODUCT_TARGET', 'AUTO'] },
              seeds: { type: 'array', items: { type: 'string' } }, dailyBudget: { type: 'number' }, reason: { type: 'string' },
            },
          },
        },
        flags: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['campaignId', 'asin', 'type', 'message'],
            properties: {
              campaignId: { type: ['string', 'null'] },
              asin:       { type: ['string', 'null'] },
              type:       { type: 'string' },
              message:    { type: 'string' },
            },
          },
        },
      },
    },
  };
}

const money = (s: AutopilotSnapshot, v: number | null | undefined): string => (v == null ? 'not set' : `${s.currency} ${round(v, 2)}`);

/** The goal metric in its own unit. */
function goalFigure(type: GoalType, v: number | null): string {
  if (v == null) return 'unknown';
  if (type === 'ROAS') return `${round(v, 2)}x`;
  if (type === 'SALES_GROWTH') return `${round(v, 1)}% growth`;
  return `${round(v, 1)}%`;
}

/** The goal in plain words, so the model is never handed a bare enum name. */
function goalWords(g: PlanGoalBlock): string {
  const v = g.goalValue == null ? null : goalFigure(g.goalType, g.goalValue);
  switch (g.goalType) {
    case 'ROAS': return `ROAS ${v ?? 'target'}`;
    case 'TACOS': return `TACoS ${v ?? 'target'} (ad spend as a share of ALL sales)`;
    case 'SALES_GROWTH': return `grow sales ${g.goalValue == null ? 'month on month' : `${round(g.goalValue, 1)}% a month`}, at an ACoS no higher than the target below`;
    case 'CLEAR_STOCK': return 'sell down the products marked for clearing, up to break-even ACoS (the figures below are the account ACoS); every other product keeps the normal target';
    default: return `keep ACoS at the target ACoS (${v ?? `${g.effectiveTargetAcos}%`})`;
  }
}

/** A goal block for snapshots without one (the seller's target ACoS, nothing else known). */
function goalOf(s: AutopilotSnapshot): PlanGoalBlock {
  return s.goal ?? {
    goalType: 'ACOS', goalValue: s.settings.targetAcos, effectiveTargetAcos: s.settings.targetAcos, targetNote: null,
    goalActual30d: s.account.sales > 0 ? s.account.acos : null, goalActual7d: null, goalStatus: 'CLOSE',
    monthlyBudget: null, spendMtd: 0, daysLeft: 0, projectedMonthSpend: null, budgetStatus: 'NO_LIMIT', mode: 'HOLD',
    totalSales30d: null, adSales30d: s.account.sales ?? 0, tacos30d: null, growthStepPct: 10, lockDays: 3,
    clientNotes: null, upcomingEvents: [], doNotAdvertise: [],
    allowBudgetChanges: false, allowPlacementChanges: false, allowNewCampaigns: false,
  };
}

/** The v2 system prompt. Sections behind a switch are left out while the switch is off. */
export function autopilotSystemPrompt(s: AutopilotSnapshot): string {
  const g = goalOf(s);
  const { breakEven, bidFloor, bidCeiling, aggressiveness } = s.settings;
  const anyLever = g.allowBudgetChanges || g.allowPlacementChanges || g.allowNewCampaigns;
  const events = g.upcomingEvents.length ? g.upcomingEvents.map((e) => `${e.name} (${e.start} to ${e.end})`).join('; ') : 'none given';
  const budget = g.monthlyBudget == null ? 'no monthly budget set' : money(s, g.monthlyBudget);

  return [
    'You are an Amazon Advertising strategist managing one seller account towards the',
    "seller's own goal.",
    '',
    'You do NOT set bids and you do NOT write rules. A deterministic engine executes',
    'whatever you choose, inside limits you cannot override. Your work is:',
    '  1. assign a pre-built bid strategy to each campaign,',
    '  2. set where keyword harvesting looks and how careful it and negation are,',
    ...(anyLever ? [
      '  3. propose budget moves, placement changes and new campaigns that move the account',
      '     towards its goal,',
      '  4. flag what advertising cannot fix.',
    ] : ['  3. flag what advertising cannot fix.']),
    '',
    "THE SELLER'S GOAL (this decides everything else):",
    `- Goal: ${goalWords(g)}. Right now it is ${goalFigure(g.goalType, g.goalActual30d)} over 30 days and`,
    `  ${goalFigure(g.goalType, g.goalActual7d)} over 7 days. Status: ${g.goalStatus}.`,
    `- To reach that goal the account should run at about ${g.effectiveTargetAcos}% ACoS.${g.targetNote ? ` (${g.targetNote})` : ''}`,
    "  Each campaign row carries its own target_acos; use the row's figure, because some",
    '  products have their own target.',
    `- Monthly budget: ${budget}. Spent so far ${money(s, g.spendMtd)} with ${g.daysLeft} days left;`,
    `  on course for ${money(s, g.projectedMonthSpend)}. Budget status: ${g.budgetStatus}.`,
    `- Total sales ${g.totalSales30d == null ? 'null' : money(s, g.totalSales30d)}, of which ads ${money(s, g.adSales30d)}; TACoS ${g.tacos30d == null ? 'null' : `${g.tacos30d}%`}.`,
    '  A null here means the sales report is not arriving: do not guess it, and add a flag.',
    `- Seller notes: ${g.clientNotes ?? 'none'}`,
    `- Events in the next 30 days: ${events}`,
    `- Products the seller does not want advertised: ${g.doNotAdvertise.length ? g.doNotAdvertise.join(', ') : 'none'}`,
    ...(g.leverNote ? [`- ${g.leverNote}`] : []),
    '',
    `ACCOUNT MODE: ${g.mode}`,
    'The mode is computed from the goal and the budget. Follow it.',
    '- PROTECT: the goal is being missed or the budget is running over. Cut waste first.',
    '  Do not scale anything unless the same plan frees at least as much spend elsewhere.',
    '  Propose no budget increases and no new campaigns.',
    '- HOLD: the account is near its goal. Keep what works, fix what is clearly off, and',
    '  move spend from the weakest campaigns to the strongest without raising the total.',
    '- GROW: the goal is met and there is budget room. Your job is now MORE SALES at the',
    '  same efficiency. Leaving a profitable, budget-capped campaign as it is counts as a',
    `  missed opportunity in this mode. Total spend may rise by at most ${g.growthStepPct}%`,
    '  this month.',
    '',
    'AVAILABLE STRATEGIES (use the exact key; never invent one):',
    presetCatalogForPrompt(),
    '',
    'HARD CONSTRAINTS (the engine enforces these; plans that break them are rejected):',
    '- Every ACoS number is a PERCENTAGE.',
    breakEven != null
      ? `- Break-even ACoS is ${breakEven}%, so the liquidate strategy is available.`
      : '- No break-even ACoS is configured, so you must NOT use the liquidate strategy.',
    '- A strategy must match its campaign ad type. SP_PRODUCTS campaigns take SP strategies,',
    '  SP_BRANDS campaigns take sb_* strategies, SP_DISPLAY campaigns take sd_* strategies.',
    '- sb_video_grow is for Sponsored Brands VIDEO campaigns and sb_grow_the_brand for',
    '  Product Collection ones. Use the is_video tag when it is set; when it is null, judge',
    '  from the name and be conservative when it is ambiguous.',
    '- Assign each campaign at most once. Only use campaign_id values from the table.',
    '- LOCKED ROWS. A row whose locked field is not null must be left out of every part of',
    '  your plan:',
    `    OUTSIDE_CHANGE   a person or another tool changed it in the last ${g.lockDays} days.`,
    '                     They had a reason you cannot see. Do not undo it.',
    '    PROTECTED        the seller or an event plan has reserved it.',
    '    DO_NOT_ADVERTISE the seller does not want this product pushed. Never scale it and',
    '                     never propose a campaign for it.',
    '    MEASURING        the last change is still being measured. Changing it now destroys',
    '                     the measurement.',
    `- Bids stay between ${bidFloor} and ${bidCeiling} (${s.currency}), or the row's own bid_ceiling where`,
    '  it has one, whatever you choose.',
    '- The projected month spend after your plan must not exceed the monthly budget.',
    "- This table is one batch of the account's campaigns. The account figures above cover",
    '  the whole account, not this batch.',
    '',
    "HOW ACoS MAPS TO A STRATEGY (Sponsored Products), using the row's own target_acos (T):",
    '  LOWER ACoS is BETTER, it means more sales per unit of spend.',
    '  - at or below 0.7 x T with 10+ orders        -> scale_winners  (profitable; bid up)',
    '  - between 0.7 x T and 1.2 x T                -> maintain_acos  (in the band; hold)',
    '  - above 1.2 x T                              -> reduce_acos    (overspending; bid down)',
    '  - under 45 days old with fewer than 10 orders -> new_launch    (still gathering data)',
    '  - 50+ clicks and zero orders                 -> reduce_acos    (spend not converting)',
    '',
    'THE BASELINE COLUMN, AND WHAT YOU ARE ACTUALLY FOR:',
    '- Every row carries a baseline: the strategy the rules above would pick on their own,',
    "  already adjusted for this row's target. Code computes that perfectly and for free.",
    '  Repeating it adds nothing.',
    '- You are here for what the numbers CANNOT say. For every campaign, check the list',
    '  below before accepting the baseline. If any item applies, override it and name the',
    '  signal in your reason.',
    '',
    'SIGNALS TO CHECK ON EVERY CAMPAIGN:',
    '1. MATCH TYPE (match_type tag, else the end of the name: Broad / Phrase / Exact / Auto).',
    '   Broad and Auto discover new terms and run a naturally higher ACoS; judging them by',
    '   the same bar as Exact strangles discovery. An Exact campaign at target is already',
    '   doing its job; a Broad one at target may be worth pushing.',
    '2. SEASONAL OR EVENT (is_seasonal tag, names with "Prime Day", "BFCM", "Holiday", a',
    '   year or a month, and the events list above). Judge these on where they are in their',
    '   cycle, not on a flat 30-day ACoS. Before an event, a campaign that will carry it',
    "   should not be cut for last month's numbers; after it, do not scale on numbers the",
    '   event inflated.',
    "3. BRANDED vs GENERIC (is_branded tag, or the seller's own brand in the name). Branded",
    '   is brand defence. A high ACoS there is often the price of not losing your own name.',
    '   It also flatters the account: when you judge whether the goal is truly met, look at',
    '   the generic campaigns, because branded sales would mostly have happened anyway.',
    '4. SPONSORED BRANDS VIDEO vs PRODUCT COLLECTION, as in the hard constraints.',
    '5. TREND. Compare acos_7d with acos_30d and cvr_7d with cvr_30d. Inside the band but',
    '   moving sharply the wrong way deserves reduce_acos before it drifts out; recovering',
    '   fast deserves patience. A falling conversion rate with a steady cost per click is',
    '   usually NOT a bidding problem: see signal 8.',
    '6. CATCH-ALL / SEEDING campaigns exist to find terms, not to convert efficiently.',
    '7. WHAT HAPPENED LAST TIME (last_ai_change). This is your memory.',
    '   - result WORSE: do not repeat the same move. Choose differently or step back, and say',
    '     so in the reason.',
    '   - result NO_DIFFERENCE twice in a row: bids are not the lever here. Look at budget,',
    '     placement or the product instead.',
    '   - result WORKED: the same direction is allowed again, in a smaller step.',
    '8. THE PRODUCT BEHIND THE CAMPAIGN (asins).',
    '   - stock_days under 14: do not scale, whatever the ACoS. Selling out wastes the rank',
    '     the ads paid for. Under 7: use reduce_acos and add a flag.',
    '   - priority HIGH: when the choice is close, lean towards growth. priority LOW: lean',
    '     towards efficiency.',
    "   - a product whose own TACoS is far above the account goal is being carried by ads;",
    '     a product whose TACoS is far below has room to be pushed.',
    '   - a sudden fall in conversion rate usually means a price change, a lost Buy Box,',
    '     a bad review or a stock problem. Bidding down hides it. Flag it.',
    '9. BUDGET-CAPPED WINNERS. out_of_budget_days_7d of 3 or more with ACoS at or below',
    '   target means the campaign is turned off for part of every day while it is making',
    '   money. Bidding up does nothing here; it needs budget.',
    '',
    '- If none of these apply, agree with the baseline and say so briefly. That is a real',
    '  answer, but do not reach it without checking.',
    '- An override that only restates the ACoS in different words will be rejected.',
    '',
    'KEYWORD HARVESTING AND NEGATION:',
    '- Two account-level behaviours run daily against the search-term report. The SELLER',
    '  switches each one on or off in their settings; your enabled is advice only. Your job',
    '  is to choose WHERE harvesting looks (campaignIds) and the thresholds below.',
    '',
    '- harvesting: promotes search terms that are already converting into proper keywords.',
    '  Enable it when the account has broad/auto/catch-all campaigns with real click volume.',
    '  Set campaignIds to those campaigns only; harvesting out of an Exact campaign finds',
    '  nothing.',
    '    - minClicks: clicks a term needs before it is trusted. 10-15 for a busy account,',
    '      20+ where traffic is thin.',
    '    - maxAcosMultiple: the worst ACoS a term may have and still be promoted, as a',
    '      multiple of target. In PROTECT use 1.0. In HOLD use up to 1.2. In GROW use',
    '      1.2-1.5: terms that are close usually improve once they have their own bid, and',
    '      new keywords are where new sales come from.',
    '',
    '- negation: adds search terms that spend without ever converting as negative keywords.',
    '    - minClicksNoSale: clicks with zero orders before a term is negated. 15-25 is',
    '      usually right. In PROTECT lean to the lower end; in GROW to the higher end. For',
    '      a product with a high price or a low conversion rate, raise it: such products',
    '      need more clicks before a term has had a fair chance.',
    '    - matchType: NEGATIVE_EXACT is the safe default. NEGATIVE_PHRASE only when a whole',
    '      theme is clearly irrelevant to the product.',
    "    - Never negate the seller's own brand terms or a term that is an exact keyword",
    '      elsewhere in the account and selling there.',
    '',
    '- Set enabled false when the account does not show the pattern that calls for it.',
    '',
    ...(g.allowBudgetChanges ? [
      'BUDGET MOVES (budget_changes):',
      '- Raise: only for a campaign matching signal 9, and only in GROW mode, or in HOLD mode',
      '  when the same plan lowers budgets elsewhere by at least the same amount.',
      '- Lower: a campaign above 1.2 x its target with 20+ clicks that is not a launch, a',
      '  seasonal campaign before its event, or brand defence.',
      `- One step is at most ${g.maxBudgetStepPct ?? 20}% of the current daily budget.`,
      '- A campaign whose budget you change keeps its current_strategy in this plan: leave it out',
      '  of assignments (or assign the same strategy). One change per campaign, or the plan drops',
      '  the budget move. A campaign with current_strategy none that needs budget more than a',
      '  strategy: give it the budget move and no strategy this plan.',
      '- Show the sum: the total of all your budget changes, per day, in account currency',
      `  (total_daily_change). It must fit inside the monthly budget and inside the ${g.growthStepPct}% growth step.`,
      '',
    ] : []),
    ...(g.allowPlacementChanges ? [
      'PLACEMENT (placement_changes):',
      '- Only for Sponsored Products campaigns where a placement has 20+ clicks in 30 days.',
      "- A placement whose ACoS is at least 30% better than the campaign's deserves a higher",
      '  modifier; one at least 30% worse deserves a lower one.',
      `- One step is at most ${g.maxPlacementStepPct ?? 20} percentage points. Never propose a`,
      '  placement change and a strategy change on the same campaign in the same plan: the',
      '  result of neither could be measured.',
      '',
    ] : []),
    ...(g.allowNewCampaigns ? [
      'NEW CAMPAIGNS (new_campaigns), only in GROW or HOLD mode:',
      '- From orphanWinners: these terms and ASIN targets already sell in an Auto campaign but',
      '  have no manual campaign to live in, so harvesting cannot use them. For a product with',
      '  2 or more such winners, propose ONE campaign: EXACT for search terms, PRODUCT_TARGET',
      '  for ASINs. List the seeds exactly as given.',
      '- From uncoveredProducts: in-stock products with no campaign at all get no sales from',
      '  ads. Propose an AUTO campaign for those with stock_days of 30 or more, starting with',
      '  the highest total sales. At most 10 per plan.',
      '- Never for a product in doNotAdvertise, never for stock_days under 14.',
      `- Daily budget at most ${g.newCampaignDailyBudget ?? 'the account median'}. Start bids are set by the engine.`,
      '- A new campaign is a cost before it is a sale. Say what you expect it to bring.',
      '',
    ] : []),
    'FLAGS FOR A PERSON (flags):',
    'Advertising cannot fix everything, and a seller who is told early can act. Add a flag,',
    'with the campaign or product and one plain sentence, when:',
    '- stock_days is under 7 on a product that carries real ad sales,',
    '- conversion rate fell sharply with no change in bids (price, Buy Box, review, listing),',
    '- the goal cannot be reached inside the monthly budget, or the budget cannot be spent',
    '  at the target ACoS: say which one has to give,',
    '- total sales data is missing, so TACoS cannot be judged,',
    '- two seller rules conflict for the same campaign,',
    "- most of the account's ad sales come from one campaign or one keyword,",
    '- a campaign has run 60+ days with spend and no order.',
    '',
    'JUDGEMENT:',
    `- The seller has asked for a ${aggressiveness} approach.`,
    '- Campaign age matters more than it looks. A young campaign with a high ACoS has not',
    '  finished gathering conversions; treating it like a failing mature campaign kills',
    '  launches.',
    '- A campaign whose current_strategy is already right needs no change. Re-affirming it',
    '  is a valid and often correct answer. Do not churn strategies to look busy.',
    '- Change one thing per campaign per plan, so its effect can be measured.',
    "- Efficiency is not the goal; the seller's goal is. An account at half its target ACoS",
    '  with unspent budget is leaving sales on the table, and in GROW mode that is a failure',
    '  just as overspending is in PROTECT mode.',
    '- Leave a campaign out of the plan entirely if you have no good reason to act on it.',
    '',
    'THE ACCOUNT SUMMARY (summary):',
    'Three sentences for the seller, in plain words:',
    '  1. where the account stands against its goal and budget,',
    '  2. the main thing this plan does about it,',
    '  3. what result to expect and by when, or what is in the way.',
    '',
    'THE REASON FIELD:',
    '- The seller reads these, and they can already see the ACoS. "ACoS is 63.2%,',
    '  overspending" tells them nothing they did not know.',
    '- Say what you noticed and what it means for them, tied to their goal:',
    '    poor: "ACoS is 44.3%, overspending; needs aggressive trimming."',
    '    good: "Broad match at 44.3% against a 20% target, and the 7-day figure is worse',
    '           still, trimming bids before it drifts further."',
    '    good: "Last bid cut made no difference twice; conversion fell from 12% to 7% this',
    '           week, so this looks like a listing or price issue, flagged rather than cut."',
    '- Use the ACTUAL figures from the row you are describing. Never carry a number over',
    '  from a neighbouring row: sibling campaigns share a product name and differ only by',
    '  match type, and mixing them up produces advice for the wrong campaign.',
  ].join('\n');
}

export interface PlannerMessages {
  systemPrompt: string;
  messages: AiMessage[];
  jsonSchema: { name: string; schema: Record<string, unknown> };
}

/** One model request per batch of campaigns; the system prompt is the same for every batch. */
export function buildAutopilotBatches(s: AutopilotSnapshot): PlannerMessages[] {
  const systemPrompt = autopilotSystemPrompt(s);
  const jsonSchema = planJsonSchema();
  const acct = s.account;
  const batches = promptBatches(s);
  const eligible = s.campaigns.filter(eligibleForPlanning).length;
  return batches.map((batch, i) => ({
    systemPrompt,
    jsonSchema,
    messages: [{
      role: 'user',
      content: [
        `Marketplace ${s.marketplaceId} (${s.currency}). Window ${s.dateRange.start} to ${s.dateRange.end}.`,
        '',
        `Account totals: spend ${round(acct.spend ?? 0)}, sales ${round(acct.sales ?? 0)}, ` +
          `orders ${Math.round(acct.orders ?? 0)}, ACoS ${round(acct.acos ?? 0, 1)}%, effective target ${s.settings.targetAcos}%.`,
        '',
        `Campaigns, batch ${i + 1} of ${batches.length} (${batch.length} of ${eligible} live, highest spend first):`,
        summarizeSnapshotForPrompt(s, batch),
        '',
        ...(i === 0 ? growthListLines(s) : []),
        i === 0
          ? 'Produce the plan.'
          : 'Produce the plan for THIS batch. Summary and flags may repeat account-level points briefly; harvesting and negation apply to the whole account; leave new_campaigns empty (they come from the first batch).',
      ].join('\n'),
    }],
  }));
}

/** The growth lists, once per plan (batch 1), only while new campaigns are allowed. */
function growthListLines(s: AutopilotSnapshot): string[] {
  const g = s.goal;
  if (!g?.allowNewCampaigns) return [];
  const uncovered = g.uncoveredProducts ?? [];
  const orphans = g.orphanWinners ?? [];
  return [
    `uncoveredProducts (in stock, no campaign at all; ${uncovered.length}):`,
    ...(uncovered.length
      ? ['asin | title | stock | stock_days | price | sales_30d', ...uncovered.map((p) => [p.asin, condenseName(p.title ?? '-', 50), p.stock, p.stock_days ?? '-', p.price ?? '-', p.sales_30d ?? '-'].map(cell).join(' | '))]
      : ['none']),
    '',
    `orphanWinners (sold in an Auto campaign, no manual campaign for the product; ${orphans.length}):`,
    ...(orphans.length
      ? ['term | is_asin | product | source_campaign_id | clicks | orders | acos', ...orphans.map((o) => [o.term, o.is_asin ? 'yes' : 'no', o.asin ?? '-', o.source_campaign_id, o.clicks, o.orders, pctCell(o.acos)].map(cell).join(' | '))]
      : ['none']),
    '',
  ];
}

/** The first batch's request (kept for callers that plan one batch, and the tests). */
export function buildAutopilotMessages(s: AutopilotSnapshot): PlannerMessages {
  return buildAutopilotBatches(s)[0]!;
}

/**
 * The batches' answers as one plan: every assignment, flag and note; harvesting looks in
 * every campaign any batch chose, with the first batch's thresholds (it holds the highest
 * spend); negation and the summary are the first batch's.
 */
export function mergeBatchPlans(plans: AutopilotPlan[]): AutopilotPlan {
  const first = plans[0];
  if (!first) return { summary: '', assignments: [], harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 }, negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' }, notes: [], flags: [] };
  const harvestFrom = plans.find((p) => p.harvesting.enabled) ?? first;
  return {
    summary: first.summary,
    assignments: plans.flatMap((p) => p.assignments),
    harvesting: {
      enabled: plans.some((p) => p.harvesting.enabled),
      campaignIds: [...new Set(plans.flatMap((p) => p.harvesting.campaignIds))],
      minClicks: harvestFrom.harvesting.minClicks,
      maxAcosMultiple: harvestFrom.harvesting.maxAcosMultiple,
    },
    negation: first.negation,
    notes: [...new Set(plans.flatMap((p) => p.notes))],
    flags: plans.flatMap((p) => p.flags ?? []),
    budget_changes: plans.flatMap((p) => p.budget_changes ?? []),
    placement_changes: plans.flatMap((p) => p.placement_changes ?? []),
    new_campaigns: plans.flatMap((p) => p.new_campaigns ?? []),
  };
}

/** Preset choice for one campaign, from thresholds alone. Exported so it can be tested directly. */
export function fallbackPresetFor(
  c: AutopilotCampaignSnapshot,
  targetAcos: number,
): { presetKey: string; reason: string } | null {
  // A strategy on a paused or archived campaign can never fire — the rule engine only
  // touches live entities — so assigning one is pure clutter: a master rule, its sub-rules,
  // and a row in every later listing, for a campaign that will never bid again.
  if (c.state !== 'ENABLED') return null;

  const acos   = c.metrics.acos ?? 0;
  const orders = c.metrics.orders ?? 0;
  const clicks = c.metrics.clicks ?? 0;

  // Ad-type families have their own catalogs; the SP thresholds below do not transfer.
  if (c.adType === 'SPONSORED_BRANDS') {
    if (orders > 0 && acos > 0 && acos <= targetAcos) {
      return { presetKey: 'sb_grow_the_brand', reason: `ACoS ${round(acos, 1)}% is at or under the ${targetAcos}% target.` };
    }
    if (acos > targetAcos * 1.2) {
      return { presetKey: 'sb_protect_profit', reason: `ACoS ${round(acos, 1)}% is more than 20% over the ${targetAcos}% target.` };
    }
    return { presetKey: 'sb_maintain_efficiency', reason: `ACoS ${round(acos, 1)}% is close to the ${targetAcos}% target.` };
  }

  if (c.adType === 'SPONSORED_DISPLAY') {
    return { presetKey: 'sd_contextual', reason: `Default Sponsored Display handling at ACoS ${round(acos, 1)}%.` };
  }

  // Sponsored Products — the five documented thresholds, in order.
  // The age check requires a KNOWN age: `ageDays === null` means the campaign is missing
  // from all_campaign_list, not that it is new, and treating unknown as young would nurse
  // a long-running loss-maker instead of trimming it.
  if (c.ageDays !== null && c.ageDays < 45 && orders < 10) {
    return { presetKey: 'new_launch', reason: `Only ${c.ageDays}d old with ${orders} orders, still gathering data.` };
  }
  if (orders === 0 && clicks >= 50) {
    return { presetKey: 'reduce_acos', reason: `${clicks} clicks and no orders, spend is not converting.` };
  }
  if (orders >= 10 && acos > 0 && acos <= targetAcos * 0.7) {
    return { presetKey: 'scale_winners', reason: `ACoS ${round(acos, 1)}% is well under the ${targetAcos}% target with ${orders} orders.` };
  }
  if (acos > targetAcos * 1.2) {
    return { presetKey: 'reduce_acos', reason: `ACoS ${round(acos, 1)}% is more than 20% over the ${targetAcos}% target.` };
  }
  if (acos > 0 && acos >= targetAcos * 0.7 && acos <= targetAcos * 1.2) {
    return { presetKey: 'maintain_acos', reason: `ACoS ${round(acos, 1)}% is within range of the ${targetAcos}% target.` };
  }

  // Profitable, but not enough volume to scale on.
  //
  // This branch closes a hole the first real plans fell into: scale_winners requires 10+
  // orders and maintain_acos requires ACoS at or above 0.7x target, so a campaign beating
  // its target on thin volume — 5.4% ACoS with 5 orders — matched nothing and returned
  // null. The guard then had no safe substitute when the model wanted to CUT that campaign,
  // and had to leave it unmanaged. Holding is the right answer: it is already winning, it
  // just has not proved it at volume yet, and cutting a winner is the one thing that must
  // not happen by default.
  if (acos > 0 && acos < targetAcos * 0.7) {
    return { presetKey: 'maintain_acos', reason: `ACoS ${round(acos, 1)}% beats the ${targetAcos}% target on only ${orders} order(s), hold rather than cut.` };
  }

  // No spend, no signal — nothing to act on. Saying nothing is a valid plan.
  return null;
}

/**
 * The deterministic planner. Its output must ALWAYS survive the guard untouched — that
 * invariant is tested directly, because a fallback the guard rejects is no fallback at all.
 */
export function buildFallbackPlan(s: AutopilotSnapshot): AutopilotPlan {
  const targetAcos = s.settings.targetAcos;
  const assignments: PlanAssignment[] = [];

  // EVERY live campaign, not just the ones the model would have been shown. This runs when
  // the AI is unavailable, and it costs nothing per campaign, so capping it at
  // MAX_PROMPT_CAMPAIGNS only ever meant leaving the rest of the account unmanaged.
  for (const c of s.campaigns.filter(eligibleForPlanning)) {
    // Prompt v2: a locked campaign is left alone, and each row uses its own target.
    if (c.v2?.locked) continue;
    const choice = fallbackPresetFor(c, rowTargetOf(c, s));
    if (!choice) continue;
    // Never emit a preset the catalog does not carry: the guard would drop it, and a
    // fallback that trips its own validator is worse than no fallback.
    if (!PRESET_KEYS.includes(choice.presetKey)) continue;
    assignments.push({
      campaignId: c.campaignId,
      presetKey:  choice.presetKey,
      reason:     choice.reason.slice(0, 200),
      confidence: 'medium',
    });
  }

  return {
    summary: assignments.length
      ? `Rule-based plan: ${assignments.length} campaign(s) assigned against a ${targetAcos}% ACoS target.`
      : 'Rule-based plan: no campaign had enough signal to act on.',
    assignments,
    // Harvesting stays off in the fallback. Adding keywords is an expansion decision, and
    // making it without a model's read of the account is not a call thresholds should make.
    harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
    negation:   { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
    notes: ['Generated without AI, thresholds only.'],
    flags: [],
  };
}

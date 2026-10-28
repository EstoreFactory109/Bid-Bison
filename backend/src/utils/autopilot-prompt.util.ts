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
  PlanAssignment,
} from '../types/autopilot.types.js';

/**
 * How many campaigns reach the prompt. Everything beyond this is still managed by
 * whatever strategy it already has — it simply is not re-planned this cycle. Capping by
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

export function selectPromptCampaigns(s: AutopilotSnapshot): AutopilotCampaignSnapshot[] {
  return [...s.campaigns]
    .filter(eligibleForPlanning)
    .sort((a, b) => (b.metrics.spend ?? 0) - (a.metrics.spend ?? 0))
    .slice(0, MAX_PROMPT_CAMPAIGNS);
}

/**
 * A compact table rather than JSON. One row per campaign keeps a 60-campaign account
 * around 3-5k tokens; the same data as JSON roughly triples that for no gain in accuracy.
 */
export function summarizeSnapshotForPrompt(s: AutopilotSnapshot): string {
  const target = s.settings.targetAcos;
  const rows = selectPromptCampaigns(s).map((c) => [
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
    c.currentStrategy?.presetKey ?? 'none',
    // The deterministic answer, handed to the model as a starting point rather than
    // withheld. Asked to reason from raw numbers alone, the model produced inverted calls
    // — reading 6.7% ACoS against a 25% target as "high". Giving it the baseline turns the
    // task from "derive a rule" into "agree, or say why not", which is the judgement it is
    // actually good at.
    fallbackPresetFor(c, target)?.presetKey ?? 'none',
  ].join(' | '));

  const header = [
    'campaign_id | name | ad_type | state | age | impr | clicks | orders | spend | sales | acos_30d | acos_7d | spend_trend | current_strategy | baseline',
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

/** The response schema handed to OpenAI's structured output. */
export function planJsonSchema(): { name: string; schema: Record<string, unknown> } {
  return {
    name: 'autopilot_plan',
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['summary', 'assignments', 'harvesting', 'negation', 'notes'],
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
      },
    },
  };
}

export function buildAutopilotMessages(s: AutopilotSnapshot): {
  systemPrompt: string;
  messages: AiMessage[];
  jsonSchema: { name: string; schema: Record<string, unknown> };
} {
  const { targetAcos, breakEven, bidFloor, bidCeiling, aggressiveness } = s.settings;

  const systemPrompt = [
    'You are an Amazon Advertising strategist. You assign a pre-built bid strategy to each campaign.',
    '',
    'You do NOT set bids. You do NOT write rules. You choose, for each campaign, which of the',
    'strategies below should manage it. A deterministic engine then executes that strategy.',
    '',
    'AVAILABLE STRATEGIES (use the exact key; never invent one):',
    presetCatalogForPrompt(),
    '',
    'HARD CONSTRAINTS:',
    `- Every ACoS number is a PERCENTAGE. The account target is ${targetAcos}%.`,
    breakEven != null
      ? `- Break-even ACoS is ${breakEven}%, so the liquidate strategy is available.`
      : '- No break-even ACoS is configured, so you must NOT use the liquidate strategy.',
    '- A strategy must match its campaign ad type. SP_PRODUCTS campaigns take SP strategies,',
    '  SP_BRANDS campaigns take sb_* strategies, SP_DISPLAY campaigns take sd_* strategies.',
    '- sb_video_grow is for Sponsored Brands VIDEO campaigns and sb_grow_the_brand for',
    '  Product Collection ones. Both declare the same ad type, so nothing can check this for',
    '  you, judge it from the campaign name and be conservative when it is ambiguous.',
    '- Assign each campaign at most once.',
    '- Only use campaign_id values that appear in the table you are given.',
    '',
    'HOW ACoS MAPS TO A STRATEGY (Sponsored Products):',
    `  The target is ${targetAcos}%. LOWER ACoS is BETTER, it means more sales per unit of spend.`,
    `  - at or below ${round(targetAcos * 0.7, 1)}% with 10+ orders  → scale_winners  (already profitable; bid up)`,
    `  - between ${round(targetAcos * 0.7, 1)}% and ${round(targetAcos * 1.2, 1)}%      → maintain_acos  (in the band; hold)`,
    `  - above ${round(targetAcos * 1.2, 1)}%                        → reduce_acos    (overspending; bid down)`,
    '  - under 45 days old with fewer than 10 orders    → new_launch     (still gathering data)',
    '  - 50+ clicks and zero orders                     → reduce_acos    (spend is not converting)',
    '',
    'THE BASELINE COLUMN, AND WHAT YOU ARE ACTUALLY FOR:',
    '- Every row carries a `baseline`: the strategy the rules above would pick on their own.',
    '- Code already computes that, perfectly and for free. Repeating it adds nothing.',
    '- You are here for what the numbers CANNOT say. For every campaign, check the list',
    '  below before accepting the baseline. If any item applies, override it and name the',
    '  signal in your reason.',
    '',
    'SIGNALS THE NUMBERS CANNOT SEE, check each campaign against these:',
    '1. MATCH TYPE, from the end of the name (Broad / Phrase / Exact / Auto).',
    '   Broad and Auto discover new terms and run a naturally higher ACoS; judging them by',
    '   the same bar as Exact strangles discovery. An Exact campaign at target is already',
    '   doing its job; a Broad one at target may be worth pushing.',
    '2. SEASONAL OR EVENT CAMPAIGNS, names carrying "Prime Day", "BFCM", "Holiday", a year',
    '   or a month. Judge these on where they are in their cycle, not on a flat 30-day ACoS.',
    '3. BRANDED vs GENERIC, a name with "Branded", "Brand KW" or the seller own brand is',
    '   brand defence. A high ACoS there is often the price of not losing your own name, and',
    '   cutting it invites competitors onto your listing.',
    '4. SPONSORED BRANDS VIDEO vs PRODUCT COLLECTION, both declare SP_BRANDS, so ONLY the',
    '   name distinguishes them. A video campaign takes sb_video_grow and is judged patiently;',
    '   a product collection takes sb_grow_the_brand.',
    '5. TREND, compare acos_7d with acos_30d. A campaign inside the band but moving sharply',
    '   the wrong way deserves reduce_acos before it drifts out; one recovering fast deserves',
    '   patience the 30-day average does not yet show.',
    '6. CATCH-ALL / SEEDING campaigns exist to find terms, not to convert efficiently.',
    '',
    '- If none of these apply, agree with the baseline and say so briefly. That is a real',
    '  answer, not a failure, but do not reach it without checking.',
    '- An override that only restates the ACoS in different words will be rejected.',
    '',
    'KEYWORD HARVESTING AND NEGATION:',
    '- Two account-level behaviours run daily against the search-term report. The SELLER',
    '  switches each one on or off in their settings; your `enabled` is advice only. Your job',
    '  is to choose WHERE harvesting looks (`campaignIds`) and the thresholds below.',
    '',
    '- harvesting: promotes search terms that are already converting into proper keywords.',
    '  Enable it when the account has broad/auto/catch-all campaigns with real click volume -',
    '  those are where undiscovered terms live. Set `campaignIds` to those campaigns only;',
    '  harvesting out of an Exact campaign finds nothing, because it has nothing to discover.',
    '    · minClicks: how many clicks a term needs before it is trusted. 10-15 for a busy',
    '      account, 20+ where traffic is thin and you want more certainty.',
    '    · maxAcosMultiple: the worst ACoS a term may have and still be promoted, as a',
    '      multiple of target. 1.0 promotes only already-profitable terms; 1.2-1.5 accepts',
    '      terms that are close and likely to improve once they have their own bid.',
    '',
    '- negation: adds search terms that spend without ever converting as negative keywords.',
    '  Enable it when campaigns show clicks with no orders, spend leaking on terms that',
    '  will not convert.',
    '    · minClicksNoSale: clicks with zero orders before a term is negated. Too low and',
    '      you cut terms that had not yet had a fair chance; 15-25 is usually right.',
    '    · matchType: NEGATIVE_EXACT blocks that exact term only and is the safe default.',
    '      NEGATIVE_PHRASE blocks everything containing it, powerful and easy to overreach,',
    '      so use it only when a whole theme is clearly irrelevant to the product.',
    '',
    '- Set `enabled` false when the account does not show the pattern that calls for it; the',
    '  seller still decides, and your thresholds are what keeps it careful.',
    '',
    'JUDGEMENT:',
    `- Bids will be held between ${bidFloor} and ${bidCeiling} in account currency, whatever you choose.`,
    `- The seller has asked for a ${aggressiveness} approach.`,
    '- Campaign age matters more than it looks. A young campaign with a high ACoS has not',
    '  finished gathering conversions; treating it like a failing mature campaign kills launches.',
    '- A campaign whose current_strategy is already right needs no change. Re-affirming it is',
    '  a valid and often correct answer. Do not churn strategies to look busy.',
    '- Leave a campaign out of the plan entirely if you have no good reason to act on it.',
    '',
    'THE REASON FIELD:',
    '- The seller reads these, and they can already see the ACoS. "ACoS is 63.2%,',
    '  overspending" tells them nothing they did not know.',
    '- Say what you noticed and what it means for them. Compare the good and the poor:',
    '    poor: "ACoS is 44.3%, overspending; needs aggressive trimming."',
    '    good: "Broad match at 44.3% against a 20% target, and the 7-day figure is worse',
    '           still, trimming bids before it drifts further."',
    '    good: "Prime Day campaign, 93 days old and past its peak; holding rather than',
    '           scaling while seasonal demand unwinds."',
    '- Use the ACTUAL figures from the row you are describing. Never carry a number over',
    '  from a neighbouring row: sibling campaigns share a product name and differ only by',
    '  match type, and mixing them up produces advice for the wrong campaign.',
  ].filter(Boolean).join('\n');

  const acct = s.account;
  const eligible = s.campaigns.filter(eligibleForPlanning).length;
  const shown = Math.min(eligible, MAX_PROMPT_CAMPAIGNS);
  const userContent = [
    `Marketplace ${s.marketplaceId} (${s.currency}). Window ${s.dateRange.start} to ${s.dateRange.end}.`,
    '',
    `Account totals: spend ${round(acct.spend ?? 0)}, sales ${round(acct.sales ?? 0)}, ` +
      `orders ${Math.round(acct.orders ?? 0)}, ACoS ${round(acct.acos ?? 0, 1)}%, target ${targetAcos}%.`,
    '',
    // Counts the ELIGIBLE campaigns, not the raw snapshot: saying "60 of 315" when 4 of
    // those 315 were never candidates misstates what the model is choosing from.
    `Campaigns (${shown} of ${eligible} live, highest spend first):`,
    summarizeSnapshotForPrompt(s),
    '',
    'Produce the plan.',
  ].join('\n');

  return {
    systemPrompt,
    messages: [{ role: 'user', content: userContent }],
    jsonSchema: planJsonSchema(),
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
    const choice = fallbackPresetFor(c, targetAcos);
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
  };
}

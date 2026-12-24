/**
 * rule-presets.ts — "AI Strategies" catalog (additive feature).
 *
 * Each preset is a ready-made bid strategy from the Bid-Bison Rule-Set Library.
 * A preset expands into ONE master rule + several ordered `bid` sub-rules that the
 * existing rule-evaluation engine already knows how to run — so this feature adds
 * NO new evaluation logic and changes nothing about how custom rules work.
 *
 * Design rules (so we need no engine changes):
 *  - Every threshold is stored as a MULTIPLE of the user's Target ACoS (T) — or, for
 *    the Liquidate preset, Break-even ACoS (BE). At apply-time we multiply it out into
 *    the absolute numbers the engine already accepts (`acos > 1.5×T` with T=25 → 37.5).
 *  - Tiers within a preset are MUTUALLY EXCLUSIVE by construction, so at most one tier
 *    matches any given keyword. This makes tier ordering irrelevant and avoids relying
 *    on any new "priority" column.
 *  - Floor & ceiling are applied as hard caps (min_bid / max_bid) on EVERY tier.
 *
 * NOTE on lookback/cadence: Phase 0 reuses the engine's default 30-day lookback and the
 * standard daily evaluation cadence (same as any custom rule). The PDF's per-preset
 * lookbacks (14 days) and cadences are a later, backward-compatible enhancement — see
 * AMAZON_ADS_AI_STRATEGIES_IMPLEMENTATION_PLAN.md. `lookbackDays` / `runEveryDays` are
 * carried here as metadata only (surfaced to the UI), not yet enforced by the engine.
 */

import type {
  RuleAttribute,
  ConditionOperator,
  BidChangeType,
  BidValueType,
} from '../types/advertising.types.js';
import { strategyNameKey } from '../utils/strategy-name.util.js';

/** One criterion of a tier. `ofTarget`/`ofBreakEven` mark a value as a multiple of T/BE. */
export interface PresetCriterion {
  attribute: RuleAttribute;
  operator: ConditionOperator;
  value: number;
  /** Multiply `value` by the user's Target ACoS (T) at apply-time. */
  ofTarget?: boolean;
  /** Multiply `value` by the user's Break-even ACoS (BE) at apply-time. */
  ofBreakEven?: boolean;
}

export interface PresetAction {
  type: BidChangeType;          // INCREASE | DECREASE | SET_TO
  value: number;                // percentage or fixed amount (ignored when toFloor)
  valueType: BidValueType;      // PERCENTAGE | FIXED
  /** Informational: increase is capped by max_bid (ceiling) which we always set. */
  toCeiling?: boolean;
  /** "Pause"-equivalent: SET_TO the configured bid floor (PDF allows "drop to bid floor"). */
  toFloor?: boolean;
}

export interface PresetTier {
  code: string;                 // 'M1'
  label: string;                // 'Slightly over'
  criteria: PresetCriterion[];  // ANDed together by the engine
  action: PresetAction;
}

export type PresetAdType = 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';

export interface RulePreset {
  key: string;                  // 'maintain_acos'
  name: string;                 // 'Maintain ACoS, Set the Cruise Control'
  tagline: string;              // short card subtitle
  description: string;          // longer card body
  adType?: PresetAdType;        // defaults to SPONSORED_PRODUCTS when omitted
  recommended?: boolean;
  needsBreakEven?: boolean;     // Liquidate requires a Break-even ACoS input
  runEveryDays: number;         // metadata (PDF cadence)
  lookbackDays: number;         // metadata (PDF lookback)
  tiers: PresetTier[];
}

export const RULE_PRESETS: RulePreset[] = [
  // ── 1. New Launch ──────────────────────────────────────────────────────────
  {
    key: 'new_launch',
    name: 'New Launch, Get Found Fast',
    tagline: 'For brand-new products (first 4–8 weeks).',
    description:
      'Chases impressions, clicks, early sales and rank. Tolerates a high ACoS on purpose, ' +
      'trims obvious waste, but does not kill keywords early.',
    runEveryDays: 3,
    lookbackDays: 14,
    tiers: [
      {
        code: 'L1', label: 'Reward early converters',
        criteria: [
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
          { attribute: 'acos', operator: '<=', value: 2, ofTarget: true },
        ],
        action: { type: 'INCREASE', value: 15, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'L2', label: 'Unstick visible-but-unclicked',
        criteria: [
          { attribute: 'impressions', operator: '>=', value: 1000 },
          { attribute: 'clicks', operator: '<=', value: 3 },
          { attribute: 'unit_ordered', operator: '=', value: 0 }, // exclusivity vs L1
        ],
        action: { type: 'INCREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      {
        code: 'L3', label: 'Trim, don\'t kill',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 15 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      // L4 ("spend ≥ 3× product price") omitted — requires per-ASIN product price (deferred).
    ],
  },

  // ── 2. Scale Winners ───────────────────────────────────────────────────────
  {
    key: 'scale_winners',
    name: 'Scale Winners, Pour Fuel on What Works',
    tagline: 'Already profitable and want top-line growth.',
    description:
      'Pushes profitable keywords hard while still trimming the worst performers. ' +
      'Best for accounts that can absorb more spend on proven winners.',
    runEveryDays: 3,
    lookbackDays: 30,
    tiers: [
      {
        code: 'G1', label: 'Lots of room, push hard',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.6, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 3 },
        ],
        action: { type: 'INCREASE', value: 15, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'G2', label: 'Some room, push gently',
        criteria: [
          { attribute: 'acos', operator: '>', value: 0.6, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 3 },
        ],
        action: { type: 'INCREASE', value: 6, valueType: 'PERCENTAGE' },
      },
      {
        code: 'G3', label: 'Trim laggards',
        criteria: [
          { attribute: 'acos', operator: '>=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 10 },
        ],
        action: { type: 'DECREASE', value: 12, valueType: 'PERCENTAGE' },
      },
      {
        code: 'G4', label: 'Cut dead weight',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 20 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
      },
      // G5 "hold the middle band" (ACoS between T and 1.5×T) = no matching tier → engine holds.
    ],
  },

  // ── 3. Maintain ACoS (recommended default) ─────────────────────────────────
  {
    key: 'maintain_acos',
    name: 'Maintain ACoS, Set the Cruise Control',
    tagline: 'The workhorse for steady-state products.',
    description:
      'Nudges bids toward a band around your target and, critically, does nothing inside ' +
      'the acceptable band so bids stop oscillating. The safe default for most products.',
    recommended: true,
    runEveryDays: 7,
    lookbackDays: 30,
    tiers: [
      {
        code: 'M2', label: 'Well over',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 10 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      {
        code: 'M1', label: 'Slightly over',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.2, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 10 },
        ],
        action: { type: 'DECREASE', value: 8, valueType: 'PERCENTAGE' },
      },
      {
        code: 'M4', label: 'No-convert waste',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 20 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
      },
      {
        code: 'M3', label: 'Room to grow',
        criteria: [
          { attribute: 'acos', operator: '<', value: 0.75, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 6, valueType: 'PERCENTAGE' },
      },
      // M5 "in the band" (0.75×T–1.2×T) = no matching tier → engine holds (anti-oscillation).
    ],
  },

  // ── 4. Reduce ACoS / Protect Profit ────────────────────────────────────────
  {
    key: 'reduce_acos',
    name: 'Reduce ACoS, Tighten the Belt',
    tagline: 'For mature products or when budget is tightening.',
    description:
      'Aggressive on waste, defends margin, and keeps only the clearly cheap winners. ' +
      'Use when profitability matters more than growth.',
    runEveryDays: 4,
    lookbackDays: 30,
    tiers: [
      {
        code: 'P2', label: 'Well over target',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
        ],
        action: { type: 'DECREASE', value: 25, valueType: 'PERCENTAGE' },
      },
      {
        code: 'P1', label: 'Over target',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      {
        code: 'P3', label: 'Kill waste',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 12 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'SET_TO', value: 0, valueType: 'FIXED', toFloor: true },
      },
      {
        code: 'P5', label: 'Keep cheap winners',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.5, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 3 },
        ],
        action: { type: 'INCREASE', value: 4, valueType: 'PERCENTAGE' },
      },
      // P4 ("CVR < 50% of campaign avg") omitted — needs relative-to-average compare (deferred).
    ],
  },

  // ── 5. Liquidate / Clear Stock ─────────────────────────────────────────────
  {
    key: 'liquidate',
    name: 'Liquidate / Clear Stock, Move It',
    tagline: 'Velocity over profit. Clear aging or overstocked inventory.',
    description:
      'Prioritises sales velocity; ACoS is secondary. Requires your Break-even ACoS so it ' +
      'knows how far it can push while still selling at or near break-even.',
    needsBreakEven: true,
    runEveryDays: 2,
    lookbackDays: 14,
    tiers: [
      {
        code: 'C1', label: 'Anything profitable, push',
        criteria: [
          { attribute: 'unit_ordered', operator: '>=', value: 1 },
          { attribute: 'acos', operator: '<=', value: 1, ofBreakEven: true },
        ],
        action: { type: 'INCREASE', value: 25, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'C2', label: 'Sells but pricey, still push',
        criteria: [
          { attribute: 'unit_ordered', operator: '>=', value: 1 },
          { attribute: 'acos', operator: '>', value: 1, ofBreakEven: true },
        ],
        action: { type: 'INCREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      {
        code: 'C3', label: 'Cut pure waste only',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 25 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
    ],
  },

  // ════════════════════════════════════════════════════════════════════════════
  // SPONSORED BRANDS (CPC keyword + product targeting)
  // SB-specific: looser click guards (cut from clicks ≥ 8), and the NTB order-share
  // signal (new-to-brand orders ÷ total orders). Tiers are mutually exclusive.
  // ════════════════════════════════════════════════════════════════════════════

  // ── SB-1. Grow the Brand (default for most SB) ──────────────────────────────
  {
    key: 'sb_grow_the_brand',
    name: 'SB · Grow the Brand',
    tagline: 'Default for most Sponsored Brands campaigns, a growth/awareness play.',
    description:
      'Leans into reach and new customers: pushes efficient winners and high new-to-brand ' +
      'terms, while trimming laggards and cutting dead weight.',
    adType: 'SPONSORED_BRANDS',
    recommended: true,
    runEveryDays: 4,
    lookbackDays: 30,
    tiers: [
      {
        code: 'Push winners', label: 'Push efficient winners',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.7, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 12, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'Reward NTB', label: 'Reward new-customer terms',
        criteria: [
          { attribute: 'ntb_order_share', operator: '>=', value: 50 },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
          { attribute: 'acos', operator: '>', value: 0.7, ofTarget: true },   // exclusivity vs Push
          { attribute: 'acos', operator: '<=', value: 1.3, ofTarget: true },
        ],
        action: { type: 'INCREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Trim laggards', label: 'Trim laggards',
        criteria: [
          { attribute: 'acos', operator: '>=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 10 },
        ],
        action: { type: 'DECREASE', value: 12, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Cut dead weight', label: 'Cut dead weight',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 15 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      // Hold the band: nothing matched → no change.
    ],
  },

  // ── SB-2. Maintain Efficiency ───────────────────────────────────────────────
  {
    key: 'sb_maintain_efficiency',
    name: 'SB · Maintain Efficiency',
    tagline: 'Steady-state band control for Sponsored Brands.',
    description:
      'Same anti-oscillation logic as SP Maintain, tuned for SB: nudges bids toward your ' +
      'target band and holds inside it so bids stop thrashing.',
    adType: 'SPONSORED_BRANDS',
    runEveryDays: 7,
    lookbackDays: 30,
    tiers: [
      {
        code: 'Well over', label: 'Well over',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Slightly over', label: 'Slightly over',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.2, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
        ],
        action: { type: 'DECREASE', value: 8, valueType: 'PERCENTAGE' },
      },
      {
        code: 'No-convert waste', label: 'No-convert waste',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 15 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 18, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Room to grow', label: 'Room to grow',
        criteria: [
          { attribute: 'acos', operator: '<', value: 0.75, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 6, valueType: 'PERCENTAGE' },
      },
      // In the band (0.75×T–1.2×T) → no change.
    ],
  },

  // ── SB-3. Protect Profit (shields high-NTB terms from cuts) ─────────────────
  {
    key: 'sb_protect_profit',
    name: 'SB · Protect Profit',
    tagline: 'Defends margin, but shields high new-to-brand terms from the hatchet.',
    description:
      'Aggressive on waste while protecting new-customer acquisition: terms with high ' +
      'new-to-brand order share are only softened (never paused), even when over target.',
    adType: 'SPONSORED_BRANDS',
    runEveryDays: 4,
    lookbackDays: 30,
    tiers: [
      {
        code: 'Shield NTB', label: 'Shield new-customer terms',
        criteria: [
          { attribute: 'ntb_order_share', operator: '>=', value: 50 },
          { attribute: 'acos', operator: '>', value: 1, ofTarget: true },
        ],
        action: { type: 'DECREASE', value: 10, valueType: 'PERCENTAGE' }, // soften, never pause
      },
      {
        code: 'Well over target', label: 'Well over target',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
          { attribute: 'ntb_order_share', operator: '<', value: 50 },
        ],
        action: { type: 'DECREASE', value: 25, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Over target', label: 'Over target',
        criteria: [
          { attribute: 'acos', operator: '>', value: 1, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
          { attribute: 'ntb_order_share', operator: '<', value: 50 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Kill waste', label: 'Kill waste',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 12 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
          { attribute: 'ntb_order_share', operator: '<', value: 50 },
        ],
        action: { type: 'SET_TO', value: 0, valueType: 'FIXED', toFloor: true },
      },
      {
        code: 'Keep cheap winners', label: 'Keep cheap winners',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.5, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 3 },
        ],
        action: { type: 'INCREASE', value: 4, valueType: 'PERCENTAGE' },
      },
    ],
  },

  // ── SB Video. Grow the Brand (patient variant for SB Video campaigns) ───────
  // SB Video runs high impressions and lower direct CVR, so it is judged on a more
  // patient curve than Product Collection: a longer 45-day window and a higher cut
  // threshold (clicks ≥ 12) before trimming.
  {
    key: 'sb_video_grow',
    name: 'SB Video · Grow the Brand (patient)',
    tagline: 'A more patient Grow-the-Brand for Sponsored Brands Video campaigns.',
    description:
      'Same growth logic as SB Grow the Brand, but more patient, a 45-day window and ' +
      'higher click thresholds before cutting, because video runs high impressions and ' +
      'lower direct conversion.',
    adType: 'SPONSORED_BRANDS',
    runEveryDays: 4,
    lookbackDays: 45,
    tiers: [
      {
        code: 'Push winners', label: 'Push efficient winners',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.7, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 12, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'Reward NTB', label: 'Reward new-customer terms',
        criteria: [
          { attribute: 'ntb_order_share', operator: '>=', value: 50 },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
          { attribute: 'acos', operator: '>', value: 0.7, ofTarget: true },
          { attribute: 'acos', operator: '<=', value: 1.3, ofTarget: true },
        ],
        action: { type: 'INCREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Trim laggards', label: 'Trim laggards',
        criteria: [
          { attribute: 'acos', operator: '>=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 12 },   // patient: 12 vs 10
        ],
        action: { type: 'DECREASE', value: 12, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Cut dead weight', label: 'Cut dead weight',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 12 },   // patient: 12 vs 15
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
    ],
  },

  // ════════════════════════════════════════════════════════════════════════════
  // SPONSORED DISPLAY (target level — ASIN / category / audience; CPC lanes)
  // Optimized at target level (no search terms). vCPM (Lane C) is deferred — the
  // worker skips vCPM campaigns. The user assigns a lane per campaign.
  // ════════════════════════════════════════════════════════════════════════════

  // ── SD Lane A. Contextual / Product Targeting (CPC) ─────────────────────────
  {
    key: 'sd_contextual',
    name: 'SD · Contextual Targeting',
    tagline: 'Sponsored Display product/category targeting, the closest thing to SP.',
    description:
      'Same logic as Sponsored Products with looser guards and a longer window: pushes ' +
      'winners, trims laggards, and cuts waste on contextual (product/category) targets.',
    adType: 'SPONSORED_DISPLAY',
    recommended: true,
    runEveryDays: 4,
    lookbackDays: 30,
    tiers: [
      {
        code: 'Push winners', label: 'Push winners',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 0.7, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 12, valueType: 'PERCENTAGE', toCeiling: true },
      },
      {
        code: 'Trim laggards', label: 'Trim laggards',
        criteria: [
          { attribute: 'acos', operator: '>=', value: 1.5, ofTarget: true },
          { attribute: 'clicks', operator: '>=', value: 8 },
        ],
        action: { type: 'DECREASE', value: 12, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Cut waste', label: 'Cut waste',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 15 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Room to grow', label: 'Room to grow',
        criteria: [
          { attribute: 'acos', operator: '>', value: 0.7, ofTarget: true },   // exclusivity vs Push
          { attribute: 'acos', operator: '<', value: 0.75, ofTarget: true },
          { attribute: 'unit_ordered', operator: '>=', value: 2 },
        ],
        action: { type: 'INCREASE', value: 6, valueType: 'PERCENTAGE' },
      },
      // Hold the band (0.75×T–1.5×T) → no change.
    ],
  },

  // ── SD Lane B. Audiences / Remarketing (CPC) ────────────────────────────────
  // Views/purchase remarketing assists conversions you don't see on last click, so
  // last-click ACoS reads worse than reality. Judge against a working T_rm = 1.4×T —
  // folded into the thresholds below (1.4×T, 2.8×T). Patient: 45-day lookback.
  {
    key: 'sd_audiences',
    name: 'SD · Audiences / Remarketing',
    tagline: 'For Sponsored Display audience/remarketing, patient, last-click-aware.',
    description:
      'Remarketing assists conversions you do not see on last click, so it judges against ' +
      'a relaxed working target (1.4× your ACoS) and only cuts egregious waste.',
    adType: 'SPONSORED_DISPLAY',
    runEveryDays: 7,
    lookbackDays: 45,
    tiers: [
      {
        code: 'Push converters', label: 'Push converters',
        criteria: [
          { attribute: 'acos', operator: '<=', value: 1.4, ofTarget: true },   // ≤ T_rm
          { attribute: 'unit_ordered', operator: '>=', value: 1 },
        ],
        action: { type: 'INCREASE', value: 10, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Trim heavy losers', label: 'Trim heavy losers',
        criteria: [
          { attribute: 'acos', operator: '>', value: 2.8, ofTarget: true },    // > 2× T_rm
          { attribute: 'clicks', operator: '>=', value: 10 },
        ],
        action: { type: 'DECREASE', value: 12, valueType: 'PERCENTAGE' },
      },
      {
        code: 'Cut real waste only', label: 'Cut real waste only',
        criteria: [
          { attribute: 'clicks', operator: '>=', value: 25 },
          { attribute: 'unit_ordered', operator: '=', value: 0 },
        ],
        action: { type: 'DECREASE', value: 15, valueType: 'PERCENTAGE' },
      },
      // Hold otherwise → no change.
    ],
  },
];

/** Default hard guardrails (PDF: floor $0.20, ceiling $2.50). */
/**
 * Autopilot "Ask me first" before the seller approves a plan: only the no-sale cut of each ad
 * type (the same tier the full strategies carry: maintain_acos M4, sb_protect_profit Kill waste,
 * sd_contextual Cut waste), so wasted spend comes down from the start and nothing is raised.
 * Created by autopilotWasteGuardService only: NOT in RULE_PRESETS, so the planner, the AI
 * Strategies catalog and the prompt never offer them. Found by key and name like any preset.
 */
export const WASTE_GUARD_PRESETS: RulePreset[] = [
  {
    key: 'waste_guard_sp',
    name: 'Cut Wasted Spend (Autopilot)',
    tagline: 'Lowers bids on keywords that spend with no sales. Raises nothing.',
    description: 'Runs while an Autopilot plan waits for your approval.',
    runEveryDays: 2,
    lookbackDays: 30,
    tiers: [{
      code: 'W1', label: 'No-convert waste',
      criteria: [
        { attribute: 'clicks', operator: '>=', value: 20 },
        { attribute: 'unit_ordered', operator: '=', value: 0 },
      ],
      action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
    }],
  },
  {
    key: 'waste_guard_sb',
    name: 'SB · Cut Wasted Spend (Autopilot)',
    adType: 'SPONSORED_BRANDS',
    tagline: 'Lowers bids on keywords that spend with no sales. Raises nothing.',
    description: 'Runs while an Autopilot plan waits for your approval.',
    runEveryDays: 2,
    lookbackDays: 30,
    tiers: [{
      code: 'W1', label: 'Kill waste',
      criteria: [
        { attribute: 'clicks', operator: '>=', value: 12 },
        { attribute: 'unit_ordered', operator: '=', value: 0 },
      ],
      action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
    }],
  },
  {
    key: 'waste_guard_sd',
    name: 'SD · Cut Wasted Spend (Autopilot)',
    adType: 'SPONSORED_DISPLAY',
    tagline: 'Lowers bids on targets that spend with no sales. Raises nothing.',
    description: 'Runs while an Autopilot plan waits for your approval.',
    runEveryDays: 2,
    lookbackDays: 30,
    tiers: [{
      code: 'W1', label: 'Cut waste',
      criteria: [
        { attribute: 'clicks', operator: '>=', value: 15 },
        { attribute: 'unit_ordered', operator: '=', value: 0 },
      ],
      action: { type: 'DECREASE', value: 20, valueType: 'PERCENTAGE' },
    }],
  },
];

/** The guard preset for an ad type (SP when unknown). */
export function wasteGuardPresetFor(adType: string | null | undefined): RulePreset {
  const t = String(adType ?? '').toUpperCase();
  return WASTE_GUARD_PRESETS.find((p) => (p.adType ?? 'SPONSORED_PRODUCTS') === t) ?? WASTE_GUARD_PRESETS[0]!;
}

export const PRESET_DEFAULT_BID_FLOOR = 0.2;
export const PRESET_DEFAULT_BID_CEILING = 2.5;

/**
 * A preset by the name a seller saw. History rows store the NAME, and the names were later
 * re-punctuated ("Reduce ACoS — Tighten the Belt" became "Reduce ACoS, Tighten the Belt"),
 * so dashes, commas and spacing are ignored when matching.
 */
export function getPresetByName(name: string | null | undefined): RulePreset | undefined {
  if (!name) return undefined;
  const want = strategyNameKey(name);
  return [...RULE_PRESETS, ...WASTE_GUARD_PRESETS].find((p) => strategyNameKey(p.name) === want);
}

export function getPresetByKey(key: string): RulePreset | undefined {
  return RULE_PRESETS.find((p) => p.key === key) ?? WASTE_GUARD_PRESETS.find((p) => p.key === key);
}

/** Catalog shape sent to the dashboard (no internal threshold encoding leaked as logic). */
export function listPresetsForClient() {
  return RULE_PRESETS.map((p) => ({
    key: p.key,
    name: p.name,
    tagline: p.tagline,
    description: p.description,
    ad_type: p.adType ?? 'SPONSORED_PRODUCTS',
    recommended: Boolean(p.recommended),
    needs_break_even: Boolean(p.needsBreakEven),
    run_every_days: p.runEveryDays,
    lookback_days: p.lookbackDays,
    default_bid_floor: PRESET_DEFAULT_BID_FLOOR,
    default_bid_ceiling: PRESET_DEFAULT_BID_CEILING,
    tiers: p.tiers.map((t) => ({ code: t.code, label: t.label })),
  }));
}

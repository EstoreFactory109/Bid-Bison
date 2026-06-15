/**
 * verify-rule-logic.ts — A0 safety net for the SB/SD work.
 *
 * Pure-function regression + unit checks that need NO database, Redis, or network.
 * Run:  npx tsx scripts/verify-rule-logic.ts
 *
 * Purpose: lock the Sponsored Products decision logic (criteria evaluation + bid math) so
 * any later SB/SD change that accidentally alters it fails loudly here, and validate the
 * new additive pieces (ad-type resolution, new metric attributes).
 */

import { computeNewBid } from '../src/utils/rule-engine.util.js';
import { evaluateAllConditions, resolveAttribute } from '../src/utils/condition-evaluator.util.js';
import { parseStrategyAdType, parseStrategyLookbackDays } from '../src/utils/ad-type.util.js';
import { RULE_PRESETS, getPresetByKey } from '../src/config/rule-presets.js';
import type { PresetCriterion } from '../src/config/rule-presets.js';
import type { RuleCondition } from '../src/types/advertising.types.js';

let passed = 0;
let failed = 0;

function check(name: string, got: unknown, want: unknown): void {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) {
    passed++;
  } else {
    failed++;
    console.error(`  ✗ ${name}\n      got:  ${g}\n      want: ${w}`);
  }
}

// ── SP BID-MATH REGRESSION (must never change) ────────────────────────────────
console.log('SP bid math (computeNewBid) — regression baseline');
check('DECREASE 15% of 1.00', computeNewBid(1.0, { bid_change_type: 'DECREASE', bid_value: 15, bid_value_type: 'PERCENTAGE' }), 0.85);
check('INCREASE 10% of 2.00', computeNewBid(2.0, { bid_change_type: 'INCREASE', bid_value: 10, bid_value_type: 'PERCENTAGE' }), 2.2);
check('SET_TO fixed 0.75',    computeNewBid(1.0, { bid_change_type: 'SET_TO',   bid_value: 0.75, bid_value_type: 'FIXED' }), 0.75);
check('max_bid ceiling caps INCREASE', computeNewBid(2.4, { bid_change_type: 'INCREASE', bid_value: 50, bid_value_type: 'PERCENTAGE', max_bid: 2.5 }), 2.5);
check('min_bid floor caps DECREASE',   computeNewBid(0.25, { bid_change_type: 'DECREASE', bid_value: 50, bid_value_type: 'PERCENTAGE', min_bid: 0.2 }), 0.2);
check('never below 0', computeNewBid(0.1, { bid_change_type: 'DECREASE', bid_value: 100, bid_value_type: 'FIXED' }), 0);

// ── SP CRITERIA EVALUATION REGRESSION (AND logic) ─────────────────────────────
console.log('SP criteria evaluation (AND logic) — regression baseline');
const acosHigh: RuleCondition[] = [
  { attribute: 'acos', operator: '>=', value: 40 },
  { attribute: 'clicks', operator: '>=', value: 10 },
];
check('both true → pass', evaluateAllConditions({ acos: 45, clicks: 12 }, acosHigh).passed, true);
check('one false → fail', evaluateAllConditions({ acos: 45, clicks: 3 }, acosHigh).passed, false);
check('empty criteria → fail', evaluateAllConditions({ acos: 45 }, []).passed, false);
check('missing metric treated as 0', resolveAttribute('acos', {}), 0);

// ── NEW: ad-type resolution (defaults to SP for everything legacy) ────────────
console.log('Ad-type resolution (new, additive)');
check('null description → SP', parseStrategyAdType(null), 'SPONSORED_PRODUCTS');
check('empty string → SP', parseStrategyAdType(''), 'SPONSORED_PRODUCTS');
check('non-JSON text → SP', parseStrategyAdType('just a description'), 'SPONSORED_PRODUCTS');
check('SP strategy json (no ad_type) → SP', parseStrategyAdType('{"preset_key":"maintain_acos"}'), 'SPONSORED_PRODUCTS');
check('SB strategy json → SB', parseStrategyAdType('{"ad_type":"SPONSORED_BRANDS"}'), 'SPONSORED_BRANDS');
check('SD strategy json → SD', parseStrategyAdType('{"ad_type":"SPONSORED_DISPLAY"}'), 'SPONSORED_DISPLAY');
check('bogus ad_type → SP', parseStrategyAdType('{"ad_type":"SPONSORED_TV"}'), 'SPONSORED_PRODUCTS');

// ── NEW: new metric attributes resolve from a metrics object ──────────────────
console.log('New metric attributes (additive)');
check('ntb_order_share resolves', resolveAttribute('ntb_order_share', { ntb_order_share: 55 }), 55);
check('cost_per_dpv resolves', resolveAttribute('cost_per_dpv', { cost_per_dpv: 0.42 }), 0.42);
const ntbRule: RuleCondition[] = [{ attribute: 'ntb_order_share', operator: '>=', value: 50 }];
check('ntb criteria passes', evaluateAllConditions({ ntb_order_share: 55 }, ntbRule).passed, true);
check('ntb criteria fails', evaluateAllConditions({ ntb_order_share: 20 }, ntbRule).passed, false);

// ── NEW: SB presets exist, are tagged SB, and TIERS ARE MUTUALLY EXCLUSIVE ────
// Mirrors the service's apply-time threshold resolution (value × T) so we can prove that
// at most one tier matches any keyword — which is what lets us avoid an engine priority
// feature. An overlap here would be a real bug.
console.log('SB presets — structure + mutual exclusivity');

const SB_KEYS = ['sb_grow_the_brand', 'sb_maintain_efficiency', 'sb_protect_profit'];
check('all 3 SB presets present', SB_KEYS.every((k) => !!getPresetByKey(k)), true);
check('SB presets tagged SPONSORED_BRANDS',
  SB_KEYS.every((k) => getPresetByKey(k)?.adType === 'SPONSORED_BRANDS'), true);

function resolveCriteria(crit: PresetCriterion[], T: number, BE: number): RuleCondition[] {
  return crit.map((c) => ({
    attribute: c.attribute,
    operator: c.operator,
    value: c.ofTarget ? c.value * T : c.ofBreakEven ? c.value * BE : c.value,
  }));
}

// A representative grid of keyword states (acos as % ; T used = 30).
// NOTE: the metrics key is `orders` — criteria attribute `unit_ordered` resolves to it
// via ATTR_MAP, exactly as the worker builds the metrics object.
const T = 30;
const sampleMetrics = [
  { acos: 0, clicks: 0, orders: 0, ntb_order_share: 0 },
  { acos: 0, clicks: 20, orders: 0, ntb_order_share: 0 },     // pure waste
  { acos: 15, clicks: 30, orders: 5, ntb_order_share: 10 },   // very efficient
  { acos: 15, clicks: 30, orders: 5, ntb_order_share: 70 },   // efficient + high NTB
  { acos: 30, clicks: 30, orders: 4, ntb_order_share: 70 },   // at target + high NTB
  { acos: 40, clicks: 30, orders: 3, ntb_order_share: 70 },   // over + high NTB (shield)
  { acos: 40, clicks: 30, orders: 3, ntb_order_share: 10 },   // over + low NTB
  { acos: 60, clicks: 30, orders: 2, ntb_order_share: 10 },   // well over
  { acos: 33, clicks: 30, orders: 2, ntb_order_share: 10 },   // slightly over
  { acos: 18, clicks: 30, orders: 3, ntb_order_share: 10 },   // room to grow
];

for (const key of SB_KEYS) {
  const preset = getPresetByKey(key)!;
  let maxMatches = 0;
  for (const m of sampleMetrics) {
    let matches = 0;
    for (const tier of preset.tiers) {
      const conds = resolveCriteria(tier.criteria, T, T);
      if (evaluateAllConditions(m as Record<string, number>, conds).passed) matches++;
    }
    if (matches > maxMatches) maxMatches = matches;
  }
  check(`${key}: ≤1 tier matches any keyword (got max ${maxMatches})`, maxMatches <= 1, true);
}

// SB-3 NTB shield: a high-NTB over-target term must be SOFTENED (−10%), never the −25% cut.
const sb3 = getPresetByKey('sb_protect_profit')!;
const shieldedKw = { acos: 60, clicks: 30, orders: 2, ntb_order_share: 70 };
const matchedTier = sb3.tiers.find((t) =>
  evaluateAllConditions(shieldedKw as Record<string, number>, resolveCriteria(t.criteria, T, T)).passed,
);
check('SB-3 high-NTB over-target term hits the shield tier', matchedTier?.code, 'Shield NTB');
check('SB-3 shield action is a gentle −10% (not a pause/heavy cut)',
  matchedTier?.action.value === 10 && matchedTier?.action.type === 'DECREASE', true);

// SP presets remain SP-typed (unchanged).
check('SP maintain_acos has no SB ad type', getPresetByKey('maintain_acos')?.adType, undefined);

// ── NEW: SD presets exist, tagged SD, mutually exclusive, Lane B uses T_rm ────
console.log('SD presets — structure + mutual exclusivity + T_rm folding');
const SD_KEYS = ['sd_contextual', 'sd_audiences'];
check('both SD presets present', SD_KEYS.every((k) => !!getPresetByKey(k)), true);
check('SD presets tagged SPONSORED_DISPLAY',
  SD_KEYS.every((k) => getPresetByKey(k)?.adType === 'SPONSORED_DISPLAY'), true);
check('SD audiences uses 45-day lookback', getPresetByKey('sd_audiences')?.lookbackDays, 45);

// SD sample grid (T=30). Lane B thresholds are relative to T_rm = 1.4×T = 42.
const sdSamples = [
  { acos: 0, clicks: 0, orders: 0 },
  { acos: 0, clicks: 30, orders: 0 },    // waste
  { acos: 15, clicks: 30, orders: 5 },   // strong winner (≤0.7T)
  { acos: 22, clicks: 30, orders: 3 },   // thin "room to grow" band (0.7T–0.75T = 21–22.5)
  { acos: 30, clicks: 30, orders: 3 },   // hold band
  { acos: 50, clicks: 30, orders: 2 },   // over (Lane A trim ≥1.5T=45)
  { acos: 40, clicks: 30, orders: 2 },   // Lane B push (≤42) / Lane A hold
  { acos: 90, clicks: 30, orders: 1 },   // Lane B heavy loser (>2.8T=84)
];
for (const key of SD_KEYS) {
  const preset = getPresetByKey(key)!;
  let maxMatches = 0;
  for (const m of sdSamples) {
    let matches = 0;
    for (const tier of preset.tiers) {
      const conds = resolveCriteria(tier.criteria, T, T);
      if (evaluateAllConditions(m as Record<string, number>, conds).passed) matches++;
    }
    if (matches > maxMatches) maxMatches = matches;
  }
  check(`${key}: ≤1 tier matches any target (got max ${maxMatches})`, maxMatches <= 1, true);
}

// Lane B "Push converters" must fire at acos=40 (≤ T_rm 42) and NOT at acos=50.
const laneB = getPresetByKey('sd_audiences')!;
const pushB = laneB.tiers.find((t) => t.code === 'Push converters')!;
check('Lane B push fires at acos=40 (≤1.4×T)',
  evaluateAllConditions({ acos: 40, orders: 2, clicks: 30 }, resolveCriteria(pushB.criteria, T, T)).passed, true);
check('Lane B push does NOT fire at acos=50 (>1.4×T)',
  evaluateAllConditions({ acos: 50, orders: 2, clicks: 30 }, resolveCriteria(pushB.criteria, T, T)).passed, false);

// ── NEW: SB Video patient variant (Phase C) ──────────────────────────────────
console.log('SB Video variant (patient)');
const sbVideo = getPresetByKey('sb_video_grow');
check('sb_video_grow present + SB-typed', sbVideo?.adType, 'SPONSORED_BRANDS');
check('sb_video_grow uses 45-day lookback', sbVideo?.lookbackDays, 45);
if (sbVideo) {
  let maxMatches = 0;
  for (const m of sampleMetrics) {
    let matches = 0;
    for (const tier of sbVideo.tiers) {
      if (evaluateAllConditions(m as Record<string, number>, resolveCriteria(tier.criteria, T, T)).passed) matches++;
    }
    if (matches > maxMatches) maxMatches = matches;
  }
  check(`sb_video_grow: ≤1 tier matches any keyword (got max ${maxMatches})`, maxMatches <= 1, true);
}

// ── NEW: lookback parsing (drives SD Lane B 45-day window) ────────────────────
console.log('Lookback parsing (new, additive)');
check('null → 30', parseStrategyLookbackDays(null), 30);
check('SD meta 45 → 45', parseStrategyLookbackDays('{"lookback_days":45}'), 45);
check('out-of-range 5 → 30 (clamped to floor)', parseStrategyLookbackDays('{"lookback_days":5}'), 30);
check('non-JSON → 30', parseStrategyLookbackDays('legacy'), 30);

// ── summary ───────────────────────────────────────────────────────────────────
console.log(`\n${failed === 0 ? '✓ ALL PASS' : '✗ FAILURES'} — ${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);

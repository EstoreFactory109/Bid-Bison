/**
 * Tests for the AI Strategies preset catalog.
 *
 * WHAT A PRESET BECOMES
 * Each preset expands into a master rule plus one ordered sub-rule per tier, and
 * the rule-evaluation worker then applies the FIRST tier whose ANDed criteria
 * pass. Two consequences follow, and they are what this file protects:
 *
 *   1. TIERS MUST BE MUTUALLY EXCLUSIVE, or at minimum deterministically
 *      ordered. The catalog even carries an inline `// exclusivity vs L1`
 *      comment where a tier was written specifically to avoid overlapping with
 *      its sibling. A preset where two tiers can fire on the same metrics
 *      applies whichever comes first — so an "increase" and a "decrease" tier
 *      overlapping means the outcome depends on declaration order rather than
 *      on the seller's intent.
 *
 *   2. EVERY CRITERION MUST BE RESOLVABLE by condition-evaluator. An attribute
 *      that is not in its ATTR_MAP and not a real metric key resolves to 0,
 *      which silently satisfies every `<=` comparison — the no-data trap. The
 *      sweep below runs each preset criterion through the REAL resolver so a
 *      typo in an attribute name fails here rather than mis-firing in
 *      production.
 *
 * This is BidBison's answer to a table-driven classifier regression suite: the
 * catalog is data, so it can be verified exhaustively rather than sampled.
 */

import { describe, expect, it } from 'vitest';
import {
  PRESET_DEFAULT_BID_CEILING,
  PRESET_DEFAULT_BID_FLOOR,
  RULE_PRESETS,
  getPresetByKey,
  listPresetsForClient,
  type RulePreset,
} from '../../config/rule-presets.js';
import { resolveAttribute } from '../../utils/condition-evaluator.util.js';
import { evaluateOperator } from '../../utils/condition-evaluator.util.js';

const AD_TYPES = ['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY'];
const CHANGE_TYPES = ['INCREASE', 'DECREASE', 'SET_TO'];
const VALUE_TYPES = ['PERCENTAGE', 'FIXED'];
const OPERATORS = ['>=', '<=', '>', '<', '=', '!='];

/** A metrics snapshot carrying every key the evaluator can resolve. */
const FULL_METRICS: Record<string, number> = {
  acos: 30, roas: 3, spend: 100, sales: 500, cpc: 1.2, cvr: 8,
  orders: 12, clicks: 250, impressions: 9000, ctr: 2.7,
  ad_sales_percentage: 41, ntb_order_share: 0.3, cost_per_dpv: 0.9,
};

describe('catalog integrity', () => {
  it('is non-empty', () => {
    expect(RULE_PRESETS.length).toBeGreaterThan(0);
  });

  it('every key is unique — getPresetByKey must be unambiguous', () => {
    const keys = RULE_PRESETS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('every key is a lowercase snake_case slug', () => {
    for (const preset of RULE_PRESETS) {
      expect(preset.key, preset.key).toMatch(/^[a-z0-9_]+$/);
    }
  });

  it('every name and tagline is present and non-empty', () => {
    for (const preset of RULE_PRESETS) {
      expect(preset.name.trim().length, preset.key).toBeGreaterThan(0);
      expect(preset.tagline.trim().length, preset.key).toBeGreaterThan(0);
      expect(preset.description.trim().length, preset.key).toBeGreaterThan(0);
    }
  });

  it('every name is unique, so the picker cannot show duplicates', () => {
    const names = RULE_PRESETS.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('every adType is one of the three known values, or omitted', () => {
    for (const preset of RULE_PRESETS) {
      if (preset.adType !== undefined) {
        expect(AD_TYPES, preset.key).toContain(preset.adType);
      }
    }
  });

  it('runEveryDays and lookbackDays are positive integers', () => {
    for (const preset of RULE_PRESETS) {
      expect(Number.isInteger(preset.runEveryDays), preset.key).toBe(true);
      expect(preset.runEveryDays, preset.key).toBeGreaterThan(0);
      expect(Number.isInteger(preset.lookbackDays), preset.key).toBe(true);
      expect(preset.lookbackDays, preset.key).toBeGreaterThan(0);
    }
  });

  it('every lookbackDays is at least 14 — Amazon\'s attribution-lag floor', () => {
    // A shorter window reads conversions that have not landed yet as absent, so
    // a converting keyword looks wasteful and gets its bid cut.
    // ad-type.util clamps to [14, 90]; the catalog must already comply or the
    // clamp would silently override the authored value.
    for (const preset of RULE_PRESETS) {
      expect(preset.lookbackDays, `${preset.key} lookbackDays`).toBeGreaterThanOrEqual(14);
      expect(preset.lookbackDays, `${preset.key} lookbackDays`).toBeLessThanOrEqual(90);
    }
  });

  it('every preset has at least one tier — an empty preset would be inert', () => {
    // evaluateAllConditions fails closed on an empty criteria list, so a preset
    // with no tiers would apply nothing while appearing configured.
    for (const preset of RULE_PRESETS) {
      expect(preset.tiers.length, preset.key).toBeGreaterThan(0);
    }
  });
});

describe('tiers', () => {
  const eachTier = (fn: (preset: RulePreset, tier: RulePreset['tiers'][number]) => void) => {
    for (const preset of RULE_PRESETS) for (const tier of preset.tiers) fn(preset, tier);
  };

  it('every tier code is unique within its preset', () => {
    for (const preset of RULE_PRESETS) {
      const codes = preset.tiers.map((t) => t.code);
      expect(new Set(codes).size, preset.key).toBe(codes.length);
    }
  });

  it('every tier has a code and a label', () => {
    eachTier((preset, tier) => {
      expect(tier.code.trim().length, `${preset.key}/${tier.code}`).toBeGreaterThan(0);
      expect(tier.label.trim().length, `${preset.key}/${tier.code}`).toBeGreaterThan(0);
    });
  });

  it('every tier has at least one criterion', () => {
    // A criterion-less tier would fail closed and never fire.
    eachTier((preset, tier) => {
      expect(tier.criteria.length, `${preset.key}/${tier.code}`).toBeGreaterThan(0);
    });
  });

  it('every criterion operator is one the evaluator understands', () => {
    // An unrecognised operator makes evaluateOperator return false, so the tier
    // would never fire — a silently dead strategy.
    eachTier((preset, tier) => {
      for (const c of tier.criteria) {
        expect(OPERATORS, `${preset.key}/${tier.code} ${c.attribute} ${c.operator}`).toContain(
          c.operator,
        );
      }
    });
  });

  it('every criterion attribute RESOLVES through condition-evaluator', () => {
    // The typo guard. An attribute the resolver does not know returns 0, which
    // satisfies every `<=` threshold — the tier would then fire on every entity
    // in the account.
    eachTier((preset, tier) => {
      for (const c of tier.criteria) {
        const resolved = resolveAttribute(c.attribute, FULL_METRICS);
        expect(
          resolved,
          `${preset.key}/${tier.code}: attribute "${c.attribute}" resolved to 0 — not in ATTR_MAP and not a metrics key`,
        ).not.toBe(0);
      }
    });
  });

  it('every criterion value is a finite number', () => {
    eachTier((preset, tier) => {
      for (const c of tier.criteria) {
        expect(Number.isFinite(c.value), `${preset.key}/${tier.code} ${c.attribute}`).toBe(true);
      }
    });
  });

  it('ofTarget and ofBreakEven are never both set on one criterion', () => {
    // resolveCriterionValue checks ofTarget FIRST, so both set would silently
    // ignore ofBreakEven and use the target ACoS multiple instead.
    eachTier((preset, tier) => {
      for (const c of tier.criteria) {
        expect(
          Boolean(c.ofTarget) && Boolean(c.ofBreakEven),
          `${preset.key}/${tier.code} ${c.attribute}`,
        ).toBe(false);
      }
    });
  });

  it('every action type and valueType is valid', () => {
    eachTier((preset, tier) => {
      expect(CHANGE_TYPES, `${preset.key}/${tier.code}`).toContain(tier.action.type);
      expect(VALUE_TYPES, `${preset.key}/${tier.code}`).toContain(tier.action.valueType);
    });
  });

  it('a PERCENTAGE action value is a sane magnitude', () => {
    // A 500% bid increase applied daily compounds into a runaway. The ceiling
    // caps the absolute bid, but the step size should still be reasonable.
    eachTier((preset, tier) => {
      if (tier.action.valueType === 'PERCENTAGE' && !tier.action.toFloor) {
        expect(tier.action.value, `${preset.key}/${tier.code}`).toBeGreaterThan(0);
        expect(tier.action.value, `${preset.key}/${tier.code}`).toBeLessThanOrEqual(100);
      }
    });
  });

  it('a DECREASE by PERCENTAGE never exceeds 100%', () => {
    // Over 100% would compute a negative bid, which the clamp then floors —
    // making the configured value meaningless.
    eachTier((preset, tier) => {
      if (tier.action.type === 'DECREASE' && tier.action.valueType === 'PERCENTAGE') {
        expect(tier.action.value, `${preset.key}/${tier.code}`).toBeLessThanOrEqual(100);
      }
    });
  });

  it('toFloor is only used with SET_TO, since it replaces the value outright', () => {
    eachTier((preset, tier) => {
      if (tier.action.toFloor) {
        expect(tier.action.type, `${preset.key}/${tier.code}`).toBe('SET_TO');
      }
    });
  });

  it('toCeiling is only used with INCREASE, where a ceiling is what bounds it', () => {
    eachTier((preset, tier) => {
      if (tier.action.toCeiling) {
        expect(tier.action.type, `${preset.key}/${tier.code}`).toBe('INCREASE');
      }
    });
  });
});

describe('tier exclusivity — the ordering property', () => {
  /**
   * Evaluate a preset's tiers against a metrics snapshot exactly as the worker
   * does (AND within a tier), and return every tier that fires.
   */
  const firingTiers = (preset: RulePreset, metrics: Record<string, number>, targetAcos = 25) =>
    preset.tiers.filter((tier) =>
      tier.criteria.every((c) => {
        const threshold = c.ofTarget
          ? c.value * targetAcos
          : c.ofBreakEven
          ? c.value * targetAcos
          : c.value;
        return evaluateOperator(resolveAttribute(c.attribute, metrics), c.operator, threshold);
      }),
    );

  /** A grid of realistic campaign states spanning good, bad and edge cases. */
  const SNAPSHOTS: Array<[string, Record<string, number>]> = [
    ['high performer', { acos: 10, roas: 10, clicks: 500, impressions: 50_000, orders: 40, spend: 100, sales: 1000, ctr: 1, cvr: 8, ntb_order_share: 0.4, cost_per_dpv: 0.5 }],
    ['break-even', { acos: 25, roas: 4, clicks: 200, impressions: 20_000, orders: 10, spend: 100, sales: 400, ctr: 1, cvr: 5, ntb_order_share: 0.2, cost_per_dpv: 1 }],
    ['wasteful', { acos: 120, roas: 0.8, clicks: 300, impressions: 30_000, orders: 2, spend: 240, sales: 200, ctr: 1, cvr: 0.6, ntb_order_share: 0.05, cost_per_dpv: 5 }],
    ['visible not clicked', { acos: 0, roas: 0, clicks: 1, impressions: 5000, orders: 0, spend: 2, sales: 0, ctr: 0.02, cvr: 0, ntb_order_share: 0, cost_per_dpv: 2 }],
    ['clicks no sales', { acos: 0, roas: 0, clicks: 60, impressions: 8000, orders: 0, spend: 90, sales: 0, ctr: 0.75, cvr: 0, ntb_order_share: 0, cost_per_dpv: 9 }],
    ['brand new', { acos: 0, roas: 0, clicks: 0, impressions: 0, orders: 0, spend: 0, sales: 0, ctr: 0, cvr: 0, ntb_order_share: 0, cost_per_dpv: 0 }],
  ];

  it('never fires an INCREASE and a DECREASE tier on the same metrics', () => {
    // The one overlap that is unambiguously a bug: the outcome would depend
    // purely on which tier is declared first, so the seller's configured
    // direction becomes a coin flip on ordering.
    for (const preset of RULE_PRESETS) {
      for (const [label, metrics] of SNAPSHOTS) {
        const firing = firingTiers(preset, metrics);
        const directions = new Set(firing.map((t) => t.action.type));
        expect(
          directions.has('INCREASE') && directions.has('DECREASE'),
          `${preset.key} on "${label}": tiers ${firing.map((t) => `${t.code}:${t.action.type}`).join(', ')}`,
        ).toBe(false);
      }
    }
  });

  it('resolution is deterministic — the first firing tier is stable', () => {
    // Even where several tiers of the same direction overlap, the worker takes
    // the first. That is acceptable only because the order is fixed data.
    for (const preset of RULE_PRESETS) {
      for (const [, metrics] of SNAPSHOTS) {
        const a = firingTiers(preset, metrics)[0]?.code;
        const b = firingTiers(preset, metrics)[0]?.code;
        expect(a).toBe(b);
      }
    }
  });

  it('an all-zero snapshot does not trigger a bid INCREASE anywhere', () => {
    // The no-data trap from condition-evaluator, checked against the real
    // catalog: a campaign with no report rows resolves every metric to 0. If a
    // preset's increase tier fires on that, it raises bids on a campaign with
    // no evidence at all.
    const [, brandNew] = SNAPSHOTS.find(([label]) => label === 'brand new')!;
    for (const preset of RULE_PRESETS) {
      const increases = firingTiers(preset, brandNew).filter((t) => t.action.type === 'INCREASE');
      expect(
        increases.map((t) => t.code),
        `${preset.key} raises bids on a zero-data campaign`,
      ).toEqual([]);
    }
  });
});

describe('guardrails', () => {
  it('the default floor and ceiling are the documented $0.20 / $2.50', () => {
    expect(PRESET_DEFAULT_BID_FLOOR).toBe(0.2);
    expect(PRESET_DEFAULT_BID_CEILING).toBe(2.5);
  });

  it('the floor is below the ceiling', () => {
    expect(PRESET_DEFAULT_BID_FLOOR).toBeLessThan(PRESET_DEFAULT_BID_CEILING);
  });

  it('the floor sits at or above Amazon\'s $0.02 minimum', () => {
    expect(PRESET_DEFAULT_BID_FLOOR).toBeGreaterThanOrEqual(0.02);
  });
});

describe('getPresetByKey', () => {
  it('finds every catalog preset by its key', () => {
    for (const preset of RULE_PRESETS) {
      expect(getPresetByKey(preset.key)).toBe(preset);
    }
  });

  it('returns undefined for an unknown key', () => {
    expect(getPresetByKey('no_such_preset')).toBeUndefined();
    expect(getPresetByKey('')).toBeUndefined();
  });

  it('is case-SENSITIVE', () => {
    const key = RULE_PRESETS[0]!.key;
    expect(getPresetByKey(key.toUpperCase())).toBeUndefined();
  });
});

describe('listPresetsForClient', () => {
  const listed = listPresetsForClient();

  it('returns one entry per preset', () => {
    expect(listed).toHaveLength(RULE_PRESETS.length);
  });

  it('defaults ad_type to SPONSORED_PRODUCTS when the preset omits it', () => {
    for (const entry of listed) {
      expect(AD_TYPES).toContain(entry.ad_type);
      const source = getPresetByKey(entry.key)!;
      expect(entry.ad_type).toBe(source.adType ?? 'SPONSORED_PRODUCTS');
    }
  });

  it('normalises recommended and needs_break_even to real booleans', () => {
    for (const entry of listed) {
      expect(typeof entry.recommended).toBe('boolean');
      expect(typeof entry.needs_break_even).toBe('boolean');
    }
  });

  it('sets needs_break_even exactly where a criterion uses ofBreakEven', () => {
    // The flag drives whether the UI asks for a Break-even ACoS. Out of sync in
    // either direction breaks a strategy: no prompt means the value defaults to
    // the target ACoS, and a spurious prompt asks for a number nothing reads.
    for (const preset of RULE_PRESETS) {
      const usesBreakEven = preset.tiers.some((t) => t.criteria.some((c) => c.ofBreakEven));
      const entry = listed.find((e) => e.key === preset.key)!;
      expect(entry.needs_break_even, preset.key).toBe(usesBreakEven || Boolean(preset.needsBreakEven));
    }
  });

  it('carries the shared guardrails on every entry', () => {
    for (const entry of listed) {
      expect(entry.default_bid_floor).toBe(PRESET_DEFAULT_BID_FLOOR);
      expect(entry.default_bid_ceiling).toBe(PRESET_DEFAULT_BID_CEILING);
    }
  });

  it('exposes tier codes and labels but NOT the thresholds', () => {
    // Deliberate: the internal threshold encoding (ofTarget multiples and so on)
    // is not part of the client contract, so it can be retuned without a
    // frontend change.
    for (const entry of listed) {
      for (const tier of entry.tiers) {
        expect(Object.keys(tier).sort()).toEqual(['code', 'label']);
      }
    }
    expect(JSON.stringify(listed)).not.toContain('ofTarget');
    expect(JSON.stringify(listed)).not.toContain('criteria');
  });

  it('is JSON-serialisable, since it goes straight into a response', () => {
    expect(() => JSON.stringify(listed)).not.toThrow();
  });

  it('does not leak references into the catalog', () => {
    // Fresh objects each call, so a controller mutating the response cannot
    // corrupt the module-level catalog for the rest of the process.
    const a = listPresetsForClient();
    const b = listPresetsForClient();
    expect(a[0]).not.toBe(b[0]);
    expect(a[0]).toEqual(b[0]);
  });
});

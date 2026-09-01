/**
 * Tests for plan-access.util — the four self-serve packages.
 *
 * WHAT THIS MODULE IS AND IS NOT
 * The tiers are priced purely on how many Amazon marketplaces can be connected.
 * Modules and features are deliberately IDENTICAL across all four (only
 * `unlimited` adds DEDICATED_SUPPORT), so `canAccessModule` /
 * `isAutomationEnabled` / `isRuleManagementEnabled` no longer gate anything for
 * a paying customer. That is a design decision, not an oversight, and the tests
 * below assert it directly — if a future tier removes a module, they fail loudly
 * instead of the change slipping in unnoticed.
 *
 * `matchPlanName` IS A SUBSTRING MATCH, AND ORDER-DEPENDENT
 * It scans ['starter','growth','scale','unlimited'] in order and returns the
 * first tier name contained in the input. A Stripe product named for two tiers
 * resolves to whichever appears earliest in that array, not the more specific
 * one. Its own doc comment already directs callers to
 * `resolvePlanKeyByPriceId` instead — these tests pin why that matters.
 */

import { describe, expect, it } from 'vitest';
import {
  PLAN_DISPLAY_NAME,
  PLAN_LIMITS,
  canAccessFeature,
  canAccessModule,
  getPlanFeatures,
  getPlanLimits,
  getPlanModules,
  isAutomationEnabled,
  isRuleManagementEnabled,
  matchPlanName,
  normalizePlanName,
} from '../../utils/plan-access.util.js';
import type { PlanName } from '../../types/advertising.types.js';

const ALL_TIERS: PlanName[] = ['starter', 'growth', 'scale', 'unlimited'];

describe('matchPlanName', () => {
  it.each(ALL_TIERS)('matches the exact lowercase key %s', (tier) => {
    expect(matchPlanName(tier)).toBe(tier);
  });

  it.each(ALL_TIERS)('matches %s case-insensitively', (tier) => {
    expect(matchPlanName(tier.toUpperCase())).toBe(tier);
    expect(matchPlanName(PLAN_DISPLAY_NAME[tier])).toBe(tier);
  });

  it('trims surrounding whitespace', () => {
    expect(matchPlanName('  Growth  ')).toBe('growth');
  });

  it('matches a tier name embedded in a longer product name', () => {
    // Stripe products are named things like "Bid Bison — Scale (monthly)".
    expect(matchPlanName('Bid Bison — Scale (monthly)')).toBe('scale');
    expect(matchPlanName('Growth Plan')).toBe('growth');
  });

  it('returns null for anything with no tier name in it', () => {
    // Returning null rather than a default is what lets planKeyFor() in
    // subscription.service choose to fall back to the TOP tier, so a
    // grandfathered customer on a retired package is never silently capped.
    expect(matchPlanName('Pro')).toBeNull();
    expect(matchPlanName('Management')).toBeNull();
    expect(matchPlanName('Enterprise')).toBeNull();
    expect(matchPlanName('basic')).toBeNull();
  });

  it('returns null for empty, whitespace-only, null and undefined', () => {
    expect(matchPlanName('')).toBeNull();
    expect(matchPlanName('   ')).toBeNull();
    expect(matchPlanName(null)).toBeNull();
    expect(matchPlanName(undefined)).toBeNull();
  });

  it('ORDER-DEPENDENT: a name containing two tiers resolves to the earlier one', () => {
    // ['starter','growth','scale','unlimited'] is scanned in order, so the
    // result is positional rather than "most specific". A product accidentally
    // named "Scale to Unlimited" bills as `scale`.
    expect(matchPlanName('Starter to Growth')).toBe('starter');
    expect(matchPlanName('Scale or Unlimited')).toBe('scale');
    expect(matchPlanName('Growth and Unlimited')).toBe('growth');
  });

  it('"unlimited" is not confused with any shorter tier name', () => {
    expect(matchPlanName('unlimited')).toBe('unlimited');
    expect(matchPlanName('Unlimited (annual)')).toBe('unlimited');
  });
});

describe('normalizePlanName', () => {
  it('agrees with matchPlanName whenever there is a match', () => {
    for (const input of ['starter', 'GROWTH', ' Scale ', 'Bid Bison Unlimited']) {
      expect(normalizePlanName(input)).toBe(matchPlanName(input));
    }
  });

  it('falls back to the ENTRY tier when nothing matches', () => {
    // Opposite failure direction from planKeyFor(): this is display-only, so
    // under-promising is the safe default here.
    expect(normalizePlanName('Pro')).toBe('starter');
    expect(normalizePlanName(null)).toBe('starter');
    expect(normalizePlanName('')).toBe('starter');
  });

  it('never returns null, whatever the input', () => {
    for (const input of [null, undefined, '', '   ', 'nonsense', '12345']) {
      expect(ALL_TIERS).toContain(normalizePlanName(input));
    }
  });
});

describe('PLAN_LIMITS — marketplace count is what the tiers actually differ on', () => {
  it('steps 1 → 2 → 3 → unlimited across the four tiers', () => {
    expect(PLAN_LIMITS.starter.max_marketplaces).toBe(1);
    expect(PLAN_LIMITS.growth.max_marketplaces).toBe(2);
    expect(PLAN_LIMITS.scale.max_marketplaces).toBe(3);
    expect(PLAN_LIMITS.unlimited.max_marketplaces).toBe(-1);
  });

  it('uses -1, never 0 or null, to mean unlimited', () => {
    // 0 would read as "none allowed" through checkQuota and lock the top tier
    // out of everything. -1 is the sentinel every quota helper understands.
    for (const tier of ALL_TIERS) {
      for (const [key, value] of Object.entries(PLAN_LIMITS[tier])) {
        expect(value, `${tier}.${key}`).not.toBeNull();
        expect(typeof value, `${tier}.${key}`).toBe('number');
        expect(value === -1 || value > 0, `${tier}.${key} = ${value}`).toBe(true);
      }
    }
  });

  it('marketplace allowance is monotonically non-decreasing up the tiers', () => {
    // A higher tier must never allow FEWER marketplaces than a lower one, or a
    // customer upgrading would lose a connected account.
    const ordered = ALL_TIERS.map((t) => PLAN_LIMITS[t].max_marketplaces);
    const rank = (n: number) => (n === -1 ? Number.POSITIVE_INFINITY : n);
    for (let i = 1; i < ordered.length; i++) {
      expect(rank(ordered[i]!)).toBeGreaterThanOrEqual(rank(ordered[i - 1]!));
    }
  });

  it('every tier defines the full PlanLimits shape — no missing key defaults to undefined', () => {
    const required = [
      'max_marketplaces', 'max_users', 'max_projects', 'api_calls_per_day',
      'data_retention_days', 'campaigns_per_account', 'ad_groups_per_campaign',
      'keywords_per_ad_group', 'automation_runs_per_day', 'worker_executions_per_day',
    ];
    for (const tier of ALL_TIERS) {
      expect(Object.keys(PLAN_LIMITS[tier]).sort()).toEqual(required.sort());
    }
  });

  it('no tier caps campaigns, ad groups or keywords — those are all unlimited now', () => {
    for (const tier of ALL_TIERS) {
      expect(PLAN_LIMITS[tier].campaigns_per_account).toBe(-1);
      expect(PLAN_LIMITS[tier].ad_groups_per_campaign).toBe(-1);
      expect(PLAN_LIMITS[tier].keywords_per_ad_group).toBe(-1);
    }
  });
});

describe('modules and features are the same across tiers (by design)', () => {
  it('every tier unlocks all six modules', () => {
    const expected = ['ADVERTISING', 'PRODUCT_ANALYTICS', 'TARGETING', 'REPORTING', 'DAY_PARTING', 'RULE_MANAGEMENT'];
    for (const tier of ALL_TIERS) {
      expect(getPlanModules(tier).sort()).toEqual([...expected].sort());
    }
  });

  it('the entry tier has exactly the same module set as the top tier', () => {
    expect(getPlanModules('starter')).toEqual(getPlanModules('unlimited'));
  });

  it('only `unlimited` adds DEDICATED_SUPPORT on top of the shared feature set', () => {
    expect(getPlanFeatures('unlimited')).toContain('DEDICATED_SUPPORT');
    for (const tier of ['starter', 'growth', 'scale'] as PlanName[]) {
      expect(getPlanFeatures(tier)).not.toContain('DEDICATED_SUPPORT');
    }
  });

  it('the shared feature set is identical for the three lower tiers', () => {
    expect(getPlanFeatures('starter')).toEqual(getPlanFeatures('growth'));
    expect(getPlanFeatures('growth')).toEqual(getPlanFeatures('scale'));
  });

  it('canAccessModule is true for every (tier, module) pair', () => {
    for (const tier of ALL_TIERS) {
      for (const mod of getPlanModules('unlimited')) {
        expect(canAccessModule(tier, mod), `${tier} → ${mod}`).toBe(true);
      }
    }
  });

  it('canAccessFeature is false for features no tier grants', () => {
    // WHITE_LABEL, SLA_GUARANTEE and CUSTOM_INTEGRATIONS exist in the
    // PlanFeature union but are not granted anywhere — pinned so a stray `true`
    // from a typo in PLAN_FEATURES is caught.
    for (const tier of ALL_TIERS) {
      expect(canAccessFeature(tier, 'WHITE_LABEL')).toBe(false);
      expect(canAccessFeature(tier, 'SLA_GUARANTEE')).toBe(false);
      expect(canAccessFeature(tier, 'CUSTOM_INTEGRATIONS')).toBe(false);
    }
  });
});

describe('isAutomationEnabled / isRuleManagementEnabled no longer gate anything', () => {
  it('automation is enabled on every tier — no tier sits at 0 runs/day', () => {
    // Previously the entry tier had automation_runs_per_day: 0, which made this
    // a real gate. It is now a constant `true`; any UI still branching on it is
    // dead code. If a tier reintroduces 0, this test fails and the UI needs
    // re-checking.
    for (const tier of ALL_TIERS) {
      expect(isAutomationEnabled(tier), tier).toBe(true);
      expect(getPlanLimits(tier).automation_runs_per_day).not.toBe(0);
    }
  });

  it('rule management is enabled on every tier', () => {
    for (const tier of ALL_TIERS) {
      expect(isRuleManagementEnabled(tier), tier).toBe(true);
    }
  });
});

describe('lookup fallbacks', () => {
  it('an unknown plan key falls back to the entry tier rather than throwing', () => {
    // These `?? PLAN_*.starter` guards protect against a stale plan string in a
    // DB row. Under-serving is the safe direction; throwing would 500 the
    // billing page for the affected user.
    const bogus = 'pro' as PlanName;
    expect(getPlanLimits(bogus)).toEqual(PLAN_LIMITS.starter);
    expect(getPlanModules(bogus)).toEqual(getPlanModules('starter'));
    expect(getPlanFeatures(bogus)).toEqual(getPlanFeatures('starter'));
  });

  it('getPlanLimits returns the shared object, so callers must not mutate it', () => {
    // Not frozen — documented so a caller adding `limits.max_users = 99` knows
    // it corrupts the table process-wide.
    expect(getPlanLimits('starter')).toBe(PLAN_LIMITS.starter);
  });
});

describe('PLAN_DISPLAY_NAME', () => {
  it('covers all four tiers with capitalised labels', () => {
    expect(PLAN_DISPLAY_NAME).toEqual({
      starter: 'Starter',
      growth: 'Growth',
      scale: 'Scale',
      unlimited: 'Unlimited',
    });
  });

  it('round-trips through matchPlanName', () => {
    for (const tier of ALL_TIERS) {
      expect(matchPlanName(PLAN_DISPLAY_NAME[tier])).toBe(tier);
    }
  });
});

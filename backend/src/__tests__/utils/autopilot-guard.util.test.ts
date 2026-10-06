/**
 * autopilot-guard.util.test.ts
 *
 * The guard is the only thing standing between a model completion and rows that spend a
 * seller's advertising budget. Everything it is supposed to catch is pinned here.
 *
 * Note what this file does NOT do: mock anything. The guard imports only zod and the
 * preset catalog, and takes the clock as a parameter, so there is nothing to stub. If a
 * future change to this suite needs a mock, that is the signal the guard has grown a
 * dependency it should not have.
 *
 * UNITS: ACoS values are percent (30 = 30%).
 */

import { describe, it, expect } from 'vitest';
import {
  PRESET_KEYS,
  PLAN_BOUNDS,
  clamp,
  stripJsonFences,
  parsePlan,
  normalizeAdType,
  validateSettings,
  validatePlan,
  contradictsMetrics,
} from '../../utils/autopilot-guard.util.js';
import { RULE_PRESETS } from '../../config/rule-presets.js';
import type { AutopilotPlan, GuardContext } from '../../types/autopilot.types.js';

const NOW = 1_760_000_000; // fixed unix seconds; never Date.now()
const DAY = 86_400;


/**
 * A GuardContext campaign. Defaults sit comfortably inside the target band with plenty of
 * orders, so a test that does not care about the semantic check is never tripped by it.
 */
function cc(over: Partial<GuardContext['campaigns'][number]> = {}): GuardContext['campaigns'][number] {
  return {
    campaignId: 'sp1',
    adType: 'SPONSORED_PRODUCTS',
    state: 'ENABLED',
    currentPresetKey: null,
    currentPresetAppliedAt: null,
    acos: 25,          // == target, so neither "well under" nor "well over"
    orders: 20,
    ageDays: 300,
    fallbackPresetKey: 'maintain_acos',
    ...over,
  };
}

function ctx(overrides: Partial<GuardContext> = {}): GuardContext {
  return {
    campaigns: [
      cc({ campaignId: 'sp1' }),
      cc({ campaignId: 'sp2' }),
      cc({ campaignId: 'sb1', adType: 'SPONSORED_BRANDS',  fallbackPresetKey: 'sb_maintain_efficiency' }),
      cc({ campaignId: 'sd1', adType: 'SPONSORED_DISPLAY', fallbackPresetKey: 'sd_contextual' }),
    ],
    targetAcos: 25,
    excludedCampaignIds: [],
    breakEvenAcos: null,
    maxActionsPerRun: 200,
    bidFloor: 0.2,
    bidCeiling: 2.5,
    now: NOW,
    ...overrides,
  };
}

function plan(overrides: Partial<AutopilotPlan> = {}): AutopilotPlan {
  return {
    summary: 'test plan',
    assignments: [{ campaignId: 'sp1', presetKey: 'maintain_acos', reason: 'on target', confidence: 'high' }],
    harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
    negation:   { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
    notes: [],
    ...overrides,
  };
}

const codes = (r: { rejections: Array<{ code: string }> }) => r.rejections.map((x) => x.code);

describe('PRESET_KEYS is derived, not hardcoded', () => {
  it('matches the catalog exactly — the regression test for adding a 12th preset', () => {
    const fromCatalog = RULE_PRESETS.map((p) => p.key);
    expect([...PRESET_KEYS].sort()).toEqual([...fromCatalog].sort());
    expect(PRESET_KEYS.length).toBe(RULE_PRESETS.length);
  });

  it('has no duplicate keys in the catalog', () => {
    expect(new Set(PRESET_KEYS).size).toBe(PRESET_KEYS.length);
  });
});

describe('stripJsonFences / parsePlan', () => {
  it('parses a bare JSON object', () => {
    const r = parsePlan(JSON.stringify(plan()));
    expect(r.ok).toBe(true);
  });

  it('parses a ```json fenced block', () => {
    const r = parsePlan('```json\n' + JSON.stringify(plan()) + '\n```');
    expect(r.ok).toBe(true);
  });

  it('parses a bare ``` fenced block', () => {
    const r = parsePlan('```\n' + JSON.stringify(plan()) + '\n```');
    expect(r.ok).toBe(true);
  });

  it('accepts an already-parsed object, so structured output and raw text converge', () => {
    const r = parsePlan(plan());
    expect(r.ok).toBe(true);
  });

  it('returns ok:false for truncated JSON rather than throwing', () => {
    expect(() => parsePlan('{"summary":"x","assignments":[')).not.toThrow();
    const r = parsePlan('{"summary":"x","assignments":[');
    expect(r.ok).toBe(false);
  });

  it('returns ok:false for prose', () => {
    const r = parsePlan('I think you should raise bids on the top campaigns.');
    expect(r.ok).toBe(false);
  });

  it('returns ok:false for an empty response', () => {
    const r = parsePlan('   ');
    expect(r.ok).toBe(false);
  });

  it('rejects a confidence value outside the enum', () => {
    const bad = { ...plan(), assignments: [{ campaignId: 'sp1', presetKey: 'maintain_acos', reason: 'x', confidence: 'certain' }] };
    expect(parsePlan(bad).ok).toBe(false);
  });

  it('strips fences without mangling inner backticks', () => {
    expect(stripJsonFences('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripJsonFences('{"a":1}')).toBe('{"a":1}');
  });
});

describe('validatePlan — whole-plan rejections', () => {
  it('rejects the entire plan on a schema failure', () => {
    const r = validatePlan('not json', ctx());
    expect(r.ok).toBe(false);
    expect(r.plan).toBeNull();
    expect(codes(r)).toEqual(['SCHEMA_INVALID']);
  });

  it('rejects the entire plan when bid ceiling is not above bid floor', () => {
    const r = validatePlan(plan(), ctx({ bidFloor: 2.5, bidCeiling: 2.5 }));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(['SETTINGS_INVALID']);
  });

  it('rejects the entire plan when ceiling is below floor', () => {
    const r = validatePlan(plan(), ctx({ bidFloor: 3, bidCeiling: 1 }));
    expect(r.ok).toBe(false);
  });
});

describe('validatePlan — per-assignment drops', () => {
  it('drops an unknown campaign', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'ghost', presetKey: 'maintain_acos', reason: '', confidence: 'low' }] }), ctx());
    expect(r.ok).toBe(true);
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('UNKNOWN_CAMPAIGN');
  });

  it('drops an excluded campaign', () => {
    const r = validatePlan(plan(), ctx({ excludedCampaignIds: ['sp1'] }));
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('CAMPAIGN_EXCLUDED');
  });

  it('drops an assignment onto a paused or archived campaign', () => {
    // The guard is the authoritative layer. Enforcing this only in the rule-based fallback
    // left the AI path able to create strategies the fallback was forbidden from creating.
    for (const state of ['PAUSED', 'ARCHIVED']) {
      const c = ctx({
        campaigns: [cc({ state })],
      });
      const r = validatePlan(plan(), c);
      expect(r.plan?.assignments, `${state} must be rejected`).toHaveLength(0);
      expect(codes(r)).toContain('CAMPAIGN_NOT_ELIGIBLE');
    }
  });

  it('drops a harvesting target that is not an enabled campaign', () => {
    const c = ctx({
      campaigns: [cc({ campaignId: 'sp1' }), cc({ campaignId: 'sp9', state: 'PAUSED' })],
    });
    const r = validatePlan(plan({
      harvesting: { enabled: true, campaignIds: ['sp1', 'sp9'], minClicks: 10, maxAcosMultiple: 1 },
    }), c);
    expect(r.plan?.harvesting.campaignIds).toEqual(['sp1']);
  });

  it('drops an unknown preset', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'sp1', presetKey: 'make_me_rich', reason: '', confidence: 'high' }] }), ctx());
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('UNKNOWN_PRESET');
  });

  it('drops every sb_* preset placed on a Sponsored Products campaign', () => {
    for (const key of PRESET_KEYS.filter((k) => k.startsWith('sb_'))) {
      const r = validatePlan(plan({ assignments: [{ campaignId: 'sp1', presetKey: key, reason: '', confidence: 'high' }] }), ctx());
      expect(r.plan?.assignments, `${key} should not be allowed on SP`).toHaveLength(0);
      expect(codes(r)).toContain('AD_TYPE_MISMATCH');
    }
  });

  it('drops every sd_* preset placed on a Sponsored Products campaign', () => {
    for (const key of PRESET_KEYS.filter((k) => k.startsWith('sd_'))) {
      const r = validatePlan(plan({ assignments: [{ campaignId: 'sp1', presetKey: key, reason: '', confidence: 'high' }] }), ctx());
      expect(r.plan?.assignments, `${key} should not be allowed on SP`).toHaveLength(0);
      expect(codes(r)).toContain('AD_TYPE_MISMATCH');
    }
  });

  it('drops an SP preset placed on a Sponsored Brands campaign', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'sb1', presetKey: 'maintain_acos', reason: '', confidence: 'high' }] }), ctx());
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('AD_TYPE_MISMATCH');
  });

  it('allows an sb_* preset on a Sponsored Brands campaign', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'sb1', presetKey: 'sb_maintain_efficiency', reason: '', confidence: 'high' }] }), ctx());
    expect(r.plan?.assignments).toHaveLength(1);
    expect(codes(r)).not.toContain('AD_TYPE_MISMATCH');
  });

  it('drops liquidate when no break-even ACoS is configured', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'sp1', presetKey: 'liquidate', reason: '', confidence: 'high' }] }), ctx({ breakEvenAcos: null }));
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('BREAK_EVEN_REQUIRED');
  });

  it('allows liquidate once a break-even ACoS exists', () => {
    const r = validatePlan(plan({ assignments: [{ campaignId: 'sp1', presetKey: 'liquidate', reason: '', confidence: 'high' }] }), ctx({ breakEvenAcos: 40 }));
    expect(r.plan?.assignments).toHaveLength(1);
  });

  it('keeps the FIRST assignment for a duplicated campaign and drops the rest', () => {
    const r = validatePlan(plan({
      assignments: [
        { campaignId: 'sp1', presetKey: 'maintain_acos', reason: 'first', confidence: 'high' },
        { campaignId: 'sp1', presetKey: 'reduce_acos',   reason: 'second', confidence: 'high' },
        { campaignId: 'sp1', presetKey: 'scale_winners', reason: 'third', confidence: 'high' },
      ],
    }), ctx());
    expect(r.plan?.assignments).toHaveLength(1);
    expect(r.plan?.assignments[0]?.presetKey).toBe('maintain_acos');
    expect(r.rejections.filter((x) => x.code === 'DUPLICATE_CAMPAIGN')).toHaveLength(2);
  });

  it('truncates the reason rather than dropping a good assignment', () => {
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'maintain_acos', reason: 'x'.repeat(500), confidence: 'high' }],
    }), ctx());
    expect(r.plan?.assignments[0]?.reason.length).toBe(200);
  });
});

/**
 * The semantic check. Every case below is taken from the first real plan produced for a
 * live account, where the model — against a 25% target — assigned `reduce_acos` to
 * campaigns running at 9.6% and 6.7% ACoS and justified one of them by calling 6.7%
 * "high ACoS". The structural guard saw nothing wrong: the shape was perfect, only the
 * judgement was inverted. Cutting bids on those campaigns loses sales.
 */
describe('validatePlan — semantic check against the campaign own numbers', () => {
  const T = 25;

  it('replaces a spend-cutting preset on a campaign well UNDER target', () => {
    const c = ctx({ campaigns: [cc({ acos: 9.6, orders: 78, fallbackPresetKey: 'scale_winners' })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: 'low ACoS means cost opportunity', confidence: 'high' }],
    }), c);

    expect(codes(r)).toContain('CONTRADICTS_METRICS');
    // Substituted, not dropped — the campaign still gets the deterministic answer.
    expect(r.plan?.assignments).toHaveLength(1);
    expect(r.plan?.assignments[0]?.presetKey).toBe('scale_winners');
    expect(r.rejections[0]?.detail).toMatch(/loses sales/i);
    void T;
  });

  it('replaces a spend-pushing preset on a campaign well OVER target', () => {
    const c = ctx({ campaigns: [cc({ acos: 72, orders: 30, fallbackPresetKey: 'reduce_acos' })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'scale_winners', reason: 'grow it', confidence: 'high' }],
    }), c);

    expect(codes(r)).toContain('CONTRADICTS_METRICS');
    expect(r.plan?.assignments[0]?.presetKey).toBe('reduce_acos');
  });

  it('replaces new_launch on a campaign that is plainly not new', () => {
    const c = ctx({ campaigns: [cc({ acos: 40, orders: 20, ageDays: 594, fallbackPresetKey: 'reduce_acos' })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'new_launch', reason: 'still ramping', confidence: 'medium' }],
    }), c);

    expect(codes(r)).toContain('CONTRADICTS_METRICS');
    expect(r.plan?.assignments[0]?.presetKey).toBe('reduce_acos');
  });

  it('drops the assignment when no safe alternative exists', () => {
    const c = ctx({ campaigns: [cc({ acos: 9.6, orders: 78, fallbackPresetKey: null })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: '', confidence: 'high' }],
    }), c);

    expect(r.plan?.assignments).toHaveLength(0);
    expect(r.rejections[0]?.detail).toMatch(/left alone/i);
  });

  it('leaves a defensible assignment alone', () => {
    // 28% against a 25% target is inside the band — maintain_acos is exactly right, and the
    // check must not touch it. Over-reach here would make the model pointless.
    const c = ctx({ campaigns: [cc({ acos: 28, orders: 49 })] });
    const r = validatePlan(plan(), c);
    expect(r.rejections).toEqual([]);
    expect(r.plan?.assignments[0]?.presetKey).toBe('maintain_acos');
  });

  it('allows a genuine override the thresholds would not make', () => {
    // A campaign at 22% — inside the band, so the baseline says maintain — that the model
    // wants to scale. Defensible, and the check must permit it: this is the judgement the
    // model is being asked for.
    const c = ctx({ campaigns: [cc({ acos: 22, orders: 40, fallbackPresetKey: 'maintain_acos' })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'scale_winners', reason: 'trending down and converting', confidence: 'high' }],
    }), c);

    expect(codes(r)).not.toContain('CONTRADICTS_METRICS');
    expect(r.plan?.assignments[0]?.presetKey).toBe('scale_winners');
  });

  it('stays out of it when the campaign has made no sales at all', () => {
    // ACoS is spend ÷ sales, so with no sales there is no ACoS to reason about. This is the
    // genuinely ambiguous case, and the model keeps its call.
    const c = ctx({ campaigns: [cc({ acos: 0, orders: 0, fallbackPresetKey: 'reduce_acos' })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: 'no conversions', confidence: 'high' }],
    }), c);

    expect(codes(r)).not.toContain('CONTRADICTS_METRICS');
  });

  it('acts on a single order — the three cases that slipped through at five', () => {
    // All three are from the second real plan, where MIN_ORDERS_FOR_SIGNAL was 5.

    // Scaling a campaign losing money at 7x the target. The model justified this by citing
    // an ACoS of 5.2% that appears nowhere in the data.
    const scaling = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'scale_winners', reason: 'ACoS is 5.2%, already profitable', confidence: 'high' }],
    }), ctx({ campaigns: [cc({ acos: 185.5, orders: 1, fallbackPresetKey: 'reduce_acos' })] }));
    expect(codes(scaling)).toContain('CONTRADICTS_METRICS');
    expect(scaling.plan?.assignments[0]?.presetKey).toBe('reduce_acos');

    // Cutting spend on campaigns returning many times their cost.
    for (const [acos, orders] of [[6.5, 4], [14.3, 1]] as const) {
      const r = validatePlan(plan({
        assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: 'within target band; hold steady', confidence: 'high' }],
      }), ctx({ campaigns: [cc({ acos, orders, fallbackPresetKey: 'scale_winners' })] }));
      expect(codes(r), `${acos}% with ${orders} order(s) must be caught`).toContain('CONTRADICTS_METRICS');
    }
  });

  it('does not fire when no target ACoS is configured', () => {
    const c = ctx({ targetAcos: 0, campaigns: [cc({ acos: 9.6, orders: 78 })] });
    const r = validatePlan(plan({
      assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: '', confidence: 'high' }],
    }), c);
    expect(codes(r)).not.toContain('CONTRADICTS_METRICS');
  });
});

describe('contradictsMetrics — the rule in isolation', () => {
  const T = 25;
  const m = (acos: number, orders: number, ageDays: number | null = 300) => ({ acos, orders, ageDays });

  it('flags the two real cases from the live account', () => {
    expect(contradictsMetrics('reduce_acos', m(9.6, 78), T)).toBeTruthy();
    expect(contradictsMetrics('reduce_acos', m(6.7, 76), T)).toBeTruthy();
  });

  it('does not flag reduce_acos on a campaign that genuinely overspends', () => {
    expect(contradictsMetrics('reduce_acos', m(68, 46), T)).toBeNull();
    expect(contradictsMetrics('reduce_acos', m(184.2, 15), T)).toBeNull();
  });

  it('respects the boundary rather than guessing near it', () => {
    // 0.7 x 25 = 17.5. At exactly the boundary it is not "well under".
    expect(contradictsMetrics('reduce_acos', m(17.5, 40), T)).toBeTruthy();
    expect(contradictsMetrics('reduce_acos', m(17.6, 40), T)).toBeNull();
  });

  it('ignores presets it has no opinion about', () => {
    expect(contradictsMetrics('maintain_acos', m(9.6, 78), T)).toBeNull();
    expect(contradictsMetrics('sd_contextual', m(9.6, 78), T)).toBeNull();
  });

  it('never fires on an unknown age', () => {
    expect(contradictsMetrics('new_launch', m(40, 20, null), T)).toBeNull();
  });
});

describe('validatePlan — churn guard', () => {
  const withCurrent = (appliedAt: number) => ctx({
    campaigns: [cc({ currentPresetKey: 'maintain_acos', currentPresetAppliedAt: appliedAt })],
  });
  const switching = plan({ assignments: [{ campaignId: 'sp1', presetKey: 'reduce_acos', reason: '', confidence: 'high' }] });

  it('blocks a switch 13 days after the last change', () => {
    const r = validatePlan(switching, withCurrent(NOW - 13 * DAY));
    expect(r.plan?.assignments).toHaveLength(0);
    expect(codes(r)).toContain('CHURN_GUARD');
  });

  it('blocks a switch at exactly the 14-day boundary (window is exclusive)', () => {
    const r = validatePlan(switching, withCurrent(NOW - 14 * DAY + 1));
    expect(r.plan?.assignments).toHaveLength(0);
  });

  it('allows a switch at exactly 14 days', () => {
    const r = validatePlan(switching, withCurrent(NOW - 14 * DAY));
    expect(r.plan?.assignments).toHaveLength(1);
  });

  it('allows a switch 15 days after the last change', () => {
    const r = validatePlan(switching, withCurrent(NOW - 15 * DAY));
    expect(r.plan?.assignments).toHaveLength(1);
  });

  it('never blocks re-affirming the SAME preset, however recent', () => {
    const same = plan({ assignments: [{ campaignId: 'sp1', presetKey: 'maintain_acos', reason: '', confidence: 'high' }] });
    const r = validatePlan(same, withCurrent(NOW - 1 * DAY));
    expect(r.plan?.assignments).toHaveLength(1);
    expect(codes(r)).not.toContain('CHURN_GUARD');
  });

  it('does not block a campaign that has never had a strategy', () => {
    const r = validatePlan(switching, ctx());
    expect(r.plan?.assignments).toHaveLength(1);
  });

  it('honours a custom churn window', () => {
    const c = { ...withCurrent(NOW - 20 * DAY), churnWindowDays: 30 };
    const r = validatePlan(switching, c);
    expect(codes(r)).toContain('CHURN_GUARD');
  });
});

describe('validatePlan — action cap', () => {
  it('truncates 10,000 assignments to the cap and records how many were dropped', () => {
    const campaigns = Array.from({ length: 10_000 }, (_, i) => ({
      campaignId: `c${i}`, adType: 'SPONSORED_PRODUCTS' as const, state: 'ENABLED', currentPresetKey: null,
      currentPresetAppliedAt: null, acos: 25, orders: 20, ageDays: 300, fallbackPresetKey: 'maintain_acos',
    }));
    const assignments = campaigns.map((c) => ({
      campaignId: c.campaignId, presetKey: 'maintain_acos', reason: '', confidence: 'medium' as const,
    }));

    const r = validatePlan(plan({ assignments }), ctx({ campaigns, maxActionsPerRun: 200 }));

    expect(r.ok).toBe(true);
    expect(r.plan?.assignments).toHaveLength(200);
    const cap = r.rejections.find((x) => x.code === 'ACTION_CAP');
    expect(cap?.detail).toContain('9800 dropped');
  });

  it('does not let dropped assignments consume the cap budget', () => {
    // 3 valid + 3 unknown, cap of 3 → all three valid ones must survive.
    const assignments = [
      { campaignId: 'sp1',   presetKey: 'maintain_acos', reason: '', confidence: 'high' as const },
      { campaignId: 'ghost', presetKey: 'maintain_acos', reason: '', confidence: 'high' as const },
      { campaignId: 'sp2',   presetKey: 'maintain_acos', reason: '', confidence: 'high' as const },
      { campaignId: 'ghost2',presetKey: 'maintain_acos', reason: '', confidence: 'high' as const },
      { campaignId: 'sb1',   presetKey: 'sb_protect_profit', reason: '', confidence: 'high' as const },
    ];
    const r = validatePlan(plan({ assignments }), ctx({ maxActionsPerRun: 3 }));
    expect(r.plan?.assignments).toHaveLength(3);
    expect(codes(r)).not.toContain('ACTION_CAP');
  });
});

describe('validatePlan — clamping is recorded, never silent', () => {
  it('clamps minClicks below the floor and records VALUE_CLAMPED', () => {
    const r = validatePlan(plan({ harvesting: { enabled: true, campaignIds: [], minClicks: 1, maxAcosMultiple: 1 } }), ctx());
    expect(r.plan?.harvesting.minClicks).toBe(PLAN_BOUNDS['harvesting.minClicks'][0]);
    expect(codes(r)).toContain('VALUE_CLAMPED');
  });

  it('clamps maxAcosMultiple above the ceiling and records it', () => {
    const r = validatePlan(plan({ harvesting: { enabled: true, campaignIds: [], minClicks: 10, maxAcosMultiple: 99 } }), ctx());
    expect(r.plan?.harvesting.maxAcosMultiple).toBe(PLAN_BOUNDS['harvesting.maxAcosMultiple'][1]);
    expect(r.rejections.some((x) => x.code === 'VALUE_CLAMPED' && x.field === 'harvesting.maxAcosMultiple')).toBe(true);
  });

  it('clamps negation minClicksNoSale and records it', () => {
    const r = validatePlan(plan({ negation: { enabled: true, minClicksNoSale: 2, matchType: 'NEGATIVE_PHRASE' } }), ctx());
    expect(r.plan?.negation.minClicksNoSale).toBe(PLAN_BOUNDS['negation.minClicksNoSale'][0]);
    expect(codes(r)).toContain('VALUE_CLAMPED');
  });

  it('records nothing when every value is already in range', () => {
    const r = validatePlan(plan(), ctx());
    expect(r.rejections).toHaveLength(0);
  });

  it('drops harvesting targets that are not eligible campaigns', () => {
    const r = validatePlan(plan({
      harvesting: { enabled: true, campaignIds: ['sp1', 'ghost'], minClicks: 10, maxAcosMultiple: 1 },
    }), ctx());
    expect(r.plan?.harvesting.campaignIds).toEqual(['sp1']);
    expect(codes(r)).toContain('UNKNOWN_CAMPAIGN');
  });
});

describe('coverage pass — every live campaign gets a strategy', () => {
  // The model is only ever shown the top campaigns by spend. Everything below that line
  // used to get nothing at all, silently, so a large account had most of its advertising
  // unmanaged while the UI reported that a plan had been made.
  const two = (over: Partial<GuardContext> = {}): GuardContext => ctx({
    campaigns: [
      cc({ campaignId: 'seen' }),
      cc({ campaignId: 'unseen' }),
    ],
    fillCoverage: true,
    ...over,
  });

  const onlySeen = plan({
    assignments: [{ campaignId: 'seen', presetKey: 'maintain_acos', reason: 'on target', confidence: 'high' }],
  });

  it('is OFF unless asked for, so the guard still only judges what it was given', () => {
    const r = validatePlan(onlySeen, two({ fillCoverage: false }));
    expect(r.plan?.assignments.map((a) => a.campaignId)).toEqual(['seen']);
  });

  it('adds the deterministic choice for a campaign the plan left out', () => {
    const r = validatePlan(onlySeen, two());
    expect(r.plan?.assignments.map((a) => a.campaignId).sort()).toEqual(['seen', 'unseen']);
    expect(r.plan?.assignments.find((a) => a.campaignId === 'unseen')?.presetKey).toBe('maintain_acos');
  });

  it('marks who chose what, so the model can still be measured on its own work', () => {
    const r = validatePlan(onlySeen, two());
    expect(r.plan?.assignments.find((a) => a.campaignId === 'seen')?.source).toBe('ai');
    expect(r.plan?.assignments.find((a) => a.campaignId === 'unseen')?.source).toBe('rule_based');
  });

  it('never overrides what the plan already said about a campaign', () => {
    const r = validatePlan(
      plan({ assignments: [{ campaignId: 'unseen', presetKey: 'maintain_acos', reason: 'mine', confidence: 'high' }] }),
      two(),
    );
    const a = r.plan?.assignments.find((x) => x.campaignId === 'unseen');
    expect(a?.reason).toBe('mine');
    expect(a?.source).toBe('ai');
  });

  it('raises no rejections for campaigns it simply did not fill', () => {
    // Nothing here was PROPOSED, so nothing here was refused. Recording hundreds of
    // rejections per run would bury the ones that describe a real disagreement.
    const r = validatePlan(onlySeen, two({
      campaigns: [cc({ campaignId: 'seen' }), cc({ campaignId: 'blank', fallbackPresetKey: null })],
    }));
    expect(r.plan?.assignments.map((a) => a.campaignId)).toEqual(['seen']);
    expect(r.rejections).toEqual([]);
  });

  it('leaves paused, excluded and hand-managed campaigns alone', () => {
    const r = validatePlan(onlySeen, two({
      campaigns: [
        cc({ campaignId: 'seen' }),
        cc({ campaignId: 'paused', state: 'PAUSED' }),
        cc({ campaignId: 'skipme' }),
        cc({ campaignId: 'byhand' }),
      ],
      excludedCampaignIds: ['skipme'],
      manuallyManagedCampaignIds: ['byhand'],
    }));
    expect(r.plan?.assignments.map((a) => a.campaignId)).toEqual(['seen']);
  });

  it('refuses a preset whose ad type does not match the campaign', () => {
    const r = validatePlan(onlySeen, two({
      campaigns: [
        cc({ campaignId: 'seen' }),
        // An SP preset proposed for a Sponsored Brands campaign: the fill must not create
        // the very mismatch the main loop rejects.
        cc({ campaignId: 'sb', adType: 'SPONSORED_BRANDS', fallbackPresetKey: 'maintain_acos' }),
      ],
    }));
    expect(r.plan?.assignments.map((a) => a.campaignId)).toEqual(['seen']);
  });

  it('respects the churn guard when filling, exactly as it does when judging', () => {
    const r = validatePlan(onlySeen, two({
      campaigns: [
        cc({ campaignId: 'seen' }),
        cc({ campaignId: 'recent', currentPresetKey: 'scale_winners', currentPresetAppliedAt: NOW - 2 * DAY }),
      ],
    }));
    expect(r.plan?.assignments.map((a) => a.campaignId)).toEqual(['seen']);
  });

  it('re-affirming the SAME preset is not churn, so it is still covered', () => {
    const r = validatePlan(onlySeen, two({
      campaigns: [
        cc({ campaignId: 'seen' }),
        cc({ campaignId: 'same', currentPresetKey: 'maintain_acos', currentPresetAppliedAt: NOW - 2 * DAY }),
      ],
    }));
    expect(r.plan?.assignments.map((a) => a.campaignId).sort()).toEqual(['same', 'seen']);
  });

  it('still obeys the action cap, and says how many it dropped', () => {
    const many = Array.from({ length: 300 }, (_, i) => cc({ campaignId: `c${i}` }));
    const r = validatePlan(plan({ assignments: [] }), two({ campaigns: many, maxActionsPerRun: 50 }));
    expect(r.plan?.assignments).toHaveLength(50);
    expect(r.rejections.find((x) => x.code === 'ACTION_CAP')?.detail).toMatch(/300/);
  });
});

describe('validateSettings', () => {
  const base = { target_acos: 30, bid_floor: 0.2, bid_ceiling: 2.5, break_even_acos: null };

  it('accepts a sane configuration', () => {
    expect(validateSettings(base).ok).toBe(true);
  });

  it('requires a target ACoS', () => {
    expect(validateSettings({ ...base, target_acos: null }).ok).toBe(false);
    expect(validateSettings({ ...base, target_acos: 0 }).ok).toBe(false);
  });

  it('catches a percent/fraction mix-up on the high side', () => {
    const r = validateSettings({ ...base, target_acos: 3000 });
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/percentage/i);
  });

  it('accepts a legitimately high launch ACoS', () => {
    expect(validateSettings({ ...base, target_acos: 200 }).ok).toBe(true);
  });

  it('requires ceiling above floor', () => {
    expect(validateSettings({ ...base, bid_floor: 2, bid_ceiling: 1 }).ok).toBe(false);
    expect(validateSettings({ ...base, bid_floor: 2, bid_ceiling: 2 }).ok).toBe(false);
  });

  it('rejects a non-positive floor or ceiling', () => {
    expect(validateSettings({ ...base, bid_floor: 0 }).ok).toBe(false);
    expect(validateSettings({ ...base, bid_ceiling: -1 }).ok).toBe(false);
  });

  // The form leaves both blank so the seller supplies their own figures; blank must be
  // refused with the same message as nonsense, never filled in with a house default.
  it('rejects a missing floor or ceiling', () => {
    const noFloor = validateSettings({ ...base, bid_floor: null });
    expect(noFloor.ok).toBe(false);
    expect(noFloor.errors.join(' ')).toMatch(/bid floor/i);

    const noCeiling = validateSettings({ ...base, bid_ceiling: null });
    expect(noCeiling.ok).toBe(false);
    expect(noCeiling.errors.join(' ')).toMatch(/bid ceiling/i);

    // Both blank reports both, rather than stopping at the first.
    expect(validateSettings({ ...base, bid_floor: null, bid_ceiling: null }).errors).toHaveLength(2);
  });

  // Per-marketplace floor. The figure is in the marketplace's own currency, so a US cent is
  // the wrong answer for Japan.
  it('rejects a floor below the marketplace minimum', () => {
    const jp = { currency: 'JPY', minBid: 2, decimals: 0 };
    const r = validateSettings({ ...base, bid_floor: 0.2, bid_ceiling: 250 }, jp);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/at least JPY 2/i);
  });

  it('accepts a floor at exactly the marketplace minimum', () => {
    const jp = { currency: 'JPY', minBid: 2, decimals: 0 };
    expect(validateSettings({ ...base, bid_floor: 2, bid_ceiling: 250 }, jp).ok).toBe(true);
  });

  it('rejects fractional bids in a currency with no minor unit', () => {
    const jp = { currency: 'JPY', minBid: 2, decimals: 0 };
    const r = validateSettings({ ...base, bid_floor: 2.5, bid_ceiling: 250 }, jp);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/whole number/i);
  });

  it('checks nothing extra when the marketplace currency is unknown', () => {
    const unknown = { currency: null, minBid: null, decimals: 2 };
    expect(validateSettings({ ...base, bid_floor: 0.01, bid_ceiling: 2 }, unknown).ok).toBe(true);
  });

  it('applies no marketplace floor at all when none is passed', () => {
    // The default argument keeps every existing caller behaving as it did.
    expect(validateSettings({ ...base, bid_floor: 0.01, bid_ceiling: 2 }).ok).toBe(true);
  });

  it('rejects a non-positive break-even when one is supplied', () => {
    expect(validateSettings({ ...base, break_even_acos: 0 }).ok).toBe(false);
    expect(validateSettings({ ...base, break_even_acos: 40 }).ok).toBe(true);
  });
});

describe('helpers', () => {
  it('normalizeAdType accepts the engine spellings and rejects junk', () => {
    expect(normalizeAdType('SPONSORED_PRODUCTS')).toBe('SPONSORED_PRODUCTS');
    expect(normalizeAdType('sponsored products')).toBe('SPONSORED_PRODUCTS');
    expect(normalizeAdType('sponsored-brands')).toBe('SPONSORED_BRANDS');
    expect(normalizeAdType('SPONSORED_TV')).toBeNull();
    expect(normalizeAdType(undefined)).toBeNull();
  });

  it('clamp returns the lower bound for a non-finite input rather than NaN', () => {
    expect(clamp(Number.NaN, 5, 10)).toBe(5);
    expect(clamp(Number.POSITIVE_INFINITY, 5, 10)).toBe(10);
    expect(clamp(7, 5, 10)).toBe(7);
  });
});

/**
 * autopilot-prompt.util.test.ts
 *
 * The highest-value test in this file is the last one: that `buildFallbackPlan` output
 * always survives `validatePlan` with ZERO rejections.
 *
 * The fallback exists to keep Autopilot working when OpenAI is unconfigured, unreachable
 * or unparseable. If the guard could reject it, then the moment the provider went down
 * the account would silently stop being managed — the exact failure the fallback was
 * built to prevent, arriving precisely when nobody is watching. So the two must be pinned
 * against each other, not merely tested apart.
 *
 * UNITS: ACoS is percent (30 = 30%).
 */

import { describe, it, expect } from 'vitest';
import {
  buildAutopilotMessages,
  buildFallbackPlan,
  fallbackPresetFor,
  selectPromptCampaigns,
  summarizeSnapshotForPrompt,
  planJsonSchema,
  MAX_PROMPT_CAMPAIGNS,
  MAX_PLAN_BATCHES,
  condenseName,
  buildAutopilotBatches,
  autopilotSystemPrompt,
  mergeBatchPlans,
} from '../../utils/autopilot-prompt.util.js';
import { PRESET_KEYS, validatePlan } from '../../utils/autopilot-guard.util.js';
import type {
  AutopilotSnapshot,
  AutopilotCampaignSnapshot,
  GuardContext,
  AdType,
} from '../../types/autopilot.types.js';
import type { KpiSnapshot } from '../../types/advertising.types.js';

const NOW = 1_760_000_000;

function kpi(over: Partial<KpiSnapshot> = {}): KpiSnapshot {
  return { impressions: 1000, clicks: 50, spend: 100, sales: 400, orders: 10, acos: 25, roas: 4, cpc: 2, ctr: 5, cvr: 20, ...over };
}

function campaign(over: Partial<AutopilotCampaignSnapshot> = {}): AutopilotCampaignSnapshot {
  return {
    campaignId: 'c1',
    campaignName: 'Campaign One',
    adType: 'SPONSORED_PRODUCTS',
    state: 'ENABLED',
    dailyBudget: 50,
    ageDays: 200,
    metrics: kpi(),
    trend: { acos7d: 25, acos30d: 25, spendTrendPct: 0 },
    currentStrategy: null,
    lastPlanOutcome: null,
    ...over,
  };
}

function snapshot(campaigns: AutopilotCampaignSnapshot[], targetAcos = 30): AutopilotSnapshot {
  return {
    marketplaceId: 'ATVPDKIKX0DER',
    currency: 'USD',
    settings: { targetAcos, breakEven: null, bidFloor: 0.2, bidCeiling: 2.5, aggressiveness: 'balanced' },
    dateRange: { start: '2026-08-18', end: '2026-09-16' },
    account: kpi({ spend: 5000, sales: 20000 }),
    campaigns,
  };
}

/** The GuardContext a service would derive from this snapshot. */
function ctxFrom(s: AutopilotSnapshot): GuardContext {
  return {
    campaigns: s.campaigns.map((c) => ({
      campaignId: c.campaignId,
      adType: c.adType,
      state: c.state,
      currentPresetKey: c.currentStrategy?.presetKey ?? null,
      currentPresetAppliedAt: c.currentStrategy?.appliedAt ?? null,
      acos: c.metrics.acos ?? 0,
      orders: c.metrics.orders ?? 0,
      ageDays: c.ageDays,
      fallbackPresetKey: fallbackPresetFor(c, s.settings.targetAcos)?.presetKey ?? null,
    })),
    targetAcos: s.settings.targetAcos,
    excludedCampaignIds: [],
    breakEvenAcos: s.settings.breakEven,
    // Mirrors the production default. It was 200, which truncated the fallback on a
    // large account and so hid the very thing these scenarios exist to check.
    maxActionsPerRun: 2000,
    bidFloor: s.settings.bidFloor,
    bidCeiling: s.settings.bidCeiling,
    now: NOW,
  };
}

describe('buildAutopilotMessages, vocabulary containment', () => {
  const built = buildAutopilotMessages(snapshot([campaign()]));

  it('names every registered preset key, so prompt and guard cannot drift apart', () => {
    for (const key of PRESET_KEYS) {
      expect(built.systemPrompt, `prompt is missing preset "${key}"`).toContain(key);
    }
  });

  it('states the target ACoS as a percentage', () => {
    expect(built.systemPrompt).toContain('30%');
  });

  it('forbids liquidate when no break-even is configured', () => {
    expect(built.systemPrompt).toMatch(/must NOT use the liquidate/i);
  });

  it('permits liquidate once a break-even exists', () => {
    const s = snapshot([campaign()]);
    s.settings.breakEven = 40;
    const b = buildAutopilotMessages(s);
    expect(b.systemPrompt).toContain('Break-even ACoS is 40%');
    expect(b.systemPrompt).not.toMatch(/must NOT use the liquidate/i);
  });

  it('carries the campaign table in the user message, not the system prompt', () => {
    expect(built.messages).toHaveLength(1);
    expect(built.messages[0]?.role).toBe('user');
    expect(built.messages[0]?.content).toContain('c1');
  });

  /**
   * Harvesting and negation were dead on arrival: the schema carried them, the guard
   * validated them, the worker would have applied them — and the system prompt never once
   * said what they were for. Every real plan came back with both disabled and their
   * numbers at zero, then the guard clamped the zeros. A whole feature, inert, because
   * nobody told the model it existed.
   */
  it('explains when to enable harvesting, and what each number means', () => {
    const p = built.systemPrompt;
    expect(p).toMatch(/harvesting/i);
    expect(p).toContain('minClicks');
    expect(p).toContain('maxAcosMultiple');
    expect(p).toMatch(/broad|auto|catch-all/i);   // where terms are actually discovered
  });

  it('explains when to enable negation, and the risk of phrase match', () => {
    const p = built.systemPrompt;
    expect(p).toContain('minClicksNoSale');
    expect(p).toContain('NEGATIVE_EXACT');
    expect(p).toContain('NEGATIVE_PHRASE');
    expect(p).toMatch(/overreach|safe default/i);
  });

  /**
   * The model agreed with the baseline on 100% of assignments across three consecutive
   * real plans. Partly model weakness — and partly that the prompt used to say "agreeing
   * is the correct answer most of the time", which is an instruction not to think.
   */
  it('asks the model to look for what the numbers cannot show', () => {
    const p = built.systemPrompt;
    expect(p).toMatch(/match type/i);          // Broad/Phrase/Exact/Auto carry meaning
    expect(p).toMatch(/seasonal|Prime Day/i);
    expect(p).toMatch(/brand/i);               // branded vs generic
    expect(p).toMatch(/acos_7d|trend/i);
    expect(p).not.toMatch(/agreeing is the correct answer most of the time/i);
  });

  it('tells the model not to carry a figure across sibling rows', () => {
    // The failure this prevents was observed: an ACoS quoted for a campaign it belonged to
    // a neighbouring row of, when three siblings shared a truncated product name.
    expect(built.systemPrompt).toMatch(/never carry a number over|neighbouring row/i);
  });

  it('constrains presetKey by enum in the JSON schema', () => {
    const schema = planJsonSchema().schema as any;
    const enumKeys = schema.properties.assignments.items.properties.presetKey.enum;
    expect([...enumKeys].sort()).toEqual([...PRESET_KEYS].sort());
  });
});

describe('selectPromptCampaigns, only live campaigns compete for a slot', () => {
  // A paused campaign can still carry 30 days of spend from while it was live, so it can
  // outrank a live campaign on the sort. Both layers below would reject it, but by then it
  // has already taken one of the MAX_PROMPT_CAMPAIGNS slots and cost tokens to describe.
  it('drops PAUSED and ARCHIVED before the cut, not after', () => {
    const snap = snapshot([
      campaign({ campaignId: 'live',     state: 'ENABLED',  metrics: kpi({ spend: 10 }) }),
      campaign({ campaignId: 'paused',   state: 'PAUSED',   metrics: kpi({ spend: 9999 }) }),
      campaign({ campaignId: 'archived', state: 'ARCHIVED', metrics: kpi({ spend: 9998 }) }),
    ]);
    expect(selectPromptCampaigns(snap).map((c) => c.campaignId)).toEqual(['live']);
  });

  it('is case-insensitive about the state', () => {
    const snap = snapshot([campaign({ campaignId: 'c1', state: 'enabled' })]);
    expect(selectPromptCampaigns(snap)).toHaveLength(1);
  });

  // The regression this was written for: a paused campaign displacing a live one at the
  // boundary. 60 live + 1 expensive paused must still send 60 LIVE campaigns.
  it('does not let a paused campaign push a live one out of the last slot', () => {
    const live = Array.from({ length: MAX_PROMPT_CAMPAIGNS }, (_, i) =>
      campaign({ campaignId: `live-${i}`, metrics: kpi({ spend: 100 - i }) }));
    const snap = snapshot([...live, campaign({ campaignId: 'paused', state: 'PAUSED', metrics: kpi({ spend: 9999 }) })]);

    const picked = selectPromptCampaigns(snap);
    expect(picked).toHaveLength(MAX_PROMPT_CAMPAIGNS);
    expect(picked.every((c) => c.state === 'ENABLED')).toBe(true);
    expect(picked.map((c) => c.campaignId)).toContain(`live-${MAX_PROMPT_CAMPAIGNS - 1}`);
  });

  it('still sorts by spend, highest first', () => {
    const snap = snapshot([
      campaign({ campaignId: 'small', metrics: kpi({ spend: 1 }) }),
      campaign({ campaignId: 'big',   metrics: kpi({ spend: 500 }) }),
    ]);
    expect(selectPromptCampaigns(snap).map((c) => c.campaignId)).toEqual(['big', 'small']);
  });

  it('tells the model how many LIVE campaigns it is choosing from, not the raw count', () => {
    const snap = snapshot([
      campaign({ campaignId: 'live',   state: 'ENABLED' }),
      campaign({ campaignId: 'paused', state: 'PAUSED' }),
    ]);
    const { messages } = buildAutopilotMessages(snap);
    const text = messages.map((m) => String(m.content)).join(' ');
    expect(text).toContain('batch 1 of 1 (1 of 1 live');
  });
});

describe('snapshot summarisation', () => {
  it('sends every live campaign, highest spend first, in batches of MAX_PROMPT_CAMPAIGNS (prompt v2)', () => {
    const many = Array.from({ length: 150 }, (_, i) =>
      campaign({ campaignId: `c${i}`, metrics: kpi({ spend: i }) }));
    const snap = snapshot(many);
    const selected = selectPromptCampaigns(snap);
    expect(selected).toHaveLength(150);
    expect(selected[0]?.campaignId).toBe('c149');

    const batches = buildAutopilotBatches(snap);
    expect(batches).toHaveLength(2);
    expect(String(batches[0]!.messages[0]!.content)).toContain(`batch 1 of 2 (${MAX_PROMPT_CAMPAIGNS} of 150 live`);
    expect(String(batches[1]!.messages[0]!.content)).toContain(`batch 2 of 2 (${150 - MAX_PROMPT_CAMPAIGNS} of 150 live`);
    // Same system prompt for every batch.
    expect(batches[1]!.systemPrompt).toBe(batches[0]!.systemPrompt);
  });

  it('stops at MAX_PLAN_BATCHES batches', () => {
    const huge = Array.from({ length: MAX_PROMPT_CAMPAIGNS * MAX_PLAN_BATCHES + 5 }, (_, i) =>
      campaign({ campaignId: `c${i}`, metrics: kpi({ spend: i }) }));
    expect(buildAutopilotBatches(snapshot(huge))).toHaveLength(MAX_PLAN_BATCHES);
  });

  it('emits one row per selected campaign', () => {
    const table = summarizeSnapshotForPrompt(snapshot([campaign({ campaignId: 'a' }), campaign({ campaignId: 'b' })]));
    const rows = table.split('\n').filter((l) => l.includes(' | ') && !l.startsWith('campaign_id'));
    expect(rows).toHaveLength(2);
  });

  it('handles an account with no campaigns without throwing', () => {
    expect(() => summarizeSnapshotForPrompt(snapshot([]))).not.toThrow();
  });

  /**
   * Plain truncation cost real accuracy on a live account: 11 groups of identical-looking
   * rows inside one 60-row prompt, after which the model cited an ACoS belonging to a
   * different campaign. It read what we gave it; we gave it rows it could not tell apart.
   */
  it('keeps sibling campaigns distinguishable in the table', () => {
    // Real shape: everything that separates these three sits at the END of the name.
    const siblings = [
      'ShadeMaker Bimini Mesh Top (All Variations) - SP - Manual KWR | Broad - ESF',
      'ShadeMaker Bimini Mesh Top (All Variations) - SP - Manual KWR | Phrase - ESF',
      'ShadeMaker Bimini Mesh Top (All Variations) - SP - Manual KWR | Exact - ESF',
    ];
    const snap = snapshot(siblings.map((campaignName, i) =>
      campaign({ campaignId: `c${i}`, campaignName, metrics: kpi({ acos: [185.5, 126.9, 0][i], spend: 100 - i }) })));

    const table = summarizeSnapshotForPrompt(snap);
    const names = table.split('\n')
      .filter((l) => l.includes(' | ') && !l.startsWith('campaign_id'))
      .map((l) => l.split(' | ')[1]);

    // Three rows in, three distinct names out — and exactly four columns' worth of
    // separators consumed by the name, i.e. none: the pipe in "Manual KWR | Broad" must be
    // neutralised or it would split into an extra column and shift every figure right.
    expect(new Set(names).size, 'sibling campaigns must not collapse to the same string').toBe(3);
  });

  it('never lets a campaign name break the column structure', () => {
    const snap = snapshot([campaign({ campaignName: 'Thing - SP - Manual KWR | Broad - ESF' })]);
    const lines = summarizeSnapshotForPrompt(snap).split('\n');
    const header = lines[0] ?? '';
    const row = lines.find((l) => l.startsWith('c1')) ?? '';

    expect(row.split(' | ')).toHaveLength(header.split(' | ').length);
  });

  it('condenseName keeps both ends of a long name', () => {
    const long = 'ShadeMaker Bimini Mesh Top (All Variations) - SP - Manual KWR | Broad - ESF';
    const out = condenseName(long);
    expect(out.startsWith('ShadeMaker')).toBe(true);
    expect(out.endsWith('Broad - ESF')).toBe(true);   // the distinguishing half survives
    expect(out).not.toContain('|');                  // and the delimiter is gone
    expect(out.length).toBeLessThanOrEqual(72);
  });

  it('condenseName leaves a short name untouched', () => {
    expect(condenseName('Short campaign')).toBe('Short campaign');
  });
});

describe('fallbackPresetFor, the five Sponsored Products thresholds', () => {
  const T = 30;
  const cases: Array<[string, Partial<AutopilotCampaignSnapshot>, string]> = [
    ['young with few orders → new_launch',
      { ageDays: 20, metrics: kpi({ orders: 3, acos: 90 }) }, 'new_launch'],
    ['clicks but zero orders → reduce_acos',
      { ageDays: 200, metrics: kpi({ orders: 0, clicks: 80, acos: 0, sales: 0 }) }, 'reduce_acos'],
    ['well under target with volume → scale_winners',
      { ageDays: 200, metrics: kpi({ orders: 25, acos: 18 }) }, 'scale_winners'],
    ['within range of target → maintain_acos',
      { ageDays: 200, metrics: kpi({ orders: 15, acos: 28 }) }, 'maintain_acos'],
    ['well over target → reduce_acos',
      { ageDays: 200, metrics: kpi({ orders: 12, acos: 55 }) }, 'reduce_acos'],
  ];

  for (const [name, over, expected] of cases) {
    it(name, () => {
      expect(fallbackPresetFor(campaign(over), T)?.presetKey).toBe(expected);
    });
  }

  it('holds a profitable campaign that is too thin to scale, rather than matching nothing', () => {
    // The gap that showed up on a real plan: scale_winners needs 10+ orders and
    // maintain_acos needs ACoS >= 0.7x target, so a campaign beating its target on low
    // volume fell through both and returned null — leaving the guard with no safe
    // substitute when the model proposed cutting it.
    for (const [acos, orders] of [[5.4, 5], [12.2, 3], [13.1, 7], [4.1, 6]] as const) {
      const c = campaign({ ageDays: 400, metrics: kpi({ acos, orders }) });
      const chosen = fallbackPresetFor(c, 20);
      expect(chosen?.presetKey, `${acos}% on ${orders} orders must not fall through`).toBe('maintain_acos');
    }
  });

  it('never proposes cutting a campaign that beats its target', () => {
    const c = campaign({ ageDays: 400, metrics: kpi({ acos: 5.4, orders: 5 }) });
    expect(fallbackPresetFor(c, 20)?.presetKey).not.toBe('reduce_acos');
    expect(fallbackPresetFor(c, 20)?.presetKey).not.toBe('liquidate');
  });

  it('returns null for a campaign with no signal at all', () => {
    const dead = campaign({ ageDays: 200, metrics: kpi({ impressions: 0, clicks: 0, orders: 0, spend: 0, sales: 0, acos: 0 }) });
    expect(fallbackPresetFor(dead, T)).toBeNull();
  });

  it('does not liquidate a new launch running hot', () => {
    const young = campaign({ ageDays: 10, metrics: kpi({ orders: 1, acos: 300 }) });
    expect(fallbackPresetFor(young, T)?.presetKey).toBe('new_launch');
  });

  it('never returns an SP preset for a Sponsored Brands campaign', () => {
    const sb = campaign({ adType: 'SPONSORED_BRANDS', metrics: kpi({ acos: 55, orders: 12 }) });
    expect(fallbackPresetFor(sb, T)?.presetKey).toMatch(/^sb_/);
  });

  it('never returns an SP preset for a Sponsored Display campaign', () => {
    const sd = campaign({ adType: 'SPONSORED_DISPLAY' });
    expect(fallbackPresetFor(sd, T)?.presetKey).toMatch(/^sd_/);
  });

  it('assigns nothing to a paused or archived campaign', () => {
    // A strategy on a campaign the engine will never touch is pure clutter: a master rule,
    // its sub-rules, and a row in every later listing, for a campaign that cannot bid.
    for (const state of ['PAUSED', 'ARCHIVED']) {
      const c = campaign({ state, metrics: kpi({ acos: 55, orders: 12 }) });
      expect(fallbackPresetFor(c, T), `${state} should not be assigned a strategy`).toBeNull();
    }
  });

  it('does NOT treat an unknown age as a new launch', () => {
    // ageDays is null when the campaign is missing from all_campaign_list — that means we
    // do not know how old it is, not that it is young. Nursing a long-running loss-maker
    // with new_launch is the opposite of what its metrics call for.
    const unknownAge = campaign({ ageDays: null, metrics: kpi({ orders: 2, acos: 80 }) });
    const chosen = fallbackPresetFor(unknownAge, T);
    expect(chosen?.presetKey).not.toBe('new_launch');
    expect(chosen?.presetKey).toBe('reduce_acos');
  });

  it('still treats a genuinely young campaign as a launch', () => {
    const young = campaign({ ageDays: 10, metrics: kpi({ orders: 2, acos: 80 }) });
    expect(fallbackPresetFor(young, T)?.presetKey).toBe('new_launch');
  });

  it('never proposes liquidate, which would need a break-even the fallback does not have', () => {
    const variants = [
      campaign({ ageDays: 300, metrics: kpi({ orders: 0, clicks: 500, acos: 0, sales: 0 }) }),
      campaign({ ageDays: 300, metrics: kpi({ orders: 2, acos: 400 }) }),
    ];
    for (const c of variants) {
      expect(fallbackPresetFor(c, T)?.presetKey).not.toBe('liquidate');
    }
  });
});

describe('buildFallbackPlan ALWAYS survives the guard, the invariant that makes it a fallback', () => {
  const scenarios: Array<[string, AutopilotSnapshot]> = [
    ['zero campaigns', snapshot([])],
    ['one campaign', snapshot([campaign()])],
    ['500 campaigns', snapshot(Array.from({ length: 500 }, (_, i) =>
      campaign({ campaignId: `c${i}`, metrics: kpi({ spend: i, acos: i % 90, orders: i % 30 }), ageDays: i % 400 })))],
    ['mixed ad types', snapshot((['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY'] as AdType[])
      .flatMap((adType, i) => [
        campaign({ campaignId: `${adType}-a${i}`, adType, metrics: kpi({ acos: 12, orders: 30 }) }),
        campaign({ campaignId: `${adType}-b${i}`, adType, metrics: kpi({ acos: 75, orders: 12 }) }),
        campaign({ campaignId: `${adType}-c${i}`, adType, ageDays: 5, metrics: kpi({ acos: 200, orders: 1 }) }),
      ]))],
    ['every campaign starved of data', snapshot(Array.from({ length: 20 }, (_, i) =>
      campaign({ campaignId: `z${i}`, metrics: kpi({ impressions: 0, clicks: 0, orders: 0, spend: 0, sales: 0, acos: 0 }) })))],
    ['mixed campaign states', snapshot(['ENABLED', 'PAUSED', 'ARCHIVED'].flatMap((state, i) => [
      campaign({ campaignId: `${state}-${i}`, state, metrics: kpi({ acos: 55, orders: 12 }) }),
    ]))],
    ['unknown campaign ages', snapshot(Array.from({ length: 10 }, (_, i) =>
      campaign({ campaignId: `u${i}`, ageDays: null, metrics: kpi({ acos: 20 + i * 8, orders: i }) })))],
  ];

  for (const [name, snap] of scenarios) {
    it(`${name}: zero rejections`, () => {
      const result = validatePlan(buildFallbackPlan(snap), ctxFrom(snap));
      expect(result.ok, `guard rejected the fallback plan outright for: ${name}`).toBe(true);
      expect(result.rejections, `guard raised rejections for: ${name}`).toEqual([]);
    });

    it(`${name}: every assignment survives intact`, () => {
      const produced = buildFallbackPlan(snap);
      const result = validatePlan(produced, ctxFrom(snap));
      expect(result.plan?.assignments).toHaveLength(produced.assignments.length);
    });
  }

  it('survives even when the churn guard is armed, because it re-affirms rather than flips', () => {
    // Every campaign already carries the strategy the thresholds would choose anyway.
    const snap = snapshot([
      campaign({ campaignId: 'k1', metrics: kpi({ orders: 15, acos: 28 }), currentStrategy: { presetKey: 'maintain_acos', appliedAt: NOW - 86_400 } }),
    ]);
    const result = validatePlan(buildFallbackPlan(snap), ctxFrom(snap));
    expect(result.rejections).toEqual([]);
    expect(result.plan?.assignments).toHaveLength(1);
  });

  it('respects a break-even-less account by never emitting liquidate across 500 campaigns', () => {
    const snap = snapshot(Array.from({ length: 500 }, (_, i) =>
      campaign({ campaignId: `c${i}`, metrics: kpi({ acos: i, orders: i % 5 }), ageDays: 100 + i })));
    const produced = buildFallbackPlan(snap);
    expect(produced.assignments.some((a) => a.presetKey === 'liquidate')).toBe(false);
  });

  it('excludes non-enabled campaigns from the plan entirely', () => {
    const snap = snapshot([
      campaign({ campaignId: 'live',     state: 'ENABLED',  metrics: kpi({ acos: 55, orders: 12 }) }),
      campaign({ campaignId: 'paused',   state: 'PAUSED',   metrics: kpi({ acos: 55, orders: 12 }) }),
      campaign({ campaignId: 'archived', state: 'ARCHIVED', metrics: kpi({ acos: 55, orders: 12 }) }),
    ]);
    const produced = buildFallbackPlan(snap);
    expect(produced.assignments.map((a) => a.campaignId)).toEqual(['live']);
  });

  // The fallback is NOT limited to what the model would have been shown. It runs when the
  // AI is unavailable, costs nothing per campaign, and Autopilot is meant to cover the
  // whole account — so a 100-campaign account gets 100 assignments, not MAX_PROMPT_CAMPAIGNS.
  it('covers every live campaign, well past the number the model would have seen', () => {
    const n = MAX_PROMPT_CAMPAIGNS * 3;
    const snap = snapshot(Array.from({ length: n }, (_, i) =>
      campaign({ campaignId: `c${i}`, metrics: kpi({ spend: n - i }) })));
    const produced = buildFallbackPlan(snap);
    expect(produced.assignments.length).toBeGreaterThan(MAX_PROMPT_CAMPAIGNS);
    expect(produced.assignments).toHaveLength(n);
  });

  it('still refuses paused campaigns while covering everything else', () => {
    const snap = snapshot([
      ...Array.from({ length: 80 }, (_, i) => campaign({ campaignId: `live-${i}` })),
      campaign({ campaignId: 'paused', state: 'PAUSED' }),
    ]);
    const ids = buildFallbackPlan(snap).assignments.map((a) => a.campaignId);
    expect(ids).toHaveLength(80);
    expect(ids).not.toContain('paused');
  });
});


describe('prompt v2', () => {
  const goal = {
    goalType: 'ROAS' as const, goalValue: 3, effectiveTargetAcos: 33.3, targetNote: null,
    goalActual30d: 3.4, goalActual7d: 2.9, goalStatus: 'MET' as const,
    monthlyBudget: 2000, spendMtd: 500, daysLeft: 20, projectedMonthSpend: 1500, budgetStatus: 'UNDER' as const, mode: 'GROW' as const,
    totalSales30d: null, adSales30d: 20000, tacos30d: null, growthStepPct: 10, lockDays: 3,
    clientNotes: 'client wants more sales', upcomingEvents: [{ name: 'BFCM', start: '2026-11-27', end: '2026-12-01' }],
    doNotAdvertise: ['B0DDDDDDDD'], allowBudgetChanges: false, allowPlacementChanges: false, allowNewCampaigns: false,
  };
  const v2 = (over: Record<string, unknown> = {}) => ({
    target_acos: 33.3, bid_ceiling: null, priority: null, match_type: null, asins: [], cvr_30d: 10, cvr_7d: 8, cpc_30d: 0.5,
    out_of_budget_days_7d: 0, placements: [], last_ai_change: null, locked: null, ...over,
  });

  it('puts the goal, mode, notes and events in the system prompt', () => {
    const text = autopilotSystemPrompt({ ...snapshot([]), goal });
    expect(text).toContain('Goal: ROAS = 3x');
    expect(text).toContain('about 33.3% ACoS');
    expect(text).toContain('ACCOUNT MODE: GROW');
    expect(text).toContain('Seller notes: client wants more sales');
    expect(text).toContain('BFCM (2026-11-27 to 2026-12-01)');
    expect(text).toContain('TACoS null');
    expect(text).toContain('B0DDDDDDDD');
  });

  it('leaves the Phase 2 sections out while their switches are off', () => {
    const text = autopilotSystemPrompt({ ...snapshot([]), goal });
    expect(text).not.toContain('BUDGET MOVES');
    expect(text).not.toContain('NEW CAMPAIGNS');
    expect(text).toContain('3. flag what advertising cannot fix.');
  });

  it('shows the row target, lock and last change in the table, and asks for flags', () => {
    const c = campaign({ campaignId: 'L1', v2: v2({ target_acos: 15, locked: 'OUTSIDE_CHANGE', last_ai_change: { at: '2026-11-20', raised: 2, lowered: 5, result: 'WORSE' } }) as never });
    const table = summarizeSnapshotForPrompt({ ...snapshot([c]), goal });
    expect(table).toContain('15%');
    expect(table).toContain('OUTSIDE_CHANGE');
    expect(table).toContain('lowered 5 raised 2: WORSE');
    expect(JSON.stringify(planJsonSchema().schema)).toContain('flags');
  });

  it('the rule-based plan leaves locked campaigns out and uses each row target', () => {
    const plan = buildFallbackPlan({ ...snapshot([
      campaign({ campaignId: 'locked', v2: v2({ locked: 'PROTECTED' }) as never }),
      // 20% ACoS: scale against its own 40% target (0.7 x 40 = 28), not the account 30%.
      campaign({ campaignId: 'own', metrics: kpi({ acos: 20, orders: 20 }), v2: v2({ target_acos: 40 }) as never }),
    ]), goal });
    expect(plan.assignments.map((a) => a.campaignId)).toEqual(['own']);
    expect(plan.assignments[0]!.presetKey).toBe('scale_winners');
    expect(plan.flags).toEqual([]);
  });

  it('merges the batches into one plan', () => {
    const base = { summary: '', assignments: [], harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 }, negation: { enabled: true, minClicksNoSale: 20, matchType: 'NEGATIVE_EXACT' as const }, notes: [], flags: [] };
    const merged = mergeBatchPlans([
      { ...base, summary: 'first', assignments: [{ campaignId: 'a', presetKey: 'maintain_acos', reason: '', confidence: 'medium' }], notes: ['n'] },
      { ...base, summary: 'second', assignments: [{ campaignId: 'b', presetKey: 'reduce_acos', reason: '', confidence: 'low' }],
        harvesting: { enabled: true, campaignIds: ['b'], minClicks: 15, maxAcosMultiple: 1.2 }, notes: ['n'], flags: [{ campaignId: 'b', asin: null, type: 'stock', message: 'low' }] },
    ]);
    expect(merged.summary).toBe('first');
    expect(merged.assignments.map((x) => x.campaignId)).toEqual(['a', 'b']);
    expect(merged.harvesting).toEqual({ enabled: true, campaignIds: ['b'], minClicks: 15, maxAcosMultiple: 1.2 });
    expect(merged.negation.minClicksNoSale).toBe(20);
    expect(merged.notes).toEqual(['n']);
    expect(merged.flags).toHaveLength(1);
  });

  it('the guard rejects a locked campaign and does not fill it in', () => {
    const snap = { ...snapshot([campaign({ campaignId: 'x', v2: v2({ locked: 'MEASURING' }) as never })]), goal };
    const ctx = ctxFrom(snap);
    ctx.campaigns[0]!.locked = 'MEASURING';
    const r = validatePlan({ ...mergeBatchPlans([]), assignments: [{ campaignId: 'x', presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' }] }, { ...ctx, fillCoverage: true });
    expect(r.plan?.assignments ?? []).toEqual([]);
    expect(r.rejections.map((x) => x.code)).toContain('CAMPAIGN_LOCKED');
  });
});


describe('prompt v2 phase 2', () => {
  const goal = {
    goalType: 'ACOS' as const, goalValue: 25, effectiveTargetAcos: 25, targetNote: null,
    goalActual30d: 20, goalActual7d: 21, goalStatus: 'MET' as const,
    monthlyBudget: null, spendMtd: 500, daysLeft: 20, projectedMonthSpend: 1500, budgetStatus: 'NO_LIMIT' as const, mode: 'GROW' as const,
    totalSales30d: 50000, adSales30d: 20000, tacos30d: 10, growthStepPct: 10, lockDays: 3,
    clientNotes: null, upcomingEvents: [], doNotAdvertise: [],
    allowBudgetChanges: true, allowPlacementChanges: true, allowNewCampaigns: true,
    maxBudgetStepPct: 20, maxPlacementStepPct: 15, newCampaignDailyBudget: 30,
    uncoveredProducts: [{ asin: 'B0UNCOVER1', title: 'New thing', stock: 200, stock_days: 60, price: 25, sales_30d: 900 }],
    orphanWinners: [{ term: 'jeep soft top', is_asin: false, source_campaign_id: 'auto1', asin: 'B0PRODUCT1', clicks: 40, orders: 5, acos: 15 }],
  };

  it('adds the lever sections and lists the growth lists in batch 1 only', () => {
    const many = Array.from({ length: 150 }, (_, i) => campaign({ campaignId: `c${i}`, metrics: kpi({ spend: i }) }));
    const snap = { ...snapshot(many), goal };
    const text = autopilotSystemPrompt(snap);
    expect(text).toContain('BUDGET MOVES (budget_changes)');
    expect(text).toContain('One step is at most 15 percentage points');
    expect(text).toContain('Daily budget at most 30');
    const [b1, b2] = buildAutopilotBatches(snap);
    expect(String(b1!.messages[0]!.content)).toContain('B0UNCOVER1');
    expect(String(b1!.messages[0]!.content)).toContain('jeep soft top');
    expect(String(b2!.messages[0]!.content)).not.toContain('B0UNCOVER1');
    expect(String(b2!.messages[0]!.content)).toContain('leave new_campaigns empty');
  });

  it('says why budget moves are off while a monthly cap is paced', () => {
    const text = autopilotSystemPrompt({ ...snapshot([]), goal: { ...goal, allowBudgetChanges: false, leverNote: 'Budget changes are left to the monthly budget pacer while a monthly cap is set.' } });
    expect(text).not.toContain('BUDGET MOVES');
    expect(text).toContain('monthly budget pacer');
  });

  it('the guard checks the levers against the final assignments', () => {
    const c = campaign({ campaignId: 'a', currentStrategy: { presetKey: 'maintain_acos', appliedAt: 0 } });
    const snap = { ...snapshot([c]), goal };
    const ctx = ctxFrom(snap);
    ctx.campaigns[0]!.dailyBudget = 100;
    const levers = {
      mode: 'GROW' as const, allowBudget: true, allowPlacement: true, allowNew: true, maxBudgetStepPct: 20, maxPlacementStepPct: 20,
      growthStepPct: 10, monthlyBudget: null, projectedMonthSpend: null, daysLeft: 20, spend30: 3000, raisesStopped: false,
      minDailyBudget: 1, newCampaignDailyBudget: 30, doNotAdvertise: new Set<string>(), stockDays: new Map<string, number | null>(),
      uncovered: new Set<string>(), orphans: new Map(),
    };
    // Strategy changes on "a": its budget move is refused (one change per campaign).
    const changed = validatePlan({ ...mergeBatchPlans([]), assignments: [{ campaignId: 'a', presetKey: 'scale_winners', reason: 'r', confidence: 'high' }],
      budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: 'r' }] }, { ...ctx, fillCoverage: false, levers });
    expect(changed.plan?.budget_changes).toEqual([]);
    // Strategy kept: the budget move stands.
    const kept = validatePlan({ ...mergeBatchPlans([]), assignments: [{ campaignId: 'a', presetKey: 'maintain_acos', reason: 'r', confidence: 'high' }],
      budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: 'r' }] }, { ...ctx, fillCoverage: false, levers });
    // The guard adds the budget it is changing from, for the review screen.
    expect(kept.plan?.budget_changes).toEqual([{ campaignId: 'a', newDailyBudget: 110, reason: 'r', oldDailyBudget: 100 }]);
    // No lever context: everything dropped with LEVER_OFF.
    const off = validatePlan({ ...mergeBatchPlans([]), budget_changes: [{ campaignId: 'a', newDailyBudget: 110, reason: 'r' }] }, { ...ctx, fillCoverage: false });
    expect(off.plan?.budget_changes).toEqual([]);
    expect(off.rejections.map((x) => x.code)).toContain('LEVER_OFF');
  });
});

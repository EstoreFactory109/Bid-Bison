/**
 * autopilot.service.test.ts
 *
 * Four behaviours here are load-bearing and would each cause real damage if they
 * regressed silently:
 *
 *  1. SUPERSEDE BEFORE APPLY. Two ACTIVE strategies over one campaign means two sets of
 *     tiers bidding against each other in the same daily sweep, and whichever ran last
 *     wins by accident. The ordering is asserted directly, not inferred.
 *  2. STAGE INACTIVE. Every bulkApplyPreset must pass activate:false. If a staged plan
 *     came up ACTIVE, `suggest` mode would apply changes the seller never approved.
 *  3. GROUPED BY PRESET. The engine fans out over campaign_list, so N campaigns sharing a
 *     preset is ONE call. Per-campaign calls would create N masters for no reason.
 *  4. THE FALLBACK LADDER. Every branch — provider off, provider throwing, unparseable
 *     reply — must still write exactly one plan row. A plan is never silently not produced.
 *
 * Note the vitest config sets mockReset: true, so mock implementations are wiped between
 * tests and every resolved value is re-installed in beforeEach.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AutopilotSettings } from '../../types/autopilot.types.js';

// ── Mocks ────────────────────────────────────────────────────────────────────
// Recorded call order across the two modules whose sequencing matters.
const order: string[] = [];

vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: {
    getSettings: vi.fn(),
    listSettings: vi.fn(),
    upsertSettings: vi.fn(),
    touchLastPlanned: vi.fn(),
    pauseAutopilot: vi.fn(),
    resumeAutopilot: vi.fn(),
    setSafety: vi.fn(),
    insertPlan: vi.fn(),
    updatePlan: vi.fn(),
    getPlanById: vi.fn(),
    listPlans: vi.fn(),
    supersedeOpenPlans: vi.fn(),
    listOwnMasterIds: vi.fn(),
    addEvent: vi.fn(async () => undefined),
    lastEventOfKind: vi.fn(async () => null),
    campaignsAdvertising: vi.fn(async () => []),
    wasteGuardIds: vi.fn(async () => []),
    setWasteGuardIds: vi.fn(async () => undefined),
    wasteGuardCampaigns: vi.fn(async () => 0),
    harvestRuleIds: vi.fn(async () => []),
    waitingStreakSince: vi.fn(async () => null),
  },
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    getCampaignMetricsSnapshot: vi.fn(),
    listAllCampaignsMeta: vi.fn(),
    getMasterRuleById: vi.fn(),
  },
}));

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));

vi.mock('../../services/rule-preset.service.js', () => ({
  rulePresetService: {
    listActiveStrategies: vi.fn(),
    setStrategyStatus: vi.fn(),
    bulkApplyPreset: vi.fn(),
    previewStrategy: vi.fn(),
    deleteStrategy: vi.fn(),
  },
  activeBidRuleCampaigns: vi.fn(),
  removeFromStrategy: vi.fn(),
}));

vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getAutopilotEnabled: vi.fn(), setAutopilotEnabled: vi.fn() },
}));

vi.mock('../../lib/ai-provider.js', () => ({
  aiProvider: { isEnabled: vi.fn(), complete: vi.fn(), completeJson: vi.fn() },
}));

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../lib/queue.js', () => ({
  QUEUE_NAMES: { AUTOPILOT: 'autopilot' },
  autopilotQueue: { add: vi.fn() },
}));

import { getTenantPool } from '../../lib/tenant-db.js';
import { autopilotService, shouldTripCircuitBreaker, dateWindow } from '../../services/autopilot.service.js';
import type { RunnableSettings } from '../../services/autopilot.service.js';
import { autopilotRepository } from '../../repositories/autopilot.repository.js';
import { advertisingRepository } from '../../repositories/advertising.repository.js';
import { userRepository } from '../../repositories/user.repository.js';
import { activeBidRuleCampaigns, removeFromStrategy, rulePresetService } from '../../services/rule-preset.service.js';
import { aiProvider } from '../../lib/ai-provider.js';
import { appSettingsRepository } from '../../repositories/app-settings.repository.js';
import { autopilotQueue } from '../../lib/queue.js';
import { HARVEST_RULE_NAME, HARVEST_RULE_NAMES } from '../../constants/automation-rule-names.js';

/** The name used before the AI suffix existed; it must still resolve to the same rule. */
const LEGACY_HARVEST_NAME = HARVEST_RULE_NAMES[1]!;

// ── Fixtures ─────────────────────────────────────────────────────────────────

const USER = '42';
const DB   = 'esf_db_abc_test';
const MKT  = 'ATVPDKIKX0DER';

function settings(over: Partial<AutopilotSettings> = {}): RunnableSettings {
  return {
    id: 1,
    marketplace_id: MKT,
    mode: 'suggest',
    target_acos: 30,
    break_even_acos: null,
    bid_floor: 0.2,
    bid_ceiling: 2.5,
    aggressiveness: 'balanced',
    max_actions_per_run: 200,
    max_bid_change_pct: 25,
    excluded_campaigns: [],
    harvesting_enabled: true,
    negation_enabled: true,
    harvest_min_clicks: null,
    harvest_max_acos_multiple: null,
    negation_min_clicks_no_sale: null,
    negation_match_type: null,
    dayparting_enabled: false,
    dayparting_min_mult: 0.6,
    dayparting_max_mult: 1.4,
    dayparting_last_planned_at: null,
    last_planned_at: null,
    paused_at: null,
    paused_reason: null,
    included_asins: [],
    monthly_budget_cap: null,
    ...over,
  } as RunnableSettings;
}

/** Three SP campaigns that the rule-based planner will all land on `maintain_acos`. */
function metricRow(campaign_id: string, over: Record<string, unknown> = {}) {
  return {
    campaign_id, campaign_name: `Campaign ${campaign_id}`,
    impressions: 5000, clicks: 200, orders: 20, sales: 1000, spend: 280,
    cpc: 1.4, ctr: 4, cvr: 10, roas: 3.6, acos: 28,
    ...over,
  };
}

function metaRow(campaign_id: string, over: Record<string, unknown> = {}) {
  return {
    campaign_id, campaign_name: `Campaign ${campaign_id}`,
    ad_type: 'SPONSORED_PRODUCTS', state: 'ENABLED',
    start_date: '2024-01-01', budget_amount: 50,
    ...over,
  };
}

function installHappyPath(opts: { campaigns?: string[]; settingsOver?: Partial<AutopilotSettings> } = {}) {
  const ids = opts.campaigns ?? ['c1', 'c2', 'c3'];

  vi.mocked(userRepository.findById).mockResolvedValue({ id: USER, db_name: DB } as never);
  vi.mocked(activeBidRuleCampaigns).mockResolvedValue(new Map());
  vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings(opts.settingsOver));
  vi.mocked(autopilotRepository.listSettings).mockResolvedValue([]);
  vi.mocked(autopilotRepository.insertPlan).mockResolvedValue(7);
  vi.mocked(autopilotRepository.updatePlan).mockResolvedValue(undefined);
  vi.mocked(autopilotRepository.supersedeOpenPlans).mockResolvedValue(0);
  vi.mocked(autopilotRepository.touchLastPlanned).mockResolvedValue(undefined);
  vi.mocked(autopilotRepository.pauseAutopilot).mockResolvedValue(undefined);
  vi.mocked(autopilotRepository.setSafety).mockResolvedValue(undefined);

  vi.mocked(advertisingRepository.getCampaignMetricsSnapshot).mockResolvedValue({
    sp: ids.map((id) => metricRow(id)) as never,
    sb: [] as never,
    sd: [] as never,
  });
  vi.mocked(advertisingRepository.listAllCampaignsMeta).mockResolvedValue(ids.map((id) => metaRow(id)) as never);

  vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({ records: [], total: 0 } as never);
  vi.mocked(rulePresetService.setStrategyStatus).mockImplementation(async (...a: unknown[]) => {
    order.push(`setStrategyStatus:${String(a[1])}:${String(a[2])}`);
    return { id: Number(a[1]), rule_status: String(a[2]), message: '' } as never;
  });
  vi.mocked(rulePresetService.bulkApplyPreset).mockImplementation(async (...a: unknown[]) => {
    const input = a[1] as { preset_key: string; campaigns: unknown[] };
    order.push(`bulkApplyPreset:${input.preset_key}:${input.campaigns.length}`);
    return { applied: 1, failed: 0, master_id: 900, ids: [900], campaigns: input.campaigns.length,
             strategies: 1, status: 'INACTIVE', errors: [], message: '' } as never;
  });
  vi.mocked(rulePresetService.previewStrategy).mockResolvedValue({ jobId: 'j1' } as never);
  vi.mocked(rulePresetService.deleteStrategy).mockResolvedValue({ id: 900, message: '' } as never);

  vi.mocked(autopilotQueue.add).mockResolvedValue({ id: 'job-1' } as never);
  vi.mocked(appSettingsRepository.getAutopilotEnabled).mockResolvedValue(true);
  // No leftover staged plans unless a test installs some.
  vi.mocked(autopilotRepository.listPlans).mockResolvedValue({ rows: [], total: 0 } as never);
  // Default: every AI_STRATEGY master in sight belongs to Autopilot. Tests that care
  // about the manual/Autopilot boundary override this.
  vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([500, 501, 600, 700, 701, 900]));

  // The staged plan the service reads back inside stagePlan.
  vi.mocked(autopilotRepository.getPlanById).mockImplementation(async () => ({
    id: 7, marketplace_id: MKT, status: 'pending', source: 'rule_based', trigger: 'manual',
    snapshot: JSON.stringify({ campaigns: ids.map((id) => ({ campaignId: id, campaignName: `Campaign ${id}` })) }),
    raw_plan: null,
    validated_plan: JSON.stringify({
      summary: 's',
      assignments: ids.map((id) => ({ campaignId: id, presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' })),
      harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
      negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
      notes: [],
    }),
    rejections: '[]', applied_master_ids: [], superseded_master_ids: [],
    model: null, input_tokens: null, output_tokens: null, error: null,
    created_at: 1, staged_at: null, applied_at: null,
  } as never));
}

beforeEach(() => {
  order.length = 0;
  installHappyPath();
  vi.mocked(aiProvider.isEnabled).mockReturnValue(false);
});

// ── Tests ────────────────────────────────────────────────────────────────────

describe('approvePlan: "Apply the next plans by themselves" (Dec 2026)', () => {
  const applied = { id: 7, activated: 2, superseded: 0, expected: 2 };
  it('ticked: switches Ask me first to Do it for me once the plan is live', async () => {
    vi.spyOn(autopilotService, 'activatePlan').mockResolvedValue(applied);
    const save = vi.spyOn(autopilotService, 'saveSettings').mockResolvedValue({} as never);
    const r = await autopilotService.approvePlan(USER, 7, { autoNext: true });
    expect(save).toHaveBeenCalledWith(USER, MKT, { mode: 'auto' });
    expect(r.mode_changed).toBe(true);
  });
  it('unticked, or a failed activation: the mode stays', async () => {
    vi.spyOn(autopilotService, 'activatePlan').mockResolvedValue(applied);
    const save = vi.spyOn(autopilotService, 'saveSettings').mockResolvedValue({} as never);
    await autopilotService.approvePlan(USER, 7);
    vi.mocked(autopilotService.activatePlan).mockResolvedValue({ ...applied, activated: 0 });
    await autopilotService.approvePlan(USER, 7, { autoNext: true });
    expect(save).not.toHaveBeenCalled();
  });
});

describe('Ask me first: wasted spend comes down while the plan waits (Dec 2026)', () => {
  it('a staged plan in suggest mode switches on the waste guard over its campaigns; the plan stays staged', async () => {
    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(r.status).toBe('staged');
    const guard = vi.mocked(rulePresetService.bulkApplyPreset).mock.calls
      .map((c) => c[1] as { preset_key: string; activate?: boolean; run_now?: boolean })
      .filter((c) => c.preset_key.startsWith('waste_guard_'));
    expect(guard.length).toBeGreaterThan(0);
    for (const g of guard) { expect(g.activate).toBe(true); expect(g.run_now).toBe(false); }
    // The plan's own strategies are still staged switched off.
    const planStrategies = vi.mocked(rulePresetService.bulkApplyPreset).mock.calls
      .map((c) => c[1] as { preset_key: string; activate?: boolean })
      .filter((c) => !c.preset_key.startsWith('waste_guard_'));
    expect(planStrategies.every((c) => c.activate !== true)).toBe(true);
    expect(autopilotRepository.setWasteGuardIds).toHaveBeenCalled();
  });

  it('Do it for me never creates the guard', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto' }));
    // The harness's plan row never reads back as staged, so activation throws; the guard is never reached either way.
    await autopilotService.generatePlan(USER, DB, MKT, 'weekly').catch(() => null);
    const keys = vi.mocked(rulePresetService.bulkApplyPreset).mock.calls.map((c) => (c[1] as { preset_key: string }).preset_key);
    expect(keys.some((k) => k.startsWith('waste_guard_'))).toBe(false);
  });
});

describe('generatePlan, the fallback ladder always writes exactly one plan row', () => {
  it('uses the rule-based planner and makes NO network call when the provider is disabled', async () => {
    vi.mocked(aiProvider.isEnabled).mockReturnValue(false);

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'manual');

    expect(r.source).toBe('rule_based');
    expect(aiProvider.complete).not.toHaveBeenCalled();
    expect(autopilotRepository.insertPlan).toHaveBeenCalledTimes(1);
    expect(vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1]?.error).toMatch(/not configured/i);
  });

  it('falls back when the provider throws, and records why on the plan row', async () => {
    vi.mocked(aiProvider.isEnabled).mockReturnValue(true);
    vi.mocked(aiProvider.complete).mockRejectedValue(new Error('upstream exploded'));

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.source).toBe('rule_based');
    expect(autopilotRepository.insertPlan).toHaveBeenCalledTimes(1);
    const row = vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1];
    expect(row?.error).toMatch(/upstream exploded/);
  });

  it('retries ONCE on an unparseable reply, then falls back', async () => {
    vi.mocked(aiProvider.isEnabled).mockReturnValue(true);
    vi.mocked(aiProvider.complete).mockResolvedValue({
      content: 'I think you should raise bids.', model: 'gpt-test',
      usage: { inputTokens: 10, outputTokens: 5 }, durationMs: 1,
    } as never);

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(aiProvider.complete).toHaveBeenCalledTimes(2);
    expect(r.source).toBe('rule_based');
    const row = vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1];
    expect(row?.error).toMatch(/rejected twice/i);
  });

  it('stores the corrections the guard made, not an empty list', async () => {
    // validatePlan SUBSTITUTES a contradictory assignment with the deterministic one.
    // Re-validating its own output therefore finds a clean plan and reports nothing —
    // which silently erased every correction from the audit trail, and rejection-code
    // frequency is the only early warning that a prompt has started drifting.
    vi.mocked(aiProvider.isEnabled).mockReturnValue(true);
    vi.mocked(aiProvider.complete).mockResolvedValue({
      content: JSON.stringify({
        summary: 'ai plan',
        // c1 is at 28% ACoS against a 30% target with 20 orders — scaling it is a
        // contradiction the guard replaces rather than accepts.
        assignments: [{ campaignId: 'c1', presetKey: 'scale_winners', reason: 'looks good', confidence: 'high' }],
        harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
        negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
        notes: [],
      }),
      model: 'gpt-test', usage: { inputTokens: 100, outputTokens: 50 }, durationMs: 1,
    } as never);
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot).mockResolvedValue({
      sp: [metricRow('c1', { acos: 80, orders: 20 })] as never, sb: [] as never, sd: [] as never,
    });

    await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    const row = vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1];
    const rejections = JSON.parse(String(row?.rejections ?? '[]'));
    expect(rejections.length, 'the correction must survive into the stored plan').toBeGreaterThan(0);
    expect(rejections[0].code).toBe('CONTRADICTS_METRICS');
  });

  it('uses the AI plan when it validates, and records model and token usage', async () => {
    vi.mocked(aiProvider.isEnabled).mockReturnValue(true);
    vi.mocked(aiProvider.complete).mockResolvedValue({
      content: JSON.stringify({
        summary: 'ai plan',
        assignments: [{ campaignId: 'c1', presetKey: 'scale_winners', reason: 'profitable', confidence: 'high' }],
        harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
        negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
        notes: [],
      }),
      model: 'gpt-test', usage: { inputTokens: 1200, outputTokens: 300 }, durationMs: 5,
    } as never);

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.source).toBe('ai');
    expect(aiProvider.complete).toHaveBeenCalledTimes(1);
    const row = vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1];
    expect(row?.model).toBe('gpt-test');
    expect(row?.input_tokens).toBe(1200);
    expect(row?.output_tokens).toBe(300);
  });

  it('records the plan even when every assignment is dropped, and applies nothing', async () => {
    vi.mocked(aiProvider.isEnabled).mockReturnValue(true);
    // Every campaign id is fictitious, so the guard drops all of them.
    vi.mocked(aiProvider.complete).mockResolvedValue({
      content: JSON.stringify({
        summary: 'bad plan',
        assignments: [{ campaignId: 'ghost', presetKey: 'maintain_acos', reason: '', confidence: 'low' }],
        harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
        negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
        notes: [],
      }),
      model: 'gpt-test', usage: { inputTokens: 1, outputTokens: 1 }, durationMs: 1,
    } as never);
    // With no valid assignments the fallback also runs; force it to find nothing either.
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot).mockResolvedValue({ sp: [] as never, sb: [] as never, sd: [] as never });
    vi.mocked(advertisingRepository.listAllCampaignsMeta).mockResolvedValue([] as never);

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.status).toBe('pending');
    expect(rulePresetService.bulkApplyPreset).not.toHaveBeenCalled();
    expect(autopilotRepository.insertPlan).toHaveBeenCalledTimes(1);
  });

  it('refuses to plan when the job database does not match the account', async () => {
    // The one failure that could cross a tenant boundary: settings (target ACoS, bid floor
    // and ceiling) are read from the payload's dbName, while the rules are written by
    // rulePresetService, which derives the database from userId. Disagreeing, they would
    // apply one seller's bid limits to another seller's campaigns — and each half would
    // look perfectly consistent on its own.
    vi.mocked(userRepository.findById).mockResolvedValue({ id: USER, db_name: 'esf_db_someone_else' } as never);

    await expect(autopilotService.generatePlan(USER, DB, MKT, 'weekly'))
      .rejects.toThrow(/database mismatch/i);

    expect(autopilotRepository.getSettings).not.toHaveBeenCalled();
    expect(autopilotRepository.insertPlan).not.toHaveBeenCalled();
    expect(rulePresetService.bulkApplyPreset).not.toHaveBeenCalled();
  });

  it('proceeds when the job database matches the account', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: USER, db_name: DB } as never);
    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(r.planId).toBe(7);
  });

  // The pilot allowlist is gone from every runtime path: Autopilot is open to all accounts
  // and the admin platform switch is the only gate. A stale AUTOPILOT_ALLOWED_USER_IDS left
  // in an environment must therefore change nothing — this is what stops it quietly
  // becoming a gate again.
  it('plans regardless of any leftover allowlist value in the environment', async () => {
    vi.stubEnv('AUTOPILOT_ALLOWED_USER_IDS', '999');
    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(r.planId).toBe(7);
  });

  it('plans normally when no allowlist is configured at all', async () => {
    vi.stubEnv('AUTOPILOT_ALLOWED_USER_IDS', '');
    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(r.planId).toBe(7);
  });

  it('refuses to plan when the platform switch is off, before touching anything', async () => {
    vi.mocked(appSettingsRepository.getAutopilotEnabled).mockResolvedValue(false);

    await expect(autopilotService.generatePlan(USER, DB, MKT, 'weekly')).rejects.toThrow(/not enabled on this platform/i);
    expect(advertisingRepository.getCampaignMetricsSnapshot).not.toHaveBeenCalled();
    expect(autopilotRepository.insertPlan).not.toHaveBeenCalled();
    expect(rulePresetService.bulkApplyPreset).not.toHaveBeenCalled();
  });

  it('refuses to plan when Autopilot is off or paused', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'off' }));
    await expect(autopilotService.generatePlan(USER, DB, MKT, 'weekly')).rejects.toThrow(/not active/i);

    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ paused_at: 123 }));
    await expect(autopilotService.generatePlan(USER, DB, MKT, 'weekly')).rejects.toThrow(/not active/i);
  });

  it('supersedes older open plans and stamps its own latch', async () => {
    await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(autopilotRepository.supersedeOpenPlans).toHaveBeenCalledWith(DB, MKT, 7);
    expect(autopilotRepository.touchLastPlanned).toHaveBeenCalled();
  });
});

/**
 * Staging must be INERT. Nothing the rule engine can see may change until a plan is
 * activated — see the comment block in stagePlan for the three ways the earlier
 * supersede-at-staging design broke an account.
 */
describe('stagePlan, inert until approved', () => {
  it('does NOT deactivate the strategies a campaign is currently running', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'Campaign c1' }, updated_at: 1 },
      ],
      total: 1,
    } as never);

    await autopilotService.stagePlan(USER, DB, 7);

    // Merely proposing a plan must not switch the seller's working automation off.
    expect(order.filter((o) => o.startsWith('setStrategyStatus'))).toHaveLength(0);
  });

  it('records no superseded ids at staging time', async () => {
    await autopilotService.stagePlan(USER, DB, 7);
    const patch = vi.mocked(autopilotRepository.updatePlan).mock.calls.at(-1)?.[2];
    expect(patch?.superseded_master_ids).toBeUndefined();
  });

  it('always stages INACTIVE and defers the run, never applies on the seller behalf here', async () => {
    await autopilotService.stagePlan(USER, DB, 7);

    for (const call of vi.mocked(rulePresetService.bulkApplyPreset).mock.calls) {
      const input = call[1] as { activate: boolean; run_now: boolean };
      expect(input.activate).toBe(false);
      expect(input.run_now).toBe(false);
    }
  });

  it('issues ONE call for three campaigns that share a preset', async () => {
    await autopilotService.stagePlan(USER, DB, 7);

    expect(rulePresetService.bulkApplyPreset).toHaveBeenCalledTimes(1);
    expect(order.filter((o) => o.startsWith('bulkApplyPreset'))).toEqual(['bulkApplyPreset:maintain_acos:3']);
  });

  it('passes the seller floor and ceiling through to every strategy', async () => {
    await autopilotService.stagePlan(USER, DB, 7);
    const input = vi.mocked(rulePresetService.bulkApplyPreset).mock.calls[0]?.[1] as { bid_floor: number; bid_ceiling: number; target_acos: number };
    expect(input.bid_floor).toBe(0.2);
    expect(input.bid_ceiling).toBe(2.5);
    expect(input.target_acos).toBe(30);
  });

  it('enqueues a dry-run for each staged master so the seller can preview', async () => {
    await autopilotService.stagePlan(USER, DB, 7);
    // A known job id (the review screen asks which previews are still queued), ahead of the sweeps.
    expect(rulePresetService.previewStrategy).toHaveBeenCalledWith(USER, 900, MKT, { jobId: 'autopilot-preview-7-900', urgent: true });
  });

  it('records the created master ids for later activation and revert', async () => {
    await autopilotService.stagePlan(USER, DB, 7);

    const patch = vi.mocked(autopilotRepository.updatePlan).mock.calls.at(-1)?.[2];
    expect(patch?.status).toBe('staged');
    expect(patch?.applied_master_ids).toEqual([900]);
  });
});

/** Activation is the only moment anything live changes. */
describe('activatePlan, supersede then activate', () => {
  const stagedPlan = (over: Record<string, unknown> = {}) => ({
    id: 7, marketplace_id: MKT, status: 'staged', source: 'rule_based', trigger: 'manual',
    snapshot: '{}', raw_plan: null,
    validated_plan: JSON.stringify({
      summary: 's',
      assignments: [{ campaignId: 'c1', presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' }],
      harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
      negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
      notes: [],
    }),
    rejections: '[]', applied_master_ids: [900], superseded_master_ids: [],
    model: null, input_tokens: null, output_tokens: null, error: null,
    created_at: 1, staged_at: 2, applied_at: null,
    ...over,
  });

  it('deactivates the overlapping live strategy BEFORE activating the new one', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan() as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);

    await autopilotService.activatePlan(USER, 7, DB);

    const off = order.indexOf('setStrategyStatus:500:INACTIVE');
    const on  = order.indexOf('setStrategyStatus:900:ACTIVE');
    expect(off).toBeGreaterThanOrEqual(0);
    expect(on).toBeGreaterThanOrEqual(0);
    expect(off, 'the old strategy must be switched off before the new one comes on').toBeLessThan(on);
  });

  it("also retires an earlier Autopilot strategy whose campaigns the new plan dropped", async () => {
    // The latest plan is all Autopilot runs: an older strategy on a campaign the plan no
    // longer chose used to stay on for ever (audit, Nov 2026).
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan() as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 600, rule_status: 'ACTIVE', preset_key: 'liquidate', campaign_list: { other: 'Other' }, updated_at: 1 }],
      total: 1,
    } as never);

    await autopilotService.activatePlan(USER, 7, DB);

    expect(order).toContain('setStrategyStatus:600:INACTIVE');
  });

  it('records the superseded ids so revert can put them back', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan() as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);

    await autopilotService.activatePlan(USER, 7, DB);

    const patch = vi.mocked(autopilotRepository.updatePlan).mock.calls.at(-1)?.[2];
    expect(patch?.status).toBe('applied');
    expect(patch?.superseded_master_ids).toEqual([500]);
  });

  it('restores the superseded strategies when not one new strategy could be activated', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan() as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);
    // Superseding works; activating does not. The account must not be left with nothing.
    vi.mocked(rulePresetService.setStrategyStatus).mockImplementation(async (...a: unknown[]) => {
      order.push(`setStrategyStatus:${String(a[1])}:${String(a[2])}`);
      if (Number(a[1]) === 900 && String(a[2]) === 'ACTIVE') throw new Error('Amazon said no');
      return { id: Number(a[1]), rule_status: String(a[2]), message: '' } as never;
    });

    const r = await autopilotService.activatePlan(USER, 7, DB);

    expect(r.activated).toBe(0);
    expect(order).toContain('setStrategyStatus:500:ACTIVE'); // put back
    const patch = vi.mocked(autopilotRepository.updatePlan).mock.calls.at(-1)?.[2];
    expect(patch?.status).toBe('failed');
  });

  it('refuses to activate a plan that is not staged', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan({ status: 'applied' }) as never);
    await expect(autopilotService.activatePlan(USER, 7, DB)).rejects.toThrow(/nothing to activate/i);
  });
});

describe('auto mode and the spend circuit breaker', () => {
  it('activates the staged plan when spend is within tolerance', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto' }));
    vi.mocked(autopilotRepository.getPlanById).mockImplementation(async () => ({
      id: 7, marketplace_id: MKT, status: 'staged', source: 'rule_based', trigger: 'weekly',
      snapshot: '{}', raw_plan: null,
      validated_plan: JSON.stringify({
        summary: 's',
        assignments: [{ campaignId: 'c1', presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' }],
        harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
        negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
        notes: [],
      }),
      rejections: '[]', applied_master_ids: [900], superseded_master_ids: [],
      model: null, input_tokens: null, output_tokens: null, error: null,
      created_at: 1, staged_at: 2, applied_at: null,
    } as never));

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.status).toBe('applied');
    expect(order.some((o) => o === 'setStrategyStatus:900:ACTIVE')).toBe(true);
  });

  it('does NOT activate, and pauses the account, when the breaker trips', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto' }));
    // Recent 7d spends far more at a worse ACoS than the prior 7d.
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot)
      .mockResolvedValueOnce({ sp: [metricRow('c1')] as never, sb: [] as never, sd: [] as never })                                    // 30d
      .mockResolvedValueOnce({ sp: [metricRow('c1', { spend: 900, sales: 1000, acos: 90 })] as never, sb: [] as never, sd: [] as never }) // recent 7
      .mockResolvedValueOnce({ sp: [metricRow('c1', { spend: 100, sales: 1000, acos: 10 })] as never, sb: [] as never, sd: [] as never }); // prior 7

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.status).toBe('failed');
    expect(autopilotRepository.pauseAutopilot).toHaveBeenCalled();
    expect(order.some((o) => o.endsWith(':ACTIVE'))).toBe(false);
  });

  it('a tripped breaker leaves the live strategies running and writes nothing', async () => {
    // The whole point. Checked after staging, the breaker would fire once the account's
    // working strategies had already been superseded and the replacements had not been
    // activated — leaving it with no automation at all, and paused so it could not recover.
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto' }));
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot)
      .mockResolvedValueOnce({ sp: [metricRow('c1')] as never, sb: [] as never, sd: [] as never })
      .mockResolvedValueOnce({ sp: [metricRow('c1', { spend: 900, sales: 1000, acos: 90 })] as never, sb: [] as never, sd: [] as never })
      .mockResolvedValueOnce({ sp: [metricRow('c1', { spend: 100, sales: 1000, acos: 10 })] as never, sb: [] as never, sd: [] as never });

    await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(order.filter((o) => o.startsWith('setStrategyStatus'))).toHaveLength(0);
    expect(rulePresetService.bulkApplyPreset).not.toHaveBeenCalled();
  });
});

/**
 * These four were found by reviewing the code after it was written, not by the tests
 * above — which is exactly why they are pinned here now.
 */
describe('regressions found in review', () => {
  it('does NOT treat a never-approved staged strategy as the campaign current one', async () => {
    // listActiveStrategies does not filter on rule_status despite its name. If an INACTIVE
    // master counted as "current", the churn guard would block every different preset for
    // 14 days — one plan the seller ignored would suspend planning for a fortnight.
    // 800 is marked as Autopilot's own, so rule_status is the ONLY thing under test here.
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([800]));
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 800, rule_status: 'INACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1_700_000_000 },
      ],
      total: 1,
    } as never);

    const { snapshot } = await autopilotService.buildSnapshot(USER, MKT, settings());
    const c1 = snapshot.campaigns.find((c) => c.campaignId === 'c1');
    expect(c1?.currentStrategy).toBeNull();
  });

  it('does treat an ACTIVE strategy as the current one', async () => {
    // Autopilot's own, and ACTIVE — the one combination that counts as "current".
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([800]));
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 800, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1_700_000_000 },
      ],
      total: 1,
    } as never);

    const { snapshot } = await autopilotService.buildSnapshot(USER, MKT, settings());
    const c1 = snapshot.campaigns.find((c) => c.campaignId === 'c1');
    expect(c1?.currentStrategy).toEqual({ presetKey: 'reduce_acos', appliedAt: 1_700_000_000 });
  });

  it('deletes the masters of an earlier staged plan instead of orphaning them', async () => {
    vi.mocked(autopilotRepository.listPlans).mockResolvedValue({
      rows: [{ id: 5, status: 'staged', applied_master_ids: [111, 222], superseded_master_ids: [333] }],
      total: 1,
    } as never);

    const removed = await autopilotService.cleanupStagedPlans(USER, DB, MKT, 7);

    expect(removed).toBe(2);
    expect(rulePresetService.deleteStrategy).toHaveBeenCalledWith(USER, 111);
    expect(rulePresetService.deleteStrategy).toHaveBeenCalledWith(USER, 222);
    // …and restores what that abandoned plan had deactivated, so the campaign is not left
    // with no strategy at all in the gap.
    expect(order).toContain('setStrategyStatus:333:ACTIVE');
  });

  it('never deletes the masters of an APPLIED plan, those are live', async () => {
    vi.mocked(autopilotRepository.listPlans).mockResolvedValue({
      rows: [{ id: 5, status: 'applied', applied_master_ids: [111], superseded_master_ids: [] }],
      total: 1,
    } as never);

    // listPlans is called with status:'staged', so an applied plan is never returned —
    // assert the filter is actually passed rather than relying on the mock.
    await autopilotService.cleanupStagedPlans(USER, DB, MKT, 7);
    expect(autopilotRepository.listPlans).toHaveBeenCalledWith(
      DB, expect.objectContaining({ status: 'staged' }), expect.any(Number), expect.any(Number),
    );
  });

  it('marks a plan FAILED when every strategy creation threw, rather than staged-but-empty', async () => {
    vi.mocked(rulePresetService.bulkApplyPreset).mockRejectedValue(new Error('Amazon rejected it'));
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);

    const result = await autopilotService.stagePlan(USER, DB, 7);

    expect(result.status).toBe('failed');
    expect(result.appliedIds).toEqual([]);
    const patch = vi.mocked(autopilotRepository.updatePlan).mock.calls.at(-1)?.[2];
    expect(patch?.status).toBe('failed');
    expect(patch?.error).toMatch(/Could not create any strategy/);
    // And crucially: the account keeps whatever it was already running.
    expect(order.filter((o) => o.startsWith('setStrategyStatus'))).toHaveLength(0);
  });

  it('reports the status it just wrote rather than re-reading the row', async () => {
    const result = await autopilotService.stagePlan(USER, DB, 7);
    expect(result.status).toBe('staged');
    expect(result.appliedIds).toEqual([900]);
  });

  it('does not activate in auto mode when staging failed', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto' }));
    vi.mocked(rulePresetService.bulkApplyPreset).mockRejectedValue(new Error('Amazon rejected it'));

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'weekly');

    expect(r.status).not.toBe('applied');
    expect(order.some((o) => o.endsWith(':ACTIVE'))).toBe(false);
  });

  it('getSettings still returns settings when the platform flag is off, only planning is gated', async () => {
    // The seller must be able to configure Autopilot before it is switched on for them;
    // what they must NOT get is a switch that reports "on" while nothing runs. That is the
    // controller's `platform_enabled` flag, tested at the API level rather than here.
    vi.mocked(appSettingsRepository.getAutopilotEnabled).mockResolvedValue(false);
    const s = await autopilotService.getSettings(USER, MKT);
    expect(s).not.toBeNull();
  });

  it('reports the real marketplace currency, not a hardcoded USD', async () => {
    const uk = await autopilotService.buildSnapshot(USER, 'A1F83G8C2ARO7P', settings());
    expect(uk.snapshot.currency).toBe('GBP');

    const us = await autopilotService.buildSnapshot(USER, 'ATVPDKIKX0DER', settings());
    expect(us.snapshot.currency).toBe('USD');
  });
});

describe('shouldTripCircuitBreaker', () => {
  const kpi = (spend: number, acos: number) => ({
    impressions: 0, clicks: 0, spend, sales: 0, orders: 0, acos, roas: 0, cpc: 0, ctr: 0, cvr: 0,
  });

  it('trips only when spend spikes AND ACoS worsens', () => {
    expect(shouldTripCircuitBreaker(kpi(200, 40), kpi(100, 20)).trip).toBe(true);
  });

  it('does not trip on a spend spike with improving ACoS, that is growth, not a fault', () => {
    expect(shouldTripCircuitBreaker(kpi(200, 15), kpi(100, 20)).trip).toBe(false);
  });

  it('does not trip on worsening ACoS at flat spend, that is ordinary noise', () => {
    expect(shouldTripCircuitBreaker(kpi(100, 40), kpi(100, 20)).trip).toBe(false);
  });

  it('does not trip at exactly the threshold', () => {
    expect(shouldTripCircuitBreaker(kpi(150, 40), kpi(100, 20)).trip).toBe(false);
  });

  it('cannot divide by zero when there is no prior spend', () => {
    expect(shouldTripCircuitBreaker(kpi(500, 90), kpi(0, 0)).trip).toBe(false);
  });
});

describe('the first-plan latch', () => {
  // last_planned_at is what enqueueFirstPlan checks before queueing. A seller who switches
  // automation on during onboarding plans against an account with no campaigns yet, so the
  // plan is legitimately empty — and stamping the latch for it would disarm the readiness
  // hook that exists to plan once the data lands, leaving them with nothing until their
  // weekly slot up to seven days later.
  it('is NOT stamped when the plan had nothing to do', async () => {
    vi.mocked(advertisingRepository.getCampaignMetricsSnapshot).mockResolvedValue({ sp: [], sb: [], sd: [] } as never);
    vi.mocked(advertisingRepository.listAllCampaignsMeta).mockResolvedValue([] as never);

    const r = await autopilotService.generatePlan(USER, DB, MKT, 'first');
    expect(r.status).toBe('pending');
    expect(autopilotRepository.touchLastPlanned).not.toHaveBeenCalled();
  });

  it('is stamped once a plan actually contains assignments', async () => {
    await autopilotService.generatePlan(USER, DB, MKT, 'weekly');
    expect(autopilotRepository.touchLastPlanned).toHaveBeenCalled();
  });
});

describe('keyword harvesting, the rule that makes it actually happen', () => {
  // The plan's harvesting block used to be generated, validated, stored, and read by
  // nothing at all: Autopilot reported harvesting as on while no search term was ever
  // promoted. These pin the rule that closed that gap.
  const plan = (over: Record<string, unknown> = {}) => ({
    summary: '',
    assignments: [
      { campaignId: 'c1', presetKey: 'maintain_acos', reason: '', confidence: 'medium' as const },
      { campaignId: 'c2', presetKey: 'maintain_acos', reason: '', confidence: 'medium' as const },
    ],
    harvesting: { enabled: true, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
    negation: { enabled: true, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' as const },
    notes: [],
    ...over,
  });

  let sql: string[];
  let params: unknown[][];

  beforeEach(() => {
    sql = [];
    params = [];
    vi.mocked(getTenantPool).mockReturnValue({
      query: vi.fn(async (q: string, p: unknown[]) => {
        sql.push(q.replace(/\s+/g, ' ').trim());
        params.push(p ?? []);
        if (/SELECT id FROM master_rule_data/i.test(q)) return [[], null];
        if (/SELECT id FROM rule_management/i.test(q)) return [[], null];
        return [{ insertId: 4242 }, null];
      }),
    } as never);
  });

  it('writes nothing when the seller has harvesting and negation switched off', async () => {
    const r = await autopilotService.syncHarvestingRule(
      DB, MKT, settings({ harvesting_enabled: false, negation_enabled: false }), plan() as never, false);
    expect(r).toBeNull();
    expect(sql).toEqual([]);
  });

  it("the seller's switches decide, not the plan's enabled (That Mouse: switches on, nothing harvested)", async () => {
    const off = plan({ harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
                       negation:   { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' } });
    expect(await autopilotService.syncHarvestingRule(DB, MKT, settings(), off as never, false)).toBe(4242);
    const written = params.flat().map(String).join(' ');
    expect(written).toContain('"attribute":"orders","operator":">=","value":1');
    expect(written).toContain('"attribute":"orders","operator":"==","value":0');
  });

  it('writes a block-only rule when harvesting is off but negation is on', async () => {
    const id = await autopilotService.syncHarvestingRule(DB, MKT, settings({ harvesting_enabled: false }), plan() as never, false);
    expect(id).toBe(4242);
    const written = params.flat().map(String);
    expect(written).toContain('[]');
    expect(written.join(' ')).toContain('"operator":"==","value":0');
  });

  it('creates a search_term master, staged INACTIVE so suggest mode stays inert', async () => {
    const id = await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, false);
    expect(id).toBe(4242);
    const insert = sql.find((q) => /INSERT INTO master_rule_data/i.test(q)) ?? '';
    expect(insert).toMatch(/'search_term'/);
    expect(params.find((p) => p.includes('INACTIVE'))).toBeTruthy();
  });

  it("prefers the seller's own thresholds over the model's", async () => {
    await autopilotService.syncHarvestingRule(
      DB, MKT,
      settings({ harvest_min_clicks: 25, harvest_max_acos_multiple: 0.5, negation_min_clicks_no_sale: 40 }),
      plan() as never, false,
    );
    const written = params.flat().map(String).join(' ');
    expect(written).toContain('"value":25');   // not the plan's 10
    expect(written).toContain('"value":40');   // not the plan's 15
  });

  it('requires an order before promoting, not just clicks', async () => {
    // Clicks and ACoS alone would promote a term that spent the money and never converted.
    await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, false);
    expect(params.flat().map(String).join(' ')).toContain('{"attribute":"orders","operator":">=","value":1}');
  });

  it('negates only on clicks with zero orders', async () => {
    await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, false);
    expect(params.flat().map(String).join(' ')).toContain('{"attribute":"orders","operator":"==","value":0}');
  });

  it('falls back to the assigned campaigns when the plan names none', async () => {
    await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, false);
    const written = params.flat().map(String).join(' ');
    expect(written).toContain('c1');
    expect(written).toContain('c2');
  });

  it('writes nothing when there is no campaign to harvest from', async () => {
    const empty = plan({ assignments: [], harvesting: { enabled: true, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 } });
    expect(await autopilotService.syncHarvestingRule(DB, MKT, settings(), empty as never, false)).toBeNull();
  });

  /** Pool whose master-rule lookup answers with one existing row, under `name`. */
  const poolWithExisting = (name: string) =>
    vi.mocked(getTenantPool).mockReturnValue({
      query: vi.fn(async (q: string, p: unknown[]) => {
        sql.push(q.replace(/\s+/g, ' ').trim());
        params.push(p ?? []);
        if (/SELECT id.*FROM master_rule_data/i.test(q)) return [[{ id: 90, name }], null];
        if (/SELECT id FROM rule_management/i.test(q)) return [[{ id: 91 }], null];
        return [{ insertId: 0 }, null];
      }),
    } as never);

  it('updates the existing rule rather than creating a second one each week', async () => {
    poolWithExisting(HARVEST_RULE_NAME);

    const id = await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, true);
    expect(id).toBe(90);
    expect(sql.some((q) => /INSERT INTO/i.test(q))).toBe(false);
    expect(sql.some((q) => /UPDATE master_rule_data/i.test(q))).toBe(true);
    expect(sql.some((q) => /UPDATE rule_management/i.test(q))).toBe(true);
  });

  // Rules written before the "(by Bid Bison AI)" suffix existed still carry the old name.
  // A lookup that only knew the new one would decide the account had no rule and write a
  // SECOND one beside it, which is how an account ends up harvesting twice a day.
  it('finds a rule still carrying the legacy name, and does not write a second', async () => {
    poolWithExisting(LEGACY_HARVEST_NAME);

    const id = await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, true);
    expect(id).toBe(90);
    expect(sql.some((q) => /INSERT INTO master_rule_data/i.test(q))).toBe(false);
  });

  it('renames a legacy rule in place, so the mark appears without a migration', async () => {
    poolWithExisting(LEGACY_HARVEST_NAME);

    await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, true);
    const written = params.flat().map(String);
    expect(written).toContain(HARVEST_RULE_NAME);
    // The sub-rule's display name too — the Keyword Harvesting page shows that one, so
    // renaming only the master would leave the two disagreeing on the same screen.
    expect(sql.some((q) => /UPDATE rule_management SET rule_name/i.test(q))).toBe(true);
  });

  it('leaves a rule that is already correctly named alone', async () => {
    poolWithExisting(HARVEST_RULE_NAME);

    await autopilotService.syncHarvestingRule(DB, MKT, settings(), plan() as never, true);
    expect(sql.some((q) => /UPDATE rule_management SET rule_name/i.test(q))).toBe(false);
  });
});

describe('saveSettings', () => {
  it('rejects an invalid configuration before anything is written', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(null);
    await expect(
      autopilotService.saveSettings(USER, MKT, { mode: 'suggest', target_acos: 30, bid_floor: 2, bid_ceiling: 1 }),
    ).rejects.toThrow(/ceiling must be greater/i);
    expect(autopilotRepository.upsertSettings).not.toHaveBeenCalled();
  });

  it('switching OFF also stops the strategies Autopilot already had running', async () => {
    // "Off" has to mean off. Stopping only future plans while the already-activated
    // strategies kept adjusting bids daily would make the most obvious control in the
    // feature quietly do less than its label says.
    vi.mocked(autopilotRepository.getSettings).mockResolvedValueOnce(settings({ mode: 'auto' }));
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 700, rule_status: 'ACTIVE', preset_key: 'maintain_acos', campaign_list: {}, updated_at: 1 }, // ours
        { id: 900, rule_status: 'ACTIVE', preset_key: 'scale_winners', campaign_list: {}, updated_at: 1 }, // theirs
      ],
      total: 2,
    } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([700]));

    await autopilotService.saveSettings(USER, MKT, { mode: 'off' });

    expect(order).toContain('setStrategyStatus:700:INACTIVE');
    // …and still only ours. Switching Autopilot off must not touch a hand-applied strategy.
    expect(order).not.toContain('setStrategyStatus:900:INACTIVE');
  });

  it('does not deactivate anything when the mode was already off', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'off' }));
    await autopilotService.saveSettings(USER, MKT, { mode: 'off' });
    expect(order.filter((o) => o.startsWith('setStrategyStatus'))).toHaveLength(0);
  });

  it('does not deactivate anything when merely editing numbers while on', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'suggest' }));
    await autopilotService.saveSettings(USER, MKT, { target_acos: 35 });
    expect(order.filter((o) => o.startsWith('setStrategyStatus'))).toHaveLength(0);
  });

  // The setup form now leaves bid floor and ceiling blank, so the very first save an
  // account ever makes carries nulls. That has to be stored as "not set yet" — not
  // backfilled with a house figure, and not rejected before the seller has done anything.
  it('stores a blank floor and ceiling as blank rather than inventing defaults', async () => {
    // First read is the pre-save lookup (nothing configured); the second is saveSettings
    // re-reading what it just wrote.
    vi.mocked(autopilotRepository.getSettings)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(settings({ mode: 'off' }));
    await autopilotService.saveSettings(USER, MKT, { mode: 'off', bid_floor: null, bid_ceiling: null });

    const patch = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]?.[2];
    expect(patch).toMatchObject({ bid_floor: null, bid_ceiling: null });
  });

  it('keeps a floor the seller already set when a later save omits it', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'suggest' }));
    await autopilotService.saveSettings(USER, MKT, { target_acos: 35 });

    const patch = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]?.[2];
    expect(patch).toMatchObject({ bid_floor: 0.2, bid_ceiling: 2.5 });
  });

  // Starting needs only a target ACoS now: the limits fall back to the marketplace minimum
  // and ten floors (no clicks yet to take three times the average click cost from).
  it('fills in safe bid limits when switching ON with only a target ACoS', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(null);
    await autopilotService.saveSettings(USER, MKT, { mode: 'suggest', target_acos: 30 }).catch(() => null);
    const patch = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]?.[2];
    expect(patch?.bid_floor).toBe(0.02);
    expect(Number(patch?.bid_ceiling)).toBeGreaterThanOrEqual(0.2);
  });

  it('lets a seller switch OFF without a valid target ACoS', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ target_acos: null, mode: 'suggest' }));
    await autopilotService.saveSettings(USER, MKT, { mode: 'off' });
    expect(autopilotRepository.upsertSettings).toHaveBeenCalled();
  });

  it('enqueues a plan immediately when Autopilot is switched on, the primary trigger', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValueOnce(settings({ mode: 'off' }));
    await autopilotService.saveSettings(USER, MKT, { mode: 'suggest', target_acos: 30 });

    expect(autopilotQueue.add).toHaveBeenCalledWith(
      'first-plan',
      expect.objectContaining({ marketplaceId: MKT, trigger: 'first' }),
      // A fresh id per request: a fixed one collided with the finished job BullMQ keeps.
      expect.objectContaining({ jobId: expect.stringMatching(new RegExp(`^autopilot_plan_${USER}_${MKT}_`)) }),
    );
  });

  it('does not re-enqueue when Autopilot was already on', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'suggest' }));
    await autopilotService.saveSettings(USER, MKT, { target_acos: 35 });
    expect(autopilotQueue.add).not.toHaveBeenCalled();
  });
});

describe('enqueueFirstPlan, the secondary trigger, safe to call blind', () => {
  it('does nothing when no marketplace has Autopilot on', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ mode: 'off' })]);
    await autopilotService.enqueueFirstPlan(USER, DB);
    expect(autopilotQueue.add).not.toHaveBeenCalled();
  });

  it('skips a marketplace that has already been planned, its own latch, not the email one', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ last_planned_at: 1000 })]);
    await autopilotService.enqueueFirstPlan(USER, DB);
    expect(autopilotQueue.add).not.toHaveBeenCalled();
  });

  it('skips a paused marketplace', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings({ paused_at: 1000 })]);
    await autopilotService.enqueueFirstPlan(USER, DB);
    expect(autopilotQueue.add).not.toHaveBeenCalled();
  });

  it('uses a deterministic jobId so repeat calls are deduped by BullMQ', async () => {
    vi.mocked(autopilotRepository.listSettings).mockResolvedValue([settings()]);
    await autopilotService.enqueueFirstPlan(USER, DB);
    await autopilotService.enqueueFirstPlan(USER, DB);

    const jobIds = vi.mocked(autopilotQueue.add).mock.calls.map((c) => (c[2] as { jobId: string }).jobId);
    expect(new Set(jobIds).size).toBe(1);
  });
});

describe('pause, the kill switch', () => {
  it('records the pause and deactivates every active Autopilot strategy', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 700, rule_status: 'ACTIVE',   preset_key: 'maintain_acos', campaign_list: {}, updated_at: 1 },
        { id: 701, rule_status: 'INACTIVE', preset_key: 'reduce_acos',   campaign_list: {}, updated_at: 1 },
      ],
      total: 2,
    } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([700, 701]));

    const r = await autopilotService.pause(USER, MKT, 'user request');

    expect(autopilotRepository.pauseAutopilot).toHaveBeenCalledWith(DB, MKT, 'user request');
    expect(r.deactivated).toBe(1);
    expect(order).toContain('setStrategyStatus:700:INACTIVE');
  });
});

/**
 * `rule_mode = 'AI_STRATEGY'` is written by BOTH the manual AI Strategies page and
 * Autopilot, because both go through rulePresetService. So rule_mode cannot answer "is
 * this ours". Autopilot's ownership record is autopilot_plans.applied_master_ids.
 *
 * Found on a real account: 6 hand-applied AI_STRATEGY masters with 386 successful bid
 * applications, and an empty autopilot_plans table. Filtering on rule_mode alone, the
 * pause button would have switched all six off.
 */
describe('ownership, Autopilot must not touch strategies the seller applied by hand', () => {
  it('pause leaves a hand-applied strategy running', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 700, rule_status: 'ACTIVE', preset_key: 'maintain_acos', campaign_list: {}, updated_at: 1 }, // ours
        { id: 900, rule_status: 'ACTIVE', preset_key: 'scale_winners', campaign_list: {}, updated_at: 1 }, // theirs
      ],
      total: 2,
    } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([700]));

    const r = await autopilotService.pause(USER, MKT);

    expect(r.deactivated).toBe(1);
    expect(order).toContain('setStrategyStatus:700:INACTIVE');
    expect(order, 'a hand-applied strategy must survive Pause').not.toContain('setStrategyStatus:900:INACTIVE');
  });

  it('activation never supersedes a hand-applied strategy', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue({
      id: 7, marketplace_id: MKT, status: 'staged', source: 'rule_based', trigger: 'manual',
      snapshot: '{}', raw_plan: null,
      validated_plan: JSON.stringify({
        summary: 's',
        assignments: [{ campaignId: 'c1', presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' }],
        harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
        negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
        notes: [],
      }),
      rejections: '[]', applied_master_ids: [900], superseded_master_ids: [],
      model: null, input_tokens: null, output_tokens: null, error: null,
      created_at: 1, staged_at: 2, applied_at: null,
    } as never);
    // 500 covers the same campaign but was applied by the seller, not by Autopilot.
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [{ id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos', campaign_list: { c1: 'x' }, updated_at: 1 }],
      total: 1,
    } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([900]));

    await autopilotService.activatePlan(USER, 7, DB);

    expect(order).not.toContain('setStrategyStatus:500:INACTIVE');
  });

  it('a campaign held by a hand-applied strategy is reported as manually managed', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({
      records: [
        { id: 500, rule_status: 'ACTIVE', preset_key: 'reduce_acos',   campaign_list: { c1: 'x' }, updated_at: 1 }, // theirs
        { id: 700, rule_status: 'ACTIVE', preset_key: 'maintain_acos', campaign_list: { c2: 'y' }, updated_at: 1 }, // ours
      ],
      total: 2,
    } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([700]));

    const { snapshot, manuallyManaged } = await autopilotService.buildSnapshot(USER, MKT, settings());

    expect(manuallyManaged).toContain('c1');
    expect(manuallyManaged).not.toContain('c2');
    // And a manually held campaign is NOT reported as carrying an Autopilot strategy,
    // so the churn guard does not mistake someone else's choice for its own.
    expect(snapshot.campaigns.find((c) => c.campaignId === 'c1')?.currentStrategy).toBeNull();
    expect(snapshot.campaigns.find((c) => c.campaignId === 'c2')?.currentStrategy).not.toBeNull();
  });
});

describe('one strategy per lever: Autopilot leaves Rule Book bid rules alone', () => {
  const stagedPlan = (masters: number[]) => ({
    id: 7, marketplace_id: MKT, status: 'staged', source: 'rule_based', trigger: 'manual',
    snapshot: '{}', raw_plan: null,
    validated_plan: JSON.stringify({
      summary: 's',
      assignments: [{ campaignId: 'c1', presetKey: 'maintain_acos', reason: 'r', confidence: 'medium' }],
      harvesting: { enabled: false, campaignIds: [], minClicks: 10, maxAcosMultiple: 1 },
      negation: { enabled: false, minClicksNoSale: 15, matchType: 'NEGATIVE_EXACT' },
      notes: [],
    }),
    rejections: '[]', applied_master_ids: masters, superseded_master_ids: [],
    model: null, input_tokens: null, output_tokens: null, error: null,
    created_at: 1, staged_at: 2, applied_at: null,
  });

  it('a campaign in a switched-on Rule Book bid rule is reported as rule managed and never planned', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({ records: [], total: 0 } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set());
    vi.mocked(activeBidRuleCampaigns).mockResolvedValue(new Map([['c1', 'My bid rule']]));

    const { ruleManaged } = await autopilotService.buildSnapshot(USER, MKT, settings());
    expect(ruleManaged).toEqual(['c1']);

    await autopilotService.generatePlan(USER, DB, MKT, 'manual');
    const row = vi.mocked(autopilotRepository.insertPlan).mock.calls[0]?.[1];
    const plan = JSON.parse(String(row?.validated_plan ?? '{"assignments":[]}')) as { assignments: Array<{ campaignId: string }> };
    expect(plan.assignments.map((a) => a.campaignId)).not.toContain('c1');
  });

  it('an unreadable rule list does not stop planning', async () => {
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({ records: [], total: 0 } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set());
    vi.mocked(activeBidRuleCampaigns).mockRejectedValue(new Error('db down'));
    const { ruleManaged } = await autopilotService.buildSnapshot(USER, MKT, settings());
    expect(ruleManaged).toEqual([]);
  });

  it('activation leaves out campaigns a Rule Book bid rule took meanwhile, and records why', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan([900, 901]) as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({ records: [], total: 0 } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([900, 901]));
    vi.mocked(activeBidRuleCampaigns).mockResolvedValue(new Map([['c1', 'My bid rule']]));
    vi.mocked(advertisingRepository.getMasterRuleById).mockImplementation(async (_db, id) => ({
      master: id === 900
        ? { id: 900, name: 'A', campaign_list: JSON.stringify({ c1: 'One', c2: 'Two' }) }
        : { id: 901, name: 'B', campaign_list: JSON.stringify({ c1: 'One' }) },
      subRules: [],
    }) as never);
    vi.mocked(removeFromStrategy).mockImplementation(async (_db, m, ids) => {
      const next = { ...(JSON.parse(JSON.stringify(m.campaign_list)) as Record<string, string>) };
      for (const id of ids) delete next[id];
      return { next, name: m.name };
    });

    const r = await autopilotService.activatePlan(USER, 7, DB);

    expect(removeFromStrategy).toHaveBeenCalledTimes(2);
    // 901 had only c1: left with nothing, so it stays off; 900 still runs c2.
    expect(r.activated).toBe(1);
    expect(order).toContain('setStrategyStatus:900:ACTIVE');
    expect(order).not.toContain('setStrategyStatus:901:ACTIVE');
    expect(autopilotRepository.addEvent).toHaveBeenCalledWith(DB, expect.objectContaining({
      kind: 'left_out_rule_book', message: expect.stringContaining('"My bid rule"'),
    }));
  });

  it('activation changes nothing when no Rule Book bid rule is on', async () => {
    vi.mocked(autopilotRepository.getPlanById).mockResolvedValue(stagedPlan([900]) as never);
    vi.mocked(rulePresetService.listActiveStrategies).mockResolvedValue({ records: [], total: 0 } as never);
    vi.mocked(autopilotRepository.listOwnMasterIds).mockResolvedValue(new Set([900]));
    await autopilotService.activatePlan(USER, 7, DB);
    expect(removeFromStrategy).not.toHaveBeenCalled();
    expect(order).toContain('setStrategyStatus:900:ACTIVE');
  });
});

describe('dateWindow', () => {
  it('produces a 30-day window ending yesterday', () => {
    const now = Date.UTC(2026, 8, 17, 12, 0, 0) / 1000;
    expect(dateWindow(now, 30)).toEqual({ start: '2026-08-18', end: '2026-09-16' });
  });

  it('offsets the prior week correctly, with no overlap against the recent week', () => {
    const now = Date.UTC(2026, 8, 17, 12, 0, 0) / 1000;
    const recent = dateWindow(now, 7);
    const prior  = dateWindow(now, 7, 8);
    expect(recent).toEqual({ start: '2026-09-10', end: '2026-09-16' });
    expect(prior).toEqual({ start: '2026-09-03', end: '2026-09-09' });
    expect(prior.end < recent.start).toBe(true);
  });
});

describe('saveSettings, bid limits edited while Autopilot is off', () => {
  // The limits live on the AI Strategies page now, and that page can be used with the
  // switch still off. A ceiling below the floor accepted silently there would only surface
  // days later, as a refusal to turn Autopilot on that names a form the seller is not
  // looking at.
  it('still validates numbers when the mode is off', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'off' }));
    await expect(
      autopilotService.saveSettings(USER, MKT, { bid_floor: 2.5, bid_ceiling: 0.2 }),
    ).rejects.toThrow();
  });

  it('accepts valid numbers while off, and does not turn anything on', async () => {
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'off' }));
    await autopilotService.saveSettings(USER, MKT, { target_acos: 30, bid_floor: 0.2, bid_ceiling: 2.5 });

    const patch = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]?.[2];
    expect(patch).toMatchObject({ mode: 'off', bid_floor: 0.2, bid_ceiling: 2.5 });
  });

  it('never blocks a seller switching off, whatever their numbers look like', async () => {
    // The one property the old `nextMode !== 'off'` guard existed to protect.
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(
      settings({ mode: 'suggest', target_acos: null, bid_floor: null, bid_ceiling: null }),
    );
    await expect(autopilotService.saveSettings(USER, MKT, { mode: 'off' })).resolves.toBeDefined();
  });
});

describe('resume switches back on what the pause switched off', () => {
  // A resume within three days of the last plan used to turn nothing on: Autopilot showed
  // "running" with no strategy active for six days (audit, Nov 2026).
  beforeEach(() => {
    order.length = 0;
    vi.mocked(autopilotRepository.getSettings).mockResolvedValue(settings({ mode: 'auto', last_planned_at: Math.floor(Date.now() / 1000) - 3600 }));
  });

  it("reactivates the latest applied plan's strategies and plans nothing new", async () => {
    vi.mocked(autopilotRepository.listPlans).mockResolvedValue({ rows: [{ id: 9, status: 'applied', applied_master_ids: [700, 701] }], total: 1 } as never);
    vi.mocked(autopilotQueue.add).mockClear();
    await autopilotService.resume(USER, MKT);
    expect(order).toEqual(expect.arrayContaining(['setStrategyStatus:700:ACTIVE', 'setStrategyStatus:701:ACTIVE']));
    expect(autopilotRepository.listPlans).toHaveBeenCalledWith(DB, { marketplace_id: MKT, status: 'applied' }, 1, 0);
    expect(autopilotQueue.add).not.toHaveBeenCalled();
  });

  it('with no applied plan to restore, makes a plan now', async () => {
    vi.mocked(autopilotRepository.listPlans).mockResolvedValue({ rows: [], total: 0 } as never);
    vi.mocked(autopilotQueue.add).mockClear();
    await autopilotService.resume(USER, MKT);
    expect(autopilotQueue.add).toHaveBeenCalled();
  });
});

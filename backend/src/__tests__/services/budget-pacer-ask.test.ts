/**
 * "Ask me first" and the monthly budget (naturelanytime, Nov 2026): in suggest mode the pacer
 * changes nothing on Amazon on its own, records what it would do, and runs it once on approve().
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
const getBudgetUsage = vi.fn();
const bulkUpdateSPCampaigns = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  // A class, not vi.fn(): restoreAllMocks would drop a mocked implementation.
  AmazonAdvertisingClient: class {
    getBudgetUsage = (...a: unknown[]) => getBudgetUsage(...a);
    bulkUpdateSPCampaigns = (...a: unknown[]) => bulkUpdateSPCampaigns(...a);
  },
}));
vi.mock('../../queues/email-sequence.queue.js', () => ({ queueAutopilotNotice: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: {
    getSettings: vi.fn(),
    listBudgetState: vi.fn().mockResolvedValue([]),
    listManagedCampaignIds: vi.fn().mockResolvedValue(['c1', 'c2']),
    addEvent: vi.fn().mockResolvedValue(undefined),
    lastEventOfKind: vi.fn().mockResolvedValue(null),
    storeCampaignBudgets: vi.fn().mockResolvedValue(undefined),
    saveBudgetState: vi.fn().mockResolvedValue(undefined),
  },
}));
const getLimits = vi.fn(async (..._a: unknown[]) => ({ max_daily_budget: { SP: null as number | null, SB: null, SD: null } }));
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidRepository: { getLimits: (...a: unknown[]) => getLimits(...a) } }));
vi.mock('../../services/change-event.service.js', async (orig) => ({
  ...(await orig<object>()),
  changeEventService: { record: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('../../repositories/change-event.repository.js', () => ({
  changeEventRepository: {
    campaigns: vi.fn().mockResolvedValue(new Map([
      ['c1', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'One' }],
      ['c2', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'Two' }],
    ])),
  },
}));

import { budgetPacerService, reportsTooOld } from '../../services/budget-pacer.service.js';
import { autopilotRepository } from '../../repositories/autopilot.repository.js';
import { queueAutopilotNotice } from '../../queues/email-sequence.queue.js';
import { changeEventRepository } from '../../repositories/change-event.repository.js';

const repo = autopilotRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;
const TODAY = new Date('2026-11-25T08:00:00Z');

function setup(mode: 'auto' | 'suggest', spent: number, pauseAtCap = false) {
  repo['listBudgetState']!.mockResolvedValue([]);
  repo['listManagedCampaignIds']!.mockResolvedValue(['c1', 'c2']);
  repo['addEvent']!.mockResolvedValue(undefined);
  repo['lastEventOfKind']!.mockResolvedValue(null);
  (changeEventRepository.campaigns as ReturnType<typeof vi.fn>).mockResolvedValue(new Map([
    ['c1', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'One' }],
    ['c2', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'Two' }],
  ]));
  (queueAutopilotNotice as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  repo['getSettings']!.mockResolvedValue({ monthly_budget_cap: 300, mode, paused_at: null, pause_at_cap: pauseAtCap, budget_raises_month: null });
  vi.spyOn(budgetPacerService, 'measure').mockResolvedValue({
    spentThisMonth: spent, dataThrough: '2026-11-24', newestDay: '2026-11-24',
    perCampaign: [{ id: 'c1', spend30: 100, sales30: 300 }, { id: 'c2', spend30: 100, sales30: 200 }],
  } as never);
  vi.spyOn(budgetPacerService, 'stockFactors').mockResolvedValue(new Map());
  vi.spyOn(budgetPacerService, 'scheduleTopUps').mockResolvedValue(undefined);
  vi.spyOn(budgetPacerService, 'syncRaisesStop').mockResolvedValue(undefined as never);
  return vi.spyOn(budgetPacerService, 'send').mockResolvedValue(2 as never);
}

describe('reportsTooOld', () => {
  it('none at all is too old', () => expect(reportsTooOld(null, TODAY)).toBe(true));
  it('up to 3 days behind yesterday is fine', () => expect(reportsTooOld('2026-11-21', TODAY)).toBe(false));
  it('more than 3 days behind yesterday is too old', () => expect(reportsTooOld('2026-11-20', TODAY)).toBe(true));
});

const lastEvent = () => repo['addEvent']!.mock.calls.at(-1)![1] as { kind: string; message: string; detail: Record<string, unknown> };

describe('monthly budget in "Ask me first"', () => {
  beforeEach(() => { process.env['AUTOPILOT_BUDGET_PACER_LIVE'] = 'true'; vi.clearAllMocks(); });
  afterEach(() => { delete process.env['AUTOPILOT_BUDGET_PACER_LIVE']; vi.restoreAllMocks(); });

  it('at the cap with pause on: nothing paused, the step waits for the seller and one email asks', async () => {
    const send = setup('suggest', 300, true);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    const ev = lastEvent();
    expect(ev.kind).toBe('budget_cap_reached');
    expect(ev.detail['asks']).toBe(true);
    expect(ev.detail['action']).toBe('pause');
    expect(ev.message).toMatch(/Waiting for your OK/);
    expect(ev.message).toMatch(/would pause 2 campaign/);
    expect(queueAutopilotNotice).toHaveBeenCalledWith('9', expect.anything(), expect.stringContaining('autopilot-budget-ask-9'));
  });

  it('at the cap with pause off: no minimum budgets sent until approved', async () => {
    const send = setup('suggest', 300, false);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().detail['action']).toBe('floor');
    expect(lastEvent().detail['floor']).toBe(false);
  });

  it('approved: the same step runs on Amazon', async () => {
    const send = setup('suggest', 300, true);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY, { approved: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(lastEvent().detail['asks']).toBe(false);
    expect(lastEvent().message).toMatch(/Autopilot paused 2 campaign/);
  });

  it('pacing mid-month waits for the OK too', async () => {
    const send = setup('suggest', 100);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().kind).toBe('budget_paced');
    expect(lastEvent().detail['asks']).toBe(true);
  });

  it('does not ask again once nothing is left to change (already on the minimum budget)', async () => {
    const send = setup('suggest', 300, false);
    (changeEventRepository.campaigns as ReturnType<typeof vi.fn>).mockResolvedValue(new Map([
      ['c1', { state: 'ENABLED', budget: 1, ad_type: 'SP', name: 'One' }],
      ['c2', { state: 'ENABLED', budget: 1, ad_type: 'SP', name: 'Two' }],
    ]));
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().detail['asks']).toBe(false);
    expect(queueAutopilotNotice).not.toHaveBeenCalled();
  });

  it('a safety-check pause keeps the cap instead of handing every budget back', async () => {
    const send = setup('auto', 300, true);
    repo['getSettings']!.mockResolvedValue({ monthly_budget_cap: 300, mode: 'auto', paused_at: 1, paused_reason: 'Circuit breaker: spend doubled', pause_at_cap: true, budget_raises_month: null });
    const restore = vi.spyOn(budgetPacerService, 'restore').mockResolvedValue(undefined as never);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(restore).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('"Do it for me" acts on its own as before', async () => {
    const send = setup('auto', 300, true);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).toHaveBeenCalledTimes(1);
    expect(queueAutopilotNotice).not.toHaveBeenCalled();
  });

  it('reports too old: changes nothing and says it is on hold (account 668, Dec 2026)', async () => {
    const send = setup('auto', 0, false);
    vi.spyOn(budgetPacerService, 'measure').mockResolvedValue({
      spentThisMonth: 0, dataThrough: '2026-11-18', newestDay: '2026-11-18',
      perCampaign: [{ id: 'c1', spend30: 100, sales30: 300 }],
    } as never);
    expect(await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY)).toBe('reports too old');
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().kind).toBe('budget_waiting');
    expect(lastEvent().message).toMatch(/on hold.*2026-11-18/);
  });

  it('a cap above the usual spend never raises a budget past its own', async () => {
    const send = setup('auto', 0, false);
    // 100,000 a month = ~3,300 a day, both budgets are 50: nothing goes up, nothing to send.
    repo['getSettings']!.mockResolvedValue({ monthly_budget_cap: 100000, mode: 'auto', paused_at: null, pause_at_cap: false, budget_raises_month: null });
    vi.spyOn(budgetPacerService, 'measure').mockResolvedValue({
      spentThisMonth: 0, dataThrough: '2026-11-01', newestDay: '2026-11-01',
      perCampaign: [{ id: 'c1', spend30: 100, sales30: 300 }, { id: 'c2', spend30: 100, sales30: 200 }],
    } as never);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', new Date('2026-11-02T08:00:00Z'));
    expect(send).not.toHaveBeenCalled();
  });

  it('"Do it for me" keeps money back for the afternoon top-ups; an approved "Ask me first" does not', async () => {
    setup('auto', 100);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(budgetPacerService.scheduleTopUps).toHaveBeenCalledTimes(1);
    expect(lastEvent().detail['top_ups']).toBe(true);
    vi.clearAllMocks();
    setup('suggest', 100);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY, { approved: true });
    expect(budgetPacerService.scheduleTopUps).not.toHaveBeenCalled();
    expect(lastEvent().detail['top_ups']).toBe(false);
  });

  it('practice mode never changes anything, whatever the mode', async () => {
    delete process.env['AUTOPILOT_BUDGET_PACER_LIVE'];
    const send = setup('auto', 300, true);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().message).toMatch(/^Practice run/);
  });
});

describe('afternoon top-up (budget-split.util planTopUps)', () => {
  const NOW = new Date('2026-11-25T21:00:00Z'); // 16:00 in New York
  beforeEach(() => { process.env['AUTOPILOT_BUDGET_PACER_LIVE'] = 'true'; vi.clearAllMocks(); });
  afterEach(() => { delete process.env['AUTOPILOT_BUDGET_PACER_LIVE']; vi.restoreAllMocks(); });

  function morning(detail: Record<string, unknown> | null, kind = 'budget_paced') {
    const send = setup('auto', 100);
    repo['lastEventOfKind']!.mockResolvedValue(detail ? { kind, created_at: NOW.getTime() / 1000 - 8 * 3600, detail } : null);
    return send;
  }

  it('practice mode never tops up', async () => {
    delete process.env['AUTOPILOT_BUDGET_PACER_LIVE'];
    expect(await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW)).toBe('practice');
  });

  it('nothing without a morning run that planned top-ups (tight month, Ask me first, practice)', async () => {
    morning({ top_ups: false, allowedToday: 200 });
    expect(await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW)).toBe('no top-ups today');
    expect(getBudgetUsage).not.toHaveBeenCalled();
  });

  it('gives the selling campaign that is running out more, within the day\'s money', async () => {
    const send = morning({ top_ups: true, allowedToday: 120 });
    // c1: ROAS 3 (above the group's 2.5), 95% used; c2: ROAS 2, 95% used. Room = 120 - 100 = 20.
    getBudgetUsage.mockResolvedValue({ usage: [
      { campaignId: 'c1', budget: 50, usedPct: 95, updatedAt: null },
      { campaignId: 'c2', budget: 50, usedPct: 95, updatedAt: null },
    ], errors: [] });
    expect(await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW)).toBe('topped up');
    const items = send.mock.calls[0]![2] as Array<{ id: string; budget: number }>;
    expect(items).toEqual([expect.objectContaining({ id: 'c1', budget: 70 })]);
    expect(lastEvent().kind).toBe('budget_topup');
  });

  it('no room left in the day = nothing sent', async () => {
    const send = morning({ top_ups: true, allowedToday: 100 });
    getBudgetUsage.mockResolvedValue({ usage: [
      { campaignId: 'c1', budget: 50, usedPct: 95, updatedAt: null },
      { campaignId: 'c2', budget: 50, usedPct: 95, updatedAt: null },
    ], errors: [] });
    expect(await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW)).toBe('no room');
    expect(send).not.toHaveBeenCalled();
  });
});

describe('budget pacer edge cases (review, 14 Dec 2026)', () => {
  const NOW = new Date('2026-11-25T21:00:00Z');
  beforeEach(() => { process.env['AUTOPILOT_BUDGET_PACER_LIVE'] = 'true'; vi.clearAllMocks(); });
  afterEach(() => { delete process.env['AUTOPILOT_BUDGET_PACER_LIVE']; vi.restoreAllMocks(); });

  it('send() writes the accepted budget to the local campaign copy, so the next run sees it', async () => {
    bulkUpdateSPCampaigns.mockResolvedValue([{ code: 'SUCCESS', campaignId: 'c1' }, { code: 'INVALID', campaignId: 'c2' }]);
    const n = await budgetPacerService.send('db', 'ATVPDKIKX0DER', [
      { id: 'c1', adType: 'SP', budget: 30, before: { budget: 20, state: 'ENABLED' }, name: 'One' },
      { id: 'c2', adType: 'SP', budget: 30, before: { budget: 20, state: 'ENABLED' }, name: 'Two' },
    ], null);
    expect(n).toBe(1);
    expect(repo['storeCampaignBudgets']).toHaveBeenCalledWith('db', 'ATVPDKIKX0DER', [{ campaign_id: 'c1', budget: 30 }]);
  });

  function topUpSetup(usage: Array<{ campaignId: string; budget: number; usedPct: number }>, allowedToday = 200) {
    const send = setup('auto', 100);
    repo['lastEventOfKind']!.mockResolvedValue({ kind: 'budget_paced', created_at: NOW.getTime() / 1000 - 8 * 3600, detail: { top_ups: true, allowedToday } });
    getBudgetUsage.mockResolvedValue({ usage: usage.map((u) => ({ ...u, updatedAt: null })), errors: [] });
    return send;
  }

  it('a top-up never goes past the seller\'s max daily budget limit', async () => {
    const send = topUpSetup([{ campaignId: 'c1', budget: 50, usedPct: 95 }, { campaignId: 'c2', budget: 50, usedPct: 10 }]);
    getLimits.mockResolvedValueOnce({ max_daily_budget: { SP: 60, SB: null, SD: null } });
    await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW);
    expect((send.mock.calls[0]![2] as Array<{ budget: number }>)[0]!.budget).toBe(60);
  });

  it('Amazon\'s answer without a budget does not inflate the day\'s room', async () => {
    // Stored budgets 50 + 50 = 100 of 120: room 20, not 70.
    const send = topUpSetup([{ campaignId: 'c1', budget: 0, usedPct: 95 }, { campaignId: 'c2', budget: 50, usedPct: 10 }], 120);
    await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW);
    expect((send.mock.calls[0]![2] as Array<{ budget: number }>)[0]!.budget).toBe(70);
  });

  it('a NULL original budget is unknown, not 0: the top-up is held at 1.5x the stored budget', async () => {
    repo['listBudgetState']!.mockResolvedValue([{ campaign_id: 'c1', ad_type: 'SP', original_budget: null, last_budget: 50, paused_by_pacer: false, paused_month: null }]);
    const send = topUpSetup([{ campaignId: 'c1', budget: 50, usedPct: 95 }, { campaignId: 'c2', budget: 50, usedPct: 10 }], 500);
    repo['listBudgetState']!.mockResolvedValue([{ campaign_id: 'c1', ad_type: 'SP', original_budget: null, last_budget: 50, paused_by_pacer: false, paused_month: null }]);
    await budgetPacerService.topUp('9', 'db', 'ATVPDKIKX0DER', NOW);
    expect((send.mock.calls[0]![2] as Array<{ budget: number }>)[0]!.budget).toBe(75);
  });

  it('the morning split holds every budget at the max daily budget limit', async () => {
    const send = setup('auto', 0);
    getLimits.mockResolvedValueOnce({ max_daily_budget: { SP: 20, SB: null, SD: null } });
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', new Date('2026-11-02T08:00:00Z'));
    const items = send.mock.calls[0]![2] as Array<{ budget: number }>;
    expect(items.every((i) => i.budget <= 20)).toBe(true);
  });
});

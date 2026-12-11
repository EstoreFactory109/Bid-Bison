/**
 * "Ask me first" and the monthly budget (naturelanytime, Nov 2026): in suggest mode the pacer
 * changes nothing on Amazon on its own, records what it would do, and runs it once on approve().
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ queueAutopilotNotice: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: {
    getSettings: vi.fn(),
    listBudgetState: vi.fn().mockResolvedValue([]),
    listManagedCampaignIds: vi.fn().mockResolvedValue(['c1', 'c2']),
    addEvent: vi.fn().mockResolvedValue(undefined),
    lastEventOfKind: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock('../../repositories/change-event.repository.js', () => ({
  changeEventRepository: {
    campaigns: vi.fn().mockResolvedValue(new Map([
      ['c1', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'One' }],
      ['c2', { state: 'ENABLED', budget: 50, ad_type: 'SP', name: 'Two' }],
    ])),
  },
}));

import { budgetPacerService, reportsTooOld, holdAtOwnBudgets } from '../../services/budget-pacer.service.js';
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
  vi.spyOn(budgetPacerService, 'syncRaisesStop').mockResolvedValue(undefined as never);
  return vi.spyOn(budgetPacerService, 'send').mockResolvedValue(2 as never);
}

describe('holdAtOwnBudgets', () => {
  it('holds at the own budget, never under the minimum, unknown left alone', () => {
    const out = holdAtOwnBudgets(new Map([['a', 80], ['b', 5], ['c', 40]]), (id) => ({ a: 50, b: 0.5, c: null } as Record<string, number | null>)[id], 1);
    expect([...out]).toEqual([['a', 50], ['b', 1], ['c', 40]]);
  });
});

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

  it('practice mode never changes anything, whatever the mode', async () => {
    delete process.env['AUTOPILOT_BUDGET_PACER_LIVE'];
    const send = setup('auto', 300, true);
    await budgetPacerService.run('9', 'db', 'A1F83G8C2ARO7P', TODAY);
    expect(send).not.toHaveBeenCalled();
    expect(lastEvent().message).toMatch(/^Practice run/);
  });
});

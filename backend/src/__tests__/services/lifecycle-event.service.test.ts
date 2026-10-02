/**
 * Tests for lifecycle event handling: which event moves a user into or out of
 * a flow, and — just as important — that nothing happens while the flows are
 * switched off, and that a failure never escapes into signup or onboarding.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const recordEvent       = vi.fn();
const enterFlowIfAbsent = vi.fn();
const endFlow           = vi.fn();
const queueAdd          = vi.fn();
const enterFlow         = vi.fn();
const getActiveState    = vi.fn();
const findById          = vi.fn();
const isActivated       = vi.fn();
const primaryMkt        = vi.fn();
const targetAcos        = vi.fn();
const computeAudit      = vi.fn();
const prepare           = vi.fn();

vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: {
    recordEvent: (...a: unknown[]) => recordEvent(...a),
    enterFlowIfAbsent: (...a: unknown[]) => enterFlowIfAbsent(...a),
    endFlow: (...a: unknown[]) => endFlow(...a),
    enterFlow: (...a: unknown[]) => enterFlow(...a),
    getActiveState: (...a: unknown[]) => getActiveState(...a),
  },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...a: unknown[]) => findById(...a) },
}));
vi.mock('../../services/lifecycle-account.service.js', () => ({
  isLifecycleAccount: (u: { user_type: number; parent: number }) => u.user_type === 3 && !u.parent,
  isActivated: (...a: unknown[]) => isActivated(...a),
  primaryMarketplace: (...a: unknown[]) => primaryMkt(...a),
  targetAcos: (...a: unknown[]) => targetAcos(...a),
  currencyFor: () => 'USD',
}));
vi.mock('../../services/lifecycle-audit.service.js', () => ({
  computeAudit: (...a: unknown[]) => computeAudit(...a),
}));
vi.mock('../../services/lifecycle-sweep.service.js', () => ({
  lifecycleSweepService: { prepare: (...a: unknown[]) => prepare(...a) },
}));
vi.mock('../../lib/queue.js', () => ({
  lifecycleEmailQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

const { lifecycleEventService } = await import('../../services/lifecycle-event.service.js');

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '1');
  recordEvent.mockResolvedValue(undefined);
  enterFlowIfAbsent.mockResolvedValue(true);
  endFlow.mockResolvedValue(true);
  queueAdd.mockResolvedValue({ id: 'j' });
  enterFlow.mockResolvedValue(true);
  getActiveState.mockResolvedValue({ user_id: 7, flow: 2, entered_at: 1, data: {} });
  findById.mockResolvedValue({ id: 7, user_type: 3, parent: 0, db_name: 'esf_db_x', default_marketplace: 'ATVPDKIKX0DER' });
  isActivated.mockResolvedValue(false);
  primaryMkt.mockResolvedValue('ATVPDKIKX0DER');
  targetAcos.mockResolvedValue(30);
  computeAudit.mockResolvedValue({ wasted_spend: 100 });
  prepare.mockResolvedValue({ kind: 'send', subject: 's', html: 'h' });
});

describe('lifecycleEventService.emit', () => {
  it('is completely inert while no flow is enabled', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    await lifecycleEventService.emit(7, 'signed_up');
    await lifecycleEventService.emit(7, 'apis_connected');
    expect(recordEvent).not.toHaveBeenCalled();
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
    expect(endFlow).not.toHaveBeenCalled();
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('signed_up records the event, starts flow 1 and runs the user\'s sweep right away', async () => {
    await lifecycleEventService.emit('7', 'signed_up');

    expect(recordEvent).toHaveBeenCalledWith(7, 'signed_up', undefined, expect.any(Number));
    expect(enterFlowIfAbsent).toHaveBeenCalledWith(7, 1, 'signed_up', expect.any(Number));
    expect(queueAdd).toHaveBeenCalledWith('user', { userId: 7 }, expect.objectContaining({ jobId: expect.stringMatching(/^lifecycle-user-7-/) }));
  });

  it('a repeated signed_up keeps the first clock and queues nothing new', async () => {
    enterFlowIfAbsent.mockResolvedValue(false);
    await lifecycleEventService.emit(7, 'signed_up');
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('apis_connected ends flow 1', async () => {
    await lifecycleEventService.emit(7, 'apis_connected');
    expect(endFlow).toHaveBeenCalledWith(7, 1, 'apis_connected', expect.any(Number));
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
  });

  it('never throws, so a database failure cannot break signup', async () => {
    recordEvent.mockRejectedValue(new Error('db down'));
    await expect(lifecycleEventService.emit(7, 'signed_up')).resolves.toBeUndefined();
    expect(enterFlowIfAbsent).not.toHaveBeenCalled();
  });

  it('ignores an id that is not a user id', async () => {
    await lifecycleEventService.emit('abc', 'signed_up');
    expect(recordEvent).not.toHaveBeenCalled();
  });
});

describe('lifecycleEventService.auditReady', () => {
  beforeEach(() => vi.stubEnv('LIFECYCLE_FLOWS', '1,2'));

  it('enters flow 2 (ending flow 1) with the audit, and takes over from data-arrived', async () => {
    const result = await lifecycleEventService.auditReady(7);

    expect(result).toEqual({ replacesDataArrived: true });
    expect(enterFlow).toHaveBeenCalledWith(7, 2, 'audit_ready', expect.any(Number), {
      replaces: [1], data: { audit: { wasted_spend: 100 } },
    });
    expect(recordEvent).toHaveBeenCalledWith(7, 'audit_ready', { marketplace_id: 'ATVPDKIKX0DER' }, expect.any(Number));
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it('enters flow 2 but leaves data-arrived in place when email 01 would not send', async () => {
    prepare.mockResolvedValue({ kind: 'held', reason: 'missing: company_address' });
    expect(await lifecycleEventService.auditReady(7)).toEqual({ replacesDataArrived: false });
    expect(enterFlow).toHaveBeenCalled();
  });

  it('keeps its answer even if the immediate tick cannot be queued', async () => {
    queueAdd.mockRejectedValue(new Error('redis down'));
    expect(await lifecycleEventService.auditReady(7)).toEqual({ replacesDataArrived: true });
  });

  it('does nothing while flow 2 is off', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1');
    expect(await lifecycleEventService.auditReady(7)).toEqual({ replacesDataArrived: false });
    expect(findById).not.toHaveBeenCalled();
  });

  it('skips accounts flow 2 is not for: agency-managed, already activated, or unknown', async () => {
    findById.mockResolvedValue({ id: 7, user_type: 3, parent: 12, db_name: 'esf_db_x' });
    expect((await lifecycleEventService.auditReady(7)).replacesDataArrived).toBe(false);

    findById.mockResolvedValue({ id: 7, user_type: 3, parent: 0, db_name: 'esf_db_x' });
    for (const activated of [true, null]) {
      isActivated.mockResolvedValue(activated);
      expect((await lifecycleEventService.auditReady(7)).replacesDataArrived).toBe(false);
    }
    expect(enterFlow).not.toHaveBeenCalled();
  });

  it('does not start the flow without an audit, or when the user is already in a later flow', async () => {
    computeAudit.mockResolvedValue(null);
    expect((await lifecycleEventService.auditReady(7)).replacesDataArrived).toBe(false);
    expect(enterFlow).not.toHaveBeenCalled();

    computeAudit.mockResolvedValue({ wasted_spend: 100 });
    enterFlow.mockResolvedValue(false);
    expect((await lifecycleEventService.auditReady(7)).replacesDataArrived).toBe(false);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('never throws', async () => {
    findById.mockRejectedValue(new Error('db down'));
    await expect(lifecycleEventService.auditReady(7)).resolves.toEqual({ replacesDataArrived: false });
  });
});

describe('card_added', () => {
  it('ends flow 2', async () => {
    await lifecycleEventService.emit(7, 'card_added');
    expect(endFlow).toHaveBeenCalledWith(7, 2, 'card_added', expect.any(Number));
  });
});


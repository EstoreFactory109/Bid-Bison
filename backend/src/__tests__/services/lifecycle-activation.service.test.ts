/**
 * Tests for card_added — "card on file AND automation on" — the line between
 * flow 2 and flow 3.
 *
 * It is called from every billing and automation change, so the properties
 * that matter are that it is free while the flows are off, never throws into
 * the change that called it, fires only once both halves are true, and fires
 * only once per account (a reactivated user does not restart flow 3).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const findById = vi.fn();
const hasEvent = vi.fn();
const recordEvent = vi.fn();
const endFlow = vi.fn();
const enterFlow = vi.fn();
const isActivated = vi.fn();
const queueAdd = vi.fn();

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: (...a: unknown[]) => findById(...a) },
}));
vi.mock('../../repositories/lifecycle.repository.js', () => ({
  lifecycleRepository: {
    hasEvent: (...a: unknown[]) => hasEvent(...a),
    recordEvent: (...a: unknown[]) => recordEvent(...a),
    endFlow: (...a: unknown[]) => endFlow(...a),
    enterFlow: (...a: unknown[]) => enterFlow(...a),
  },
}));
vi.mock('../../services/lifecycle-account.service.js', () => ({
  isLifecycleAccount: (u: { user_type: number; parent: number }) => u.user_type === 3 && !u.parent,
  isActivated: (...a: unknown[]) => isActivated(...a),
}));
vi.mock('../../lib/queue.js', () => ({
  lifecycleEmailQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

const { lifecycleActivationService } = await import('../../services/lifecycle-activation.service.js');

beforeEach(() => {
  vi.stubEnv('LIFECYCLE_FLOWS', '1,2,3');
  findById.mockResolvedValue({ id: 7, user_type: 3, parent: 0, stripe_id: 'cus_1', db_name: 'esf_db_x' });
  // Onboarding through the lifecycle (signed_up recorded), never activated before.
  hasEvent.mockImplementation(async (_id: number, event: string) => event === 'signed_up');
  recordEvent.mockResolvedValue(undefined);
  endFlow.mockResolvedValue(true);
  enterFlow.mockResolvedValue(true);
  isActivated.mockResolvedValue(true);
  queueAdd.mockResolvedValue({ id: 'j' });
});

describe('activationChanged', () => {
  it('records card_added, ends flow 2 and starts flow 3 with its first email', async () => {
    await lifecycleActivationService.activationChanged('7');

    expect(recordEvent).toHaveBeenCalledWith(7, 'card_added', undefined, expect.any(Number));
    expect(endFlow).toHaveBeenCalledWith(7, 2, 'card_added', expect.any(Number));
    expect(enterFlow).toHaveBeenCalledWith(7, 3, 'card_added', expect.any(Number), { replaces: [1, 2] });
    expect(queueAdd).toHaveBeenCalledWith('user', { userId: 7 }, expect.anything());
  });

  it('costs nothing at all while the flows are off', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    await lifecycleActivationService.activationChanged(7);
    expect(findById).not.toHaveBeenCalled();
  });

  it('waits until both halves are true — or can be told', async () => {
    for (const activated of [false, null]) {
      isActivated.mockResolvedValue(activated);
      await lifecycleActivationService.activationChanged(7);
    }
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('never welcomes a long-standing customer who predates the flows', async () => {
    hasEvent.mockResolvedValue(false);
    await lifecycleActivationService.activationChanged(7);
    expect(isActivated).not.toHaveBeenCalled();
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('counts an account whose first audit ran under the flows as onboarding too', async () => {
    hasEvent.mockImplementation(async (_id: number, event: string) => event === 'audit_ready');
    await lifecycleActivationService.activationChanged(7);
    expect(enterFlow).toHaveBeenCalled();
  });

  it('happens once per account — a reactivated user does not restart flow 3', async () => {
    hasEvent.mockResolvedValue(true);
    await lifecycleActivationService.activationChanged(7);
    expect(isActivated).not.toHaveBeenCalled();
    expect(enterFlow).not.toHaveBeenCalled();
  });

  it('ignores accounts the flows are not for', async () => {
    findById.mockResolvedValue({ id: 7, user_type: 3, parent: 44 });
    await lifecycleActivationService.activationChanged(7);
    expect(hasEvent).not.toHaveBeenCalled();
  });

  it('still records card_added and ends flow 2 while flow 3 itself is off', async () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '1,2');
    await lifecycleActivationService.activationChanged(7);
    expect(recordEvent).toHaveBeenCalled();
    expect(endFlow).toHaveBeenCalledWith(7, 2, 'card_added', expect.any(Number));
    expect(enterFlow).not.toHaveBeenCalled();
  });

  it('never throws into the billing or settings change that called it', async () => {
    isActivated.mockRejectedValue(new Error('stripe down'));
    await expect(lifecycleActivationService.activationChanged(7)).resolves.toBeUndefined();
  });
});

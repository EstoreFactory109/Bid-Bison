/**
 * Pins what the in-app cancel and reactivate hand to lifecycle flow 4.
 *
 * Flow 4 times emails 04-06 off cancel_date, "the day the paid period ends".
 * That must be the same date the cancellation record uses for access_ends_at:
 * the period end for a cancel at period end, and now for an immediate (trial)
 * cancel. And the cancellation itself must not depend on the email system.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const cancelRequested = vi.fn();
const reactivated = vi.fn();
const stripeCancel = vi.fn();
const stripeReactivate = vi.fn();
const repo = {
  getSubscription: vi.fn(),
  updateSubscriptionStatus: vi.fn(),
  updateUserStripeStatus: vi.fn(),
  getUserRow: vi.fn(),
  getPlanById: vi.fn(),
  insertCancellation: vi.fn(),
};

vi.mock('../../services/lifecycle-cancel.service.js', () => ({
  lifecycleCancelService: {
    cancelRequested: (...a: unknown[]) => cancelRequested(...a),
    reactivated: (...a: unknown[]) => reactivated(...a),
  },
}));
vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: {
    cancelSubscription: (...a: unknown[]) => stripeCancel(...a),
    reactivateSubscription: (...a: unknown[]) => stripeReactivate(...a),
  },
}));
vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: new Proxy({}, { get: (_t, k: string) => (...a: unknown[]) => (repo as Record<string, (...x: unknown[]) => unknown>)[k]?.(...a) }),
}));
vi.mock('../../services/mail.service.js', () => ({
  sendSubscriptionCancelledNotification: vi.fn(async () => undefined),
  sendCardConnectedNotification: vi.fn(async () => undefined),
  sendAccountAtRiskNotification: vi.fn(async () => undefined),
}));

const { subscriptionService } = await import('../../services/subscription.service.js');

const PERIOD_END = 1_790_000_000;

beforeEach(() => {
  repo.getSubscription.mockResolvedValue({
    stripe_subscription_id: 'sub_1', status: 'active', plan_id: 2, current_period_end: PERIOD_END - 5, amount: '79', currency: 'usd',
  });
  repo.updateSubscriptionStatus.mockResolvedValue(undefined);
  repo.updateUserStripeStatus.mockResolvedValue(undefined);
  repo.getUserRow.mockResolvedValue({ id: 7, email: 'a@example.com', name: 'Asha' });
  repo.getPlanById.mockResolvedValue(null);
  repo.insertCancellation.mockResolvedValue(undefined);
  stripeCancel.mockResolvedValue({ items: { data: [{ current_period_end: PERIOD_END, price: { id: 'price_x', unit_amount: 7900 } }] } });
  stripeReactivate.mockResolvedValue(undefined);
  cancelRequested.mockResolvedValue(undefined);
  reactivated.mockResolvedValue(undefined);
});

describe('in-app cancel → lifecycle flow 4', () => {
  it('passes the end of the paid period as cancel_date for a cancel at period end', async () => {
    await subscriptionService.cancelSubscription('7', 'esf_db_x', true, 'Too expensive');
    expect(repo.updateUserStripeStatus).toHaveBeenCalledWith('7', 'canceling');
    expect(cancelRequested).toHaveBeenCalledWith('7', PERIOD_END);
  });

  it('passes "now" for an immediate cancel', async () => {
    const before = Math.floor(Date.now() / 1000);
    await subscriptionService.cancelSubscription('7', 'esf_db_x', false);
    const date = cancelRequested.mock.calls[0]?.[1] as number;
    expect(date).toBeGreaterThanOrEqual(before);
    expect(date).toBeLessThanOrEqual(before + 5);
  });

  it('falls back to the stored period end when Stripe returns none', async () => {
    stripeCancel.mockResolvedValue({ items: { data: [] } });
    await subscriptionService.cancelSubscription('7', 'esf_db_x', true);
    expect(cancelRequested).toHaveBeenCalledWith('7', PERIOD_END - 5);
  });

  it('reactivation ends flow 4', async () => {
    repo.getSubscription.mockResolvedValue({ stripe_subscription_id: 'sub_1', status: 'active' });
    await subscriptionService.reactivateSubscription('7', 'esf_db_x');
    expect(repo.updateUserStripeStatus).toHaveBeenCalledWith('7', 'active');
    expect(reactivated).toHaveBeenCalledWith('7');
  });
});

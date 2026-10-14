/**
 * Admin-granted ESF Pro plan (Manage Users → Actions → Convert to Pro plan).
 *
 * THE RULES THESE PIN. The customer pays eStore Factory directly, so once converted:
 * Stripe must never charge them again (every live Stripe subscription is cancelled, and
 * if that fails nothing changes at all), and nothing Stripe says afterwards — including
 * the subscription.deleted the cancellation itself triggers — may overwrite the plan.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
const getUserRow = vi.fn();
const setManagedPlanAt = vi.fn(async (_id: string, at: number | null) => { calls.push(`flag:${at === null ? 'null' : 'set'}`); });
const setSubscriptionRowStatus = vi.fn(async (_db: string, id: string, status: string) => { calls.push(`row:${id}:${status}`); });
const updateUserStripeStatus = vi.fn(async (_id: string, status: string) => { calls.push(`status:${status}`); });
const isManagedPlanCustomer = vi.fn();
const upsertSubscription = vi.fn();
const listSubscriptions = vi.fn();
const cancelSubscription = vi.fn(async (id: string) => { calls.push(`stripe-cancel:${id}`); return {}; });
const verifyWebhook = vi.fn();
const getSubscription = vi.fn(async () => null as unknown);

vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: {
    listSubscriptions,
    cancelSubscription,
    verifyWebhook,
    getPrice: vi.fn(async () => { throw new Error('offline'); }),
    getProduct: vi.fn(async () => { throw new Error('offline'); }),
  },
}));

vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: {
    getUserRow,
    setManagedPlanAt,
    setSubscriptionRowStatus,
    updateUserStripeStatus,
    isManagedPlanCustomer,
    upsertSubscription,
    setUserPausedUntil: vi.fn(),
    getSubscription,
    updateSubscriptionStatus: vi.fn(),
    insertCancellation: vi.fn(),
    hasCancellationRecord: vi.fn(async () => true),
    getPlanById: vi.fn(async () => null),
    getUserStripeInfo: vi.fn(async () => null),
    upsertPlanByStripePrice: vi.fn(),
    deactivatePlansNotIn: vi.fn(),
    getPlanByStripePrice: vi.fn(async () => null),
    upsertUsage: vi.fn(),
  },
}));

vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getStripeCollectCard: vi.fn(async () => true) },
}));
vi.mock('../../repositories/user-setting.repository.js', () => ({ userSettingRepository: {} }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() }, db: {} }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add: vi.fn() } }));
vi.mock('../../services/mail.service.js', () => ({}));
vi.mock('../../services/auth.service.js', () => ({ toPublic: (u: unknown) => u }));
vi.mock('../../lib/tenant-connection.js', () => ({ getTenantConnectionState: vi.fn() }));
vi.mock('../../services/event-seeder.service.js', () => ({
  eventSeederService: { reconcileFetchState: vi.fn(async () => undefined) },
}));
vi.mock('../../services/lifecycle-activation.service.js', () => ({ lifecycleActivationService: {} }));
vi.mock('../../services/lifecycle-cancel.service.js', () => ({
  lifecycleCancelService: { cancelRequested: vi.fn() },
}));

const { subscriptionService } = await import('../../services/subscription.service.js');

const SELLER = {
  id: 593, user_type: 3, parent: 0, deleted_at: null, managed_plan_at: null,
  stripe_id: 'cus_jack', db_name: 'esf_db_jack',
};

describe('grantManagedPlan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    getUserRow.mockResolvedValue({ ...SELLER });
    listSubscriptions.mockResolvedValue([
      { id: 'sub_trial', status: 'trialing' },
      { id: 'sub_old', status: 'canceled' },
    ]);
  });

  it('latches the flag before cancelling Stripe, cancels only live subscriptions, then goes active', async () => {
    await subscriptionService.grantManagedPlan('593');
    expect(calls.indexOf('flag:set')).toBeLessThan(calls.indexOf('stripe-cancel:sub_trial'));
    expect(cancelSubscription).toHaveBeenCalledTimes(1);
    expect(cancelSubscription).toHaveBeenCalledWith('sub_trial', false);
    expect(calls).toContain('row:sub_trial:canceled');
    expect(calls).toContain('status:active');
  });

  it('changes nothing when Stripe refuses the cancellation', async () => {
    cancelSubscription.mockRejectedValueOnce(new Error('stripe down'));
    await expect(subscriptionService.grantManagedPlan('593')).rejects.toThrow('Pro plan was not applied');
    expect(calls).toEqual(['flag:set', 'flag:null']);
    expect(updateUserStripeStatus).not.toHaveBeenCalled();
  });

  it('refuses a paying customer — the admin cancels it first', async () => {
    for (const stripe_status of ['active', 'past_due', 'canceling']) {
      getUserRow.mockResolvedValueOnce({ ...SELLER, stripe_status });
      await expect(subscriptionService.grantManagedPlan('593')).rejects.toThrow('Cancel their subscription first');
    }
    expect(setManagedPlanAt).not.toHaveBeenCalled();
  });

  it('converts a trial directly, cancelling the Stripe trial', async () => {
    getUserRow.mockResolvedValueOnce({ ...SELLER, stripe_status: 'trialing' });
    listSubscriptions.mockResolvedValueOnce([{ id: 'sub_trial', status: 'trialing' }]);
    await subscriptionService.grantManagedPlan('593');
    expect(cancelSubscription).toHaveBeenCalledWith('sub_trial', false);
    expect(calls).toContain('status:active');
  });

  it('converts a paused account, cancelling the paused Stripe subscription', async () => {
    getUserRow.mockResolvedValueOnce({ ...SELLER, stripe_status: 'paused' });
    listSubscriptions.mockResolvedValueOnce([{ id: 'sub_paused', status: 'paused' }]);
    await subscriptionService.grantManagedPlan('593');
    expect(cancelSubscription).toHaveBeenCalledWith('sub_paused', false);
    expect(calls).toContain('status:active');
  });

  it('refuses agencies and agency-managed clients', async () => {
    getUserRow.mockResolvedValueOnce({ ...SELLER, user_type: 2 });
    await expect(subscriptionService.grantManagedPlan('593')).rejects.toThrow('Only seller and organization');
    getUserRow.mockResolvedValueOnce({ ...SELLER, parent: 12 });
    await expect(subscriptionService.grantManagedPlan('593')).rejects.toThrow('managed by an agency');
    expect(setManagedPlanAt).not.toHaveBeenCalled();
  });

  it('is a no-op for an account already on the plan', async () => {
    getUserRow.mockResolvedValueOnce({ ...SELLER, managed_plan_at: 1_800_000_000 });
    await subscriptionService.grantManagedPlan('593');
    expect(calls).toEqual([]);
  });
});

describe('revokeManagedPlan', () => {
  beforeEach(() => { vi.clearAllMocks(); calls.length = 0; });

  it('ends the managed row, marks the account cancelled and clears the flag', async () => {
    getUserRow.mockResolvedValue({ ...SELLER, managed_plan_at: 1_800_000_000 });
    await subscriptionService.revokeManagedPlan('593');
    expect(calls).toEqual(['row:managed_pro_593:canceled', 'status:canceled', 'flag:null']);
  });
});

describe('Stripe webhooks for a converted account', () => {
  it('are ignored, so the cancellation the grant triggers cannot undo it', async () => {
    vi.clearAllMocks();
    verifyWebhook.mockReturnValue({
      id: 'evt_1', type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_trial', customer: 'cus_jack', items: { data: [] } } },
    });
    isManagedPlanCustomer.mockResolvedValue(true);
    await subscriptionService.handleWebhook(Buffer.from(''), 'sig');
    expect(isManagedPlanCustomer).toHaveBeenCalledWith('cus_jack');
    expect(updateUserStripeStatus).not.toHaveBeenCalled();
    expect(upsertSubscription).not.toHaveBeenCalled();
  });
});

describe('adminCancelSubscription', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    calls.length = 0;
    getSubscription.mockResolvedValue({
      id: 1, plan_id: 0, status: 'active', stripe_subscription_id: 'sub_paid',
      current_period_end: 1_900_000_000, cancel_at_period_end: 0,
    });
  });

  it('cancels a paid plan at the end of the billing period', async () => {
    getUserRow.mockResolvedValue({ ...SELLER, stripe_status: 'active' });
    await subscriptionService.adminCancelSubscription('593', 'period_end');
    expect(cancelSubscription).toHaveBeenCalledWith('sub_paid', true);
    expect(calls).toContain('status:canceling');
  });

  it('cancels a paid plan immediately', async () => {
    getUserRow.mockResolvedValue({ ...SELLER, stripe_status: 'active' });
    await subscriptionService.adminCancelSubscription('593', 'now');
    expect(cancelSubscription).toHaveBeenCalledWith('sub_paid', false);
    expect(calls).toContain('status:inactive');
  });

  it('ends an ESF Pro plan now, and refuses "end of period" for it', async () => {
    getUserRow.mockResolvedValue({ ...SELLER, stripe_status: 'active', managed_plan_at: 1_800_000_000 });
    await expect(subscriptionService.adminCancelSubscription('593', 'period_end')).rejects.toThrow('no billing period');
    await subscriptionService.adminCancelSubscription('593', 'now');
    expect(calls).toEqual(['row:managed_pro_593:canceled', 'status:canceled', 'flag:null']);
    expect(cancelSubscription).not.toHaveBeenCalled();
  });

  it('refuses an account with no live plan, and a second end-of-period cancel', async () => {
    getUserRow.mockResolvedValueOnce({ ...SELLER, stripe_status: 'paused' });
    await expect(subscriptionService.adminCancelSubscription('593', 'now')).rejects.toThrow('no live subscription');
    getUserRow.mockResolvedValueOnce({ ...SELLER, stripe_status: 'canceling' });
    await expect(subscriptionService.adminCancelSubscription('593', 'period_end')).rejects.toThrow('already set to end');
    expect(cancelSubscription).not.toHaveBeenCalled();
  });
});

/**
 * Customer-requested pause (offered in place of cancelling).
 *
 * Built on Stripe `pause_collection`, NOT on stripe_status = 'paused': that status
 * already means "trial ended without a card" and locks the account, while a pause
 * must keep read access and report syncing. These tests pin that the pause never
 * touches stripe_status or the cancellation machinery.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = 1_800_000_000;
const DAY = 86_400;

const pauseCollection = vi.fn();
const clearPauseCollection = vi.fn(async () => ({}));
const cancelStripeSubscription = vi.fn();
const updateSubscription = vi.fn();
const getSubscription = vi.fn();
const getUserRow = vi.fn();
const countPausesSince = vi.fn();
const setUserPausedUntil = vi.fn();
const insertPause = vi.fn();
const markLatestPauseResumed = vi.fn();
const updateUserStripeStatus = vi.fn();
const insertCancellation = vi.fn();
const cancelRequested = vi.fn();
const sendSubscriptionPausedNotification = vi.fn(async () => undefined);

vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: {
    pauseCollection,
    clearPauseCollection,
    cancelSubscription: cancelStripeSubscription,
    updateSubscription,
    getPrice: vi.fn(async () => { throw new Error('offline'); }),
    getProduct: vi.fn(async () => { throw new Error('offline'); }),
  },
}));

vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: {
    getSubscription,
    getUserRow,
    countPausesSince,
    setUserPausedUntil,
    insertPause,
    markLatestPauseResumed,
    updateUserStripeStatus,
    insertCancellation,
    getPlanById: vi.fn(async () => null),
    getUserStripeInfo: vi.fn(async () => ({ stripe_id: 'cus_1', stripe_status: 'active' })),
    updateSubscriptionStatus: vi.fn(),
    upsertSubscription: vi.fn(),
    upsertPlanByStripePrice: vi.fn(),
    deactivatePlansNotIn: vi.fn(),
    getPlanByStripePrice: vi.fn(async () => null),
    upsertUsage: vi.fn(),
  },
}));

vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getStripeCollectCard: vi.fn(async () => true) },
}));
vi.mock('../../repositories/user-setting.repository.js', () => ({
  userSettingRepository: { countActiveAdvertisingMarketplaces: vi.fn(async () => 1) },
}));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() }, db: {} }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add: vi.fn() } }));
vi.mock('../../services/mail.service.js', () => ({
  sendSubscriptionCancelledNotification: vi.fn(async () => undefined),
  sendSubscriptionPausedNotification,
  sendAccountAtRiskNotification: vi.fn(),
  sendCardConnectedNotification: vi.fn(),
}));
vi.mock('../../services/auth.service.js', () => ({ toPublic: (u: unknown) => u }));
vi.mock('../../lib/tenant-connection.js', () => ({ getTenantConnectionState: vi.fn() }));
vi.mock('../../services/event-seeder.service.js', () => ({ eventSeederService: {} }));
vi.mock('../../services/lifecycle-activation.service.js', () => ({ lifecycleActivationService: {} }));
vi.mock('../../services/lifecycle-cancel.service.js', () => ({
  lifecycleCancelService: { cancelRequested, reactivated: vi.fn() },
}));

const { subscriptionService, getPauseEligibility } = await import('../../services/subscription.service.js');

type Sub = {
  id: number;
  plan_id: number;
  status: string;
  billing_interval: string;
  cancel_at_period_end: boolean;
  stripe_subscription_id: string;
  current_period_end: number;
};
const monthly = (over: Partial<Sub> = {}): Sub => ({
  id: 1,
  plan_id: 2,
  status: 'active',
  billing_interval: 'month',
  cancel_at_period_end: false,
  stripe_subscription_id: 'sub_1',
  current_period_end: NOW + 10 * DAY,
  ...over,
});

const eligibility = (sub: Sub | null, pausesInWindow = 0, pausedUntil: number | null = null) =>
  getPauseEligibility({ sub: sub as never, pausesInWindow, pausedUntil, now: NOW });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(NOW * 1000);
  getSubscription.mockResolvedValue(monthly());
  getUserRow.mockResolvedValue({ id: 1, name: 'Asha', email: 'a@b.com', subscription_paused_until: null });
  countPausesSince.mockResolvedValue(0);
  pauseCollection.mockImplementation(async (_id: string, resumesAt: number) => ({
    pause_collection: { behavior: 'void', resumes_at: resumesAt },
  }));
});
afterEach(() => vi.useRealTimers());

describe('getPauseEligibility', () => {
  it('lets an active monthly subscriber pause, with all three pauses left', () => {
    expect(eligibility(monthly())).toEqual({ paused_until: null, can_pause: true, pauses_remaining: 3, reason: null });
  });

  it.each([
    ['yearly plan', monthly({ billing_interval: 'year' }), 'not_monthly'],
    ['trialing', monthly({ status: 'trialing' }), 'not_paid'],
    ['past due', monthly({ status: 'past_due' }), 'not_paid'],
    ['no-card trial pause', monthly({ status: 'paused' }), 'not_paid'],
    ['cancellation scheduled', monthly({ cancel_at_period_end: true }), 'not_paid'],
    ['agency-managed', monthly({ stripe_subscription_id: 'managed_pro_1' }), 'managed'],
  ])('refuses a %s subscription', (_label, sub, reason) => {
    expect(eligibility(sub)).toMatchObject({ can_pause: false, reason });
  });

  it('refuses without a subscription', () => {
    expect(eligibility(null)).toMatchObject({ can_pause: false, reason: 'no_subscription' });
  });

  it('refuses while already paused, and reports when the pause ends', () => {
    expect(eligibility(monthly(), 1, NOW + DAY)).toMatchObject({
      can_pause: false, reason: 'already_paused', paused_until: NOW + DAY,
    });
  });

  it('treats a pause whose end has passed as over', () => {
    expect(eligibility(monthly(), 1, NOW - 1)).toMatchObject({ can_pause: true, paused_until: null });
  });

  it('refuses a fourth pause inside the window', () => {
    expect(eligibility(monthly(), 3)).toMatchObject({ can_pause: false, reason: 'limit_reached', pauses_remaining: 0 });
  });
});

describe('pauseSubscription', () => {
  it('pauses collection at Stripe until now + days, and records it', async () => {
    const result = await subscriptionService.pauseSubscription('1', 'esf_db_test', 60, 'Too expensive');

    expect(pauseCollection).toHaveBeenCalledWith('sub_1', NOW + 60 * DAY);
    expect(setUserPausedUntil).toHaveBeenCalledWith('1', NOW + 60 * DAY);
    expect(insertPause).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 1, duration_days: 60, reason: 'Too expensive', paused_at: NOW, resumes_at: NOW + 60 * DAY,
    }));
    expect(result.paused_until).toBe(NOW + 60 * DAY);
  });

  it('counts pauses over the trailing 365 days', async () => {
    await subscriptionService.pauseSubscription('1', 'esf_db_test', 30);
    expect(countPausesSince).toHaveBeenCalledWith('1', NOW - 365 * DAY);
  });

  it('is not a cancellation: no cancel record, no cancel emails, stripe_status untouched', async () => {
    await subscriptionService.pauseSubscription('1', 'esf_db_test', 30);
    expect(insertCancellation).not.toHaveBeenCalled();
    expect(cancelRequested).not.toHaveBeenCalled();
    expect(updateUserStripeStatus).not.toHaveBeenCalled();
  });

  it('tells the team', async () => {
    await subscriptionService.pauseSubscription('1', 'esf_db_test', 90, 'Temporary pause');
    await vi.waitFor(() => expect(sendSubscriptionPausedNotification).toHaveBeenCalled());
    expect(sendSubscriptionPausedNotification).toHaveBeenCalledWith(expect.objectContaining({
      durationDays: 90, resumesAt: NOW + 90 * DAY, reason: 'Temporary pause', pauseNumber: 1,
    }));
  });

  it.each([0, 15, 45, 120, Number.NaN])('rejects a %s-day pause', async (days) => {
    await expect(subscriptionService.pauseSubscription('1', 'esf_db_test', days)).rejects.toMatchObject({ statusCode: 400 });
    expect(pauseCollection).not.toHaveBeenCalled();
  });

  it('rejects a fourth pause in 12 months with a machine-readable code', async () => {
    countPausesSince.mockResolvedValue(3);
    await expect(subscriptionService.pauseSubscription('1', 'esf_db_test', 30))
      .rejects.toMatchObject({ statusCode: 400, code: 'PAUSE_LIMIT_REACHED' });
    expect(pauseCollection).not.toHaveBeenCalled();
  });

  it('rejects a yearly subscription', async () => {
    getSubscription.mockResolvedValue(monthly({ billing_interval: 'year' }));
    await expect(subscriptionService.pauseSubscription('1', 'esf_db_test', 30))
      .rejects.toMatchObject({ code: 'PAUSE_NOT_MONTHLY' });
  });
});

describe('resumePausedSubscription', () => {
  it('clears the Stripe pause, the column, and stamps the pause as ended early', async () => {
    await subscriptionService.resumePausedSubscription('1', 'esf_db_test');
    expect(clearPauseCollection).toHaveBeenCalledWith('sub_1');
    expect(setUserPausedUntil).toHaveBeenCalledWith('1', null);
    expect(markLatestPauseResumed).toHaveBeenCalledWith('1', NOW);
  });
});

describe('cancelling while paused', () => {
  it('lifts the pause before cancelling', async () => {
    getUserRow.mockResolvedValue({ id: 1, subscription_paused_until: NOW + 10 * DAY });
    cancelStripeSubscription.mockResolvedValue({ items: { data: [] } });

    await subscriptionService.cancelSubscription('1', 'esf_db_test', true, 'Too expensive');

    expect(clearPauseCollection).toHaveBeenCalledWith('sub_1');
    expect(clearPauseCollection.mock.invocationCallOrder[0])
      .toBeLessThan(cancelStripeSubscription.mock.invocationCallOrder[0]!);
  });

  it('leaves an unpaused subscription alone', async () => {
    cancelStripeSubscription.mockResolvedValue({ items: { data: [] } });
    await subscriptionService.cancelSubscription('1', 'esf_db_test', true, 'Too expensive');
    expect(clearPauseCollection).not.toHaveBeenCalled();
  });
});

describe('syncing from Stripe', () => {
  // changePlan is the one public path that runs syncSubscriptionFromStripe without a webhook.
  const stripeSub = (pause_collection: unknown) => ({
    id: 'sub_1',
    customer: 'cus_1',
    status: 'active',
    cancel_at_period_end: false,
    currency: 'usd',
    pause_collection,
    items: { data: [{ price: { id: 'price_growth_m', recurring: { interval: 'month' } } }] },
  });

  beforeEach(() => {
    vi.stubEnv('STRIPE_GROWTH_PRICE_ID', 'price_growth_m');
    vi.stubEnv('STRIPE_GROWTH_PRODUCT_ID', 'prod_growth');
  });
  afterEach(() => vi.unstubAllEnvs());

  it('mirrors a pause_collection end date into the user row', async () => {
    updateSubscription.mockResolvedValue(stripeSub({ behavior: 'void', resumes_at: NOW + 5 * DAY }));
    await subscriptionService.changePlan('1', 'esf_db_test', { new_plan_id: 'price_growth_m' });
    expect(setUserPausedUntil).toHaveBeenCalledWith('1', NOW + 5 * DAY);
  });

  it('clears it once Stripe has lifted the pause', async () => {
    updateSubscription.mockResolvedValue(stripeSub(null));
    await subscriptionService.changePlan('1', 'esf_db_test', { new_plan_id: 'price_growth_m' });
    expect(setUserPausedUntil).toHaveBeenCalledWith('1', null);
  });
});

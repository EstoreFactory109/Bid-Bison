/**
 * Yearly billing through the real subscription service.
 *
 * Checkout: the trial length must follow the chosen price's interval (60 days
 * yearly, 14 monthly) while no-card mode keeps overriding both with 90.
 *
 * Change plan: switching interval resets Stripe's billing anchor, so it must
 * always prorate. The client sends `prorate: false`, which without this rule
 * would charge the full new price with no credit for unused time.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createCheckoutSession = vi.fn(async () => ({ id: 'cs_1', url: 'https://checkout' }));
const updateSubscription = vi.fn();
const getUserRow = vi.fn();
const getSubscription = vi.fn();
const getStripeCollectCard = vi.fn();

vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: {
    createCheckoutSession,
    updateSubscription,
    getPrice: vi.fn(async () => { throw new Error('offline'); }),
    getProduct: vi.fn(async () => { throw new Error('offline'); }),
  },
}));

vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: {
    getUserRow,
    getSubscription,
    // Checkout's double-subscription guard reads through readSubscription.
    readSubscription: vi.fn(async (...a: unknown[]) => ({ record: await getSubscription(...a), readFailed: false })),
    getUserStripeInfo: vi.fn(async () => ({ stripe_id: 'cus_1', stripe_status: 'active' })),
    updateUserStripeInfo: vi.fn(),
    updateUserStripeStatus: vi.fn(),
    setUserPausedUntil: vi.fn(),
    upsertSubscription: vi.fn(),
    upsertPlanByStripePrice: vi.fn(),
    deactivatePlansNotIn: vi.fn(),
    getPlanByStripePrice: vi.fn(async () => null),
    upsertUsage: vi.fn(),
  },
}));

vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: { getStripeCollectCard },
}));
vi.mock('../../repositories/user-setting.repository.js', () => ({
  userSettingRepository: { countActiveAdvertisingMarketplaces: vi.fn(async () => 1) },
}));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() }, db: {} }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add: vi.fn() } }));
vi.mock('../../services/mail.service.js', () => ({
  sendSubscriptionCancelledNotification: vi.fn(),
  sendAccountAtRiskNotification: vi.fn(),
  sendCardConnectedNotification: vi.fn(),
}));
vi.mock('../../services/auth.service.js', () => ({ toPublic: (u: unknown) => u }));
vi.mock('../../lib/tenant-connection.js', () => ({ getTenantConnectionState: vi.fn() }));
vi.mock('../../services/event-seeder.service.js', () => ({ eventSeederService: {} }));
vi.mock('../../services/lifecycle-activation.service.js', () => ({ lifecycleActivationService: {} }));
vi.mock('../../services/lifecycle-cancel.service.js', () => ({ lifecycleCancelService: {} }));

const { subscriptionService } = await import('../../services/subscription.service.js');

const lastCheckoutArgs = (): Record<string, unknown> =>
  (createCheckoutSession.mock.calls.at(-1) as unknown as [Record<string, unknown>])[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('STRIPE_GROWTH_PRICE_ID', 'price_growth_m');
  vi.stubEnv('STRIPE_GROWTH_PRODUCT_ID', 'prod_growth');
  vi.stubEnv('STRIPE_GROWTH_YEARLY_PRICE_ID', 'price_growth_y');
  getUserRow.mockResolvedValue({ id: 1, db_name: 'esf_db_test' });
  getStripeCollectCard.mockResolvedValue(true);
  updateSubscription.mockResolvedValue({
    id: 'sub_1',
    customer: 'cus_1',
    status: 'trialing',
    cancel_at_period_end: false,
    currency: 'usd',
    items: { data: [{ price: { id: 'price_growth_y', recurring: { interval: 'year' } } }] },
  });
});
afterEach(() => vi.unstubAllEnvs());

describe('checkout with a yearly price', () => {
  beforeEach(() => getSubscription.mockResolvedValue(null));

  it('starts a 60-day card-collected trial', async () => {
    await subscriptionService.createCheckoutSession('1', 'a@b.com', 'A', 'price_growth_y', 's', 'c');
    expect(lastCheckoutArgs()).toMatchObject({ priceId: 'price_growth_y', trialPeriodDays: 60, collectCard: true });
  });

  it('keeps the monthly trial at 14 days', async () => {
    await subscriptionService.createCheckoutSession('1', 'a@b.com', 'A', 'price_growth_m', 's', 'c');
    expect(lastCheckoutArgs()).toMatchObject({ trialPeriodDays: 14 });
  });

  it('uses the 90-day no-card trial when cards are not collected', async () => {
    getStripeCollectCard.mockResolvedValue(false);
    await subscriptionService.createCheckoutSession('1', 'a@b.com', 'A', 'price_growth_y', 's', 'c');
    expect(lastCheckoutArgs()).toMatchObject({ trialPeriodDays: 90, collectCard: false });
  });
});

describe('changePlan across intervals', () => {
  const liveSub = (billing_interval: string) => ({
    id: 1,
    status: 'active',
    plan_id: 2,
    stripe_subscription_id: 'sub_1',
    billing_interval,
  });

  it('forces proration when switching monthly → yearly, even if the client asks not to', async () => {
    getSubscription.mockResolvedValue(liveSub('month'));
    await subscriptionService.changePlan('1', 'esf_db_test', { new_plan_id: 'price_growth_y', prorate: false });
    expect(updateSubscription).toHaveBeenCalledWith('sub_1', 'price_growth_y', true);
  });

  it('forces proration when switching yearly → monthly', async () => {
    getSubscription.mockResolvedValue(liveSub('year'));
    await subscriptionService.changePlan('1', 'esf_db_test', { new_plan_id: 'price_growth_m', prorate: false });
    expect(updateSubscription).toHaveBeenCalledWith('sub_1', 'price_growth_m', true);
  });

  it('still honours prorate:false for a same-interval change', async () => {
    getSubscription.mockResolvedValue(liveSub('year'));
    await subscriptionService.changePlan('1', 'esf_db_test', { new_plan_id: 'price_growth_y', prorate: false });
    expect(updateSubscription).toHaveBeenCalledWith('sub_1', 'price_growth_y', false);
  });
});

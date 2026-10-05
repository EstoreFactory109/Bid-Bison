/**
 * Tests for the account facts the flows decide on. The rule that matters most:
 * "could not tell" (null) is never collapsed into "no", because "no card" and
 * "no automation" are what trigger a nudge.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const hasPaymentMethodOrUnknown = vi.fn();
const getSubscription = vi.fn();
const getFormattedPlans = vi.fn();
const getExchangeRates = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }),
}));
vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: { hasPaymentMethodOrUnknown: (...a: unknown[]) => hasPaymentMethodOrUnknown(...a) },
}));
vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: { getSubscription: (...a: unknown[]) => getSubscription(...a) },
}));
vi.mock('../../lib/stripe-plans.js', () => ({
  DEFAULT_TRIAL_PLAN_KEY: 'starter',
  getFormattedPlans: (...a: unknown[]) => getFormattedPlans(...a),
}));
vi.mock('../../lib/exchange-rate.client.js', () => ({
  getExchangeRates: (...a: unknown[]) => getExchangeRates(...a),
}));

const account = await import('../../services/lifecycle-account.service.js');

beforeEach(() => {
  query.mockResolvedValue([[]]);
  hasPaymentMethodOrUnknown.mockResolvedValue(false);
  getSubscription.mockResolvedValue(null);
  getFormattedPlans.mockResolvedValue([{ key: 'starter', price: 49, billing_interval: 'month', currency: 'usd' }]);
  getExchangeRates.mockResolvedValue({ USD: 1, GBP: 0.8, INR: 83 });
});

describe('isLifecycleAccount', () => {
  it('is true only for self-serve sellers and organisations', () => {
    expect(account.isLifecycleAccount({ user_type: 3, parent: 0, deleted_at: null })).toBe(true);
    expect(account.isLifecycleAccount({ user_type: 4, parent: 0, deleted_at: null })).toBe(true);
    expect(account.isLifecycleAccount({ user_type: 3, parent: 12, deleted_at: null })).toBe(false); // agency-managed
    expect(account.isLifecycleAccount({ user_type: 2, parent: 0, deleted_at: null })).toBe(false);  // agency
    expect(account.isLifecycleAccount({ user_type: 1, parent: 0, deleted_at: null })).toBe(false);  // admin
    expect(account.isLifecycleAccount({ user_type: 3, parent: 0, deleted_at: 1 })).toBe(false);
  });
});

describe('isActivated — card on file AND automation on', () => {
  const user = { stripe_id: 'cus_1', db_name: 'esf_db_x' };

  it('is false without a Stripe customer, without asking anyone', async () => {
    expect(await account.isActivated({ stripe_id: null, db_name: 'esf_db_x' })).toBe(false);
    expect(hasPaymentMethodOrUnknown).not.toHaveBeenCalled();
  });

  it('is true with a card and Autopilot in auto mode', async () => {
    hasPaymentMethodOrUnknown.mockResolvedValue(true);
    query.mockImplementation(async (sql: string) => [sql.includes('autopilot_settings') ? [{ 1: 1 }] : []]);
    expect(await account.isActivated(user)).toBe(true);
  });

  it('counts an active scheduled rule or strategy as automation, when Autopilot is off', async () => {
    hasPaymentMethodOrUnknown.mockResolvedValue(true);
    query.mockImplementation(async (sql: string) => [sql.includes('master_rule_data') ? [{ 1: 1 }] : []]);
    expect(await account.isActivated(user)).toBe(true);
  });

  it('is false with a card but nothing switched on', async () => {
    hasPaymentMethodOrUnknown.mockResolvedValue(true);
    expect(await account.isActivated(user)).toBe(false);
  });

  it('is unknown — not false — when Stripe or the tenant DB cannot answer', async () => {
    hasPaymentMethodOrUnknown.mockResolvedValue(null);
    query.mockResolvedValue([[{ 1: 1 }]]);
    expect(await account.isActivated(user)).toBeNull();

    hasPaymentMethodOrUnknown.mockResolvedValue(true);
    query.mockRejectedValue(new Error('pool closed'));
    expect(await account.isActivated(user)).toBeNull();
  });

  it('treats a tenant without the Autopilot table as Autopilot off, not as unknown', async () => {
    hasPaymentMethodOrUnknown.mockResolvedValue(true);
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('autopilot_settings')) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
      return [[{ 1: 1 }]];
    });
    expect(await account.isActivated(user)).toBe(true);
  });
});

describe('targetAcos', () => {
  it('prefers Autopilot, then the newest active AI strategy, then the default (30%, or as configured)', async () => {
    query.mockImplementation(async (sql: string) => [sql.includes('autopilot_settings') ? [{ target_acos: 28 }] : []]);
    expect(await account.targetAcos('esf_db_x', 'M')).toBe(28);

    query.mockImplementation(async (sql: string) =>
      [sql.includes('master_rule_data') ? [{ description: 'not json' }, { description: '{"target_acos":35}' }] : []]);
    expect(await account.targetAcos('esf_db_x', 'M')).toBe(35);

    query.mockResolvedValue([[]]);
    expect(await account.targetAcos('esf_db_x', 'M')).toBe(30);
    vi.stubEnv('LIFECYCLE_DEFAULT_TARGET_ACOS', '25');
    expect(await account.targetAcos('esf_db_x', 'M')).toBe(25);
  });
});

describe('planMonthlyPrice', () => {
  it('uses the user\'s own subscription, monthly-equivalent', async () => {
    getSubscription.mockResolvedValue({ amount: '948.00', billing_interval: 'year', currency: 'usd' });
    expect(await account.planMonthlyPrice({ id: 7, db_name: 'esf_db_x' }, 'USD')).toBe(79);
  });

  it('falls back to the trial tier, converted into the marketplace currency', async () => {
    expect(await account.planMonthlyPrice({ id: 7, db_name: 'esf_db_x' }, 'GBP')).toBeCloseTo(39.2);
    expect(await account.planMonthlyPrice({ id: 7, db_name: 'esf_db_x' }, 'USD')).toBe(49);
  });

  it('is unknown when there is no rate for the currency', async () => {
    expect(await account.planMonthlyPrice({ id: 7, db_name: 'esf_db_x' }, 'SEK')).toBeNull();
  });
});

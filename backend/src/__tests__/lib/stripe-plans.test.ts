/**
 * The plan registry carries two prices per tier: monthly and (optionally) yearly.
 * Both must resolve to the same tier, or checkout rejects the yearly price and the
 * billing page labels yearly subscribers as being on a retired plan.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/stripe.client.js', () => ({ stripeClient: {} }));
vi.mock('../../repositories/subscription.repository.js', () => ({ subscriptionRepository: {} }));

const plans = await import('../../lib/stripe-plans.js');

const TIERS = ['STARTER', 'GROWTH', 'SCALE', 'UNLIMITED'] as const;

function setEnv(withYearly: readonly string[] = TIERS): void {
  for (const tier of TIERS) {
    vi.stubEnv(`STRIPE_${tier}_PRICE_ID`, `price_${tier.toLowerCase()}_m`);
    vi.stubEnv(`STRIPE_${tier}_PRODUCT_ID`, `prod_${tier.toLowerCase()}`);
    vi.stubEnv(
      `STRIPE_${tier}_YEARLY_PRICE_ID`,
      withYearly.includes(tier) ? `price_${tier.toLowerCase()}_y` : '',
    );
  }
  vi.stubEnv('STRIPE_LEGACY_PRICE_IDS', '');
}

beforeEach(() => setEnv());
afterEach(() => vi.unstubAllEnvs());

describe('yearly prices in the registry', () => {
  it('emits a monthly and a yearly plan per tier', () => {
    const all = plans.getEnvPlans();
    expect(all).toHaveLength(8);
    expect(all.filter((p) => p.interval === 'year')).toHaveLength(4);
  });

  it('puts the yearly price on the same Product and tier as the monthly one', () => {
    const yearly = plans.getEnvPlanByPriceId('price_growth_y');
    expect(yearly).toMatchObject({ key: 'growth', productId: 'prod_growth', interval: 'year', maxMarketplaces: 2 });
  });

  it('resolves a yearly price to its tier, not to the legacy fallback', () => {
    expect(plans.resolvePlanKeyByPriceId('price_scale_y')).toBe('scale');
    expect(plans.isEnvPlanPrice('price_scale_y')).toBe(true);
  });

  it('gives yearly a 60-day trial and monthly 14', () => {
    expect(plans.getEnvPlanByPriceId('price_starter_y')?.trialPeriodDays).toBe(60);
    expect(plans.getEnvPlanByPriceId('price_starter_m')?.trialPeriodDays).toBe(14);
  });

  it('lets no-card mode override the yearly trial with 90 days', () => {
    expect(plans.effectiveTrialDays(true, plans.YEARLY_TRIAL_PERIOD_DAYS)).toBe(60);
    expect(plans.effectiveTrialDays(false, plans.YEARLY_TRIAL_PERIOD_DAYS)).toBe(90);
  });

  it('defaults getEnvPlanByKey to monthly, so signup trials and managed clients stay monthly', () => {
    expect(plans.getEnvPlanByKey('starter')?.priceId).toBe('price_starter_m');
    expect(plans.getEnvPlanByKey('unlimited')?.interval).toBe('month');
    expect(plans.getEnvPlanByKey('starter', 'year')?.priceId).toBe('price_starter_y');
  });

  it('drops only the yearly entry of a tier whose yearly price is unset', () => {
    setEnv(['STARTER', 'GROWTH']);
    const all = plans.getEnvPlans();
    expect(all).toHaveLength(6);
    expect(plans.getEnvPlanByKey('scale', 'year')).toBeNull();
    expect(plans.getEnvPlanByKey('scale')).not.toBeNull();
  });
});

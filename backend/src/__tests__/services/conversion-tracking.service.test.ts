/**
 * The once-per-user and who-counts rules for server-side conversion events.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const findById = vi.fn();
const claimTrackedFlag = vi.fn();
const sendMetaEvent = vi.fn();
let enabled = true;

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findById: (...a: unknown[]) => findById(...a),
    claimTrackedFlag: (...a: unknown[]) => claimTrackedFlag(...a),
  },
}));
vi.mock('../../lib/meta-capi.js', () => ({
  isMetaCapiEnabled: () => enabled,
  sendMetaEvent: (...a: unknown[]) => sendMetaEvent(...a),
}));
vi.mock('../../lib/stripe-plans.js', () => ({
  resolvePlanKeyByPriceId: (id: string) => (id === 'price_growth' ? 'growth' : null),
}));

const { conversionTrackingService, subscriptionValue } = await import('../../services/conversion-tracking.service.js');

const seller = { id: 7, email: 'a@b.com', user_type: 3, parent: 0, country_code: 'GB' };

beforeEach(() => {
  vi.clearAllMocks();
  enabled = true;
  findById.mockResolvedValue(seller);
  claimTrackedFlag.mockResolvedValue(true);
  sendMetaEvent.mockResolvedValue(true);
});

describe('conversionTrackingService', () => {
  it('reports a signup once, with the event id the browser also uses', async () => {
    await conversionTrackingService.trackSignup(7);
    expect(claimTrackedFlag).toHaveBeenCalledWith(7, 'tracked_signup_at');
    expect(sendMetaEvent).toHaveBeenCalledWith(expect.objectContaining({ name: 'CompleteRegistration', eventId: 'signup_7' }));
  });

  it('does not report when another path already claimed the latch', async () => {
    claimTrackedFlag.mockResolvedValue(false);
    await conversionTrackingService.trackAmazonConnected(7);
    expect(sendMetaEvent).not.toHaveBeenCalled();
  });

  it('skips agency-managed clients and agencies', async () => {
    findById.mockResolvedValueOnce({ ...seller, parent: 12 });
    await conversionTrackingService.trackSignup(7);
    findById.mockResolvedValueOnce({ ...seller, user_type: 2 });
    await conversionTrackingService.trackSignup(7);
    expect(claimTrackedFlag).not.toHaveBeenCalled();
    expect(sendMetaEvent).not.toHaveBeenCalled();
  });

  it('leaves the latch alone when no token is configured', async () => {
    enabled = false;
    await conversionTrackingService.trackSignup(7);
    expect(claimTrackedFlag).not.toHaveBeenCalled();
  });

  it('values a card-added conversion at the plan price', async () => {
    await conversionTrackingService.trackCardAdded(7, 'cs_1', { value: 79, currency: 'USD', plan_key: 'growth' });
    expect(sendMetaEvent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Subscribe',
      eventId: 'sub_cs_1',
      customData: expect.objectContaining({ value: 79, currency: 'USD' }),
    }));
  });

  it('latches a first charge without reporting it for a customer who has paid before', async () => {
    await conversionTrackingService.trackFirstCharge(7, { id: 'in_2', amount_paid: 7900, currency: 'usd' } as never, 3);
    expect(claimTrackedFlag).toHaveBeenCalledWith(7, 'tracked_paid_at');
    expect(sendMetaEvent).not.toHaveBeenCalled();
  });

  it('reports a genuine first charge with the amount paid', async () => {
    await conversionTrackingService.trackFirstCharge(7, { id: 'in_1', amount_paid: 4900, currency: 'usd' } as never, 0);
    expect(sendMetaEvent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Purchase',
      customData: { value: 49, currency: 'USD' },
    }));
  });

  it('never rejects, even when the lookup fails', async () => {
    findById.mockRejectedValue(new Error('db down'));
    await expect(conversionTrackingService.trackSignup(7)).resolves.toBeUndefined();
  });
});

describe('subscriptionValue', () => {
  it('reads the plan price off the first subscription item', () => {
    const sub = { items: { data: [{ price: { id: 'price_growth', unit_amount: 7900, currency: 'usd' } }] } };
    expect(subscriptionValue(sub as never)).toEqual({ value: 79, currency: 'USD', plan_key: 'growth' });
  });

  it('is null without a priced item', () => {
    expect(subscriptionValue(null)).toBeNull();
  });
});

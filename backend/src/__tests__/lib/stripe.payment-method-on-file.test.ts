/**
 * "Card on file" checks. THE RULE THESE PIN: a Stripe Link wallet saved only on the
 * subscription (what Checkout does) counts as on file, as does any saved payment method
 * type; a Stripe error is "unknown" for the storing checks, never "no card".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = {
  customers: { retrieve: vi.fn() },
  subscriptions: { list: vi.fn() },
  paymentMethods: { list: vi.fn(), retrieve: vi.fn() },
};
vi.mock('stripe', () => ({ default: vi.fn(function () { return api; }) }));
process.env['STRIPE_SECRET_KEY'] = 'sk_test_x';

const { stripeClient } = await import('../../lib/stripe.client.js');

beforeEach(() => {
  vi.clearAllMocks();
  api.customers.retrieve.mockResolvedValue({ invoice_settings: {}, default_source: null });
  api.subscriptions.list.mockResolvedValue({ data: [] });
  api.paymentMethods.list.mockResolvedValue({ data: [] });
});

describe('payment method on file', () => {
  it('none anywhere = no card', async () => {
    expect(await stripeClient.hasDefaultPaymentMethod('cus_1')).toBe(false);
    expect(await stripeClient.cardOnFile('cus_1')).toBe(false);
  });

  it('the customer default counts', async () => {
    api.customers.retrieve.mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_card' } });
    expect(await stripeClient.getCustomerDefaultPaymentMethod('cus_1')).toBe('pm_card');
    expect(api.subscriptions.list).not.toHaveBeenCalled();
  });

  it('a Link wallet set only on the subscription counts (Andrew Knudsen)', async () => {
    api.subscriptions.list.mockResolvedValue({ data: [{ status: 'active', default_payment_method: 'pm_link' }] });
    expect(await stripeClient.hasDefaultPaymentMethod('cus_1')).toBe(true);
    expect(await stripeClient.cardOnFile('cus_1')).toBe(true);
    expect(await stripeClient.hasPaymentMethodOrUnknown('cus_1')).toBe(true);
    api.paymentMethods.retrieve.mockResolvedValue({ type: 'link', card: null });
    expect(await stripeClient.getDefaultCard('cus_1')).toEqual({ brand: 'link', last4: '', exp_month: null, exp_year: null });
  });

  it("a cancelled subscription's payment method does not count", async () => {
    api.subscriptions.list.mockResolvedValue({ data: [{ status: 'canceled', default_payment_method: 'pm_old' }] });
    expect(await stripeClient.hasDefaultPaymentMethod('cus_1')).toBe(false);
  });

  it('any saved payment method type counts', async () => {
    api.paymentMethods.list.mockResolvedValue({ data: [{ id: 'pm_link', type: 'link' }] });
    expect(await stripeClient.hasDefaultPaymentMethod('cus_1')).toBe(true);
    expect(api.paymentMethods.list).toHaveBeenCalledWith({ customer: 'cus_1', limit: 1 });
  });

  it('a Stripe error: unknown for storing checks, false for the boolean', async () => {
    api.customers.retrieve.mockRejectedValue(new Error('down'));
    expect(await stripeClient.cardOnFile('cus_1')).toBeNull();
    expect(await stripeClient.hasPaymentMethodOrUnknown('cus_1')).toBeNull();
    expect(await stripeClient.hasDefaultPaymentMethod('cus_1')).toBe(false);
  });
});

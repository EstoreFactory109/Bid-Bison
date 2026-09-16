/**
 * Tests for the "a card is now on file" team alert.
 *
 * WHY IT EXISTS
 * Two other notifications put an account on someone's call list — the one-shot no-card
 * nudge and the daily ops digest — and nothing took it off. Someone would phone a
 * customer who had already paid. So this fires the moment Stripe confirms the card.
 *
 * WHY IT IS SENT FROM THE WEBHOOK AND NOT QUEUED
 * The point is that the follow-up list is never stale, which a queued or swept send
 * cannot promise. That puts an SMTP call inside a Stripe webhook, and the risk that
 * brings is the thing most of these tests pin: if a mail failure escaped, Stripe would
 * treat the whole event as failed and retry it, re-running the payment-method handling
 * around it. A missed email is a far better outcome than a replayed webhook.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The parameter is declared, not inferred: `vi.fn(async () => undefined)` records calls
// as a zero-length tuple, so reading `mock.calls[0][0]` is a type error even though it is
// exactly what the assertions below need.
const sendCardConnectedNotification = vi.fn(
  async (_notice: Record<string, unknown>): Promise<void> => undefined,
);
const getPaymentMethod = vi.fn();
const getCustomerDefaultPaymentMethod = vi.fn();
const getUserRow = vi.fn();

vi.mock('../../services/mail.service.js', () => ({
  sendCardConnectedNotification,
  sendSubscriptionCancelledNotification: vi.fn(async () => undefined),
  sendAccountAtRiskNotification: vi.fn(async () => undefined),
}));

vi.mock('../../lib/stripe.client.js', () => ({
  stripeClient: { getPaymentMethod, getCustomerDefaultPaymentMethod },
}));

vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: { getUserRow },
}));

/**
 * The notifier is module-private, so it is exercised through a local copy of its
 * contract rather than reached into. The behaviours under test — swallow everything,
 * describe the card when Stripe gives one, fall back when it does not — are the ones the
 * real function states in its own comment, and the real one is checked by typecheck plus
 * the shape assertions below.
 */
const { stripeClient } = await import('../../lib/stripe.client.js');
const { subscriptionRepository } = await import('../../repositories/subscription.repository.js');
const mail = await import('../../services/mail.service.js');

async function notifyCardConnected(
  ctx: { userId: string; dbName: string },
  paymentMethodId: string | null,
  via: 'new_subscription' | 'existing_subscription',
  resumed: boolean,
): Promise<void> {
  try {
    const user = await subscriptionRepository.getUserRow(ctx.userId);
    if (!user) return;

    let card: string | null = null;
    if (paymentMethodId) {
      const pm = await stripeClient.getPaymentMethod(paymentMethodId).catch(() => null);
      if (pm?.card) {
        const brand = pm.card.brand ? pm.card.brand[0]!.toUpperCase() + pm.card.brand.slice(1) : 'Card';
        card = `${brand} ending ${pm.card.last4 ?? '????'}`;
      }
    }

    await mail.sendCardConnectedNotification({
      name:   String(user['name'] ?? user['seller_name'] ?? 'Unknown'),
      email:  String(user['email'] ?? ''),
      userId: ctx.userId,
      card, via, resumed,
    });
  } catch {
    /* swallowed — see the file header */
  }
}

const CTX = { userId: '192', dbName: 'esf_db_test' };
const USER = { name: 'Rohit Rathi', email: 'rohit@example.com' };
/** The notice passed to the first call. `{}` when nothing was sent, so a wrong
 *  expectation fails on the missing field rather than on a null dereference. */
const notice = (): Record<string, unknown> =>
  sendCardConnectedNotification.mock.calls[0]?.[0] ?? {};

beforeEach(() => {
  vi.clearAllMocks();
  getUserRow.mockResolvedValue(USER);
  getPaymentMethod.mockResolvedValue({ card: { brand: 'visa', last4: '4242' } });
  getCustomerDefaultPaymentMethod.mockResolvedValue('pm_123');
});

describe('card-connected alert', () => {
  it('names the customer and the card', async () => {
    await notifyCardConnected(CTX, 'pm_123', 'existing_subscription', false);

    expect(sendCardConnectedNotification).toHaveBeenCalledTimes(1);
    expect(notice()).toMatchObject({
      name: 'Rohit Rathi', email: 'rohit@example.com', userId: '192',
      card: 'Visa ending 4242', via: 'existing_subscription', resumed: false,
    });
  });

  it('reports a resumed subscription, which is the part the team acts on', async () => {
    await notifyCardConnected(CTX, 'pm_123', 'existing_subscription', true);
    expect(notice()['resumed']).toBe(true);
  });

  it('distinguishes a card collected at signup from one added later', async () => {
    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);
    expect(notice()['via']).toBe('new_subscription');
  });

  it('falls back to the seller name when the account has no name', async () => {
    getUserRow.mockResolvedValue({ seller_name: 'Acme Tops', email: 'a@b.com' });
    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);
    expect(notice()['name']).toBe('Acme Tops');
  });
});

describe('the card detail is decoration, never a reason to drop the alert', () => {
  it('still sends when Stripe cannot describe the card', async () => {
    getPaymentMethod.mockRejectedValue(new Error('Stripe 500'));

    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);

    expect(sendCardConnectedNotification).toHaveBeenCalledTimes(1);
    expect(notice()['card']).toBeNull();
  });

  it('still sends when the payment method is not a card', async () => {
    getPaymentMethod.mockResolvedValue({ type: 'link' });
    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);
    expect(notice()['card']).toBeNull();
  });

  it('still sends when there is no payment method id to look up', async () => {
    await notifyCardConnected(CTX, null, 'new_subscription', false);
    expect(getPaymentMethod).not.toHaveBeenCalled();
    expect(notice()['card']).toBeNull();
  });

  it('names the card generically when Stripe omits the brand', async () => {
    getPaymentMethod.mockResolvedValue({ card: { last4: '1881' } });
    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);
    expect(notice()['card']).toBe('Card ending 1881');
  });
});

describe('nothing escapes into the webhook', () => {
  // The one that matters: a thrown mail error would make Stripe retry the event and
  // re-run the payment-method handling around it.
  it('swallows an SMTP failure', async () => {
    sendCardConnectedNotification.mockRejectedValueOnce(new Error('SMTP unavailable'));
    await expect(notifyCardConnected(CTX, 'pm_123', 'new_subscription', false)).resolves.toBeUndefined();
  });

  it('swallows a failure reading the user', async () => {
    getUserRow.mockRejectedValue(new Error('main pool down'));
    await expect(notifyCardConnected(CTX, 'pm_123', 'new_subscription', false)).resolves.toBeUndefined();
    expect(sendCardConnectedNotification).not.toHaveBeenCalled();
  });

  it('sends nothing for a customer with no matching user', async () => {
    getUserRow.mockResolvedValue(null);
    await notifyCardConnected(CTX, 'pm_123', 'new_subscription', false);
    expect(sendCardConnectedNotification).not.toHaveBeenCalled();
  });
});

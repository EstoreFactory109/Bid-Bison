/**
 * Admin "Paid" count: the stored payment state and the filter that reads it.
 *
 * THE RULES THESE PIN. A Stripe outage never records "no card"; a paid invoice sets the
 * first payment; Paid is a self-serve active plan with a card or a payment, never an agency
 * client or an ESF Pro account; trial / expired / cancelled leave both of those out too.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const stripe = { cardOnFile: vi.fn(), firstPaidAt: vi.fn() };
vi.mock('../../lib/stripe.client.js', () => ({ stripeClient: stripe }));
vi.mock('../../config/db.js', () => ({ db: {} }));
vi.mock('../../utils/cache.util.js', () => ({ invalidateAdminUsersList: vi.fn() }));
const settings = new Map<string, string>();
vi.mock('../../repositories/app-settings.repository.js', () => ({
  appSettingsRepository: {
    getValue: vi.fn(async (k: string) => settings.get(k) ?? null),
    setValue: vi.fn(async (k: string, v: string) => { settings.set(k, v); }),
  },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async (id: number) => ({ id: Number(id), stripe_id: 'cus_1' })) },
}));

const { userManagementRepository, planStatusCondition } = await import('../../repositories/user-management.repository.js');
const { paymentStatusService } = await import('../../services/payment-status.service.js');

const save = vi.fn(async () => undefined);
beforeEach(() => {
  vi.clearAllMocks();
  settings.clear();
  userManagementRepository.savePaymentStatus = save as never;
});

describe('paymentStatusService.refresh', () => {
  it('stores the card and first payment Stripe answered', async () => {
    stripe.cardOnFile.mockResolvedValue(true);
    stripe.firstPaidAt.mockResolvedValue(1_700_000_000);
    await paymentStatusService.refresh(7);
    expect(save).toHaveBeenCalledWith(7, { cardOnFile: true, firstPaidAt: 1_700_000_000 }, expect.any(Number));
  });

  it('leaves the stored values alone when Stripe cannot be asked', async () => {
    stripe.cardOnFile.mockResolvedValue(null);
    stripe.firstPaidAt.mockRejectedValue(new Error('stripe down'));
    await paymentStatusService.refresh(7);
    expect(save).toHaveBeenCalledWith(7, { cardOnFile: undefined, firstPaidAt: undefined }, expect.any(Number));
  });

  it('records "no card" only when Stripe says so', async () => {
    stripe.cardOnFile.mockResolvedValue(false);
    stripe.firstPaidAt.mockResolvedValue(null);
    await paymentStatusService.refresh('7');
    expect(save).toHaveBeenCalledWith(7, { cardOnFile: false, firstPaidAt: null }, expect.any(Number));
  });
});

describe('paymentStatusService.backfillOnce', () => {
  it('does not latch when most Stripe reads failed', async () => {
    userManagementRepository.findForPaymentStatus = (async () => [{ id: 1, stripe_id: 'a' }, { id: 2, stripe_id: 'b' }]) as never;
    stripe.cardOnFile.mockResolvedValue(null);
    stripe.firstPaidAt.mockResolvedValue(null);
    await paymentStatusService.backfillOnce();
    expect(settings.get('payment_status_backfill_done')).toBeUndefined();

    stripe.cardOnFile.mockResolvedValue(true);
    await paymentStatusService.backfillOnce();
    expect(settings.get('payment_status_backfill_done')).toBe('true');
  });
});

describe('planStatusCondition', () => {
  const dialect = new MySqlDialect();
  const text = (s: string): string => {
    const c = planStatusCondition(s);
    return c ? dialect.sqlToQuery(c).sql : '';
  };

  it('no filter for all / empty', () => {
    expect(planStatusCondition('all')).toBeNull();
    expect(planStatusCondition(undefined)).toBeNull();
  });

  it('Paid needs an active self-serve plan with a card or a payment, billed through Stripe', () => {
    const q = text('active');
    expect(q).toContain("`users`.`stripe_status` = 'active'");
    expect(q).toContain('`users`.`card_on_file_at` IS NOT NULL OR `users`.`first_paid_at` IS NOT NULL');
    expect(q).toContain('`users`.`managed_plan_at` IS NULL');
    expect(q).toContain('NOT IN');
    expect(q).toContain('`users`.`user_type` IN');
  });

  it('Agency clients are the mapped sellers of live agencies', () => {
    const q = text('agency_client');
    expect(q).toContain('agency_seller_mapping');
    expect(q).not.toContain('NOT IN');
  });

  it('trial / expired / cancelled leave agency clients and ESF Pro out', () => {
    for (const s of ['trialing', 'expired', 'canceling']) {
      const q = text(s);
      expect(q).toContain('`users`.`managed_plan_at` IS NULL');
      expect(q).toContain('NOT IN');
    }
  });
});

/**
 * Stores each self-serve account's real payment state from Stripe (card on file, first
 * payment taken) on the users row, so the admin Manage Users "Paid" pill can count real
 * paying customers without calling Stripe per row. Kept current by the Stripe webhooks
 * (checkout, invoice paid) and by a full sweep that rides the 6-hour sales-snapshot job;
 * the first sweep after deploy runs at boot (latched in app_settings).
 */
import { stripeClient } from '../lib/stripe.client.js';
import { userRepository } from '../repositories/user.repository.js';
import { userManagementRepository } from '../repositories/user-management.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { invalidateAdminUsersList } from '../utils/cache.util.js';
import { logger } from '../utils/logger.js';

/** Stripe customers asked at once. Each costs 2-3 Stripe reads. */
const CONCURRENCY = 4;

const BACKFILL_LATCH_KEY = 'payment_status_backfill_done';

const nowSec = (): number => Math.floor(Date.now() / 1000);

/**
 * Asks Stripe about one customer and stores the answer. Parts Stripe did not answer stay.
 * False when Stripe could not say whether a card is on file.
 */
async function refreshCustomer(userId: number, customerId: string, at: number): Promise<boolean> {
  const [card, firstPaid] = await Promise.all([
    stripeClient.cardOnFile(customerId),
    stripeClient.firstPaidAt(customerId).then(
      (v) => v,
      (err: unknown) => {
        logger.debug(`payment-status: invoices unreadable userId=${userId} - ${(err as Error).message}`);
        return undefined;
      },
    ),
  ]);
  await userManagementRepository.savePaymentStatus(
    userId,
    { cardOnFile: card ?? undefined, firstPaidAt: firstPaid },
    at,
  );
  return card !== null;
}

export const paymentStatusService = {
  /** Re-reads one account from Stripe. Never throws. */
  async refresh(userId: number | string): Promise<void> {
    try {
      const user = await userRepository.findById(userId);
      if (!user?.stripe_id) return;
      await refreshCustomer(user.id, user.stripe_id, nowSec());
      await invalidateAdminUsersList();
    } catch (err) {
      logger.warn(`payment-status: refresh failed userId=${userId} - ${(err as Error).message}`);
    }
  },

  /** A paid invoice arrived: record the payment without asking Stripe again. Never throws. */
  async recordPayment(userId: number | string, paidAt: number): Promise<void> {
    try {
      await userManagementRepository.savePaymentStatus(Number(userId), { firstPaidAt: paidAt }, nowSec());
      await invalidateAdminUsersList();
    } catch (err) {
      logger.warn(`payment-status: record payment failed userId=${userId} - ${(err as Error).message}`);
    }
  },

  /** Every live self-serve account with a Stripe customer. */
  async sweep(): Promise<{ checked: number; failed: number }> {
    const accounts = await userManagementRepository.findForPaymentStatus();
    const at = nowSec();
    let next = 0;
    let failed = 0;
    const worker = async (): Promise<void> => {
      while (next < accounts.length) {
        const a = accounts[next++]!;
        try {
          if (!(await refreshCustomer(a.id, a.stripe_id, at))) failed += 1;
        } catch (err) {
          failed += 1;
          logger.debug(`payment-status: skipped userId=${a.id} - ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, accounts.length) }, worker));
    await invalidateAdminUsersList();
    logger.info(`payment-status: checked ${accounts.length} accounts (${failed} failed)`);
    return { checked: accounts.length, failed };
  },

  /** First sweep after the columns ship, once. Later sweeps ride the sales-snapshot job. */
  async backfillOnce(): Promise<void> {
    if ((await appSettingsRepository.getValue(BACKFILL_LATCH_KEY)) === 'true') return;
    const { checked, failed } = await paymentStatusService.sweep();
    // A sweep where most reads failed (Stripe down, no key) is tried again next boot.
    if (checked > 0 && failed > checked / 2) return;
    await appSettingsRepository.setValue(BACKFILL_LATCH_KEY, 'true');
  },
};

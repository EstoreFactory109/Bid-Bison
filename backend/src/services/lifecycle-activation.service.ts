/**
 * card_added (spec section 3): "payment method added and automation switched
 * on". Both halves can happen in either order and from many places — Stripe
 * checkout, the add-card flow, Autopilot, AI strategies, the rule book — so each
 * of those calls activationChanged() after its own change, and this decides
 * whether the account has now crossed the line.
 *
 * Crossing it ends flow 2 and starts flow 3. It happens once per account: the
 * spec's "a user who reactivates after cancelling doesn't restart flow 3", so a
 * second card_added is never recorded.
 *
 * Fire and forget. A no-op while no lifecycle flow is enabled, and it never
 * throws — the billing or settings change that called it must not fail because
 * of an email.
 */

import { enabledLifecycleFlows, isLifecycleFlowEnabled } from '../config/lifecycle-flows.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { lifecycleEmailQueue } from '../lib/queue.js';
import { isActivated, isLifecycleAccount } from './lifecycle-account.service.js';
import { logger } from '../utils/logger.js';
import { nowSec as nowUnix } from '../utils/time.util.js';

/** Runs the sweep for one user now, so an entry email goes out in seconds. */
export async function tickUser(userId: number): Promise<void> {
  await lifecycleEmailQueue.add('user', { userId }, { jobId: `lifecycle-user-${userId}-${Date.now()}` });
}

export const lifecycleActivationService = {
  async activationChanged(userId: number | string): Promise<void> {
    if (!enabledLifecycleFlows().size) return;

    try {
      const user = await userRepository.findById(userId);
      if (!user || !isLifecycleAccount(user)) return;
      if (await lifecycleRepository.hasEvent(user.id, 'card_added')) return;
      // Only accounts onboarding through the lifecycle (signed up, or had their
      // first audit, since the flows went live). A long-standing customer who
      // switches on a new rule today must not be welcomed as a new one.
      const onboarding =
        (await lifecycleRepository.hasEvent(user.id, 'signed_up')) ||
        (await lifecycleRepository.hasEvent(user.id, 'audit_ready'));
      if (!onboarding) return;
      if ((await isActivated(user)) !== true) return;

      const at = nowUnix();
      await lifecycleRepository.recordEvent(user.id, 'card_added', undefined, at);
      await lifecycleRepository.endFlow(user.id, 2, 'card_added', at);
      logger.info(`lifecycle: user ${user.id} card_added (card on file + automation on)`);

      if (isLifecycleFlowEnabled(3)) {
        const entered = await lifecycleRepository.enterFlow(user.id, 3, 'card_added', at, { replaces: [1, 2] });
        if (entered) await tickUser(user.id).catch(() => undefined);
      }
    } catch (err) {
      logger.warn(`lifecycle: activation check for user ${String(userId)} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

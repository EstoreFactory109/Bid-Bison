/**
 * The lifecycle events the app emits (spec section 3) and the flow transitions
 * they cause. Inert while no flow is enabled (LIFECYCLE_FLOWS unset): nothing
 * is recorded and nobody enters a flow.
 *
 * Callers fire and forget — an email-system failure must never fail a signup or
 * a credential save — so emit() logs instead of throwing.
 */

import { LIFECYCLE_FLOWS, enabledLifecycleFlows, isLifecycleFlowEnabled, type LifecycleEvent } from '../config/lifecycle-flows.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { lifecycleEmailQueue } from '../lib/queue.js';
import { computeAudit } from './lifecycle-audit.service.js';
import { currencyFor, isActivated, isLifecycleAccount, primaryMarketplace, targetAcos } from './lifecycle-account.service.js';
import { lifecycleSweepService } from './lifecycle-sweep.service.js';
import { resolveUserTimeZone } from '../utils/lifecycle-time.util.js';
import { logger } from '../utils/logger.js';

const nowUnix = () => Math.floor(Date.now() / 1000);

/** Runs the sweep for one user now, so an entry email goes out in seconds. */
async function tickUser(userId: number): Promise<void> {
  await lifecycleEmailQueue.add('user', { userId }, { jobId: `lifecycle-user-${userId}-${Date.now()}` });
}

export const lifecycleEventService = {
  async emit(userId: number | string, event: LifecycleEvent, payload?: Record<string, unknown>): Promise<void> {
    const flows = enabledLifecycleFlows();
    if (!flows.size) return;

    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return;
    const at = nowUnix();

    try {
      await lifecycleRepository.recordEvent(id, event, payload, at);

      switch (event) {
        case 'signed_up':
          if (flows.has(1) && (await lifecycleRepository.enterFlowIfAbsent(id, 1, event, at))) {
            await tickUser(id);
          }
          break;
        case 'apis_connected':
          // Flow 1's exit. The sweep re-checks the connection before every send
          // anyway; ending the flow here just stops it a tick sooner.
          await lifecycleRepository.endFlow(id, 1, event, at);
          break;
        case 'card_added':
          // Flow 2's exit (and, once built, flow 3's entry). Re-checked before
          // every flow 2 send too.
          await lifecycleRepository.endFlow(id, 2, event, at);
          break;
      }
    } catch (err) {
      logger.warn(`lifecycle: emit ${event} for user ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  /**
   * audit_ready — the first data sync has settled (called by the first-analysis
   * sweep at the moment it would send the "your data is ready" email). Computes
   * the audit, starts flow 2 (ending flow 1) and sends its email 01 at once.
   *
   * Returns whether flow 2 email 01 will go out. Only then does it replace the
   * data-arrived email; when it cannot (flow 2 off, account already has a card
   * and automation on, an audit number missing or zero, unconfigured copy), the
   * caller sends data-arrived exactly as before, so no one is left without a
   * "your data is ready" email. Never throws.
   */
  async auditReady(userId: number | string): Promise<{ replacesDataArrived: boolean }> {
    const no = { replacesDataArrived: false };
    if (!isLifecycleFlowEnabled(2)) return no;

    try {
      const user = await userRepository.findById(userId);
      if (!user || !user.db_name || !isLifecycleAccount(user)) return no;
      // Already done what flow 2 asks (card + automation), or cannot tell.
      if ((await isActivated(user)) !== false) return no;

      const marketplaceId = await primaryMarketplace(user);
      if (!marketplaceId) return no;
      const audit = await computeAudit(user.db_name, marketplaceId, {
        currency: currencyFor(marketplaceId),
        targetAcos: await targetAcos(user.db_name, marketplaceId),
      });
      if (!audit) return no;

      const at = nowUnix();
      await lifecycleRepository.recordEvent(user.id, 'audit_ready', { marketplace_id: marketplaceId }, at);
      const entered = await lifecycleRepository.enterFlow(user.id, 2, 'audit_ready', at, {
        replaces: [1],
        data: { audit },
      });
      if (!entered) return no;

      const state = await lifecycleRepository.getActiveState(user.id);
      const first = LIFECYCLE_FLOWS[2]!.emails[0]!;
      const preview = state
        ? await lifecycleSweepService.prepare(user, state, first, resolveUserTimeZone(user), at)
        : null;
      // Only a speed-up: the 15-minute sweep sends it regardless, so a failed
      // enqueue must not change the answer (that would send both emails).
      await tickUser(user.id).catch(() => undefined);
      return { replacesDataArrived: preview?.kind === 'send' };
    } catch (err) {
      logger.warn(`lifecycle: audit_ready for user ${String(userId)} failed: ${err instanceof Error ? err.message : String(err)}`);
      return no;
    }
  },
};

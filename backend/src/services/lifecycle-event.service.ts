/**
 * The lifecycle events the app emits (spec section 3) and the flow transitions
 * they cause. Inert while no flow is enabled (LIFECYCLE_FLOWS unset): nothing
 * is recorded and nobody enters a flow.
 *
 * Callers fire and forget — an email-system failure must never fail a signup or
 * a credential save — so emit() logs instead of throwing.
 */

import { enabledLifecycleFlows, type LifecycleEvent } from '../config/lifecycle-flows.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { lifecycleEmailQueue } from '../lib/queue.js';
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
      }
    } catch (err) {
      logger.warn(`lifecycle: emit ${event} for user ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

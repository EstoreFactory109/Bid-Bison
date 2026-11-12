/**
 * Flow 4's events (spec section 3 and 7):
 *
 *   cancel_requested         the in-app cancel. Already counts on its own — the
 *                            cancellation is scheduled at Stripe before this runs.
 *   cancel_finalised         the one-click "confirm" in email 01 (or, without a
 *                            click, 24 hours later — that needs no event, email 02
 *                            simply falls due). It changes nothing at Stripe: it
 *                            only brings email 02 forward.
 *   cancel_reason_submitted  a reason link in email 02 → the matching email 03.
 *   reactivated              the scheduled cancel undone, or a new subscription.
 *
 * All of it is a no-op while flow 4 is off, and none of it throws into the
 * billing request that called it.
 */

import { CANCEL_REASONS, isLifecycleFlowEnabled, type CancelReason } from '../config/lifecycle-flows.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { isLifecycleAccount } from './lifecycle-account.service.js';
import { tickUser } from './lifecycle-activation.service.js';
import { verifyActionToken } from '../utils/lifecycle-action-token.util.js';
import { logger } from '../utils/logger.js';
import { nowSec as nowUnix } from '../utils/time.util.js';

const CANCEL_FLOW = 4;

export type ActionResult =
  | { ok: true; cancelDate: number | null }
  /** The link is fine but its cancellation is over (reactivated, finished, or replaced). */
  | { ok: false; reason: 'invalid' | 'expired' };

export function isCancelReason(v: string): v is CancelReason {
  return Object.prototype.hasOwnProperty.call(CANCEL_REASONS, v);
}

async function activeRun(userId: number, run: number) {
  const state = await lifecycleRepository.getActiveState(userId);
  return state && state.flow === CANCEL_FLOW && state.entered_at === run ? state : null;
}

const cancelDateOf = (data: Record<string, unknown> | null): number | null => {
  const v = data?.['cancel_date'];
  return typeof v === 'number' ? v : null;
};

export const lifecycleCancelService = {
  /** The user cancelled in the app; `cancelDate` is when the paid period (access) ends. */
  async cancelRequested(userId: number | string, cancelDate: number): Promise<void> {
    if (!isLifecycleFlowEnabled(CANCEL_FLOW)) return;
    try {
      const user = await userRepository.findById(userId);
      if (!user || !isLifecycleAccount(user)) return;
      const at = nowUnix();
      await lifecycleRepository.recordEvent(user.id, 'cancel_requested', { cancel_date: cancelDate }, at);
      // Entering flow 4 ends whatever flow 1-3 the user was in (spec rule 1).
      const entered = await lifecycleRepository.enterFlow(user.id, CANCEL_FLOW, 'cancel_requested', at, {
        replaces: [1, 2, 3],
        data: { cancel_date: cancelDate },
      });
      if (entered) await tickUser(user.id).catch(() => undefined);
    } catch (err) {
      logger.warn(`lifecycle: cancel_requested for user ${String(userId)} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  /** The cancellation was undone. Ends flow 4 (the sweep also checks this before every send). */
  async reactivated(userId: number | string): Promise<void> {
    if (!isLifecycleFlowEnabled(CANCEL_FLOW)) return;
    try {
      const id = Number(userId);
      const at = nowUnix();
      if (await lifecycleRepository.endFlow(id, CANCEL_FLOW, 'reactivated', at)) {
        await lifecycleRepository.recordEvent(id, 'reactivated', undefined, at);
      }
    } catch (err) {
      logger.warn(`lifecycle: reactivated for user ${String(userId)} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  },

  /** Email 01's "Confirm cancellation". Idempotent — a second click changes nothing. */
  async confirm(token: string): Promise<ActionResult> {
    const p = verifyActionToken(token);
    if (!p || p.action !== 'confirm') return { ok: false, reason: 'invalid' };
    const state = await activeRun(p.userId, p.run);
    if (!state) return { ok: false, reason: 'expired' };

    if (state.data?.['finalised_at'] == null) {
      const at = nowUnix();
      if (await lifecycleRepository.mergeFlowData(p.userId, CANCEL_FLOW, p.run, { finalised_at: at }, at)) {
        await lifecycleRepository.recordEvent(p.userId, 'cancel_finalised', { via: 'confirm_link' }, at);
        await tickUser(p.userId).catch(() => undefined); // email 02, now
      }
    }
    return { ok: true, cancelDate: cancelDateOf(state.data) };
  },

  /** A reason link in email 02. The first answer counts; later clicks are thanked but not recorded. */
  async reason(token: string): Promise<ActionResult> {
    const p = verifyActionToken(token);
    const key = p?.action.startsWith('reason:') ? p.action.slice('reason:'.length) : '';
    if (!p || !isCancelReason(key)) return { ok: false, reason: 'invalid' };
    const state = await activeRun(p.userId, p.run);
    if (!state) return { ok: false, reason: 'expired' };

    if (state.data?.['reason'] == null) {
      const at = nowUnix();
      if (await lifecycleRepository.mergeFlowData(p.userId, CANCEL_FLOW, p.run, { reason: key, reason_at: at }, at)) {
        await lifecycleRepository.recordEvent(p.userId, 'cancel_reason_submitted', { reason: key }, at);
      }
    }
    return { ok: true, cancelDate: cancelDateOf(state.data) };
  },
};

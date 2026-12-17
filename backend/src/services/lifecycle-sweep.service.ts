/**
 * Sends the lifecycle flow emails that are due.
 *
 * Runs every 15 minutes over every user with a running flow (and on demand for
 * one user right after an entry event). For each user it works out which email
 * of their flow is due, then applies the spec's global rules before sending:
 *
 *  - exit on behaviour, checked at send time: if the user has already done what
 *    the flow asks (flow 1: connected both APIs; flow 2: card + automation on),
 *    the flow ends and nothing sends;
 *  - unsubscribed users get no marketing email;
 *  - at most one lifecycle email per local calendar day — a capped email waits
 *    for the next day rather than being dropped;
 *  - the email's own condition ("a zero-sale keyword exists") skips it;
 *  - a missing merge field holds the email (logged, never sent);
 *  - a skipped email never shifts the schedule — every due time is counted from
 *    the entry event. When the sweep falls behind (an outage, a capped day) and
 *    a later email is already due a day or more after an earlier one, the
 *    earlier one is skipped as superseded instead of going out late in a burst.
 *
 * Every outcome lands in lifecycle_email_log, and a send is claimed there before
 * it goes out, so this is safe to run concurrently with itself.
 */

import {
  LIFECYCLE_FLOWS,
  enabledLifecycleFlows,
  isEmailApproved,
  type LifecycleEmailDef,
  type LifecycleFlowDef,
} from '../config/lifecycle-flows.js';
import { lifecycleRepository, type EmailLogEntry, type EmailLogRow, type FlowStateRow } from '../repositories/lifecycle.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { localDayBounds, resolveUserTimeZone, SECONDS } from '../utils/lifecycle-time.util.js';
import { lifecycleUtm } from '../utils/lifecycle-links.util.js';
import { loadTemplate, renderTemplate } from './email-template.service.js';
import { lifecycleFields } from './lifecycle-fields.service.js';
import { isActivated } from './lifecycle-account.service.js';
import { lifecycleActivationService } from './lifecycle-activation.service.js';
import { sendLifecycleEmail, unsubscribeUrl } from './mail.service.js';
import type { User } from '../models/user.model.js';
import { logger } from '../utils/logger.js';
import { nowSec as nowUnix } from '../utils/time.util.js';

const DAILY_LIFECYCLE_LIMIT = 1;
export const MAX_SEND_ATTEMPTS = 3;
const RETRY_AFTER_SECONDS = 30 * 60;

const API_URL = process.env['API_URL'] ?? 'https://api.bidbison.com';

/** A failed send may be retried a few times, spaced out; every other status is final. */
export function isRetryable(row: EmailLogRow, now: number): boolean {
  return (
    row.status === 'failed' &&
    row.attempts < MAX_SEND_ATTEMPTS &&
    (row.last_attempt_at == null || now - row.last_attempt_at >= RETRY_AFTER_SECONDS)
  );
}

/**
 * Whether the user has met the flow's exit condition. 'unknown' when it cannot
 * be told (tenant DB unreadable): the sweep then sends nothing this tick rather
 * than risk nudging someone who already connected.
 */
async function exitReason(flow: number, user: User): Promise<string | null | 'unknown'> {
  switch (flow) {
    case 1: {
      // apis_connected needs BOTH APIs. An Advertising-API credential row only
      // exists once an ads profile has been picked, so this covers that too. A
      // half-connected user (Seller Central only) stays in the flow.
      const state = await getTenantConnectionState(user.db_name);
      if (state === null) return 'unknown';
      return state.both ? 'apis_connected' : null;
    }
    case 2: {
      // card_added: a card on file AND automation switched on.
      const activated = await isActivated(user);
      if (activated === null) return 'unknown';
      return activated ? 'card_added' : null;
    }
    case 3: {
      // cancel_requested / subscription_ended. Cancelling at period end leaves
      // the account 'canceling'; an immediate cancel or the end of the paid
      // period leaves it 'inactive' (or 'canceled').
      if (user.stripe_status === 'canceling') return 'cancel_requested';
      if (user.stripe_status === 'canceled' || user.stripe_status === 'inactive') return 'subscription_ended';
      return null;
    }
    case 4:
      // reactivated: the scheduled cancel was undone, or a new subscription started.
      // (A user-chosen "pause", the spec's other exit, does not exist in the product.)
      return user.stripe_status === 'active' || user.stripe_status === 'trialing' ? 'reactivated' : null;
    default:
      return null;
  }
}

/**
 * Flow 3 holds still while something is wrong with the account (spec: "pause
 * while payment_failed or api_disconnected is unresolved") — nothing is sent
 * and nothing is logged, so the flow carries on once it is fixed.
 */
async function pauseReason(flow: number, user: User): Promise<string | null | 'unknown'> {
  if (flow !== 3) return null;
  if (user.stripe_status === 'past_due' || user.stripe_status === 'paused') return 'payment_failed';
  const connection = await getTenantConnectionState(user.db_name);
  if (connection === null) return 'unknown';
  return connection.both ? null : 'api_disconnected';
}

export type Prepared =
  | { kind: 'send'; subject: string; html: string }
  | { kind: 'skipped' | 'held'; reason: string }
  /** Due, but its data is not in yet: nothing is logged; the next tick asks again. */
  | { kind: 'wait'; reason: string };

/** The checks that need no data: unapproved copy, unsubscribed, no address. */
function precheck(user: User, email: LifecycleEmailDef): { kind: 'skipped' | 'held'; reason: string } | null {
  if (email.approvalRequired && !isEmailApproved(email.key)) {
    return { kind: 'held', reason: `needs approval: ${email.approvalRequired}` };
  }
  if (email.category === 'marketing' && user.email_subscribed === 0) {
    return { kind: 'skipped', reason: 'unsubscribed from marketing email' };
  }
  if (!user.email) return { kind: 'held', reason: 'user has no email address' };
  return null;
}

function senderFor(email: LifecycleEmailDef): { fromName: string; replyTo?: string } {
  if (email.sender === 'jimi') {
    // Signed by the founder: replies must reach a monitored inbox.
    // Default: the support inbox (SUPPORT_EMAIL), which is monitored.
    const replyTo = process.env['LIFECYCLE_JIMI_REPLY_TO']?.trim() || process.env['SUPPORT_EMAIL']?.trim() || undefined;
    return { fromName: 'Jimi from eStore Factory', replyTo };
  }
  return { fromName: 'eStore Factory' };
}

export const lifecycleSweepService = {
  /** One pass over every user in an enabled flow. */
  async run(now = nowUnix()): Promise<void> {
    const flows = [...enabledLifecycleFlows()];
    if (!flows.length) return;

    const states = await lifecycleRepository.listActiveStates(flows);
    for (const state of states) {
      await this.processUser(state, now).catch((err: unknown) =>
        logger.warn(
          `lifecycle: user ${state.user_id} flow ${state.flow} failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  },

  /** The same pass for one user — used right after an entry event. */
  async runForUser(userId: number, now = nowUnix()): Promise<void> {
    const state = await lifecycleRepository.getActiveState(userId);
    if (!state || !enabledLifecycleFlows().has(state.flow)) return;
    await this.processUser(state, now);
  },

  async processUser(state: FlowStateRow, now: number): Promise<void> {
    const flow = LIFECYCLE_FLOWS[state.flow];
    if (!flow) return;

    const user = await userRepository.findById(state.user_id);
    if (!user || user.deleted_at) {
      await lifecycleRepository.endFlow(state.user_id, state.flow, 'user_deleted', now);
      return;
    }

    const timeZone = resolveUserTimeZone(user);
    const log = new Map((await lifecycleRepository.listRunLog(user.id, state.entered_at)).map((r) => [r.email_key, r]));

    const pending = flow.emails.filter((e) => {
      const row = log.get(e.key);
      return !row || isRetryable(row, now);
    });
    if (!pending.length) {
      // Finished once nothing is in flight or still has retries left.
      const unsettled = [...log.values()].some(
        (r) => r.status === 'sending' || (r.status === 'failed' && r.attempts < MAX_SEND_ATTEMPTS),
      );
      if (!unsettled) await lifecycleRepository.endFlow(user.id, state.flow, 'completed', now);
      return;
    }

    const due = pending
      .map((email) => ({ email, dueAt: email.dueAt({ enteredAt: state.entered_at, timeZone, data: state.data }) }))
      .filter((d) => d.dueAt <= now);
    if (!due.length) return;

    // Exit is checked only when something is actually about to send, so idle
    // ticks never touch the tenant DB.
    const exit = await exitReason(state.flow, user);
    if (exit === 'unknown') return;
    if (exit) {
      await lifecycleRepository.endFlow(user.id, state.flow, exit, now);
      logger.info(`lifecycle: user ${user.id} left flow ${state.flow} (${exit})`);
      // Flow 2 met its goal: that is card_added, which starts flow 3.
      if (exit === 'card_added') await lifecycleActivationService.activationChanged(user.id);
      return;
    }

    const paused = await pauseReason(state.flow, user);
    if (paused) return;

    const entryFor = (email: LifecycleEmailDef, dueAt: number): EmailLogEntry => ({
      userId: user.id,
      flow: state.flow,
      flowEnteredAt: state.entered_at,
      emailKey: email.key,
      category: email.category,
      countsTowardCap: email.countsTowardCap,
      dueAt,
    });

    const latestDue = Math.max(...due.map((d) => d.dueAt));
    const current = [];
    for (const d of due) {
      if (latestDue - d.dueAt >= SECONDS.DAY) {
        await lifecycleRepository.recordOutcome(entryFor(d.email, d.dueAt), 'skipped', 'superseded by a later email', now);
      } else {
        current.push(d);
      }
    }

    // Catalogue order breaks ties (flow 1 emails 02 and 03 can fall due together).
    const next = current[0];
    if (!next) return;
    await this.attempt(flow, user, next.email, entryFor(next.email, next.dueAt), log.get(next.email.key), state, timeZone, now);
  },

  async attempt(
    flow: LifecycleFlowDef,
    user: User,
    email: LifecycleEmailDef,
    entry: EmailLogEntry,
    existing: EmailLogRow | undefined,
    state: FlowStateRow,
    timeZone: string,
    now: number,
  ): Promise<void> {
    const early = precheck(user, email);
    if (early) {
      await lifecycleRepository.recordOutcome(entry, early.kind, early.reason, now);
      return;
    }

    if (email.countsTowardCap) {
      const today = localDayBounds(now, timeZone);
      const sentToday = await lifecycleRepository.countCappedSent(user.id, today.start, today.end);
      if (sentToday >= DAILY_LIFECYCLE_LIMIT) return; // tomorrow's tick picks it up
    }

    const prepared = await this.prepare(user, state, email, timeZone, now);
    if (prepared.kind === 'wait') return;
    if (prepared.kind !== 'send') {
      await lifecycleRepository.recordOutcome(entry, prepared.kind, prepared.reason, now);
      if (prepared.kind === 'held') logger.warn(`lifecycle: held ${email.key} for user ${user.id} - ${prepared.reason}`);
      return;
    }

    const logId = existing
      ? ((await lifecycleRepository.claimRetry(existing.id, MAX_SEND_ATTEMPTS, now)) ? existing.id : null)
      : await lifecycleRepository.claimSend(entry, now);
    if (logId === null) return; // another sweep owns this send

    try {
      const messageId = await sendLifecycleEmail({
        to: user.email!,
        subject: prepared.subject,
        html: prepared.html,
        ...senderFor(email),
        listUnsubUrl: email.category === 'transactional' ? undefined : unsubscribeUrl(user.id),
        emailKey: email.key,
      });
      await lifecycleRepository.markSent(logId, messageId, now);
      logger.info(`lifecycle: sent ${email.key} (flow ${flow.flow}) to user ${user.id}`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await lifecycleRepository.markFailed(logId, reason, now);
      logger.warn(`lifecycle: ${email.key} send failed for user ${user.id}: ${reason}`);
    }
  },

  /**
   * Everything that decides whether an email can go out, short of the daily
   * limit and the claim: its conditions, its fields, the rendered result. Also
   * used to ask "would this email send?" without sending it (audit_ready uses
   * it to decide whether flow 2 email 01 replaces the data-arrived email).
   */
  async prepare(user: User, state: FlowStateRow, email: LifecycleEmailDef, timeZone: string, now: number): Promise<Prepared> {
    const early = precheck(user, email);
    if (early) return early;

    const { fields, facts } = await lifecycleFields(user, email, { state, now, timeZone });

    const notReady = email.notReadyIf?.(facts);
    if (notReady) {
      const dueAt = email.dueAt({ enteredAt: state.entered_at, timeZone, data: state.data });
      const gaveUp = now - dueAt > (email.maxWaitDays ?? 0) * SECONDS.DAY;
      return gaveUp ? { kind: 'skipped', reason: `gave up waiting: ${notReady}` } : { kind: 'wait', reason: notReady };
    }
    const skip = email.skipIf?.(facts);
    if (skip) return { kind: 'skipped', reason: skip };
    const hold = email.holdIf?.(facts);
    if (hold) return { kind: 'held', reason: hold };

    const template = loadTemplate(email.file);
    const variant = email.transform?.(facts);
    const rendered = renderTemplate(variant ? { ...template, html: variant(template.html) } : template, fields, {
      utm: lifecycleUtm(email.key),
      skipUtmFor: [API_URL],
      // Hosted logo for the email header (absolute https URL, ideally ~2x for
      // retina at 32px high). Unset: the templates' text wordmark is used.
      logoUrl: process.env['LIFECYCLE_LOGO_URL']?.trim() || undefined,
    });
    if (!rendered.ok) return { kind: 'held', reason: `missing: ${rendered.missing.join(', ')}` };
    return { kind: 'send', subject: rendered.subject, html: rendered.html };
  },
};

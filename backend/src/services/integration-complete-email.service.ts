/**
 * integration-complete-email.service.ts
 *
 * Sends "we have finished integrating everything" — the follow-up to the
 * data-arrived email, for accounts whose integration was still running when
 * that email went out.
 *
 * WHY THIS EXISTS SEPARATELY FROM data-arrived
 * first-analysis-email.service sends data-arrived as soon as the CORE reports
 * settle, and gives up waiting after 24h (MAX_WAIT_SECONDS there). On a large
 * account Amazon hands over the rest of the history over the following days, so
 * that email lands while the account is still filling in. Sellers notice, and
 * ask. This closes the loop once, when the backlog is actually drained.
 *
 * WHO GETS IT
 * Only accounts that still had report events in flight at data-arrived time.
 * A small account is fully integrated the moment its first fetch settles, so
 * first-analysis-email.service claims the flag for it without sending anything
 * (see claimIntegrationCompleteEmail there) — saying it twice would be the
 * email flooding this whole feature set is meant to avoid.
 *
 * EXACTLY ONCE
 * users.integration_complete_email_sent_at is the latch, claimed atomically the
 * same way first_analysis_email_sent_at is, so overlapping sweeps cannot double
 * send. Existing users are back-filled to a non-null value once at rollout
 * (backfillExistingUsers), so only new onboardings can ever qualify.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { userRepository } from '../repositories/user.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import type { IntegrationSummary } from './mail.service.js';
import { logger } from '../utils/logger.js';

/**
 * How long the backlog is given to drain. Past this the account stops being a
 * candidate WITHOUT an email: something is wedged, and telling a seller their
 * integration finished when it did not is worse than telling them nothing.
 */
const MAX_WAIT_SECONDS = 21 * 24 * 60 * 60;

const BACKFILL_LATCH_KEY = 'integration_complete_email_backfill_done';

type BacklogState = {
  /** Onboarding-era events still queued at the pipeline (status=1 only — a
   *  disabled event will never be processed, so it must not block the email). */
  inflight: number;
  /** Onboarding-era events that produced a result (DONE or NO_DATA). */
  done: number;
};

/**
 * Counts the onboarding backlog: only events created up to `cutoff` (the moment
 * the data-arrived email was sent). Anything created after that is the nightly
 * rolling refresh, which never finishes by design — gating on the whole table
 * would mean this email never sends.
 */
async function getBacklogState(dbName: string, cutoff: number): Promise<BacklogState | null> {
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT
         SUM(event_status IN ('PENDING','IN_PROGRESS','SCHEDULED') AND status = 1) AS inflight,
         SUM(event_status IN ('DONE','NO_DATA'))                                   AS done
       FROM system_event_processes
       WHERE created_at IS NOT NULL AND created_at <= ?`,
      [cutoff],
    );
    const agg = (rows as RowDataPacket[])[0] ?? {};
    return {
      inflight: Number(agg['inflight'] ?? 0),
      done:     Number(agg['done']     ?? 0),
    };
  } catch (err) {
    logger.warn(
      `integration-complete: backlog lookup failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * Numbers for the email body. Every part is optional — the email is worth
 * sending without them, so a failed query degrades to a null field rather than
 * blocking the send.
 */
export async function fetchIntegrationSummary(
  dbName: string,
  cutoff?: number | null,
): Promise<IntegrationSummary | null> {
  try {
    const pool = getTenantPool(dbName);

    const [reportRows] = await pool
      .query<RowDataPacket[]>(
        cutoff != null
          ? `SELECT COUNT(*) AS c FROM system_event_processes
              WHERE event_status IN ('DONE','NO_DATA') AND created_at IS NOT NULL AND created_at <= ?`
          : `SELECT COUNT(*) AS c FROM system_event_processes
              WHERE event_status IN ('DONE','NO_DATA')`,
        cutoff != null ? [cutoff] : [],
      )
      .catch(() => [[] as RowDataPacket[]]);

    const [mktRows] = await pool
      .query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT marketplace_id) AS c
           FROM user_credentials
          WHERE status = 1 AND marketplace_id IS NOT NULL AND marketplace_id != ''`,
      )
      .catch(() => [[] as RowDataPacket[]]);

    // DATE_FORMAT so the range is a string regardless of the driver's date handling.
    const [rangeRows] = await pool
      .query<RowDataPacket[]>(
        `SELECT DATE_FORMAT(MIN(report_date), '%Y-%m-%d') AS from_date,
                DATE_FORMAT(MAX(report_date), '%Y-%m-%d') AS to_date
           FROM sp_campaigns_report`,
      )
      .catch(() => [[] as RowDataPacket[]]);

    const range = (rangeRows as RowDataPacket[])[0] ?? {};

    return {
      reports:      Number((reportRows as RowDataPacket[])[0]?.['c'] ?? 0),
      marketplaces: Number((mktRows as RowDataPacket[])[0]?.['c'] ?? 0),
      fromDate:     (range['from_date'] as string | null) ?? null,
      toDate:       (range['to_date']   as string | null) ?? null,
    };
  } catch (err) {
    logger.warn(
      `integration-complete: summary lookup failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

async function processCandidate(u: {
  id: number;
  db_name: string;
  email: string;
  name: string;
  first_analysis_email_sent_at: number;
}): Promise<void> {
  // A disconnected (or unreadable) tenant has no completed integration to
  // announce. getTenantConnectionState returns null on a DB error, which is
  // deliberately NOT treated as disconnected-and-done.
  const connection = await getTenantConnectionState(u.db_name);
  if (connection === null || !connection.both) return;

  const cutoff = u.first_analysis_email_sent_at;
  const state = await getBacklogState(u.db_name, cutoff);
  if (!state) return;

  if (state.inflight > 0) {
    const waitedSeconds = Math.floor(Date.now() / 1000) - cutoff;
    if (waitedSeconds > MAX_WAIT_SECONDS) {
      // Claim without sending: stops the sweep re-checking this tenant forever.
      const claimed = await userRepository.claimIntegrationCompleteEmail(u.id);
      if (claimed) {
        logger.warn(
          `integration-complete: giving up on userId=${u.id} - ${state.inflight} onboarding event(s) still in flight after ${Math.floor(waitedSeconds / 86_400)} days`,
        );
      }
    }
    return;
  }

  // Everything settled but nothing produced data — not an integration we can
  // congratulate anyone on. The reconnect email path already covers this case.
  if (state.done === 0) return;

  const claimed = await userRepository.claimIntegrationCompleteEmail(u.id);
  if (!claimed) return;

  await emailSequenceQueue
    .add(
      'integration-complete',
      { type: 'integration-complete', userId: String(u.id), email: u.email, name: u.name, dbName: u.db_name },
      { jobId: `integration-complete-${u.id}` },
    )
    .then(() =>
      logger.info(
        `integration-complete: queued for userId=${u.id} (backlog done=${state.done})`,
      ),
    )
    .catch((err: Error) =>
      logger.warn(`integration-complete: failed to enqueue for userId=${u.id}: ${err.message}`),
    );
}

export const integrationCompleteEmailService = {
  /** Sweep accounts whose onboarding backlog may have drained since last check. */
  async run(): Promise<void> {
    const candidates = await userRepository.findIntegrationCompleteCandidates().catch((err: unknown) => {
      logger.warn(
        `integration-complete: candidate query failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    });
    if (!candidates.length) return;
    logger.info(`integration-complete: checking ${candidates.length} candidate(s)`);
    for (const u of candidates) {
      await processCandidate(u).catch((err: unknown) =>
        logger.warn(
          `integration-complete: candidate userId=${u.id} failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
  },

  /**
   * One-time rollout backfill: everyone who already received the data-arrived
   * email predates this feature, and their integration finished long ago — they
   * must never receive the follow-up. Latched in app_settings rather than keyed
   * off a date so a restart cannot re-run it and silently disqualify a live
   * candidate (an account mid-backfill right now).
   */
  async backfillExistingUsers(): Promise<void> {
    const done = await appSettingsRepository.getValue(BACKFILL_LATCH_KEY);
    if (done === 'true') return;

    const marked = await userRepository.markIntegrationCompleteEmailForExisting();
    await appSettingsRepository.setValue(BACKFILL_LATCH_KEY, 'true');
    logger.info(`integration-complete: rollout backfill marked ${marked} existing user(s) as already handled`);
  },
};

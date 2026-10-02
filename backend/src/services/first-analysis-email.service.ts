import type { RowDataPacket } from 'mysql2/promise';
import { userRepository } from '../repositories/user.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { autopilotService } from './autopilot.service.js';
import { lifecycleEventService } from './lifecycle-event.service.js';
import { logger } from '../utils/logger.js';

// The report event_names whose data the FIRST dashboard actually needs. If these
// come through (DONE/NO_DATA), the analysis is usable; if they all FAIL, the fetch
// fundamentally broke (typically a bad/revoked Amazon connection) → reconnect email.
const CORE_EVENT_NAMES = [
  'SP Targets',                                         // -> sp_targeting_report (dashboard backbone)
  'SP Search Term',                                     // -> sp_search_term_report
  'get_flat_file_all_orders_data_by_order_date_general', // -> order_report_data (sales / TACoS)
] as const;

// If the first fetch has not settled within this window, send anyway based on
// whatever state it's in — bounds the wait and guarantees exactly one email.
const MAX_WAIT_SECONDS = 24 * 60 * 60;

async function bothCredentialsConnected(dbName: string): Promise<boolean> {
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT credential_type FROM user_credentials WHERE status = 1',
    );
    const types = new Set((rows as RowDataPacket[]).map((r) => String(r['credential_type'])));
    return types.has('SP-API') && types.has('Advertising-API');
  } catch {
    return false;
  }
}

type FetchState = {
  inflight: number;      // PENDING/IN_PROGRESS/SCHEDULED
  terminal: number;      // DONE/NO_DATA/FAILED
  oldestReportAgeSec: number | null; // age of the oldest SP/ADV report event
  coreData: number;      // core events that reached DONE/NO_DATA
  coreFailed: number;    // core events that FAILED
};

async function getFetchState(dbName: string): Promise<FetchState | null> {
  try {
    const pool = getTenantPool(dbName);
    const [aggRows] = await pool.query<RowDataPacket[]>(
      `SELECT
         SUM(event_status IN ('PENDING','IN_PROGRESS','SCHEDULED')) AS inflight,
         SUM(event_status IN ('DONE','NO_DATA','FAILED'))          AS terminal,
         MIN(CASE WHEN event_type IN ('Advertising Report','SP API Report')
                  THEN created_at END)                              AS oldest_report
       FROM system_event_processes`,
    );
    const agg = (aggRows as RowDataPacket[])[0] ?? {};

    const [coreRows] = await pool.query<RowDataPacket[]>(
      `SELECT
         SUM(event_status IN ('DONE','NO_DATA')) AS core_data,
         SUM(event_status = 'FAILED')            AS core_failed
       FROM system_event_processes
       WHERE event_name IN (?, ?, ?)`,
      [...CORE_EVENT_NAMES],
    );
    const core = (coreRows as RowDataPacket[])[0] ?? {};

    const oldest = agg['oldest_report'] != null ? Number(agg['oldest_report']) : null;
    const nowSec = Math.floor(Date.now() / 1000);
    // created_at for report events is unix seconds; guard against odd/huge values.
    const oldestReportAgeSec =
      oldest != null && oldest > 1_000_000_000 && oldest <= nowSec ? nowSec - oldest : null;

    return {
      inflight:  Number(agg['inflight']  ?? 0),
      terminal:  Number(agg['terminal']  ?? 0),
      oldestReportAgeSec,
      coreData:   Number(core['core_data']   ?? 0),
      coreFailed: Number(core['core_failed'] ?? 0),
    };
  } catch (err) {
    logger.warn(`first-analysis-email: getFetchState failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function processCandidate(u: { id: number; db_name: string; email: string; name: string }): Promise<void> {
  // Wait until the account is fully connected — the first fetch isn't meaningful
  // until both SP-API and Advertising-API are linked (matches onboarding gate).
  if (!(await bothCredentialsConnected(u.db_name))) return;

  const state = await getFetchState(u.db_name);
  if (!state) return;

  const settled  = state.inflight === 0 && state.terminal > 0;
  const maxWaited = state.oldestReportAgeSec != null && state.oldestReportAgeSec > MAX_WAIT_SECONDS;

  // Not done yet and not past the max-wait window → check again next cycle.
  if (!settled && !maxWaited) return;
  // Nothing has even reached a terminal state yet — fetch hasn't produced anything.
  if (state.terminal === 0) return;

  // Core data landed → "ready"; core produced nothing (all failed) → "reconnect".
  const ready = state.coreData > 0;

  // Atomic claim: only the winner enqueues, so the email is sent exactly once.
  const claimed = await userRepository.claimFirstAnalysisEmail(u.id);
  if (!claimed) return;

  // The integration-complete follow-up exists for accounts that were STILL
  // fetching when this email fired (see integration-complete-email.service).
  // Anything else owes no second email — a small account whose fetch fully
  // settled is already complete, and a failed first fetch has nothing to
  // announce — so close that latch here and stay silent.
  if (!ready || state.inflight === 0) {
    await userRepository.claimIntegrationCompleteEmail(u.id).catch(() => false);
  }

  // Lifecycle flow 2 (when switched on) starts here: its email 01 — "your ad
  // audit is ready" — takes the place of data-arrived, but only when it will
  // really go out. Otherwise data-arrived is sent exactly as before.
  if (ready && (await lifecycleEventService.auditReady(u.id)).replacesDataArrived) {
    logger.info(`first-analysis-email: userId=${u.id} entered lifecycle flow 2; its audit email replaces data-arrived`);
  } else {
    const type = ready ? 'data-arrived' : 'first-analysis-failed';
    await emailSequenceQueue
      .add(
        type,
        { type, userId: String(u.id), email: u.email, name: u.name },
        { jobId: `first-analysis-${u.id}` },
      )
      .then(() =>
        logger.info(
          `first-analysis-email: queued ${type} for userId=${u.id} (settled=${settled} maxWaited=${maxWaited} coreData=${state.coreData} coreFailed=${state.coreFailed})`,
        ),
      )
      .catch((err: Error) =>
        logger.warn(`first-analysis-email: failed to enqueue ${type} for userId=${u.id}: ${err.message}`),
      );
  }

  // Autopilot's first plan, for the narrow case of a seller who enabled Autopilot during
  // onboarding — before any data had landed for it to plan against.
  //
  // Deliberately kept to one call and fire-and-forget. All the conditions live inside
  // enqueueFirstPlan (off / paused / already planned), it uses its own latch rather than
  // this feature's, and a failure here must never affect whether the email was sent.
  //
  // This is the SECONDARY trigger. The primary one is saveSettings(): `claimed` above
  // returns false for anyone already emailed, so a seller who enables Autopilot weeks
  // later never reaches this line at all.
  if (ready && u.db_name) {
    void autopilotService.enqueueFirstPlan(String(u.id), u.db_name)
      .catch((err: Error) =>
        logger.warn(`first-analysis-email: autopilot first-plan enqueue failed userId=${u.id}: ${err.message}`),
      );
  }
}

export const firstAnalysisEmailService = {
  /** Sweep onboarding users and email the ones whose first fetch has completed. */
  async run(): Promise<void> {
    const candidates = await userRepository.findFirstAnalysisCandidates().catch(() => []);
    if (!candidates.length) return;
    logger.info(`first-analysis-email: checking ${candidates.length} candidate(s)`);
    // Sequential — the candidate set is small (only users who haven't been emailed yet)
    // and this avoids a burst of tenant-DB connections.
    for (const u of candidates) {
      await processCandidate(u).catch((err: unknown) =>
        logger.warn(`first-analysis-email: candidate userId=${u.id} failed: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
  },
};

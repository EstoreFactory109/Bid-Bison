/**
 * Full pipeline test runner.
 *
 * Usage:
 *   pnpm test:run                    ← all users
 *   TEST_USER_ID=186 pnpm test:run   ← only user 186
 *
 * Flow:
 *   1. Run requester cycles until all Phase 1 events have report IDs
 *   2. Poll downloader every 30s until all reports are downloaded or timeout
 *   3. Print final summary of all event statuses
 */
import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;
import mysql from 'mysql2/promise';
import { runReportRequester }  from './crons/reportRequester';
import { runReportDownloader } from './crons/reportDownloader';
import { getMasterPool, closeMasterPool } from './db/masterDb';
import { connectUserDb } from './db/userDb';
import { logger } from './utils/logger';

const testUserId = process.env.TEST_USER_ID ? Number(process.env.TEST_USER_ID) : null;
const POLL_INTERVAL_MS  = 30_000;   // check every 30s
const MAX_WAIT_MINUTES  = 30;       // give up after 30 min
const MAX_WAIT_MS       = MAX_WAIT_MINUTES * 60 * 1000;

// ─── Patch getUsersWithPendingReports to filter to one user ───────────────────

if (testUserId) {
  const queries = require('./db/queries');
  const original = queries.getUsersWithPendingReports;
  queries.getUsersWithPendingReports = async (pool: unknown) => {
    const all = await original(pool);
    const filtered = all.filter((u: { id: number }) => u.id === testUserId);
    logger.info(`TEST MODE: user ${testUserId} — found: ${filtered.length > 0}`);
    return filtered;
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function getUserDbConn(userId: number): Promise<{ conn: mysql.Connection; dbName: string } | null> {
  const masterPool = getMasterPool();
  const [rows] = await masterPool.execute<mysql.RowDataPacket[]>(
    'SELECT db_name FROM users WHERE id = ?',
    [userId],
  );
  if (!rows.length) return null;
  const dbName = rows[0].db_name as string;
  const host = process.env.DB_HOST ?? '';
  const user = process.env.DB_USER ?? '';
  const pass = process.env.DB_PASSWORD ?? '';
  const conn = await connectUserDb(host, user, pass, dbName);
  return { conn, dbName };
}

interface EventSummary {
  event_name:    string;
  event_date:    string;
  event_status:  string;
  retry_count:   number;
  has_report_id: boolean;
}

async function getEventSummary(conn: mysql.Connection): Promise<EventSummary[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT
      event_name,
      DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date,
      event_status,
      retry_count,
      (JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
       AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != ''
       AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != 'null') AS has_report_id
    FROM system_event_processes
    ORDER BY id ASC
  `);
  return rows as EventSummary[];
}

async function countPendingPhase2(conn: mysql.Connection): Promise<number> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT COUNT(*) AS cnt
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND status = 1
      AND retry_count < 3
      AND event_details IS NOT NULL
      AND event_details != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != 'null'
  `);
  return Number((rows[0] as { cnt: number }).cnt);
}

async function countPendingPhase1(conn: mysql.Connection): Promise<number> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT COUNT(*) AS cnt
    FROM system_event_processes
    WHERE event_status = 'PENDING'
      AND status = 1
      AND retry_count < 3
      AND (
        event_details IS NULL OR event_details = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NULL
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = ''
        OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = 'null'
      )
  `);
  return Number((rows[0] as { cnt: number }).cnt);
}

function printSummary(events: EventSummary[]): void {
  const counts: Record<string, number> = {};
  for (const e of events) {
    counts[e.event_status] = (counts[e.event_status] ?? 0) + 1;
  }

  console.log('\n════════════════════════════════════════════════');
  console.log('  FINAL EVENT SUMMARY');
  console.log('════════════════════════════════════════════════');

  const statusOrder = ['DONE', 'NO_DATA', 'PENDING', 'IN_PROGRESS', 'FAILED'];
  for (const status of statusOrder) {
    if (counts[status]) {
      const icon = status === 'DONE' ? '✅' : status === 'NO_DATA' ? '✅' :
                   status === 'FAILED' ? '❌' : status === 'IN_PROGRESS' ? '🔄' : '⏳';
      console.log(`  ${icon}  ${status.padEnd(12)} : ${counts[status]}`);
    }
  }

  const failed = events.filter(e => e.event_status === 'FAILED');
  if (failed.length) {
    console.log('\n  FAILED events:');
    for (const e of failed) {
      console.log(`    ❌ ${e.event_name} (${e.event_date}) retry=${e.retry_count}`);
    }
  }

  const pending = events.filter(e => e.event_status === 'PENDING');
  if (pending.length) {
    console.log(`\n  PENDING events: ${pending.length} (need more cycles)`);
    const sample = pending.slice(0, 3);
    for (const e of sample) {
      console.log(`    ⏳ ${e.event_name} (${e.event_date}) reportId=${e.has_report_id ? 'yes' : 'no'}`);
    }
    if (pending.length > 3) console.log(`    ... and ${pending.length - 3} more`);
  }

  console.log('════════════════════════════════════════════════\n');
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const startTime = Date.now();

  try {
    // ── Step 1: Run requester cycles until all Phase 1 events have report IDs ──
    console.log('\n▶ PHASE 1: Requesting report IDs from Amazon...\n');

    let requesterCycles = 0;
    let lastPhase1Count = -1;
    let noProgressCycles = 0;
    const MAX_NO_PROGRESS = 3; // move to Phase 2 after 3 cycles with no improvement

    while (true) {
      await runReportRequester();
      requesterCycles++;

      if (!testUserId) break;

      const dbInfo = await getUserDbConn(testUserId);
      if (!dbInfo) { logger.error('User not found'); break; }

      const phase1Remaining = await countPendingPhase1(dbInfo.conn);
      await dbInfo.conn.end();

      logger.info(`Requester cycle ${requesterCycles} done`, { phase1Remaining });

      if (phase1Remaining === 0) {
        console.log(`\n✅ All report IDs requested after ${requesterCycles} cycle(s)\n`);
        break;
      }

      // Detect stuck: same count for N cycles in a row (quota/permanent errors blocking)
      if (phase1Remaining === lastPhase1Count) {
        noProgressCycles++;
        if (noProgressCycles >= MAX_NO_PROGRESS) {
          console.log(`\n⚠️  No progress for ${MAX_NO_PROGRESS} cycles (${phase1Remaining} events stuck on quota/errors) — moving to Phase 2\n`);
          break;
        }
      } else {
        noProgressCycles = 0; // reset if count improved
      }
      lastPhase1Count = phase1Remaining;

      if (Date.now() - startTime > MAX_WAIT_MS) {
        console.log(`\n⚠️  Timeout — ${phase1Remaining} events still need report IDs\n`);
        break;
      }

      console.log(`\n⏳ ${phase1Remaining} events still need report IDs — waiting 30s...\n`);
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
    }

    // ── Step 2: Poll downloader until all Phase 2 events are done ─────────────
    console.log('\n▶ PHASE 2: Polling Amazon until reports are ready...\n');
    console.log(`   (polls every 30s, timeout after ${MAX_WAIT_MINUTES} min)\n`);

    let downloaderCycles = 0;
    while (true) {
      await runReportDownloader();
      downloaderCycles++;

      if (!testUserId) break;

      const dbInfo = await getUserDbConn(testUserId);
      if (!dbInfo) break;

      const phase2Remaining = await countPendingPhase2(dbInfo.conn);
      await dbInfo.conn.end();

      const elapsedMin = ((Date.now() - startTime) / 60000).toFixed(1);
      logger.info(`Downloader cycle ${downloaderCycles} done`, { phase2Remaining, elapsedMin });

      if (phase2Remaining === 0) {
        console.log(`\n✅ All reports downloaded after ${downloaderCycles} cycle(s)\n`);
        break;
      }

      if (Date.now() - startTime > MAX_WAIT_MS) {
        console.log(`\n⚠️  Timeout after ${MAX_WAIT_MINUTES} min — ${phase2Remaining} events still pending\n`);
        break;
      }

      console.log(`\n⏳ ${phase2Remaining} reports still processing — waiting 30s (${elapsedMin} min elapsed)...\n`);
      await new Promise(r => setTimeout(r, POLL_INTERVAL_MS));
    }

  } catch (err) {
    logger.error('Test error', { error: String(err) });
  }

  // ── Step 3: Print final summary ─────────────────────────────────────────────
  if (testUserId) {
    try {
      const dbInfo = await getUserDbConn(testUserId);
      if (dbInfo) {
        const events = await getEventSummary(dbInfo.conn);
        await dbInfo.conn.end();
        printSummary(events);
      }
    } catch (err) {
      logger.error('Could not print summary', { error: String(err) });
    }
  }

  const totalMin = ((Date.now() - startTime) / 60000).toFixed(1);
  console.log(`Total time: ${totalMin} minutes\n`);

  await closeMasterPool();
  process.exit(0);
}

main();

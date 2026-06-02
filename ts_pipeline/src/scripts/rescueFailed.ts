/**
 * Rescue script — finds FAILED events that have a report_id and tries to
 * download them from Amazon. No time limits. Keeps retrying until Amazon
 * definitively rejects the report (FATAL/CANCELLED/404) or data is saved.
 *
 * Usage:
 *   USER_ID=186 pnpm rescue        ← specific user
 *   pnpm rescue                    ← all users
 */
import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;
import mysql from 'mysql2/promise';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getSpCredentials, getAdvCredentials } from '../db/queries';
import { getSpReportStatus, downloadSpReport } from '../api/spApi';
import { getAdvReportStatus, downloadAdvReport } from '../api/advApi';
import { saveSpApiReport } from '../savers/spApiSaver';
import { saveAdvData }     from '../savers/advSaver';
import { logger }          from '../utils/logger';
import { sleep }           from '../utils/retry';
import { SP_REPORT, ADVERTISING_REPORT, ParsedEventDetails } from '../types';

const RETRY_INTERVAL_MS = 30_000; // poll every 30s when report is still processing

// ─── DB helpers ───────────────────────────────────────────────────────────────

async function getUsers(targetUserId?: number) {
  const pool = getMasterPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    targetUserId
      ? 'SELECT id, db_name FROM users WHERE id = ?'
      : 'SELECT id, db_name FROM users WHERE user_status = 0',
    targetUserId ? [targetUserId] : [],
  );
  return rows as { id: number; db_name: string }[];
}

async function getFailedEventsWithReportId(conn: mysql.Connection) {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(`
    SELECT id, event_name, event_type, event_details, marketplace, marketplace_id
    FROM system_event_processes
    WHERE event_status = 'FAILED'
      AND status = 1
      AND event_details IS NOT NULL
      AND event_details != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != ''
      AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) != 'null'
    ORDER BY id ASC
  `);
  return rows as {
    id: number;
    event_name: string;
    event_type: string;
    event_details: string;
    marketplace: string;
    marketplace_id: string;
  }[];
}

async function markDone(conn: mysql.Connection, eventId: number) {
  await conn.execute(
    "UPDATE system_event_processes SET event_status='DONE', note=NULL, updated_at=UNIX_TIMESTAMP() WHERE id=?",
    [eventId],
  );
}

async function markNoData(conn: mysql.Connection, eventId: number) {
  await conn.execute(
    "UPDATE system_event_processes SET event_status='NO_DATA', note=NULL, updated_at=UNIX_TIMESTAMP() WHERE id=?",
    [eventId],
  );
}

async function markFailed(conn: mysql.Connection, eventId: number, reason: string) {
  await conn.execute(
    "UPDATE system_event_processes SET event_status='FAILED', note=?, updated_at=UNIX_TIMESTAMP() WHERE id=?",
    [reason.substring(0, 500), eventId],
  );
}

// ─── SP rescue ────────────────────────────────────────────────────────────────

async function rescueSpEvent(
  conn: mysql.Connection,
  userId: number,
  eventId: number,
  marketplaceId: string,
  details: ParsedEventDetails,
): Promise<'done' | 'no_data' | 'processing' | 'dead'> {
  const creds = await getSpCredentials(conn, marketplaceId);
  if (!creds) {
    logger.warn('No SP credentials', { userId, eventId });
    return 'dead';
  }

  const status = await getSpReportStatus(creds, marketplaceId, details.report_id!);

  if (status.processingStatus === 'IN_QUEUE' || status.processingStatus === 'IN_PROGRESS') {
    return 'processing';
  }

  if (status.processingStatus === 'FATAL' || status.processingStatus === 'CANCELLED') {
    logger.warn('SP report dead on Amazon', { userId, eventId, status: status.processingStatus });
    return 'dead';
  }

  if (status.processingStatus === 'DONE' && status.reportDocumentId) {
    const raw = await downloadSpReport(creds, marketplaceId, status.reportDocumentId);
    const FE_IDS = new Set(['A19VAU5U5O7RUS','A1VC38T7YXB528','A39IBJ37TRP1C6']);
    const NA_IDS = new Set(['ATVPDKIKX0DER','A2EUQ1WTGCTBG2','A1AM78C64UM0Y8','A2Q3Y263D00KWC']);
    const region = NA_IDS.has(marketplaceId) ? 'NA' : FE_IDS.has(marketplaceId) ? 'FE' : 'EU';

    const hasData = await saveSpApiReport(conn, details.report_name!, raw, eventId, marketplaceId, region);
    return hasData ? 'done' : 'no_data';
  }

  return 'dead';
}

// ─── ADV rescue ───────────────────────────────────────────────────────────────

async function rescueAdvEvent(
  conn: mysql.Connection,
  userId: number,
  eventId: number,
  marketplace: string,
  marketplaceId: string,
  details: ParsedEventDetails,
): Promise<'done' | 'no_data' | 'processing' | 'dead'> {
  const creds = await getAdvCredentials(conn, marketplaceId);
  if (!creds) {
    logger.warn('No ADV credentials', { userId, eventId });
    return 'dead';
  }

  const status = await getAdvReportStatus(creds, details.report_id!);

  if (status.status === 'PENDING' || status.status === 'PROCESSING') {
    return 'processing';
  }

  if (status.status === 'FAILED') {
    logger.warn('ADV report dead on Amazon', { userId, eventId });
    return 'dead';
  }

  if (status.status === 'COMPLETED') {
    const downloadUrl = status.location ?? status.url;
    if (!downloadUrl) return 'dead';

    const data = await downloadAdvReport(downloadUrl);
    if (!data.length) return 'no_data';

    const recordType = details.is_search_term ? 'search_term' : details.record_type!;
    const hasData = await saveAdvData(
      conn, details.campaign_type!, recordType, data,
      eventId, marketplace, marketplaceId, creds.profile_id,
    );
    return hasData ? 'done' : 'no_data';
  }

  return 'dead';
}

// ─── Per-user rescue loop ─────────────────────────────────────────────────────

async function rescueUser(userId: number, dbName: string): Promise<void> {
  const host = process.env.DB_HOST ?? '';
  const user = process.env.DB_USER ?? '';
  const pass = process.env.DB_PASSWORD ?? '';

  const conn = await connectUserDb(host, user, pass, dbName);

  try {
    const events = await getFailedEventsWithReportId(conn);

    if (!events.length) {
      logger.info('No failed events with report_id', { userId });
      return;
    }

    logger.info(`Found ${events.length} FAILED events with report_id to rescue`, { userId });

    // Track which events are still processing (need another poll)
    const processing = new Set(events.map(e => e.id));

    while (processing.size > 0) {
      const batch = events.filter(e => processing.has(e.id));

      for (const event of batch) {
        const details: ParsedEventDetails = JSON.parse(event.event_details);

        try {
          let result: 'done' | 'no_data' | 'processing' | 'dead';

          if (event.event_type === SP_REPORT) {
            result = await rescueSpEvent(conn, userId, event.id, event.marketplace_id, details);
          } else if (event.event_type === ADVERTISING_REPORT) {
            result = await rescueAdvEvent(conn, userId, event.id, event.marketplace, event.marketplace_id, details);
          } else {
            processing.delete(event.id);
            continue;
          }

          if (result === 'done') {
            await markDone(conn, event.id);
            logger.info('✅ Rescued → DONE', { userId, eventId: event.id, name: event.event_name });
            processing.delete(event.id);

          } else if (result === 'no_data') {
            await markNoData(conn, event.id);
            logger.info('✅ Rescued → NO_DATA', { userId, eventId: event.id, name: event.event_name });
            processing.delete(event.id);

          } else if (result === 'dead') {
            await markFailed(conn, event.id, 'Amazon report expired or cancelled');
            logger.warn('❌ Report dead on Amazon', { userId, eventId: event.id, name: event.event_name });
            processing.delete(event.id);

          } else {
            // processing — will retry after interval
            logger.debug('⏳ Still processing on Amazon', { userId, eventId: event.id });
          }

        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const status = (err as { response?: { status?: number } })?.response?.status;

          const isPermanent =
            status === 404 ||                          // report expired on Amazon
            msg.includes("doesn't exist") ||          // table missing in DB
            msg.includes('Unknown column') ||          // column missing in DB table
            msg.includes('No table mapping') ||        // unknown report type
            msg.includes('No SP credentials') ||
            msg.includes('No ADV credentials');

          if (isPermanent) {
            await markFailed(conn, event.id, msg.substring(0, 500));
            logger.warn('❌ Permanent error — skipping', { userId, eventId: event.id, error: msg });
            processing.delete(event.id);
          } else {
            logger.warn('Transient error — will retry', { userId, eventId: event.id, error: msg });
          }
        }

        await sleep(500);
      }

      if (processing.size > 0) {
        logger.info(`⏳ ${processing.size} reports still processing on Amazon — waiting 30s...`, { userId });
        await sleep(RETRY_INTERVAL_MS);
      }
    }

    logger.info('Rescue complete for user', { userId });

  } finally {
    await conn.end();
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const targetUserId = process.env.USER_ID ? Number(process.env.USER_ID) : undefined;

  console.log('\n════════════════════════════════════════════════');
  console.log('  RESCUE FAILED EVENTS');
  if (targetUserId) console.log(`  User: ${targetUserId}`);
  else console.log('  All active users');
  console.log('════════════════════════════════════════════════\n');

  try {
    const users = await getUsers(targetUserId);

    if (!users.length) {
      console.log('No users found.');
      return;
    }

    for (const user of users) {
      console.log(`\n▶ User ${user.id} (${user.db_name})`);
      try {
        await rescueUser(user.id, user.db_name);
      } catch (err) {
        logger.error('Rescue failed for user', { userId: user.id, error: String(err) });
      }
    }

    console.log('\n✅ Rescue complete.\n');

  } finally {
    await closeMasterPool();
    process.exit(0);
  }
}

main();

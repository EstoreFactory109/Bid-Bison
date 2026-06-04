/**
 * failed-test.ts
 *
 * Finds FAILED events (with a report_id) in every tenant DB,
 * tries to download each report from Amazon once (no waiting/polling),
 * and writes the rows as CSV to export/{userId}/{eventName}_{date}.csv.
 *
 * Run: npx ts-node failed-test.ts
 * Or:  pnpm ts-node failed-test.ts
 */

import fs   from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

import { getMasterPool }           from './src/db/masterDb';
import { connectUserDb }           from './src/db/userDb';
import { getSpCredentials, getAdvCredentials } from './src/db/queries';
import { getSpReportStatus, downloadSpReport } from './src/api/spApi';
import { getAdvReportStatus, downloadAdvReport } from './src/api/advApi';
import { SP_REPORT, ADVERTISING_REPORT }       from './src/types';

dotenv.config();

// ─── helpers ─────────────────────────────────────────────────────────────────

function toCsv(rows: Record<string, unknown>[]): string {
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]!);
  const escape  = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return s.includes(',') || s.includes('"') || s.includes('\n')
      ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    headers.join(','),
    ...rows.map(r => headers.map(h => escape(r[h])).join(',')),
  ].join('\n');
}

function saveCsv(userId: number, filename: string, csv: string): void {
  const dir = path.join(__dirname, 'export', String(userId));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, filename);
  fs.writeFileSync(file, csv, 'utf8');
  console.log(`  ✓ saved ${file} (${csv.split('\n').length - 1} rows)`);
}


// ─── fetch failed events with a report_id ─────────────────────────────────────

async function getFailedEvents(conn: mysql.Connection) {
  const [rows] = await conn.query<mysql.RowDataPacket[]>(`
    SELECT id, event_name, event_type, event_date, marketplace_id, marketplace, event_details
    FROM   system_event_processes
    WHERE  event_status = 'FAILED'
      AND  event_details IS NOT NULL
      AND  event_details != ''
      AND  JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL
      AND  JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) NOT IN ('', 'null')
    ORDER  BY event_date ASC
  `);
  return rows;
}

// ─── process one event ────────────────────────────────────────────────────────

async function processEvent(
  conn: mysql.Connection,
  userId: number,
  event: mysql.RowDataPacket,
): Promise<void> {
  const details: Record<string, unknown> = (() => {
    try { return JSON.parse(event['event_details'] as string); } catch { return {}; }
  })();

  const reportId      = String(details['report_id'] ?? '');
  const marketplaceId = String(event['marketplace_id'] ?? '');
  const eventName     = String(event['event_name'] ?? 'unknown');
  const eventDate     = String(event['event_date'] ?? 'unknown').slice(0, 10);
  const eventType     = String(event['event_type'] ?? '');
  const eventId       = Number(event['id']);

  if (!reportId) {
    console.log(`  skip event ${eventId} — no report_id`);
    return;
  }

  const filename = `${eventName.replace(/\s+/g, '_')}_${eventDate}_${eventId}.csv`;
  console.log(`\n  → event ${eventId} | ${eventName} | ${eventDate} | reportId=${reportId}`);

  try {
    if (eventType === SP_REPORT) {
      // ── SP Report ────────────────────────────────────────────────────────────
      const creds = await getSpCredentials(conn, marketplaceId);
      if (!creds) { console.log('  ✗ SP credentials not found'); return; }

      const status = await getSpReportStatus(creds, marketplaceId, reportId);
      console.log(`  status: ${status.processingStatus}`);

      if (status.processingStatus !== 'DONE' || !status.reportDocumentId) {
        console.log('  skip — report not ready yet');
        return;
      }

      await new Promise(r => setTimeout(r, 3000)); // avoid SP API 429
      const raw  = await downloadSpReport(creds, marketplaceId, status.reportDocumentId);
      // raw is a Buffer/string — convert to rows the same way spApiSaver does
      const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
      const lines = text.split('\n').filter(Boolean);
      if (lines.length < 2) { console.log('  skip — no data rows'); return; }
      const headers = lines[0]!.split('\t');
      const rows: Record<string, unknown>[] = lines.slice(1).map(line => {
        const cols = line.split('\t');
        return Object.fromEntries(headers.map((h, i) => [h, cols[i] ?? '']));
      });

      saveCsv(userId, filename, toCsv(rows));

    } else if (eventType === ADVERTISING_REPORT) {
      // ── ADV Report ───────────────────────────────────────────────────────────
      const creds = await getAdvCredentials(conn, marketplaceId);
      if (!creds) { console.log('  ✗ ADV credentials not found'); return; }

      const status = await getAdvReportStatus(creds, reportId);
      console.log(`  status: ${status.status}`);

      if (status.status !== 'COMPLETED') {
        console.log('  skip — report not COMPLETED');
        return;
      }

      const downloadUrl = status.location ?? status.url;
      if (!downloadUrl) { console.log('  ✗ COMPLETED but no download URL'); return; }

      const rows = await downloadAdvReport(downloadUrl);
      if (!rows.length) { console.log('  skip — no data rows'); return; }

      saveCsv(userId, filename, toCsv(rows));
    } else {
      console.log(`  skip — unknown event_type: ${eventType}`);
    }
  } catch (err) {
    console.log(`  ✗ error: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ─── main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const masterPool = getMasterPool();

  const [users] = await masterPool.query<mysql.RowDataPacket[]>(
    `SELECT id, db_name FROM users WHERE user_status = 0 ORDER BY id`,
  );

  console.log(`Found ${users.length} user(s)`);

  for (const user of users) {
    const userId = Number(user['id']);
    const dbName = String(user['db_name']);

    console.log(`\n═══════════════════════════════════`);
    console.log(`User ${userId} — ${dbName}`);
    console.log(`═══════════════════════════════════`);

    let conn: mysql.Connection | null = null;
    try {
      conn = await connectUserDb(
        process.env.DB_HOST!,
        process.env.DB_USER!,
        process.env.DB_PASSWORD!,
        dbName,
      );

      const events = await getFailedEvents(conn);
      console.log(`Found ${events.length} failed event(s) with report_id`);

      for (const event of events) {
        await processEvent(conn, userId, event);
      }
    } catch (err) {
      console.log(`✗ user ${userId} error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (conn) await conn.end().catch(() => {});
    }
  }

  await masterPool.end().catch(() => {});
  console.log('\nDone.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});

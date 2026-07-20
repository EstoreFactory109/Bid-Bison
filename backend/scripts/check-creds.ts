/**
 * Diagnose why GET_SALES_AND_TRAFFIC_REPORT keeps failing.
 * Shows actual Amazon error messages from user_system_event_log.
 *
 * Usage:
 *   npx tsx scripts/check-creds.ts
 */
import 'dotenv/config';
import { db } from '../src/config/db.js';
import { users } from '../src/db/schema.js';
import { getTenantPool } from '../src/lib/tenant-db.js';
import type { RowDataPacket } from 'mysql2/promise';

const allUsers = await db.select().from(users);

for (const user of allUsers) {
  if (!user.db_name) continue;
  const pool = getTenantPool(user.db_name);

  // Check they have SP-API credentials
  const [creds] = await pool.query<RowDataPacket[]>(
    `SELECT credential_type FROM user_credentials WHERE status = 1`,
  ).catch(() => [[] as RowDataPacket[]]);

  const types = new Set((creds as RowDataPacket[]).map(r => String(r['credential_type'])));
  if (!types.has('SP-API')) continue;

  console.log(`\n=== User ${user.id} — ${user.email} (${user.db_name}) ===`);
  console.log(`  Credentials: [${[...types].join(', ')}]`);

  // event_status breakdown for sales_and_traffic events
  const [evts] = await pool.query<RowDataPacket[]>(`
    SELECT event_status, retry_count, COUNT(*) AS cnt
    FROM system_event_processes
    WHERE event_name LIKE '%sales_and_traffic%'
    GROUP BY event_status, retry_count
    ORDER BY retry_count
  `).catch(() => [[] as RowDataPacket[]]);

  if ((evts as RowDataPacket[]).length === 0) {
    console.log('  No sales_and_traffic events found');
  } else {
    console.log('  Event status breakdown:');
    for (const r of evts as RowDataPacket[]) {
      console.log(`    event_status=${r['event_status']}  retry_count=${r['retry_count']}  count=${r['cnt']}`);
    }
  }

  // Check user_system_event_log for actual Amazon errors — if table exists
  const [logRows] = await pool.query<RowDataPacket[]>(`
    SELECT event_name, error_message, created_at
    FROM user_system_event_log
    WHERE event_name LIKE '%sales_and_traffic%'
    ORDER BY created_at DESC
    LIMIT 3
  `).catch(() => [[] as RowDataPacket[]]);

  if ((logRows as RowDataPacket[]).length > 0) {
    console.log('  Recent errors from user_system_event_log:');
    for (const r of logRows as RowDataPacket[]) {
      console.log(`    [${r['created_at']}] ${r['error_message']}`);
    }
  } else {
    console.log('  No entries in user_system_event_log for this report type');
  }
}

process.exit(0);

/**
 * Runs the queue loop for a while and stops it: a local trial for chosen users only.
 *
 *   PIPELINE_USER_IDS=192 npx ts-node src/scripts/runQueueLoopFor.ts <minutes>
 *
 * Refuses to start without PIPELINE_USER_IDS, so a local run can never take every account.
 * Prints the account's report events by status before and after.
 */
import 'dotenv/config';
import { closeMasterPool, getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { closeQuietly } from '../utils/sql';
import { loopConfig, startQueueLoop } from '../crons/queueLoop';
import type { RowDataPacket } from 'mysql2/promise';

async function snapshot(userIds: number[]): Promise<void> {
  for (const id of userIds) {
    const [u] = await getMasterPool().execute<RowDataPacket[]>('SELECT db_name FROM users WHERE id = ?', [id]);
    const conn = await connectUserDb(process.env.DB_HOST || '', process.env.DB_USER || '', process.env.DB_PASSWORD || '', String(u[0]?.['db_name']));
    try {
      const [r] = await conn.execute<RowDataPacket[]>(`
        SELECT event_type,
               SUM(event_status = 'PENDING' AND (event_details NOT LIKE '%report_id%' OR event_details IS NULL)) AS to_request,
               SUM(event_status IN ('PENDING','IN_PROGRESS') AND event_details LIKE '%report_id%') AS in_flight,
               SUM(event_status IN ('DONE','NO_DATA') AND updated_at >= UNIX_TIMESTAMP() - 3600) AS done_last_hour,
               SUM(event_status = 'FAILED' AND updated_at >= UNIX_TIMESTAMP() - 3600) AS failed_last_hour
          FROM system_event_processes GROUP BY event_type`);
      console.log(`user ${id}:`, JSON.stringify(r));
    } finally {
      await closeQuietly(conn);
    }
  }
}

async function main(): Promise<void> {
  const minutes = Number(process.argv[2] ?? 5);
  const cfg = loopConfig();
  if (!cfg.onlyUserIds) throw new Error('Set PIPELINE_USER_IDS: a local run must not take every account.');
  const ids = [...cfg.onlyUserIds];
  console.log('BEFORE'); await snapshot(ids);
  const loop = startQueueLoop(cfg);
  await new Promise((r) => setTimeout(r, minutes * 60_000));
  await loop.stop();
  console.log('AFTER'); await snapshot(ids);
  await closeMasterPool();
}

main().catch((err) => { console.error(String(err)); process.exit(1); });

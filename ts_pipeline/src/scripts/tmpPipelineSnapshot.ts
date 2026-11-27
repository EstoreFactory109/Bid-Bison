/**
 * TEMPORARY (delete after): read-only snapshot of every pipeline user's report events, to compare
 * the cron pipeline (before) with the queue loop (after). Writes JSON to the path in argv[2].
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { FETCH_ALLOWED_SQL } from '../db/queries';
import { mapLimited } from '../utils/semaphore';

interface Row {
  id: number; email: string; name: string; type: string;
  to_request: number; in_flight: number; done_1h: number; done_24h: number; failed_24h: number;
  stuck: number; oldest_wait_h: number | null; adv_newest_day: string | null; error?: string;
}

async function snapshotOne(u: { id: number; email: string; name: string; db_name: string }): Promise<Row[]> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const conn = await connectUserDb(process.env.DB_HOST || '', process.env.DB_USER || '', process.env.DB_PASSWORD || '', u.db_name);
      try {
        const [rows] = await conn.query<any[]>(`
          SELECT event_type AS type,
            SUM(event_status = 'PENDING' AND status = 1 AND retry_count < 3 AND (event_details IS NULL OR event_details = '' OR JSON_EXTRACT(event_details, '$.report_id') IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IN ('', 'null'))) AS to_request,
            SUM(event_status IN ('PENDING','IN_PROGRESS') AND status = 1 AND retry_count < 3 AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) NOT IN ('', 'null')) AS in_flight,
            SUM(event_status IN ('DONE','NO_DATA') AND updated_at >= UNIX_TIMESTAMP() - 3600) AS done_1h,
            SUM(event_status IN ('DONE','NO_DATA') AND updated_at >= UNIX_TIMESTAMP() - 86400) AS done_24h,
            SUM(event_status = 'FAILED' AND updated_at >= UNIX_TIMESTAMP() - 86400) AS failed_24h,
            SUM(event_status IN ('PENDING','IN_PROGRESS') AND (retry_count >= 3 OR status <> 1)) AS stuck,
            ROUND((UNIX_TIMESTAMP() - MIN(IF(event_status IN ('PENDING','IN_PROGRESS') AND status = 1 AND retry_count < 3, created_at, NULL))) / 3600, 1) AS oldest_wait_h,
            DATE_FORMAT(MAX(IF(event_status IN ('DONE','NO_DATA'), event_date, NULL)), '%Y-%m-%d') AS newest_day
          FROM system_event_processes
          GROUP BY event_type`);
        return (rows as any[]).map((r) => ({
          id: u.id, email: u.email, name: u.name, type: String(r.type),
          to_request: Number(r.to_request) || 0, in_flight: Number(r.in_flight) || 0,
          done_1h: Number(r.done_1h) || 0, done_24h: Number(r.done_24h) || 0, failed_24h: Number(r.failed_24h) || 0,
          stuck: Number(r.stuck) || 0, oldest_wait_h: r.oldest_wait_h == null ? null : Number(r.oldest_wait_h),
          adv_newest_day: r.newest_day ?? null,
        }));
      } finally {
        await conn.end().catch(() => undefined);
      }
    } catch (err) {
      lastErr = err;
    }
  }
  return [{ id: u.id, email: u.email, name: u.name, type: '-', to_request: 0, in_flight: 0, done_1h: 0, done_24h: 0, failed_24h: 0, stuck: 0, oldest_wait_h: null, adv_newest_day: null, error: String(lastErr).slice(0, 160) }];
}

(async () => {
  const out = process.argv[2];
  const [users] = await getMasterPool().execute<any[]>(`
    SELECT id, email, COALESCE(NULLIF(seller_name, ''), name) AS name, db_name FROM users
     WHERE user_status = 0 AND db_name IS NOT NULL AND db_name <> '' AND deleted_at IS NULL AND ${FETCH_ALLOWED_SQL}`);
  const results = (await mapLimited(users as any[], 10, (u) => snapshotOne(u))).flatMap((r) => (r instanceof Error ? [] : r)) as Row[];
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), users: users.length, rows: results }, null, 1));
  console.log(`users=${users.length} rows=${results.length} errors=${results.filter((r) => r.error).length} -> ${out}`);
  await closeMasterPool();
})().catch((e) => { console.error(e); process.exit(1); });

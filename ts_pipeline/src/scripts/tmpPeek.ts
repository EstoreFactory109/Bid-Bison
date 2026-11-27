import 'dotenv/config';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { FETCH_ALLOWED_SQL } from '../db/queries';
import { mapLimited } from '../utils/semaphore';
(async () => {
  const [us] = await getMasterPool().query<any[]>(`SELECT id, db_name FROM users WHERE user_status = 0 AND db_name IS NOT NULL AND db_name <> '' AND deleted_at IS NULL AND ${FETCH_ALLOWED_SQL}`);
  const buckets: Record<string, { n: number; s: number }> = {};
  let todo = 0, fly = 0, failed = 0, errs = 0;
  await mapLimited(us as any[], 8, async (u: any) => {
    let c;
    try {
      c = await connectUserDb(process.env.DB_HOST||'', process.env.DB_USER||'', process.env.DB_PASSWORD||'', u.db_name);
      const [d] = await c.query<any[]>(`SELECT FLOOR((UNIX_TIMESTAMP()-updated_at)/900) b, COUNT(*) n, SUM(updated_at - JSON_EXTRACT(event_details,'$.requested_at')) s
        FROM system_event_processes WHERE event_type='Advertising Report' AND event_status IN ('DONE','NO_DATA') AND updated_at >= UNIX_TIMESTAMP()-2*3600 GROUP BY b`);
      for (const x of d as any[]) { const k = String(x.b); buckets[k] ??= { n: 0, s: 0 }; buckets[k].n += Number(x.n); buckets[k].s += Number(x.s || 0); }
      const [p] = await c.query<any[]>(`SELECT
        SUM(event_status='PENDING' AND status=1 AND retry_count<3 AND (event_details IS NULL OR event_details='' OR JSON_EXTRACT(event_details,'$.report_id') IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(event_details,'$.report_id')) IN ('','null'))) todo,
        SUM(event_status IN ('PENDING','IN_PROGRESS') AND status=1 AND retry_count<3 AND JSON_UNQUOTE(JSON_EXTRACT(event_details,'$.report_id')) NOT IN ('','null')) fly,
        SUM(event_status='FAILED' AND updated_at >= UNIX_TIMESTAMP()-3600) failed
        FROM system_event_processes WHERE event_type='Advertising Report'`);
      todo += Number(p[0].todo || 0); fly += Number(p[0].fly || 0); failed += Number(p[0].failed || 0);
    } catch (e) { errs++; if (errs < 3) console.log('err', u.id, String(e).slice(0, 150)); } finally { await c?.end(); }
  });
  console.log('users', (us as any[]).length, 'errors', errs, 'todo', todo, 'in flight', fly, 'failed last 1h', failed);
  for (const k of Object.keys(buckets).sort((a, b) => Number(b) - Number(a))) {
    const b = buckets[k]; const from = new Date(Date.now() - (Number(k) + 1) * 900_000).toISOString().slice(11, 16);
    console.log(`${from} +15m: done ${b.n} (=${b.n * 4}/h) avg build ${Math.round(b.s / b.n / 60)}m`);
  }
  await closeMasterPool();
})().catch(e => { console.error(e); process.exit(1); });

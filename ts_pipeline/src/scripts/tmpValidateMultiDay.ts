/**
 * TEMPORARY validation (account 192 only, delete after): requests one 30-day report per Ads report
 * type, saves it with the new streamed day-by-day saver (saveAdvRowStream) into 192's own tables,
 * and compares every day's rows / cost / clicks / impressions before and after. Also measures the
 * save time and the process memory peak. Writes only 192's report rows (with Amazon's own data).
 */
import 'dotenv/config';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getAdvCredentials } from '../db/queries';
import { buildAdvReportBody, createAdvReport, getAdvReportStatus, streamAdvReportRows } from '../api/advApi';
import { getTableConfig, saveAdvRowStream } from '../savers/advSaver';
import { getTableColumns } from '../utils/sql';
import { advRecordType } from '../crons/shared';

const NAMES = ['SP Targets', 'SP Search Term', 'SP Product Ads', 'SP Campaigns', 'SP Keywords', 'SP Placement',
  'SB Search Term', 'SB Keywords', 'SB Campaigns', 'SD Targeting', 'SD Campaigns'];
const daysAgo = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = daysAgo(31), END = daysAgo(2);
const connect = async (db: string) => connectUserDb(process.env.DB_HOST || '', process.env.DB_USER || '', process.env.DB_PASSWORD || '', db);

async function dayTotals(db: string, table: string, profile: string, mkt: string) {
  const c = await connect(db);
  try {
    const cols = await getTableColumns(c, table, 'throw');
    const sum = (k: string) => (cols.has(k) ? `ROUND(SUM(\`${k}\`), 2)` : 'NULL');
    const scope = cols.has('profile_id') ? 'AND profile_id = ?' : (cols.has('marketplace_id') ? 'AND marketplace_id = ?' : '');
    const [rows] = await c.query<any[]>(
      `SELECT DATE_FORMAT(report_date, '%Y-%m-%d') d, COUNT(*) n, ${sum('cost')} cost, ${sum('clicks')} clicks, ${sum('impressions')} imp
         FROM \`${table}\` WHERE report_date BETWEEN ? AND ? ${scope} GROUP BY report_date`,
      scope ? [START, END, scope.includes('profile') ? profile : mkt] : [START, END]);
    return new Map((rows as any[]).map((r) => [r.d, `${r.n}|${r.cost}|${r.clicks}|${r.imp}`]));
  } finally { await c.end(); }
}

(async () => {
  const [us] = await getMasterPool().query<any[]>(`SELECT db_name FROM users WHERE id = 192`);
  const db = us[0].db_name as string;
  const c0 = await connect(db);
  const [evs] = await c0.query<any[]>(`SELECT e.event_name, e.marketplace, e.marketplace_id, e.profile_id, e.event_details FROM system_event_processes e
    JOIN (SELECT event_name, MAX(id) id FROM system_event_processes WHERE event_type='Advertising Report' AND event_name IN (?) GROUP BY event_name) x ON x.id = e.id`, [NAMES]);
  const first = (evs as any[])[0];
  const creds = await getAdvCredentials(c0, first.marketplace_id, first.profile_id);
  await c0.end();
  if (!creds) throw new Error('no creds');

  const jobs: any[] = [];
  for (const e of evs as any[]) {
    const d = JSON.parse(e.event_details);
    const rt = advRecordType(d);
    const cfg = getTableConfig(d.campaign_type, rt);
    if (!cfg) { console.log(`${e.event_name}: no table config, skipped`); continue; }
    try {
      const id = await createAdvReport(creds as any, buildAdvReportBody(d.campaign_type, rt, START, END)!);
      jobs.push({ name: e.event_name, ct: d.campaign_type, rt, table: cfg.table, id, mkt: e.marketplace_id, mktName: e.marketplace, profile: String(e.profile_id) });
      console.log(`${e.event_name}: requested ${START}..${END}`);
    } catch (err: any) { console.log(`${e.event_name}: request refused ${err?.response?.status} ${JSON.stringify(err?.response?.data).slice(0, 200)}`); }
  }

  const t0 = Date.now();
  for (const j of jobs) {
    let st: any;
    for (;;) {
      try { st = await getAdvReportStatus(creds as any, j.id); } catch (err: any) { console.log(`${j.name}: status error ${err?.code ?? err?.response?.status}, retrying`); await sleep(30_000); continue; }
      if (st.status === 'COMPLETED' || st.status === 'FAILED') break;
      if (Date.now() - t0 > 180 * 60_000) { console.log('gave up waiting'); process.exit(0); }
      await sleep(60_000);
    }
    if (st.status !== 'COMPLETED') { console.log(`${j.name}: FAILED on Amazon`); continue; }

    const before = await dayTotals(db, j.table, j.profile, j.mkt);
    const conn = await connect(db);
    const rss0 = process.memoryUsage().rss; let peak = rss0;
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 100);
    const ts = Date.now();
    let res;
    try {
      res = await saveAdvRowStream(conn, j.ct, j.rt, streamAdvReportRows(st.location ?? st.url), {
        eventIdForDay: () => 0, marketplaceName: j.mktName, marketplaceId: j.mkt, profileId: j.profile,
      });
    } catch (err) { console.log(`${j.name}: SAVE ERROR ${err instanceof Error ? err.message : String(err)}`); clearInterval(timer); await conn.end(); continue; }
    clearInterval(timer); await conn.end();
    const after = await dayTotals(db, j.table, j.profile, j.mkt);
    const days = [...new Set([...before.keys(), ...after.keys()])].sort();
    const diff = days.filter((d) => before.get(d) !== after.get(d));
    console.log(`${j.name} -> ${j.table}: rows ${res?.rows} days ${res?.days.size} noDate ${res?.skippedNoDate} | save ${((Date.now() - ts) / 1000).toFixed(1)}s | memory peak +${((peak - rss0) / 1048576).toFixed(0)}MB | days compared ${days.length}, identical ${days.length - diff.length}`);
    for (const d of diff.slice(0, 6)) console.log(`    ${d}: before ${before.get(d) ?? '-'}  after ${after.get(d) ?? '-'}`);
  }
  await closeMasterPool();
})().catch((e) => { console.error('validate error', e?.code ?? e?.response?.status ?? e?.message ?? e); process.exit(1); });

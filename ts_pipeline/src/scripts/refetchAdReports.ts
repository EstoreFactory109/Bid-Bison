/**
 * One-off re-fetch of the advertising reports that feed Ad Sales, for a single
 * tenant, so the figure can be checked against Amazon BEFORE the widened
 * attribution window ships.
 *
 * WHY THIS EXISTS
 * Amazon attributes a conversion to a click for 14 days — that is what the
 * sales14d / purchases14d columns mean. The seeder's rolling window was 7 days,
 * so every report date stopped being refreshed a week early and every conversion
 * Amazon attributed on days 8-14 was lost for good. Measured on a live account:
 * each date's last write was exactly 7 days after the report date, and sales7d
 * equalled sales14d on every single date — which cannot happen for a real
 * seller, and is the fingerprint of having stopped looking before Amazon
 * finished attributing. Ad Sales read $2,172.28 against Amazon's $2,250.89.
 *
 * Re-requesting those dates now, with the attribution window long closed, is
 * what shows how much was missing.
 *
 * WHY IT BYPASSES THE EVENT PIPELINE
 * Seeding system_event_processes rows would hand the work to whichever pipeline
 * polls first, and the schedule is not under our control. This script calls the
 * Ads API itself and saves through saveAdvData, exactly as the downloader does.
 * Same approach as scripts/backfillDate.ts — but that one submits a separate
 * report per DATE, which is ~3 requests a day and takes hours over a month.
 * Amazon's v3 reporting accepts a date RANGE with timeUnit DAILY and returns one
 * row per day, so a whole month is a single request per report type. advSaver
 * builds its DELETE set from the distinct (report_date, marketplace_id,
 * profile_id) combos actually present in the payload, so a range report replaces
 * every date it covers rather than only the first.
 *
 * SAFETY
 *  • Dry run by default. Nothing is written without --apply.
 *  • --apply writes a JSON backup of every row it may replace, before replacing
 *    it, and prints the path.
 *  • Only the named tenant, marketplace and profile are read or written.
 *  • Only the three reports Ad Sales is computed from are touched.
 *
 * USAGE
 *   cd ts_pipeline
 *   pnpm tsx src/scripts/refetchAdReports.ts --start=2026-08-08 --end=2026-09-08
 *   pnpm tsx src/scripts/refetchAdReports.ts --start=2026-08-08 --end=2026-09-08 \
 *     --amazon=2250.89 --apply
 *
 * OPTIONS
 *   --email=   tenant to target                      (default ankanmandal2001@gmail.com)
 *   --start=   first report date, YYYY-MM-DD         (default 30 days before --end)
 *   --end=     last report date, YYYY-MM-DD          (default yesterday)
 *   --amazon=  Amazon's Ad Sales for the window, to compare against
 *   --only=    comma-separated label prefixes, e.g. --only=SP or --only=SB,SD
 *              (default: all three). Use it to retry just the report that timed
 *              out without re-requesting and replacing the ones that succeeded.
 *   --timeout= minutes to wait per report (default 45)
 *   --reportId= poll a report Amazon is already generating rather than asking
 *              for a new one. Amazon answers an identical in-flight request with
 *              425, so a timed-out run must be resumed by the id it printed.
 *              Requires --only= with a single prefix.
 *   --apply    actually re-fetch and replace; omit for a dry run
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import {
  buildAdvReportBody,
  createAdvReport,
  getAdvReportStatus,
  downloadAdvReport,
} from '../api/advApi';
import { saveAdvData } from '../savers/advSaver';
import type { AdvCredentials } from '../types';

/**
 * The three reports the dashboard's Ad Sales is the sum of — see
 * advertising.repository.getRawMetrics. Deliberately not the whole catalogue:
 * every extra report type is another Amazon request and another table replaced,
 * for a figure this script is not checking.
 */
const REPORTS: ReadonlyArray<{
  label: string; campaignType: string; recordType: string; table: string; salesCol: string;
}> = [
  { label: 'SP Targets',   campaignType: 'SPONSORED_PRODUCTS', recordType: 'targets',   table: 'sp_targeting_report',  salesCol: 'sales14d' },
  // Campaign level, for comparison against the target level: summing target rows
  // can exceed the campaign total, and which one the dashboard sums decides
  // whether Ad Sales lands above or below Amazon's own figure.
  { label: 'SP Campaigns', campaignType: 'SPONSORED_PRODUCTS', recordType: 'campaigns', table: 'sp_campaigns_report',  salesCol: 'sales14d' },
  { label: 'SB Campaigns', campaignType: 'SPONSORED_BRANDS',   recordType: 'campaigns', table: 'sb_campaigns_report',  salesCol: 'sales'   },
  { label: 'SD Campaigns', campaignType: 'SPONSORED_DISPLAY',  recordType: 'campaigns', table: 'sd_campaigns_report',  salesCol: 'sales'   },
];

const POLL_INTERVAL_MS = 20_000;

/**
 * Amazon takes far longer over a date RANGE than over a single day: a 32-day
 * daily targeting report is 5,000+ rows and was still PENDING after 15 minutes.
 * 45 is generous enough not to abandon a report that is genuinely coming, and
 * --timeout raises it further for an unusually large account.
 */
const DEFAULT_TIMEOUT_MIN = 45;

// ── args ──────────────────────────────────────────────────────────────────────

const arg = (name: string): string | undefined => {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return isoDay(d);
};
const shiftDay = (day: string, by: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return isoDay(d);
};

const EMAIL  = arg('email') ?? 'ankanmandal2001@gmail.com';
const END    = arg('end')   ?? daysAgo(1);
const START  = arg('start') ?? shiftDay(END, -29);
const AMAZON = arg('amazon') ? Number(arg('amazon')) : null;
const APPLY  = flag('apply');
const POLL_TIMEOUT_MS = Number(arg('timeout') ?? DEFAULT_TIMEOUT_MIN) * 60 * 1000;

/**
 * --only=SP,SD restricts the run to the reports whose label starts with one of
 * those prefixes. Re-running one report that timed out should not mean
 * re-requesting, and replacing, the two that already succeeded.
 */
const ONLY = (arg('only') ?? '')
  .split(',')
  .map(s => s.trim().toUpperCase())
  .filter(Boolean);
const SELECTED = ONLY.length
  ? REPORTS.filter(r => ONLY.some(p => r.label.toUpperCase().startsWith(p)))
  : REPORTS;

if (!SELECTED.length) {
  console.error(
    `--only=${ONLY.join(',')} matched none of: ${REPORTS.map(r => r.label).join(', ')}`,
  );
  process.exit(1);
}

/**
 * Poll a report Amazon is ALREADY generating instead of submitting a new one.
 *
 * Amazon answers an identical in-flight request with 425 rather than handing
 * back the existing id, so a run that timed out cannot simply be repeated — the
 * id it printed has to be fed back in. One report at a time, since an id names
 * exactly one.
 */
const RESUME_ID = arg('reportId');
if (RESUME_ID && SELECTED.length !== 1) {
  console.error('--reportId names one report, so pass --only= with a single prefix too.');
  process.exit(1);
}

if (!/^\d{4}-\d{2}-\d{2}$/.test(START) || !/^\d{4}-\d{2}-\d{2}$/.test(END)) {
  console.error('--start and --end must be YYYY-MM-DD');
  process.exit(1);
}

const money = (n: number) => `$${n.toFixed(2)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── snapshot ──────────────────────────────────────────────────────────────────

interface Snapshot {
  total: number;
  perReport: Array<{ label: string; sales: number; sales14d: number | null; rows: number; lastWritten: string | null; daysAfter: number | null }>;
}

/**
 * Ad Sales exactly as the dashboard computes it, plus the two things that show
 * whether the attribution window ever closed: sales14d beside sales7d, and how
 * many days after the report date each row was last written.
 */
async function snapshot(
  conn: mysql.Connection,
  marketplaceId: string,
): Promise<Snapshot> {
  const perReport: Snapshot['perReport'] = [];
  let total = 0;

  for (const r of SELECTED) {
    const [[row]] = await conn
      .execute<mysql.RowDataPacket[]>(
        `SELECT IFNULL(SUM(\`${r.salesCol}\`), 0) AS sales,
                ${r.salesCol === 'sales14d' ? 'IFNULL(SUM(sales7d), 0)' : 'NULL'} AS sales14d,
                COUNT(*) AS rows_n,
                DATE_FORMAT(MAX(FROM_UNIXTIME(created_at)), '%Y-%m-%d') AS last_written,
                MAX(DATEDIFF(DATE(FROM_UNIXTIME(created_at)), report_date)) AS days_after
         FROM \`${r.table}\`
         WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`,
        [marketplaceId, START, END],
      )
      .catch(() => [[{ sales: 0, sales14d: null, rows_n: 0, last_written: null, days_after: null }]] as unknown as [mysql.RowDataPacket[]]);

    const sales = Math.round(Number(row?.sales ?? 0) * 100) / 100;
    total += sales;
    perReport.push({
      label:       r.label,
      sales,
      sales14d:    row?.sales14d == null ? null : Math.round(Number(row.sales14d) * 100) / 100,
      rows:        Number(row?.rows_n ?? 0),
      lastWritten: row?.last_written ?? null,
      daysAfter:   row?.days_after == null ? null : Number(row.days_after),
    });
  }

  return { total: Math.round(total * 100) / 100, perReport };
}

function printSnapshot(label: string, s: Snapshot): void {
  console.log(`\n${label}`);
  for (const r of s.perReport) {
    const attr = r.sales14d === null ? '' : `  sales14d=${money(r.sales14d)}${r.sales14d === r.sales ? ' (EQUAL — window never closed)' : ''}`;
    console.log(`  ${r.label.padEnd(13)} ${money(r.sales).padStart(10)}  rows=${String(r.rows).padStart(5)}` +
                `  last written ${r.daysAfter ?? '?'}d after the report date${attr}`);
  }
  console.log(`  ${'AD SALES'.padEnd(13)} ${money(s.total).padStart(10)}`);
  if (AMAZON !== null) {
    const gap = s.total - AMAZON;
    console.log(`  vs Amazon ${money(AMAZON)}: ${gap >= 0 ? '+' : ''}${gap.toFixed(2)} (${((gap / AMAZON) * 100).toFixed(2)}%)`);
  }
}

// ── main ──────────────────────────────────────────────────────────────────────

/**
 * A tenant connection that survives a long wait.
 *
 * Amazon can take 30-45 minutes over a range report, and the DB connection is
 * idle for all of it. Three separate runs were lost to that: two to ENOTFOUND
 * mid-poll and one to "connection is in closed state" at the moment of saving,
 * after the download had already succeeded. Pinging alone only DETECTS a dead
 * socket, so this reconnects instead — the caller reassigns and carries on.
 */
async function keepAlive(
  conn: mysql.Connection,
  config: mysql.ConnectionOptions,
): Promise<mysql.Connection> {
  try {
    await conn.ping();
    return conn;
  } catch {
    console.log('  DB connection went away; reconnecting');
    try { await conn.end(); } catch { /* already gone */ }
    return mysql.createConnection(config);
  }
}

async function main(): Promise<void> {
  const base = {
    host:     process.env.DB_HOST!,
    port:     Number(process.env.DB_PORT ?? 3306),
    user:     process.env.DB_USER!,
    password: process.env.DB_PASSWORD!,
    connectTimeout: 30_000,
  };

  const mainConn = await mysql.createConnection({ ...base, database: process.env.DB_NAME });
  const [users] = await mainConn.execute<mysql.RowDataPacket[]>(
    'SELECT id, name, email, db_name FROM users WHERE email = ? LIMIT 1',
    [EMAIL],
  );
  await mainConn.end();

  const user = users[0];
  if (!user?.db_name) {
    console.error(`No tenant DB for ${EMAIL}`);
    process.exit(1);
  }

  console.log(`tenant   : ${user.name} <${user.email}>  id=${user.id}`);
  console.log(`database : ${user.db_name}`);
  console.log(`window   : ${START} .. ${END}`);
  console.log(`mode     : ${APPLY ? 'APPLY — will re-fetch and replace rows' : 'DRY RUN — nothing will be written'}`);

  const tenantConfig: mysql.ConnectionOptions = { ...base, database: String(user.db_name) };
  let conn = await mysql.createConnection(tenantConfig);

  try {
    const [creds] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT marketplace_id, marketplace, profile_id, credential_details
       FROM user_credentials
       WHERE credential_type = 'Advertising-API' AND status = 1
       LIMIT 1`,
    );
    if (!creds.length) {
      console.error('No active Advertising-API credential for this tenant.');
      process.exit(1);
    }

    const marketplaceId   = String(creds[0].marketplace_id);
    const marketplaceName = String(creds[0].marketplace ?? '');
    const advCreds = JSON.parse(String(creds[0].credential_details)) as AdvCredentials;
    const profileId = String(creds[0].profile_id ?? advCreds.profile_id);
    if (!advCreds.refresh_token || !advCreds.client_id) {
      console.error('Advertising credential is missing refresh_token/client_id.');
      process.exit(1);
    }
    console.log(`marketplace: ${marketplaceId}   profile: ${profileId}`);

    const before = await snapshot(conn, marketplaceId);
    printSnapshot('BEFORE', before);

    if (!APPLY) {
      console.log(`\nplan: ${REPORTS.length} Amazon report request(s), each covering ${START} .. ${END} with DAILY granularity`);
      for (const r of SELECTED) console.log(`  ${r.label} → ${r.table}`);
      console.log('\nDry run — nothing written. To actually re-fetch and replace:');
      console.log(`  pnpm tsx src/scripts/refetchAdReports.ts --email=${EMAIL} --start=${START} --end=${END}` +
                  `${AMAZON !== null ? ` --amazon=${AMAZON}` : ''} --apply`);
      return;
    }

    // Back up every row the re-fetch could replace, before replacing it.
    const backup: Record<string, unknown[]> = {};
    for (const r of SELECTED) {
      const [rows] = await conn
        .execute<mysql.RowDataPacket[]>(
          `SELECT * FROM \`${r.table}\`
           WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`,
          [marketplaceId, START, END],
        )
        .catch(() => [[] as mysql.RowDataPacket[]] as unknown as [mysql.RowDataPacket[]]);
      backup[r.table] = rows;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.resolve(
      process.cwd(),
      `ad_reports.backup.${user.db_name}.${START}_${END}.${stamp}.json`,
    );
    fs.writeFileSync(backupPath, JSON.stringify(backup, null, 2), 'utf8');
    console.log(
      `\nbackup   : ${Object.entries(backup).map(([t, r]) => `${t}=${r.length}`).join(', ')} rows → ${backupPath}`,
    );

    for (const [i, r] of SELECTED.entries()) {
      console.log(`\n[${i + 1}/${SELECTED.length}] ${r.label}: requesting ${START} .. ${END}`);

      const body = buildAdvReportBody(r.campaignType, r.recordType, START, END);
      if (!body) {
        console.log('  no report body for this campaign/record type; skipping');
        continue;
      }

      let reportId: string;
      if (RESUME_ID) {
        // Resuming a report Amazon is already generating — see --reportId.
        reportId = RESUME_ID;
        console.log(`  resuming reportId=${reportId}, polling…`);
      } else {
        try {
          reportId = await createAdvReport(advCreds, body);
        } catch (err) {
          const status = (err as { response?: { status?: number } })?.response?.status;
          if (status === 425) {
            // "Too Early": an identical report is already being generated, and
            // Amazon will not accept a duplicate. Re-requesting can never
            // succeed — the in-flight one has to be polled instead, by the id
            // the run that submitted it printed.
            console.log('  Amazon already has an identical report in flight (425).');
            console.log(`  Re-run with the id from that run's log:`);
            console.log(`    --only="${r.label}" --reportId=<id> --apply`);
            continue;
          }
          // A profile that does not run this ad type answers 400/401.
          console.log(`  Amazon refused the request (${status ?? 'error'}); skipping`);
          continue;
        }
        console.log(`  reportId=${reportId}, polling…`);
      }

      const deadline = Date.now() + POLL_TIMEOUT_MS;
      let downloadUrl: string | undefined;

      while (Date.now() < deadline) {
        await sleep(POLL_INTERVAL_MS);
      // Keep the DB connection warm while we wait. A range report can take 30+
      // minutes, and an idle TCP connection through AWS''' NAT is reaped long
      // before that — the download then succeeds and the save dies on
      // ECONNRESET, which is exactly how the first SD run was lost.
        conn = await keepAlive(conn, tenantConfig);

        // A blip while polling must not lose the report. DNS and TLS both fail
        // transiently over a 45-minute wait — ENOTFOUND on advertising-api.amazon.com
        // killed two runs outright, after Amazon had already spent half an hour
        // generating the report and while a duplicate request would only be
        // answered with 425. Treat a failed status check as "unknown, ask again".
        const status = await getAdvReportStatus(advCreds, reportId).catch((err: unknown) => {
          console.log(`  status check failed (${err instanceof Error ? err.message : err}); retrying`);
          return null;
        });
        if (!status) continue;

        if (status.status === 'COMPLETED') {
          downloadUrl = status.location ?? status.url;
          break;
        }
        if (status.status === 'PENDING' || status.status === 'PROCESSING') {
          console.log(`  ${status.status}…`);
          continue;
        }
        console.log(`  Amazon returned ${status.status}; nothing to save`);
        break;
      }

      if (!downloadUrl) {
        if (Date.now() >= deadline) console.log('  timed out waiting for Amazon; skipping');
        continue;
      }

      const data = await downloadAdvReport(downloadUrl);
      console.log(`  downloaded ${data.length} rows`);
      if (!data.length) continue;

      // The download itself takes time, so check the socket once more rather
      // than discovering it is dead on the first INSERT.
      conn = await keepAlive(conn, tenantConfig);

      // eventId 0: this run owns no system_event_processes row, on purpose.
      const saved = await saveAdvData(
        conn, r.campaignType, r.recordType, data, 0, marketplaceName, marketplaceId, profileId,
      );
      console.log(saved ? '  saved (each date replaced in place)' : '  saver stored nothing');
    }

    const after = await snapshot(conn, marketplaceId);
    printSnapshot('AFTER', after);

    console.log('\nCHANGE');
    const d = (a: number, b: number) => `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(2)}`;
    for (const [i, r] of after.perReport.entries()) {
      const b = before.perReport[i]!;
      console.log(`  ${r.label.padEnd(13)} ${money(b.sales)} → ${money(r.sales)}  (${d(b.sales, r.sales)})`);
    }
    console.log(`  ${'AD SALES'.padEnd(13)} ${money(before.total)} → ${money(after.total)}  (${d(before.total, after.total)})`);
    console.log(`\n  restore if needed: the backup at ${backupPath} holds the previous rows.`);
  } finally {
    await conn.end();
  }
}

main().catch(err => {
  console.error('\nrefetchAdReports failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

/**
 * One-off re-fetch of the all-orders report for a single tenant, so the sales
 * figures can be checked against Amazon BEFORE the frozen-orders fix ships.
 *
 * WHY THIS EXISTS
 * order_report_data is a snapshot of order STATE, not a ledger. Each date used to
 * be fetched exactly once — the morning after purchase — and never revisited, so
 * every order that later shipped, or was cancelled with its item_price dropping
 * to 0, kept the state and the price it had at first sight. Measured on a live
 * account: 67% of order lines three weeks old still read Pending, and Total Sales
 * ran ~15% above Amazon's own Ordered Product Sales while ad sales matched to the
 * cent. Organic sales, being total minus ad sales, absorbed the whole error.
 *
 * WHY IT BYPASSES THE EVENT PIPELINE (this is the important part)
 * Seeding system_event_processes rows would hand the work to whichever pipeline
 * polls first — and in production that is still the OLD code, whose saver deletes
 * by the raw purchase_date string only. It would DUPLICATE these order lines
 * instead of replacing them, inflating the very number we are trying to verify.
 * So this script creates no events: it calls SP-API itself and saves through the
 * new saveSpApiReport, which replaces by amazon_order_id and derives
 * purchase_date_n in the marketplace's local day. Same approach as
 * scripts/backfillDate.ts takes for advertising reports.
 *
 * SAFETY
 *  • Dry run by default. Nothing is written without --apply.
 *  • --apply writes a JSON backup of every row it may touch, before touching it,
 *    and prints the path. Restoring is a plain INSERT of that file.
 *  • Only the named tenant and marketplace are read or written.
 *  • The Amazon window is widened by a day at each end, because the report's
 *    window is UTC while purchase_date_n is now local: without the margin the
 *    first and last local days would come back partially filled and the
 *    comparison would be wrong for reasons that have nothing to do with the bug.
 *
 * USAGE
 *   cd ts_pipeline
 *   pnpm tsx src/scripts/refetchOrders.ts                       # dry run, last 30 days
 *   pnpm tsx src/scripts/refetchOrders.ts --apply                # re-fetch and replace
 *   pnpm tsx src/scripts/refetchOrders.ts \
 *     --email=someone@example.com --start=2026-08-08 --end=2026-09-06 \
 *     --amazon=8572.77 --apply
 *
 * OPTIONS
 *   --email=       tenant to target                 (default ankanmandal2001@gmail.com)
 *   --start=       first local day, YYYY-MM-DD      (default 30 days before --end)
 *   --end=         last local day, YYYY-MM-DD       (default yesterday)
 *   --marketplace= Amazon marketplace id            (default the tenant's SP-API credential)
 *   --amazon=      Amazon's Ordered Product Sales for the window, to compare against
 *   --apply        actually re-fetch and replace; omit for a dry run
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import { createSpReport, getSpReportStatus, downloadSpReport } from '../api/spApi';
import { saveSpApiReport } from '../savers/spApiSaver';
import type { SpCredentials } from '../types';

const REPORT_NAME = 'get_flat_file_all_orders_data_by_order_date_general';

/** Amazon rejects a very long window on this report; 30 days is always accepted. */
const MAX_CHUNK_DAYS = 30;

const POLL_INTERVAL_MS = 20_000;
const POLL_TIMEOUT_MS  = 15 * 60 * 1000;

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
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

const EMAIL  = arg('email') ?? 'ankanmandal2001@gmail.com';
const END    = arg('end')   ?? daysAgo(1);
const START  = arg('start') ?? shiftDay(END, -29);
const AMAZON = arg('amazon') ? Number(arg('amazon')) : null;
const APPLY  = flag('apply');

if (!/^\d{4}-\d{2}-\d{2}$/.test(START) || !/^\d{4}-\d{2}-\d{2}$/.test(END)) {
  console.error('--start and --end must be YYYY-MM-DD');
  process.exit(1);
}
if (daysBetween(START, END) < 0) {
  console.error(`--start (${START}) is after --end (${END})`);
  process.exit(1);
}

const money = (n: number) => `$${n.toFixed(2)}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── snapshot ──────────────────────────────────────────────────────────────────

interface Snapshot {
  orderSales: number;
  adSales:    number;
  organic:    number;
  lines:      number;
  units:      number;
  rawRows:    number;
  pendingPct: number;
  byStatus:   Array<{ status: string; lines: number; gross: number }>;
}

/**
 * The same figures the dashboard shows, computed the same way, so a difference
 * here is a difference there.
 *
 * Order sales collapses duplicate lines and drops cancellations before summing —
 * exactly what advertising.repository.getOrderSales does. Ad sales is the sum the
 * dashboard's getRawMetrics builds from sp_targeting_report.sales14d plus the SB
 * and SD campaign reports. Organic is the remainder, which is why an inflated
 * order total lands entirely on organic while ad sales stays right.
 */
async function snapshot(conn: mysql.Connection, marketplaceId: string): Promise<Snapshot> {
  const [[orders]] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT ROUND(IFNULL(SUM(item_price), 0), 2) AS sales,
            COUNT(*)                            AS lines_n,
            IFNULL(SUM(qty), 0)                 AS units
     FROM (
       SELECT amazon_order_id, sku,
              MAX(item_price) AS item_price,
              MAX(quantity)   AS qty
       FROM order_report_data
       WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?
         AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
         AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
       GROUP BY amazon_order_id, sku
     ) _lines`,
    [marketplaceId, START, END],
  );

  const [[raw]] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS n, ROUND(100 * IFNULL(AVG(order_status = 'Pending'), 0), 1) AS pending_pct
     FROM order_report_data
     WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?`,
    [marketplaceId, START, END],
  );

  const [byStatus] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT COALESCE(order_status, '(blank)') AS status,
            COUNT(*) AS lines_n,
            ROUND(SUM(item_price), 2) AS gross
     FROM (
       SELECT amazon_order_id, sku, MAX(order_status) AS order_status, MAX(item_price) AS item_price
       FROM order_report_data
       WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?
       GROUP BY amazon_order_id, sku
     ) _lines
     GROUP BY status ORDER BY gross DESC`,
    [marketplaceId, START, END],
  );

  // Missing ad tables are normal for an account that runs only one ad type.
  const adSalesFrom = async (sql: string) => {
    const [[row]] = await conn
      .execute<mysql.RowDataPacket[]>(sql, [marketplaceId, START, END])
      .catch(() => [[{ s: 0 }]] as unknown as [mysql.RowDataPacket[]]);
    return Number(row?.s ?? 0);
  };

  const adSales =
    (await adSalesFrom(
      // sales14d, matching the dashboard: Amazon attributes for 14 days and the
      // 7-day column is a strictly smaller subset. See the ATTRIBUTION note in
      // backend/src/utils/advertising-filter.util.ts.
      `SELECT IFNULL(SUM(sales14d), 0) AS s FROM sp_targeting_report
       WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`)) +
    (await adSalesFrom(
      `SELECT IFNULL(SUM(sales), 0) AS s FROM sb_campaigns_report
       WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`)) +
    (await adSalesFrom(
      `SELECT IFNULL(SUM(sales), 0) AS s FROM sd_campaigns_report
       WHERE marketplace_id = ? AND report_date BETWEEN ? AND ?`));

  const orderSales = Number(orders?.sales ?? 0);
  const ad = Math.round(adSales * 100) / 100;

  return {
    orderSales,
    adSales: ad,
    // GREATEST(.., 0) mirrors the repository: ad sales can exceed order sales
    // when Amazon attributes a sale to a click from before the window.
    organic: Math.round(Math.max(orderSales - ad, 0) * 100) / 100,
    lines:   Number(orders?.lines_n ?? 0),
    units:   Number(orders?.units ?? 0),
    rawRows: Number(raw?.n ?? 0),
    pendingPct: Number(raw?.pending_pct ?? 0),
    byStatus: byStatus.map(r => ({
      status: String(r.status),
      lines:  Number(r.lines_n),
      gross:  Number(r.gross ?? 0),
    })),
  };
}

function printSnapshot(label: string, s: Snapshot): void {
  console.log(`\n${label}`);
  console.log(`  total sales (order sales) : ${money(s.orderSales)}`);
  console.log(`  ad sales                  : ${money(s.adSales)}`);
  console.log(`  organic sales             : ${money(s.organic)}`);
  console.log(`  order lines / units       : ${s.lines} / ${s.units}`);
  console.log(`  rows in table             : ${s.rawRows}   (${s.pendingPct}% still "Pending")`);
  for (const b of s.byStatus) {
    console.log(`    ${b.status.padEnd(12)} lines=${String(b.lines).padStart(5)}  gross=${money(b.gross)}`);
  }
  if (AMAZON !== null) {
    const gap = s.orderSales - AMAZON;
    const pct = AMAZON ? (gap / AMAZON) * 100 : 0;
    console.log(`  vs Amazon ${money(AMAZON)}         : ${gap >= 0 ? '+' : ''}${gap.toFixed(2)} (${pct.toFixed(2)}%)`);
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

  const main = await mysql.createConnection({ ...base, database: process.env.DB_NAME });
  const [users] = await main.execute<mysql.RowDataPacket[]>(
    'SELECT id, name, email, db_name FROM users WHERE email = ? LIMIT 1',
    [EMAIL],
  );
  await main.end();

  const user = users[0];
  if (!user?.db_name) {
    console.error(`No tenant DB for ${EMAIL}`);
    process.exit(1);
  }

  console.log(`tenant   : ${user.name} <${user.email}>  id=${user.id}`);
  console.log(`database : ${user.db_name}`);
  console.log(`window   : ${START} .. ${END}  (${daysBetween(START, END) + 1} local days)`);
  console.log(`mode     : ${APPLY ? 'APPLY — will re-fetch and replace rows' : 'DRY RUN — nothing will be written'}`);

  const tenantConfig: mysql.ConnectionOptions = { ...base, database: String(user.db_name) };
  let conn = await mysql.createConnection(tenantConfig);

  try {
    const wantMarketplace = arg('marketplace');
    const [creds] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT marketplace_id, credential_details FROM user_credentials
       WHERE credential_type = 'SP-API' AND status = 1
         ${wantMarketplace ? 'AND marketplace_id = ?' : ''}
       LIMIT 1`,
      wantMarketplace ? [wantMarketplace] : [],
    );
    if (!creds.length) {
      console.error('No active SP-API credential for this tenant/marketplace.');
      process.exit(1);
    }

    const marketplaceId = String(creds[0].marketplace_id);
    const spCreds = JSON.parse(String(creds[0].credential_details)) as SpCredentials;
    if (!spCreds.refresh_token || !spCreds.client_id) {
      console.error('SP-API credential is missing refresh_token/client_id.');
      process.exit(1);
    }
    console.log(`marketplace: ${marketplaceId}`);

    const before = await snapshot(conn, marketplaceId);
    printSnapshot('BEFORE', before);

    // The report window is UTC; purchase_date_n is the marketplace's local day.
    // A day of margin at each end guarantees the first and last local days come
    // back complete instead of clipped.
    const fetchFrom = shiftDay(START, -1);
    const fetchTo   = shiftDay(END, 1);

    const chunks: Array<[string, string]> = [];
    for (let s = fetchFrom; daysBetween(s, fetchTo) >= 0; s = shiftDay(s, MAX_CHUNK_DAYS)) {
      const e = daysBetween(s, fetchTo) < MAX_CHUNK_DAYS ? fetchTo : shiftDay(s, MAX_CHUNK_DAYS - 1);
      chunks.push([s, e]);
    }

    console.log(`\nplan: ${chunks.length} Amazon report request(s) covering ${fetchFrom} .. ${fetchTo} (UTC)`);
    for (const [s, e] of chunks) console.log(`  ${s} .. ${e}`);

    if (!APPLY) {
      console.log('\nDry run — nothing written. To actually re-fetch and replace:');
      console.log(`  pnpm tsx src/scripts/refetchOrders.ts --email=${EMAIL} --start=${START} --end=${END}` +
                  `${AMAZON !== null ? ` --amazon=${AMAZON}` : ''} --apply`);
      return;
    }

    // Back up every row the re-fetch could replace, before replacing it. The
    // saver deletes by amazon_order_id, which can reach a row dated outside the
    // window, so the backup is deliberately wider than the window.
    const [backupRows] = await conn.execute<mysql.RowDataPacket[]>(
      `SELECT * FROM order_report_data
       WHERE marketplace_id = ? AND purchase_date_n BETWEEN ? AND ?`,
      [marketplaceId, shiftDay(START, -3), shiftDay(END, 3)],
    );
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupPath = path.resolve(
      process.cwd(),
      `order_report_data.backup.${user.db_name}.${START}_${END}.${stamp}.json`,
    );
    fs.writeFileSync(backupPath, JSON.stringify(backupRows, null, 2), 'utf8');
    console.log(`\nbackup   : ${backupRows.length} rows → ${backupPath}`);

    const FE = new Set(['A19VAU5U5O7RUS', 'A1VC38T7YXB528', 'A39IBJ37TRP1C6']);
    const NA = new Set(['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2', 'A1AM78C64UM0Y8', 'A2Q3Y263D00KWC']);
    const region = NA.has(marketplaceId) ? 'NA' : FE.has(marketplaceId) ? 'FE' : 'EU';

    for (const [i, [from, to]] of chunks.entries()) {
      console.log(`\n[${i + 1}/${chunks.length}] requesting ${from} .. ${to}`);

      const reportId = await createSpReport(
        spCreds,
        marketplaceId,
        REPORT_NAME.toUpperCase(),
        `${from}T00:00:00Z`,
        `${to}T23:59:59Z`,
      );
      console.log(`  reportId=${reportId}, polling…`);

      const deadline = Date.now() + POLL_TIMEOUT_MS;
      let documentId: string | undefined;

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
        const status = await getSpReportStatus(spCreds, marketplaceId, reportId).catch((err: unknown) => {
          console.log(`  status check failed (${err instanceof Error ? err.message : err}); retrying`);
          return null;
        });
        if (!status) continue;

        if (status.processingStatus === 'DONE') {
          documentId = status.reportDocumentId;
          break;
        }
        if (status.processingStatus === 'IN_QUEUE' || status.processingStatus === 'IN_PROGRESS') {
          console.log(`  ${status.processingStatus}…`);
          continue;
        }
        // CANCELLED means Amazon found nothing in the window — not an error.
        console.log(`  Amazon returned ${status.processingStatus}; nothing to save for this chunk`);
        break;
      }

      if (!documentId) {
        if (Date.now() >= deadline) console.log('  timed out waiting for Amazon; skipping this chunk');
        continue;
      }

      const raw = await downloadSpReport(spCreds, marketplaceId, documentId);
      console.log(`  downloaded ${raw.length} bytes`);

      // The download itself takes time, so check the socket once more rather
      // than discovering it is dead on the first INSERT.
      conn = await keepAlive(conn, tenantConfig);

      // eventId 0: this run owns no system_event_processes row, on purpose — see
      // the header. Nothing reads order_report_data.system_event_process_id.
      const saved = await saveSpApiReport(conn, REPORT_NAME, raw, 0, marketplaceId, region);
      console.log(saved ? '  saved (rows replaced by order id)' : '  report held no rows; nothing changed');
    }

    const after = await snapshot(conn, marketplaceId);
    printSnapshot('AFTER', after);

    console.log('\nCHANGE');
    const d = (a: number, b: number) => `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(2)}`;
    console.log(`  total sales   : ${money(before.orderSales)} → ${money(after.orderSales)}  (${d(before.orderSales, after.orderSales)})`);
    console.log(`  ad sales      : ${money(before.adSales)} → ${money(after.adSales)}  (${d(before.adSales, after.adSales)})`);
    console.log(`  organic sales : ${money(before.organic)} → ${money(after.organic)}  (${d(before.organic, after.organic)})`);
    console.log(`  rows          : ${before.rawRows} → ${after.rawRows}`);
    console.log(`  still Pending : ${before.pendingPct}% → ${after.pendingPct}%`);

    if (after.rawRows > before.rawRows * 1.5) {
      console.log('\n  WARNING: the row count jumped — that is the signature of rows being');
      console.log('  duplicated rather than replaced. Restore from the backup above and');
      console.log('  check that this script is running the NEW saveTsv.');
    }
    console.log(`\n  restore if needed: the backup at ${backupPath} holds the previous rows.`);
  } finally {
    await conn.end();
  }
}

main().catch(err => {
  console.error('\nrefetchOrders failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

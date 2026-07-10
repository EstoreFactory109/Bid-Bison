/**
 * One-off diagnostic: reproduce createAdvReport / createSpReport against the LIVE
 * Amazon APIs for a chosen tenant, printing the real 200 reportId or the exact
 * 4xx response body. Read-only diagnostic — a created report is just a data pull,
 * it does not mutate the seller account.
 *
 *   DB_HOST=... DB_USER=... DB_PASSWORD=... \
 *   npx ts-node src/scripts/validateReports.ts <db_name> <adv|sp|both>
 */
import mysql from 'mysql2/promise';
import { connectUserDb } from '../db/userDb';
import { getAdvCredentials, getSpCredentials } from '../db/queries';
import { buildAdvReportBody, createAdvReport } from '../api/advApi';
import { createSpReport } from '../api/spApi';

const DB_HOST = process.env.DB_HOST!;
const DB_USER = process.env.DB_USER!;
const DB_PASS = process.env.DB_PASSWORD!;

// (campaign_type, record_type) pairs — one working control + the broken ones.
const ADV_TYPES: Array<[string, string]> = [
  ['SPONSORED_PRODUCTS', 'campaigns'],       // control — should 200
  ['SPONSORED_PRODUCTS', 'keywords'],
  ['SPONSORED_PRODUCTS', 'campaignPlacement'],
  ['SPONSORED_BRANDS', 'keywords'],
  ['SPONSORED_BRANDS', 'search_term'],
  ['SPONSORED_BRANDS_VIDEO', 'campaigns'],
  ['SPONSORED_DISPLAY', 'campaigns'],
  ['SPONSORED_DISPLAY', 'targets'],
  ['SPONSORED_DISPLAY', 'asins'],
];

const SP_TYPES = [
  'get_sales_and_traffic_report',            // control (date-range) — should 200
  'get_merchant_listings_all_data',
  'get_fba_myi_all_inventory_data',
  'get_afn_inventory_data',
];

function errBody(err: unknown): string {
  const e = err as { response?: { status?: number; data?: unknown }; message?: string };
  const status = e?.response?.status;
  const data = e?.response?.data;
  return `status=${status} body=${JSON.stringify(data ?? e?.message ?? String(err)).substring(0, 700)}`;
}

async function main() {
  const dbName = process.argv[2];
  const mode = process.argv[3] || 'both';
  if (!dbName) { console.error('usage: validateReports.ts <db_name> <adv|sp|both>'); process.exit(1); }

  const conn: mysql.Connection = await connectUserDb(DB_HOST, DB_USER, DB_PASS, dbName);
  const start = '2026-07-08', end = '2026-07-08';

  try {
    if (mode === 'adv' || mode === 'both') {
      // pick one active ADV credential (marketplace + profile)
      const [rows] = await conn.execute<mysql.RowDataPacket[]>(
        "SELECT marketplace_id, profile_id FROM user_credentials WHERE credential_type='Advertising-API' AND status=1 AND profile_id IS NOT NULL LIMIT 1",
      );
      if (!rows.length) { console.log('ADV: no active Advertising-API credential'); }
      else {
        const { marketplace_id, profile_id } = rows[0] as { marketplace_id: string; profile_id: string };
        const creds = await getAdvCredentials(conn, marketplace_id, String(profile_id));
        console.log(`\n=== ADV validation (mkt=${marketplace_id} profile=${profile_id}) ===`);
        for (const [ct, rt] of ADV_TYPES) {
          const body = buildAdvReportBody(ct, rt, start, end);
          if (!body) { console.log(`  ${ct}/${rt}: NO CONFIG (buildAdvReportBody returned null)`); continue; }
          try {
            const id = await createAdvReport(creds as never, body);
            console.log(`  ${ct}/${rt}: OK reportId=${id}`);
          } catch (err) {
            console.log(`  ${ct}/${rt}: FAIL ${errBody(err)}`);
          }
          await new Promise(r => setTimeout(r, 1200));
        }
      }
    }

    if (mode === 'sp' || mode === 'both') {
      const [rows] = await conn.execute<mysql.RowDataPacket[]>(
        "SELECT marketplace_id FROM user_credentials WHERE credential_type='SP-API' AND status=1 LIMIT 1",
      );
      if (!rows.length) { console.log('SP: no active SP-API credential'); }
      else {
        const marketplace_id = (rows[0] as { marketplace_id: string }).marketplace_id;
        const creds = await getSpCredentials(conn, marketplace_id);
        console.log(`\n=== SP validation (mkt=${marketplace_id}) ===`);
        for (const rn of SP_TYPES) {
          try {
            const id = await createSpReport(creds as never, marketplace_id, rn.toUpperCase(), start, end);
            console.log(`  ${rn}: OK reportId=${id}`);
          } catch (err) {
            console.log(`  ${rn}: FAIL ${errBody(err)}`);
          }
          await new Promise(r => setTimeout(r, 2500));
        }
      }
    }
  } finally {
    await conn.end();
  }
}

main().catch(err => { console.error('fatal', err); process.exit(1); });

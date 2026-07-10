/**
 * Manual product catalog-data sync for ONE account (by email).
 *
 * Fills image_url / item_name / brand_name in product_report_data for the whole
 * catalog (advertised AND not-yet-advertised products) by querying Amazon's
 * Catalog Items API (images + summaries) — the same logic the 4-hourly cron and
 * the "Sync product images" button run, but scoped to a single account and looped
 * until the catalog is fully covered (each underlying call is capped, so we repeat
 * until no more products are missing or Amazon has nothing left to give).
 *
 * It does NOT re-download the Merchant Listings report — it enriches products that
 * already exist in product_report_data. (Use `sync-stock` for a listings refresh.)
 *
 * Usage:
 *   pnpm sync-products <email> [marketplaceId]
 *
 * Examples:
 *   pnpm sync-products nodes38713@heavty.com                 # all SP-API marketplaces
 *   pnpm sync-products nodes38713@heavty.com ATVPDKIKX0DER   # just the US marketplace
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getSpCredentials } from '../db/queries';
import { syncProductImagesAfterReport } from '../savers/spApiSaver';
import { SP_CREDENTIALS } from '../types';

const MAX_ROUNDS = 50; // safety cap: each round processes up to IMAGE_SYNC_CAP (2000) ASINs

async function getUserByEmail(email: string): Promise<{ id: number; db_name: string } | null> {
  const pool = getMasterPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT id, db_name FROM users WHERE email = ? LIMIT 1',
    [email],
  );
  const r = rows[0] as mysql.RowDataPacket | undefined;
  if (!r || !r['db_name']) return null;
  return { id: Number(r['id']), db_name: String(r['db_name']) };
}

async function getSpMarketplaceIds(conn: mysql.Connection): Promise<string[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    'SELECT DISTINCT marketplace_id FROM user_credentials WHERE credential_type = ? AND marketplace_id IS NOT NULL AND marketplace_id != ""',
    [SP_CREDENTIALS],
  );
  return (rows as mysql.RowDataPacket[]).map(r => String(r['marketplace_id'])).filter(Boolean);
}

/** Count catalog ASINs still lacking a row with BOTH a non-empty image and title. */
async function countMissing(conn: mysql.Connection, marketplaceId: string): Promise<number> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM (
       SELECT a.asin
       FROM (
         SELECT DISTINCT advertised_asin AS asin FROM sp_advertised_product_report WHERE marketplace_id = ?
         UNION
         SELECT DISTINCT asin1 AS asin FROM product_report_data WHERE marketplace_id = ?
       ) a
       LEFT JOIN product_report_data p
         ON p.asin1 = a.asin AND p.marketplace_id = ?
        AND p.image_url IS NOT NULL AND p.image_url <> ''
        AND p.item_name IS NOT NULL AND p.item_name <> ''
       WHERE a.asin IS NOT NULL AND a.asin <> '' AND p.asin1 IS NULL
     ) t`,
    [marketplaceId, marketplaceId, marketplaceId],
  );
  return Number((rows[0] as mysql.RowDataPacket)?.['c'] ?? 0);
}

async function syncMarketplace(conn: mysql.Connection, marketplaceId: string): Promise<void> {
  const creds = await getSpCredentials(conn, marketplaceId);
  if (!creds) throw new Error(`No SP-API credentials for marketplace_id=${marketplaceId}`);

  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const before = await countMissing(conn, marketplaceId);
    if (before === 0) { console.log('   ✓  all products complete'); break; }

    console.log(`   round ${round}: ${before} product(s) missing image/title — fetching...`);
    await syncProductImagesAfterReport(conn, creds, marketplaceId);

    const after = await countMissing(conn, marketplaceId);
    console.log(`   round ${round}: ${before} → ${after} remaining`);

    // No progress means the remaining ASINs have no image/title in Amazon's catalog
    // (nothing more to fetch) — stop rather than loop forever.
    if (after >= before) {
      console.log(`   ○  ${after} product(s) have no catalog image/title in Amazon — leaving blank`);
      break;
    }
  }
}

async function main() {
  const email          = (process.argv[2] ?? '').trim();
  const argMarketplace = (process.argv[3] ?? '').trim();

  console.log('\n════════════════════════════════════════════════════');
  console.log('  PRODUCT CATALOG SYNC — images + brand/title');
  console.log('════════════════════════════════════════════════════\n');

  if (!email) {
    console.error('Usage: pnpm sync-products <email> [marketplaceId]');
    process.exit(1);
  }

  const account = await getUserByEmail(email);
  if (!account) { console.error(`Account ${email} not found (or has no db_name).`); await closeMasterPool(); process.exit(1); }

  const host = process.env.DB_HOST     ?? '';
  const user = process.env.DB_USER     ?? '';
  const pass = process.env.DB_PASSWORD ?? '';

  const conn = await connectUserDb(host, user, pass, account.db_name);
  let failures = 0;

  try {
    const marketplaceIds = argMarketplace ? [argMarketplace] : await getSpMarketplaceIds(conn);
    if (!marketplaceIds.length) {
      console.error('No SP-API marketplaces found for this account.');
      return;
    }

    console.log(`  Account     : ${email} (id=${account.id}, ${account.db_name})`);
    console.log(`  Marketplaces: ${marketplaceIds.join(', ')}\n`);

    for (const mktId of marketplaceIds) {
      console.log(`▶ ${mktId}`);
      try {
        await syncMarketplace(conn, mktId);
        console.log('');
      } catch (err) {
        failures++;
        console.log(`   ✗  ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
  } finally {
    await conn.end().catch(() => {});
    await closeMasterPool();
  }

  console.log('════════════════════════════════════════════════════');
  console.log(failures ? `  ✗  ${failures} marketplace(s) failed` : '  ✅  Done');
  console.log('════════════════════════════════════════════════════\n');

  process.exit(failures ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});

/**
 * Manual stock-quantity sync.
 *
 * Pulls the GET_MERCHANT_LISTINGS_ALL_DATA report from Amazon SP-API (which
 * carries per-SKU stock under the `quantity` column) and refreshes stock in the
 * tenant's `product_report_data` table — the source the product-list page reads.
 *
 * It UPSERTs on (marketplace_id, seller_sku):
 *   • existing rows  → only stock fields are updated (stock_quantity, quantity,
 *                      stock_availability). User-entered / enrichment columns
 *                      (cogs, gst_slab, price, image_url, …) are left untouched.
 *   • new SKUs       → inserted with the core listing fields from the report.
 *
 * Because product_report_data has no unique key on SKU, we never blind-insert
 * (which would create duplicate product rows) and never delete (which would wipe
 * user data + images). Synchronous: create → poll → download → save, right now.
 *
 * Usage:
 *   pnpm sync-stock <userId> [marketplaceId]
 *
 * Examples:
 *   pnpm sync-stock 187                     # all SP-API marketplaces for the user
 *   pnpm sync-stock 187 ATVPDKIKX0DER       # just the US marketplace
 */
import 'dotenv/config';
import mysql from 'mysql2/promise';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getSpCredentials } from '../db/queries';
import { createSpReport, getSpReportStatus, downloadSpReport } from '../api/spApi';
import { syncFbaStockAfterReport } from '../savers/spApiSaver';
import { sleep } from '../utils/retry';
import { SP_CREDENTIALS } from '../types';

const REPORT_TYPE   = 'GET_MERCHANT_LISTINGS_ALL_DATA';
const POLL_MS       = 15_000;  // poll every 15s
const MAX_POLL_ROUNDS = 40;    // ~10 min max wait per marketplace

// ─── Helpers ───────────────────────────────────────────────────────────────

function toInt(v: unknown): number {
  const n = parseInt(String(v ?? '').replace(/[^0-9-]/g, ''), 10);
  return Number.isNaN(n) ? 0 : n;
}

function toFloat(v: unknown): number {
  const n = parseFloat(String(v ?? ''));
  return Number.isNaN(n) ? 0 : n;
}

/** Same header normalization the pipeline's spApiSaver uses. */
function parseTsv(content: string): Record<string, string>[] {
  const lines = content.split('\n').filter(l => l.trim() !== '');
  if (lines.length < 2) return [];
  const headers = lines[0].split('\t').map(h => h.trim().replace(/-/g, '_').toLowerCase());
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const values = lines[i].split('\t');
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => { row[h] = (values[idx] ?? '').trim(); });
    rows.push(row);
  }
  return rows;
}

async function getUserDbName(userId: number): Promise<string | null> {
  const pool = getMasterPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT db_name FROM users WHERE id = ?',
    [userId],
  );
  return rows.length ? String((rows[0] as mysql.RowDataPacket)['db_name']) : null;
}

interface MarketplaceMeta { marketplace: string; region: string }

async function getMarketplaceMeta(conn: mysql.Connection, marketplaceId: string): Promise<MarketplaceMeta> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    'SELECT marketplace, region FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1',
    [SP_CREDENTIALS, marketplaceId],
  );
  const r = rows[0] as mysql.RowDataPacket | undefined;
  return { marketplace: String(r?.['marketplace'] ?? ''), region: String(r?.['region'] ?? '') };
}

async function getSpMarketplaceIds(conn: mysql.Connection): Promise<string[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    'SELECT DISTINCT marketplace_id FROM user_credentials WHERE credential_type = ? AND marketplace_id IS NOT NULL AND marketplace_id != ""',
    [SP_CREDENTIALS],
  );
  return (rows as mysql.RowDataPacket[]).map(r => String(r['marketplace_id'])).filter(Boolean);
}

// ─── Per-marketplace sync ────────────────────────────────────────────────────

interface SyncStats { updated: number; inserted: number; skipped: number; rows: number; fbaUpdated: number }

async function syncMarketplace(conn: mysql.Connection, marketplaceId: string): Promise<SyncStats> {
  const stats: SyncStats = { updated: 0, inserted: 0, skipped: 0, rows: 0, fbaUpdated: 0 };

  const creds = await getSpCredentials(conn, marketplaceId);
  if (!creds) throw new Error(`No SP-API credentials for marketplace_id=${marketplaceId}`);

  const { marketplace, region } = await getMarketplaceMeta(conn, marketplaceId);

  // 1. Request the report (snapshot report — Amazon ignores the date window,
  //    but createSpReport requires one, so we pass a recent 1-day window).
  const end   = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - 1);

  console.log(`   ⏳  requesting ${REPORT_TYPE}...`);
  const reportId = await createSpReport(creds, marketplaceId, REPORT_TYPE, start.toISOString(), end.toISOString());

  // 2. Poll until DONE.
  let documentId: string | undefined;
  for (let round = 1; ; round++) {
    const st = await getSpReportStatus(creds, marketplaceId, reportId);
    if (st.processingStatus === 'DONE') { documentId = st.reportDocumentId; break; }
    if (st.processingStatus === 'FATAL' || st.processingStatus === 'CANCELLED') {
      throw new Error(`Amazon report ${st.processingStatus}`);
    }
    if (round >= MAX_POLL_ROUNDS) throw new Error(`Timed out after ${MAX_POLL_ROUNDS} polls`);
    console.log(`   … ${st.processingStatus} (poll ${round}/${MAX_POLL_ROUNDS}) — waiting ${POLL_MS / 1000}s`);
    await sleep(POLL_MS);
  }
  if (!documentId) throw new Error('Report DONE but no reportDocumentId');

  // 3. Download + parse.
  const raw  = await downloadSpReport(creds, marketplaceId, documentId);
  const rows = parseTsv(raw.toString('utf8'));
  stats.rows = rows.length;
  if (!rows.length) { console.log('   ○  report returned no rows'); return stats; }

  // 4. UPSERT stock by (marketplace_id, seller_sku).
  const [exRows] = await conn.execute<mysql.RowDataPacket[]>(
    'SELECT seller_sku FROM product_report_data WHERE marketplace_id = ? AND seller_sku IS NOT NULL',
    [marketplaceId],
  );
  const existing = new Set((exRows as mysql.RowDataPacket[]).map(r => String(r['seller_sku'])));
  const now = Math.floor(Date.now() / 1000);

  await conn.beginTransaction();
  try {
    for (const row of rows) {
      const sku = row['seller_sku'];
      if (!sku) { stats.skipped++; continue; }

      const qty   = toInt(row['quantity']);
      const avail = qty > 0 ? 1 : 0;

      if (existing.has(sku)) {
        // Only stock fields — never clobber user-entered/enrichment columns.
        await conn.execute(
          `UPDATE product_report_data
              SET stock_quantity = ?, quantity = ?, stock_availability = ?,
                  source = 'manual_stock_sync', updated_at = ?
            WHERE marketplace_id = ? AND seller_sku = ?`,
          [qty, qty, avail, now, marketplaceId, sku],
        );
        stats.updated++;
      } else {
        await conn.execute(
          `INSERT INTO product_report_data
             (seller_sku, marketplace_id, marketplace, region, item_name, status,
              asin1, listing_id, fulfillment_channel, open_date, product_id, price,
              stock_quantity, quantity, stock_availability, source, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            sku, marketplaceId, marketplace || null, region || null,
            row['item_name'] || null, row['status'] || null, row['asin1'] || null,
            row['listing_id'] || null, row['fulfillment_channel'] || null,
            row['open_date'] || null, row['product_id'] || null, toFloat(row['price']),
            qty, qty, avail, 'manual_stock_sync', now, now,
          ],
        );
        existing.add(sku);
        stats.inserted++;
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  }

  // FBA listings report 0 merchant quantity — overlay their real fulfillable units
  // from the FBA inventory table (if present in this tenant). Best-effort.
  try {
    stats.fbaUpdated = await syncFbaStockAfterReport(conn, marketplaceId);
  } catch (err) {
    console.log(`   ⚠  FBA stock overlay skipped: ${err instanceof Error ? err.message : String(err)}`);
  }

  return stats;
}

// ─── Entry point ─────────────────────────────────────────────────────────────

async function main() {
  const userId        = Number(process.argv[2] ?? '');
  const argMarketplace = (process.argv[3] ?? '').trim();

  console.log('\n════════════════════════════════════════════════════');
  console.log('  STOCK SYNC — GET_MERCHANT_LISTINGS_ALL_DATA');
  console.log('════════════════════════════════════════════════════\n');

  if (!userId || Number.isNaN(userId)) {
    console.error('Usage: pnpm sync-stock <userId> [marketplaceId]');
    process.exit(1);
  }

  const dbName = await getUserDbName(userId);
  if (!dbName) { console.error(`User ${userId} not found.`); await closeMasterPool(); process.exit(1); }

  const host = process.env.DB_HOST     ?? '';
  const user = process.env.DB_USER     ?? '';
  const pass = process.env.DB_PASSWORD ?? '';

  const conn = await connectUserDb(host, user, pass, dbName);

  const total: SyncStats = { updated: 0, inserted: 0, skipped: 0, rows: 0, fbaUpdated: 0 };
  let failures = 0;

  try {
    const marketplaceIds = argMarketplace ? [argMarketplace] : await getSpMarketplaceIds(conn);
    if (!marketplaceIds.length) {
      console.error('No SP-API marketplaces found for this user.');
      return;
    }

    console.log(`  User       : ${userId} (${dbName})`);
    console.log(`  Marketplaces: ${marketplaceIds.join(', ')}\n`);

    for (const mktId of marketplaceIds) {
      console.log(`▶ ${mktId}`);
      try {
        const s = await syncMarketplace(conn, mktId);
        total.updated    += s.updated;
        total.inserted   += s.inserted;
        total.skipped    += s.skipped;
        total.rows       += s.rows;
        total.fbaUpdated += s.fbaUpdated;
        console.log(`   ✅  ${s.updated} updated, ${s.inserted} inserted (${s.rows} report rows); FBA stock overlay: ${s.fbaUpdated} rows\n`);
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
  console.log(`  Report rows : ${total.rows}`);
  console.log(`  ✅ Updated  : ${total.updated}`);
  console.log(`  ➕ Inserted : ${total.inserted}`);
  console.log(`  ⊘  Skipped  : ${total.skipped} (no seller_sku)`);
  console.log(`  📦 FBA stock overlay: ${total.fbaUpdated} rows`);
  if (failures) console.log(`  ✗  Failed marketplaces: ${failures}`);
  console.log('════════════════════════════════════════════════════\n');

  process.exit(failures && !total.rows ? 1 : 0);
}

main().catch(err => {
  console.error('Fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});

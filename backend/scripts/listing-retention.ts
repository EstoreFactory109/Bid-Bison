/**
 * Old listings snapshots in product_report_data (services/listing-retention.service.ts).
 * DRY RUN unless --apply: prints rows, kept pairs and how many rows would go.
 *
 * Usage:
 *   npx tsx scripts/listing-retention.ts <userId[,userId...]|all> [--apply] [--optimize] [--keep-days=14] [--min-rows=100000]
 *
 * `all` takes every tenant with at least --min-rows rows (default 100,000), largest first.
 * Run --apply only after the dry run numbers have been checked. --optimize (with --apply) then
 * rebuilds the table of every tenant that had rows deleted, so the disk space comes back.
 */
import 'dotenv/config';
import type { RowDataPacket } from 'mysql2/promise';

const { pool } = await import('../src/config/db.js');
const { listingRetentionService } = await import('../src/services/listing-retention.service.js');

const args = process.argv.slice(2);
const target = (args.find((a) => !a.startsWith('--')) ?? '').trim();
const apply = args.includes('--apply');
const optimize = apply && args.includes('--optimize');
const num = (name: string, d: number) => {
  const v = args.find((a) => a.startsWith(`--${name}=`));
  const n = v ? Number(v.split('=')[1]) : d;
  return Number.isFinite(n) ? n : d;
};
const keepDays = num('keep-days', 14);
const minRows = num('min-rows', 100_000);

if (!target) {
  console.error('Usage: listing-retention.ts <userId[,userId...]|all> [--apply] [--optimize] [--keep-days=14] [--min-rows=100000]');
  process.exit(1);
}
if (keepDays < 10) {
  console.error('--keep-days must be at least 10 (the price-change alert compares with a row 7+ days old).');
  process.exit(1);
}

let dbs: string[];
if (target === 'all') {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT t.TABLE_SCHEMA AS db FROM information_schema.TABLES t
      JOIN users u ON u.db_name = t.TABLE_SCHEMA
     WHERE t.TABLE_NAME = 'product_report_data' AND t.TABLE_ROWS >= ?
     ORDER BY t.TABLE_ROWS DESC`,
    [minRows],
  );
  dbs = rows.map((r) => String(r['db']));
} else {
  const ids = target.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  const [rows] = await pool.query<RowDataPacket[]>(`SELECT db_name FROM users WHERE id IN (?) AND db_name IS NOT NULL`, [ids]);
  dbs = rows.map((r) => String(r['db_name']));
}

console.log(`${apply ? 'APPLY' : 'DRY RUN'}${optimize ? ' + OPTIMIZE' : ''}: ${dbs.length} tenant(s), keep ${keepDays} days`);
let totalDeleted = 0;
for (const db of dbs) {
  try {
    const r = await listingRetentionService.run(db, { dryRun: !apply, keepDays });
    const pct = r.rows ? Math.round((r.deletable / r.rows) * 100) : 0;
    console.log(`${db}: rows=${r.rows} kept_pairs=${r.kept_pairs} deletable=${r.deletable} (${pct}%) deleted=${r.deleted} filled=${r.filled} ${Math.round(r.ms / 1000)}s`);
    totalDeleted += r.deleted;
    if (optimize && r.deleted > 0) {
      try {
        const o = await listingRetentionService.optimize(db);
        console.log(`${db}: optimized ${o.before_mb} MB -> ${o.after_mb} MB ${Math.round(o.ms / 1000)}s`);
      } catch (err) {
        console.log(`${db}: OPTIMIZE SKIPPED (${err instanceof Error ? err.message : String(err)}); rows are deleted, run --optimize again later`);
      }
    }
  } catch (err) {
    console.log(`${db}: FAILED ${err instanceof Error ? err.message : String(err)}`);
  }
}
console.log(`done: ${totalDeleted} rows deleted`);
process.exit(0);

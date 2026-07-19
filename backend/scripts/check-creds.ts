import 'dotenv/config';
import { getTenantPool } from '../src/lib/tenant-db.js';
import type { RowDataPacket } from 'mysql2/promise';

// Check user 191 (3 marketplaces) and user 187 (Ankan)
for (const [label, dbName, mid] of [
  ['User 191 (US)', 'esf_db_a87598faad_ayan_mmmmmmmmmmmmm', 'ATVPDKIKX0DER'],
  ['User 187 (US)', 'esf_db_2bc3c6b514_ankan_mandal',       'ATVPDKIKX0DER'],
] as [string, string, string][]) {
  const pool = getTenantPool(dbName);
  console.log(`\n=== ${label} ===`);

  // Table columns
  const [cols] = await pool.query<RowDataPacket[]>(`SHOW COLUMNS FROM fba_sales_and_traffic_report`);
  console.log('Columns:', cols.map((c: RowDataPacket) => c['Field']));

  // Total row count
  const [cnt] = await pool.query<RowDataPacket[]>(`SELECT COUNT(*) as cnt FROM fba_sales_and_traffic_report WHERE marketplace_id = ?`, [mid]);
  console.log('Total rows for marketplace:', cnt[0]?.['cnt']);

  // Most recent rows
  const [recent] = await pool.query<RowDataPacket[]>(
    `SELECT * FROM fba_sales_and_traffic_report WHERE marketplace_id = ? ORDER BY 1 DESC LIMIT 3`,
    [mid]
  );
  console.log('Most recent rows:', JSON.stringify(recent, null, 2));
}
process.exit(0);

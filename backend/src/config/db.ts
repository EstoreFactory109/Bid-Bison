import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../db/schema.js';

/** Parsed `DB_POOL_LIMIT` (default 10). Caps at 100 to avoid misconfiguration. */
function mainDbPoolLimit(): number {
  const d = 10;
  const n = Number.parseInt(process.env['DB_POOL_LIMIT'] ?? String(d), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 100) : d;
}

export const pool = mysql.createPool({
  host:               process.env['DB_HOST'] ?? 'localhost',
  port:               Number(process.env['DB_PORT'] ?? '3306'),
  user:               process.env['DB_USER'] ?? 'root',
  password:           process.env['DB_PASSWORD'] ?? '',
  database:           process.env['DB_NAME'] ?? 'bidbison',
  waitForConnections: true,
  connectionLimit:    mainDbPoolLimit(),
  typeCast(field, next) {
    if (field.type === 'TINY' && field.length === 1) {
      return field.string() === '1';
    }
    return next();
  },
});

export const db = drizzle(pool, { schema, mode: 'default' });

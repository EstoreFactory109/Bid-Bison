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
  // Keep idle connections alive, and retire the ones that go stale anyway.
  //
  // Without this the pool holds a connection open indefinitely between requests,
  // and anything on the path to the database — a NAT gateway, a VPN, a home
  // router — silently drops the idle TCP session. The pool does not notice: it
  // hands the dead socket to the next caller, which fails with ECONNRESET. Since
  // userRepository.findById() runs on this pool for EVERY authenticated request,
  // one dropped connection reads to the user as the whole app losing its data —
  // every page showing "No data", with the real cause three layers down.
  //
  // Keepalive probes stop the drop happening; idleTimeout is the backstop for
  // when it happens anyway. tenant-db.ts already recycles its pools this way,
  // which is why tenant queries survived while main-DB ones did not.
  enableKeepAlive:        true,
  keepAliveInitialDelay:  10_000,
  idleTimeout:            60_000,
  typeCast(field, next) {
    if (field.type === 'TINY' && field.length === 1) {
      return field.string() === '1';
    }
    return next();
  },
});

export const db = drizzle(pool, { schema, mode: 'default' });

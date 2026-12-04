import { AsyncLocalStorage } from 'node:async_hooks';
import mysql from 'mysql2/promise';

const poolCache = new Map<string, mysql.Pool>();

/**
 * Page requests and background jobs get SEPARATE pools per tenant. With one shared pool of 5, a
 * tenant's recommendation job (minutes-long product_report_data reads on a 9.6M-row table) held
 * every connection and the Dashboard's requests queued behind it: 0 of 5 sections after 124 s
 * (Trueline Automotive, Master Tops, 4 Dec 2026). The API middleware marks a request with
 * `runAsApiRequest`; everything else (workers, scheduler, scripts) keeps the plain pool.
 */
const apiRequest = new AsyncLocalStorage<true>();
const API_SUFFIX = '#api';

/** Runs `fn` (an API request's handler chain) on the tenants' page-request pools. */
export function runAsApiRequest<T>(fn: () => T): T {
  return apiRequest.run(true, fn);
}

/** Express middleware form of runAsApiRequest. */
export function apiPoolMiddleware(_req: unknown, _res: unknown, next: () => void): void {
  apiRequest.run(true, next);
}

const poolKey = (dbName: string): string => (apiRequest.getStore() ? `${dbName}${API_SUFFIX}` : dbName);
const dbOfKey = (key: string): string => (key.endsWith(API_SUFFIX) ? key.slice(0, -API_SUFFIX.length) : key);

/**
 * Last time each tenant pool was actually *used* — not merely handed out.
 *
 * The distinction is what makes eviction safe. Callers do `const pool =
 * getTenantPool(db)` once and then query through that reference for the length of
 * a job; campaign-sync holds one for minutes, passing it down to helpers. Timing
 * out on when the pool was fetched would close it underneath a job still running
 * against it, and every subsequent query would fail with "Pool is closed". Every
 * query bumps this instead, so a working pool can never go cold.
 */
const lastUsed = new Map<string, number>();

// Default 5: a single dashboard page fires 5-10 concurrent queries, so 2 was a bottleneck.
// Absolute cap of 50 prevents any single env-var misconfiguration from exhausting the server.
// Set TENANT_DB_POOL_LIMIT in env to override (e.g. TENANT_DB_POOL_LIMIT=10 for power users).
//
// NOTE: this is burst capacity, not a resting cost — see maxIdle below. The old
// comment here sized the fleet as "30 active tenants × 5 = 150 connections"; at
// ~200 tenants that same arithmetic gives 1000, against a server allowing 630,
// and the pools held every one of those connections open forever.
function tenantDbPoolLimit(): number {
  const d = 5;
  const n = Number.parseInt(process.env['TENANT_DB_POOL_LIMIT'] ?? String(d), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : d;
}

/** Longest a read-only statement may run on a tenant connection, ms (default 10 minutes; 0 = no limit). */
export function tenantQueryMaxMs(): number {
  const raw = process.env['TENANT_QUERY_MAX_MS'];
  if (raw === undefined || raw === '') return 10 * 60_000;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : 10 * 60_000;
}

/** How long a pool may sit completely unused before it is closed. */
function idleEvictMs(): number {
  const d = 30 * 60_000;
  const n = Number.parseInt(process.env['TENANT_POOL_IDLE_MINUTES'] ?? '', 10);
  return Number.isFinite(n) && n >= 1 ? n * 60_000 : d;
}

export function assertSafeDbName(name: string): void {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe tenant database name: ${name}`);
  }
}

/**
 * Wraps a pool so that every query through it records activity.
 *
 * Only the three entry points callers actually use are intercepted; everything
 * else forwards to the real pool untouched. This exists solely to keep
 * `lastUsed` honest for the idle sweep — see the comment on `lastUsed`.
 */
function trackUsage(pool: mysql.Pool, dbName: string): mysql.Pool {
  const TRACKED = new Set(['query', 'execute', 'getConnection']);
  // Wrappers are memoised so `pool.query === pool.query` stays true. Handing back
  // a freshly built function on every property read breaks identity for callers
  // and test doubles alike, and quietly allocates on every access.
  const wrappers = new Map<string | symbol, unknown>();

  return new Proxy(pool, {
    get(target, prop, receiver) {
      // Everything untracked is passed straight through, identity intact.
      if (!TRACKED.has(String(prop))) return Reflect.get(target, prop, receiver);

      if (!wrappers.has(prop)) {
        const fn = Reflect.get(target, prop, receiver) as (...args: unknown[]) => unknown;
        if (typeof fn !== 'function') return fn;
        wrappers.set(prop, (...args: unknown[]) => {
          lastUsed.set(dbName, Date.now());
          return fn.apply(target, args);
        });
      }
      return wrappers.get(prop);
    },
  });
}

/**
 * Returns a cached connection pool for a tenant's database.
 * The same pool is reused across requests for the same dbName.
 */
export function getTenantPool(dbName: string): mysql.Pool {
  assertSafeDbName(dbName);
  const key = poolKey(dbName);
  lastUsed.set(key, Date.now());

  if (!poolCache.has(key)) {
    const pool = mysql.createPool({
      host:               process.env['DB_HOST'] ?? 'localhost',
      port:               Number(process.env['DB_PORT'] ?? '3306'),
      user:               process.env['DB_USER'] ?? 'root',
      password:           process.env['DB_PASSWORD'] ?? '',
      database:           dbName,
      waitForConnections: true,
      connectionLimit:    tenantDbPoolLimit(),
      // Burst up to connectionLimit under load, then fall back to a single idle
      // connection a minute later.
      //
      // mysql2 defaults maxIdle to connectionLimit, so without this every pool
      // that ever got busy kept all five connections open for the life of the
      // process — and pools are created per tenant and cached. At ~200 tenants
      // that is ~1000 connections against a server allowing 630, which is how
      // this reached "Too many connections" and took signup and login down with
      // it. Resting cost is now one connection per recently-active tenant.
      maxIdle:            1,
      idleTimeout:        60_000,
      // Same reasoning as the main pool in config/db.ts: recycling bounds how long a
      // dropped connection can sit in the pool, keepalive stops it being dropped.
      enableKeepAlive:        true,
      keepAliveInitialDelay:  10_000,
      // Cap at 50 to prevent unbounded queuing against a broken/missing DB.
      // If all connections are in-use, the 51st request throws immediately
      // instead of waiting forever (which cascades into MySQL max_connections).
      queueLimit:         50,
    });
    // A SELECT that runs for hours keeps burning the shared server's CPU and cache for every
    // other tenant (4 Dec 2026: Out of Stock queries on one 9.6M-row tenant ran for 20 to 31 hours,
    // 13 at once, while Master Tops' Dashboard took a minute). MySQL stops a read-only statement
    // past this many ms; writes are untouched. TENANT_QUERY_MAX_MS=0 turns it off.
    const maxMs = tenantQueryMaxMs();
    if (maxMs > 0 && typeof (pool as { on?: unknown }).on === 'function') {
      pool.on('connection', (conn) => {
        (conn as unknown as { query: (sql: string, cb: (err: Error | null) => void) => void })
          .query(`SET SESSION max_execution_time = ${maxMs}`, () => undefined);
      });
    }
    poolCache.set(key, trackUsage(pool, key));
  }

  return poolCache.get(key)!;
}

/**
 * Closes pools for tenants nothing has touched in a while.
 *
 * maxIdle alone makes the resting cost one connection per tenant that has *ever*
 * been touched, which still grows with the size of the fleet — startup walks
 * every tenant to build the schedule, so that is the whole fleet. This makes it
 * track the tenants actually being worked on instead.
 *
 * Deliberately conservative: 30 minutes of no queries at all, and `pool.end()`
 * drains in-flight work rather than cutting it off. A job holding a pool
 * reference keeps bumping `lastUsed` with every query, so it cannot be evicted
 * mid-run however long it takes.
 */
export function sweepIdleTenantPools(now = Date.now()): string[] {
  const cutoff = now - idleEvictMs();
  const evicted: string[] = [];
  for (const [key, ts] of [...lastUsed]) {
    if (ts > cutoff) continue;
    const pool = poolCache.get(key);
    poolCache.delete(key);
    lastUsed.delete(key);
    evicted.push(dbOfKey(key));
    // end() drains active connections before closing; nothing waits on it here.
    // Wrapped in Promise.resolve because a pool that is already broken can throw
    // synchronously rather than returning a promise, and a throw in this loop
    // would abandon every remaining tenant.
    try {
      void Promise.resolve(pool?.end()).catch(() => { /* already closing, gone either way */ });
    } catch { /* same */ }
  }
  return evicted;
}

/**
 * Starts the periodic sweep. Called once at startup; `unref` so it never keeps
 * the process alive on its own.
 */
export function startTenantPoolSweeper(intervalMs = 5 * 60_000): NodeJS.Timeout {
  return setInterval(() => { sweepIdleTenantPools(); }, intervalMs).unref();
}

/** Test/diagnostic helper: how many tenant pools are currently open. */
export function tenantPoolCount(): number {
  return poolCache.size;
}

/**
 * Destroy and evict a tenant pool from cache.
 * Call this when a query fails with "Unknown database" so stale connections
 * are released and the bad pool is not reused on the next job attempt.
 */
export async function evictTenantPool(dbName: string): Promise<void> {
  // Both the job pool and the page-request pool of the tenant.
  for (const key of [dbName, `${dbName}${API_SUFFIX}`]) {
    const pool = poolCache.get(key);
    lastUsed.delete(key);
    if (!pool) continue;
    poolCache.delete(key);
    try {
      await pool.end();
    } catch {
      // Pool may already be in a bad state — ignore close errors
    }
  }
}

import mysql from 'mysql2/promise';

const poolCache = new Map<string, mysql.Pool>();

// Default 5: a single dashboard page fires 5-10 concurrent queries, so 2 was a bottleneck.
// Math at default: 30 active tenants × 5 = 150 connections.
// Production MySQL max_connections is typically set to 500+, so 5/tenant is safe.
// Absolute cap of 50 prevents any single env-var misconfiguration from exhausting the server.
// Set TENANT_DB_POOL_LIMIT in env to override (e.g. TENANT_DB_POOL_LIMIT=10 for power users).
function tenantDbPoolLimit(): number {
  const d = 5;
  const n = Number.parseInt(process.env['TENANT_DB_POOL_LIMIT'] ?? String(d), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 50) : d;
}

export function assertSafeDbName(name: string): void {
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error(`Unsafe tenant database name: ${name}`);
  }
}

/**
 * Returns a cached connection pool for a tenant's database.
 * The same pool is reused across requests for the same dbName.
 */
export function getTenantPool(dbName: string): mysql.Pool {
  assertSafeDbName(dbName);

  if (!poolCache.has(dbName)) {
    const pool = mysql.createPool({
      host:               process.env['DB_HOST'] ?? 'localhost',
      port:               Number(process.env['DB_PORT'] ?? '3306'),
      user:               process.env['DB_USER'] ?? 'root',
      password:           process.env['DB_PASSWORD'] ?? '',
      database:           dbName,
      waitForConnections: true,
      connectionLimit:    tenantDbPoolLimit(),
      // Cap at 50 to prevent unbounded queuing against a broken/missing DB.
      // If all connections are in-use, the 51st request throws immediately
      // instead of waiting forever (which cascades into MySQL max_connections).
      queueLimit:         50,
    });
    poolCache.set(dbName, pool);
  }

  return poolCache.get(dbName)!;
}

/**
 * Destroy and evict a tenant pool from cache.
 * Call this when a query fails with "Unknown database" so stale connections
 * are released and the bad pool is not reused on the next job attempt.
 */
export async function evictTenantPool(dbName: string): Promise<void> {
  const pool = poolCache.get(dbName);
  if (pool) {
    poolCache.delete(dbName);
    try {
      await pool.end();
    } catch {
      // Pool may already be in a bad state — ignore close errors
    }
  }
}

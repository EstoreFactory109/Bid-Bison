import mysql from 'mysql2/promise';

const poolCache = new Map<string, mysql.Pool>();

function assertSafeDbName(name: string): void {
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
      connectionLimit:    5,
    });
    poolCache.set(dbName, pool);
  }

  return poolCache.get(dbName)!;
}

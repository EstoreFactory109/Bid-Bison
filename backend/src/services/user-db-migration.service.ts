import { readdir } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { users, subscriptionPlans, agencySellerMapping, emailClickEvents, agencyBroadcastStatus, subscriptionCancellations } from '../db/schema.js';
import { spAdvertisedProductReport } from '../migration/user_migrations/advertising/sp_advertised_product_report.js';
import { spTargetingReport } from '../migration/user_migrations/advertising/sp_targeting_report.js';
import { systemEventProcesses } from '../migration/user_migrations/system_event_processes.js';
import { advertisingNegativeKeywords } from '../migration/user_migrations/advertising_negative_keywords.js';
import { advertisingNegativeProductTargeting } from '../migration/user_migrations/advertising_negative_product_targeting.js';
import { productReportData } from '../migration/user_migrations/product_report_data.js';
import { dayPartingData } from '../migration/user_migrations/day_parting_data.js';
import { dayPartingBidState } from '../migration/user_migrations/day_parting_bid_state.js';
import { advInventoryGuardState } from '../migration/user_migrations/adv_inventory_guard_state.js';
import { fbaFulfilledInventory } from '../migration/user_migrations/fba_fulfilled_inventory.js';
import { userRepository } from '../repositories/user.repository.js';
import { logger } from '../utils/logger.js';

type DrizzleColumn = {
  name: string;
  notNull?: boolean;
  primary?: boolean;
  autoIncrement?: boolean;
  default?: unknown;
  getSQLType?: () => string;
};

type DrizzleIndexBuilder = {
  config?: {
    name?: string;
    columns?: Array<{ name?: string }>;
    unique?: boolean;
  };
};

type DrizzleTable = Record<string, unknown>;

function getSymbolByDescription(target: object, description: string): symbol | undefined {
  return Object.getOwnPropertySymbols(target).find((sym) => sym.toString() === `Symbol(${description})`);
}

function getSymbolValue<T>(target: object, sym: symbol | undefined): T | undefined {
  if (!sym) return undefined;
  return Reflect.get(target, sym) as T | undefined;
}

function isDrizzleTable(value: unknown): value is DrizzleTable {
  if (!value || typeof value !== 'object') return false;
  return Boolean(getSymbolByDescription(value, 'drizzle:IsDrizzleTable'));
}

/**
 * Exported so backfills that live in other services can borrow a main-pool
 * connection under the same discipline — see releaseOnMainDb.
 */
export function quoteIdentifier(name: string): string {
  return `\`${name.replace(/`/g, '``')}\``;
}

/**
 * Put a borrowed main-pool connection back on the main database, and hand it back
 * to the pool only if that worked.
 *
 * Every per-tenant backfill below borrows a connection from the MAIN pool and
 * runs `USE <tenant_db>` on it. mysql2 does not reset the selected schema on
 * release, so the restore is the only thing standing between that connection and
 * the next caller — and the next caller is usually a request querying `users`,
 * which does not exist in a tenant database.
 *
 * The restore used to be `.catch(() => {})` followed by an unconditional
 * `release()`: if it ever failed, a connection still pointing at a tenant DB went
 * straight back into the pool, and requests that happened to draw it failed with
 * an error naming only the SQL. A connection that cannot be restored is destroyed
 * instead — the pool simply opens a fresh one, which costs a handshake and is the
 * cheapest possible price for not corrupting other callers.
 */
export async function releaseOnMainDb(
  connection: PoolConnection,
  mainDb: string,
  label: string,
): Promise<void> {
  try {
    await connection.query(`USE ${quoteIdentifier(mainDb)}`);
    connection.release();
  } catch (err) {
    logger.error(
      `${label}: could not restore a pooled connection to ${mainDb} — destroying it ` +
      `rather than returning it to the pool: ${(err as Error).message}`,
    );
    // Swallowed on purpose. This runs in a `finally` inside a loop over every
    // tenant, so an error escaping here would abandon the remaining tenants — and
    // destroy() on an already-dead connection is exactly the case where it could
    // throw. The connection is being discarded either way.
    try { connection.destroy(); } catch { /* already gone */ }
  }
}

function toSqlDefault(value: unknown): string {
  if (value === null) return 'DEFAULT NULL';
  if (typeof value === 'number') return `DEFAULT ${value}`;
  if (typeof value === 'boolean') return `DEFAULT ${value ? 1 : 0}`;
  if (typeof value === 'string') return `DEFAULT '${value.replace(/'/g, "''")}'`;
  return '';
}

function buildColumnDefinition(column: DrizzleColumn): string {
  const parts: string[] = [quoteIdentifier(column.name), column.getSQLType?.() ?? 'text'];
  parts.push(column.notNull ? 'NOT NULL' : 'NULL');

  const defaultSql = toSqlDefault(column.default);
  if (defaultSql) parts.push(defaultSql);
  if (column.autoIncrement) parts.push('AUTO_INCREMENT');

  return parts.join(' ');
}

function getTableName(table: DrizzleTable): string {
  const nameSymbol = getSymbolByDescription(table, 'drizzle:Name');
  const name = getSymbolValue<string>(table, nameSymbol);
  if (!name) throw new Error('Failed to resolve table name from migration export');
  return name;
}

function getTableColumns(table: DrizzleTable): DrizzleColumn[] {
  const columnsSymbol = getSymbolByDescription(table, 'drizzle:Columns');
  if (!columnsSymbol) throw new Error('Failed to resolve table columns from migration export');

  const rawColumns = getSymbolValue<Record<string, DrizzleColumn>>(table, columnsSymbol);
  if (!rawColumns) throw new Error('Failed to read migration columns');
  return Object.values(rawColumns);
}

function getTableIndexes(table: DrizzleTable): DrizzleIndexBuilder[] {
  const builderSymbol = getSymbolByDescription(table, 'drizzle:ExtraConfigBuilder');
  const extraColumnsSymbol = getSymbolByDescription(table, 'drizzle:ExtraConfigColumns');

  const builder = getSymbolValue<(columns: unknown) => unknown>(table, builderSymbol);
  const extraColumns = getSymbolValue<unknown>(table, extraColumnsSymbol);

  if (!builder) return [];
  const indexes = builder(extraColumns);
  if (!Array.isArray(indexes)) return [];
  return indexes as DrizzleIndexBuilder[];
}

async function applyTable(connection: PoolConnection, table: DrizzleTable): Promise<void> {
  const tableName = getTableName(table);
  const columns = getTableColumns(table);
  const primaryColumns = columns.filter((col) => col.primary).map((col) => quoteIdentifier(col.name));

  const createTableParts = columns.map((col) => buildColumnDefinition(col));
  if (primaryColumns.length > 0) {
    createTableParts.push(`PRIMARY KEY (${primaryColumns.join(', ')})`);
  }

  await connection.query(
    `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(tableName)} (${createTableParts.join(', ')}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  const [existingColumnsRows] = await connection.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [tableName]
  );
  const existingColumns = new Set(
    (existingColumnsRows as Array<{ COLUMN_NAME: string }>).map((row) => row.COLUMN_NAME)
  );

  for (const column of columns) {
    if (existingColumns.has(column.name)) continue;
    try {
      await connection.query(
        `ALTER TABLE ${quoteIdentifier(tableName)} ADD COLUMN ${buildColumnDefinition(column)}`
      );
    } catch (err: unknown) {
      // Log but continue — one bad column must never block the rest from being added.
      // Duplicate-column errors can fire when two server instances race at startup.
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`applyTable(${tableName}): skipped column ${column.name}: ${msg}`);
    }
  }

  const [existingIndexesRows] = await connection.query(`SHOW INDEX FROM ${quoteIdentifier(tableName)}`);
  const existingIndexes = new Set(
    (existingIndexesRows as Array<{ Key_name: string }>)
      .map((row) => row.Key_name)
      .filter((indexName) => indexName !== 'PRIMARY')
  );

  for (const indexBuilder of getTableIndexes(table)) {
    const indexName = indexBuilder.config?.name;
    const indexColumns = indexBuilder.config?.columns?.map((column) => column.name).filter(Boolean) as string[] | undefined;
    if (!indexName || !indexColumns || indexColumns.length === 0) continue;
    if (existingIndexes.has(indexName)) continue;

    const uniquePrefix = indexBuilder.config?.unique ? 'UNIQUE ' : '';
    await connection.query(
      `CREATE ${uniquePrefix}INDEX ${quoteIdentifier(indexName)} ON ${quoteIdentifier(tableName)} (${indexColumns.map(quoteIdentifier).join(', ')})`
    );
  }
}

/**
 * Enforces "one active account per marketplace, per credential type" at the
 * database level — the race-condition backstop for the application checks.
 *
 * Because deletes are soft (deleted_at is set), a plain UNIQUE(credential_type,
 * marketplace_id) would block reconnecting after a delete. Instead we key the
 * unique index off a STORED generated column that is NULL for soft-deleted rows
 * (MySQL allows unlimited NULLs in a unique index). SP-API and Advertising-API
 * for the same marketplace stay distinct because credential_type is part of the key.
 *
 * Runs the necessary dedup FIRST — CREATE UNIQUE INDEX fails if duplicates exist.
 * Idempotent: safe to run on every startup / migration.
 */
async function enforceCredentialUniqueness(connection: PoolConnection): Promise<void> {
  // 1. Collapse existing active duplicates: keep the newest active row per
  //    (credential_type, marketplace_id); soft-delete the rest.
  await connection
    .query(
      `UPDATE user_credentials uc
       JOIN (
         SELECT credential_type, marketplace_id, MAX(id) AS keep_id
         FROM user_credentials
         WHERE deleted_at IS NULL
           AND marketplace_id IS NOT NULL
           AND credential_type IS NOT NULL
         GROUP BY credential_type, marketplace_id
         HAVING COUNT(*) > 1
       ) dup
         ON dup.credential_type = uc.credential_type
        AND dup.marketplace_id  = uc.marketplace_id
       SET uc.deleted_at = UNIX_TIMESTAMP(),
           uc.status     = 0,
           uc.updated_at = UNIX_TIMESTAMP()
       WHERE uc.deleted_at IS NULL
         AND uc.id <> dup.keep_id`
    )
    .catch((err: unknown) => {
      logger.warn(`enforceCredentialUniqueness: dedup step failed — ${(err as Error).message}`);
    });

  // 2. Add the soft-delete-aware generated column if it doesn't exist yet.
  const [colRows] = await connection.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'user_credentials'
       AND COLUMN_NAME = 'active_marketplace_key'`
  );
  if ((colRows as unknown[]).length === 0) {
    await connection.query(
      `ALTER TABLE user_credentials
       ADD COLUMN active_marketplace_key VARCHAR(255)
       GENERATED ALWAYS AS (
         IF(deleted_at IS NULL, CONCAT(credential_type, '::', marketplace_id), NULL)
       ) STORED`
    );
  }

  // 3. Create the unique index if it doesn't exist yet.
  const [idxRows] = await connection.query(
    `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'user_credentials'
       AND INDEX_NAME = 'uq_active_marketplace_cred'`
  );
  if ((idxRows as unknown[]).length === 0) {
    await connection.query(
      `CREATE UNIQUE INDEX uq_active_marketplace_cred
       ON user_credentials (active_marketplace_key)`
    );
  }
}

async function resolveMigrationFiles(): Promise<string[]> {
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = dirname(currentFile);
  const migrationDir = join(currentDir, '../migration');
  const entries = await readdir(migrationDir, { recursive: true }) as string[];

  return entries
    .filter((name) => ['.ts', '.js'].includes(extname(name)))
    .filter((name) => !name.endsWith('.d.ts'))
    .sort()
    .map((name) => join(migrationDir, name));
}

async function loadMigrationTables(filePath: string): Promise<DrizzleTable[]> {
  const imported = await import(pathToFileURL(filePath).href);
  return Object.values(imported).filter(isDrizzleTable);
}

export const userDbMigrationService = {
  async migrateDatabase(dbName: string): Promise<void> {
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      const migrationFiles = await resolveMigrationFiles();

      for (const migrationFile of migrationFiles) {
        const tables = await loadMigrationTables(migrationFile);
        for (const table of tables) {
          await applyTable(connection, table);
        }
      }

      // Backfill product_report_data.credential_id for rows that have none.
      // Only updates rows where the marketplace has exactly 1 SP-API credential
      // (safe for multi-account setups — ambiguous marketplaces are left NULL).
      await connection.query(`
        UPDATE product_report_data prd
        INNER JOIN (
          SELECT marketplace_id, MIN(id) AS cred_id
          FROM user_credentials
          WHERE credential_type = 'SP-API' AND deleted_at IS NULL
          GROUP BY marketplace_id
          HAVING COUNT(*) = 1
        ) sp ON sp.marketplace_id = prd.marketplace_id
        SET prd.credential_id = sp.cred_id
        WHERE prd.credential_id IS NULL
      `).catch(() => {});

      // Enforce one active account per marketplace at the DB level (race-safe).
      await enforceCredentialUniqueness(connection).catch((err: unknown) => {
        logger.warn(`migrateDatabase: enforceCredentialUniqueness failed for ${dbName} — ${(err as Error).message}`);
      });
    } finally {
      // Reset database context to the main DB before returning to the pool.
      // Without this the connection stays pointed at the user's DB, and subsequent
      // Drizzle queries (UPDATE users SET migration_status ...) run against the
      // wrong schema, causing "Table not found" failures.
      await connection
        .query(`USE ${quoteIdentifier(process.env['DB_NAME'] ?? 'bidbison')}`)
        .catch(() => {});
      connection.release();
    }
  },
};

/**
 * Syncs the main database schema at startup.
 *
 * For each table defined in `db/schema.ts` this will:
 *   - CREATE TABLE IF NOT EXISTS (no-op when the table already exists)
 *   - ALTER TABLE … ADD COLUMN for any column present in the schema but
 *     missing from the live database (e.g. stripe_status, stripe_id).
 *
 * Safe to call on every startup — existing data is never touched.
 */
/**
 * Applies the credential-uniqueness constraint (generated column + unique index)
 * to every already-provisioned tenant DB. Runs once at startup so existing
 * tenants get the race-safe guard without waiting for a full re-migration.
 * Fully idempotent and non-fatal — a failure on one tenant never blocks startup.
 */
export const credentialConstraintService = {
  async enforceForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        await enforceCredentialUniqueness(connection);
        applied += 1;
      } catch (err) {
        logger.warn(`credentialConstraint: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'credentialConstraint');
      }
    }
    logger.info(`credentialConstraint: uniqueness enforced for ${applied}/${tenants.length} tenants`);
  },
};

/**
 * Ensures newly-added indexes on the advertising/product tables exist on every
 * already-provisioned tenant DB. `applyTable` is idempotent (SHOW INDEX →
 * CREATE INDEX only for missing, name-keyed indexes), so this only creates the
 * new indexes and touches just these two tables — not a full re-migration.
 *
 * Runs once at startup (non-blocking, non-fatal) so existing tenants pick up the
 * indexes without waiting for a re-provision. Safe to run on every boot.
 */
export const schemaIndexBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const targetTables: DrizzleTable[] = [
      spAdvertisedProductReport as unknown as DrizzleTable,
      productReportData         as unknown as DrizzleTable,
      // sp_targeting_report had no index but its primary key on ANY of the 194
      // live tenants, so advSaver's per-date delete — which runs before every
      // insert, and twice as often now the attribution window is 15 days — was
      // a full scan of up to 185k rows. See the index comment on the table def.
      spTargetingReport         as unknown as DrizzleTable,
      // The pipeline's PENDING lookup was a ref scan over half of
      // system_event_processes — 10k rows examined to find 7. See the index
      // comment on the table definition.
      systemEventProcesses      as unknown as DrizzleTable,
      // The negative-sync feature added columns (level, profile_id,
      // last_synced_at, deleted_at) and a UNIQUE identity index to both negatives
      // tables. Tenant migrations only run at signup, so without this the nightly
      // sync would fail with "Unknown column" on every existing tenant — and
      // worse, its INSERT ... ON DUPLICATE KEY UPDATE would degrade to a plain
      // INSERT without the unique index and duplicate the whole table each run.
      // Both tables are empty on every live tenant, so the unique index builds
      // cleanly and the ALTERs are instant.
      advertisingNegativeKeywords         as unknown as DrizzleTable,
      advertisingNegativeProductTargeting as unknown as DrizzleTable,
    ];
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        for (const table of targetTables) {
          await applyTable(connection, table);
        }
        applied += 1;
      } catch (err) {
        logger.warn(`schemaIndexBackfill: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'schemaIndexBackfill');
      }
    }
    logger.info(`schemaIndexBackfill: indexes ensured for ${applied}/${tenants.length} tenants`);
  },
};

/**
 * Adds the `negative_criteria` column to `rule_management` on every tenant DB
 * that was provisioned before the July 24 2026 keyword-harvesting feature landed.
 * Idempotent (checks INFORMATION_SCHEMA before issuing ALTER TABLE).
 * Non-blocking, non-fatal — a failure on one tenant never blocks startup.
 */
export const negativeCriteriaBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    let skipped = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        const [rows] = await connection.query(
          `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE()
             AND TABLE_NAME = 'rule_management'
             AND COLUMN_NAME = 'negative_criteria'`
        );
        if ((rows as unknown[]).length === 0) {
          await connection.query(
            `ALTER TABLE \`rule_management\` ADD COLUMN \`negative_criteria\` TEXT NULL`
          );
          applied += 1;
        } else {
          skipped += 1;
        }
      } catch (err) {
        logger.warn(`negativeCriteriaBackfill: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'negativeCriteriaBackfill');
      }
    }
    logger.info(`negativeCriteriaBackfill: column added to ${applied} tenants (${skipped} already had it)`);
  },
};

/**
 * Adds the `broadcast_by_agency_id` column to `day_parting_data` on every tenant DB that
 * was provisioned before agency-broadcast day-parting tracking landed. Without this, only
 * brand-new tenants (migrated after this change) get the column — every existing tenant
 * would throw "Unknown column" the moment agency-broadcast.service.ts reads or writes it
 * (getAppliedDaypartings, getDaypartingDefinitionForReplay, the broadcast/apply stamp
 * UPDATEs). Those call sites all catch/log rather than throw past themselves, so a
 * pre-backfill tenant degrades to "no day-parting configs tracked yet" instead of crashing
 * — but the feature is a no-op for that tenant until this runs.
 * Reuses applyTable (same idempotent CREATE/ADD-COLUMN-IF-NOT-EXISTS logic as any other
 * migration file), scoped to just this one table so it doesn't re-run the entire migration
 * set against every tenant. Non-blocking, non-fatal — a failure on one tenant never blocks
 * startup or any other tenant's backfill.
 */
export const dayPartingBroadcastMarkerBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        await applyTable(connection, dayPartingData as unknown as DrizzleTable);
        applied += 1;
      } catch (err) {
        logger.warn(`dayPartingBroadcastMarkerBackfill: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'dayPartingBroadcastMarkerBackfill');
      }
    }
    logger.info(`dayPartingBroadcastMarkerBackfill: ensured for ${applied}/${tenants.length} tenants`);
  },
};

/**
 * Creates `day_parting_bid_state` on every tenant DB provisioned before the day-parting
 * baseline rewrite.
 *
 * migrateDatabase() applies the full migration set, but it only ever runs at signup
 * (db-provisioner and the user-db-migration worker) — so a newly added table reaches new
 * tenants only. Every existing tenant needs an explicit backfill, which is why this file
 * already carries several.
 *
 * This one is NOT optional or gracefully degradable, unlike the column backfills above.
 * dayparting-execution.worker.ts reads day_parting_bid_state before it does anything else and
 * deliberately does not swallow the error: without the table, getBidState throws and every
 * schedule fails. That is the correct failure mode — running without a baseline would capture
 * wrong original bids and re-create the decay this table exists to prevent — but it means
 * day-parting is entirely dead on a tenant until this has run.
 *
 * Reuses applyTable, scoped to the one table, so it doesn't re-run the whole migration set
 * against every tenant. Non-blocking and non-fatal per tenant.
 */
export const dayPartingBidStateBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        await applyTable(connection, dayPartingBidState as unknown as DrizzleTable);
        applied += 1;
      } catch (err) {
        logger.warn(`dayPartingBidStateBackfill: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'dayPartingBidStateBackfill');
      }
    }
    logger.info(`dayPartingBidStateBackfill: ensured for ${applied}/${tenants.length} tenants`);
  },
};

/**
 * Creates `adv_inventory_guard_state` on every tenant DB provisioned before the
 * inventory guard shipped.
 *
 * Load-bearing, like dayPartingBidStateBackfillService and for the same reason:
 * the table holds the only record of which product ads the guard paused, so
 * executeInventoryGuardRule reads it first and does not swallow a missing-table
 * error. Running without it could pause a product and then never re-enable it.
 * Until this has run, a 'products'-scoped rule fails (logged, isolated to that
 * sub-rule) and no other rule is affected.
 *
 * Existing tenants never re-run migrateDatabase() — it only runs at signup — so a
 * newly added table reaches new tenants only without an explicit backfill.
 *
 * The adv_applied_rule_logs.asin column that the same feature needs is NOT handled
 * here: it sits in front of every log write instead (ensureAppliedRuleLogSchema),
 * because a missing column there would reject the log inserts of every rule, and a
 * startup backfill could still be outrun by a schedule firing first.
 */
export const inventoryGuardStateBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      const connection = await pool.getConnection();
      try {
        await connection.query(`USE ${quoteIdentifier(tenant.db_name)}`);
        await applyTable(connection, advInventoryGuardState as unknown as DrizzleTable);
        applied += 1;

        // The (marketplace_id, asin) index the guard's two inventory reads need.
        // Kept in its own try/catch: CREATE INDEX on a table that has accumulated a
        // row per SKU per day for months can be slow or lock-contended, and a
        // missing index only makes those reads slower — it must never cost this
        // tenant the state table above, which the guard cannot run without.
        await applyTable(connection, fbaFulfilledInventory as unknown as DrizzleTable)
          .catch((err: Error) => logger.warn(
            `inventoryGuardStateBackfill: fba_fulfilled_inventory index skipped for ${tenant.db_name} — ${err.message}`,
          ));
      } catch (err) {
        logger.warn(`inventoryGuardStateBackfill: failed for tenant ${tenant.db_name} — ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'inventoryGuardStateBackfill');
      }
    }
    logger.info(`inventoryGuardStateBackfill: ensured for ${applied}/${tenants.length} tenants`);
  },
};

export const mainDbMigrationService = {
  async syncSchema(): Promise<void> {
    const connection = await pool.getConnection();
    try {
      const mainTables: DrizzleTable[] = [
        users            as unknown as DrizzleTable,
        subscriptionPlans as unknown as DrizzleTable,
        agencySellerMapping as unknown as DrizzleTable,
        emailClickEvents as unknown as DrizzleTable,
        agencyBroadcastStatus as unknown as DrizzleTable,
        subscriptionCancellations as unknown as DrizzleTable,
      ];
      for (const table of mainTables) {
        await applyTable(connection, table);
      }
    } finally {
      connection.release();
    }
  },
};

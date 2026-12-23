import { readdir } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PoolConnection } from 'mysql2/promise';
import { pool } from '../config/db.js';
import {
  users, subscriptionPlans, agencySellerMapping, emailClickEvents, agencyBroadcastStatus, subscriptionCancellations,
  subscriptionPauses, lifecycleFlowState, lifecycleEvents, lifecycleEmailLog, emailLogs, amsSubscriptions,
  bmateConversations, bmateMessages, bmateActions, bmateTasks, bmateTaskSteps, bmateAdminSettings, keywordVolumeCache, accountNotices, scheduledReports, agencyBranding,
  accountManagerAccounts, accountManagerInvites, userPageViews, userActivityStatus, esfSharedDocuments, esfDataState,
} from '../db/schema.js';
import { spAdvertisedProductReport } from '../migration/user_migrations/advertising/sp_advertised_product_report.js';
import { spTargetingReport } from '../migration/user_migrations/advertising/sp_targeting_report.js';
import { sdAsinsReport } from '../migration/user_migrations/advertising/sd_asins_report.js';
import { systemEventProcesses } from '../migration/user_migrations/system_event_processes.js';
import { userCredentials } from '../migration/user_migrations/user_credentials.js';
import { userDataScheduler } from '../migration/user_migrations/user_data_scheduler.js';
import { userTimezone } from '../migration/user_migrations/user_timezone.js';
import { advertisingNegativeKeywords } from '../migration/user_migrations/advertising_negative_keywords.js';
import { advertisingNegativeProductTargeting } from '../migration/user_migrations/advertising_negative_product_targeting.js';
import { advertisingProductAds } from '../migration/user_migrations/advertising_product_ads.js';
import { advAppliedRuleLogs } from '../migration/user_migrations/adv_applied_rule_logs.js';
import { masterRuleData } from '../migration/user_migrations/master_rule_data.js';
import { productReportData } from '../migration/user_migrations/product_report_data.js';
import { dayPartingData } from '../migration/user_migrations/day_parting_data.js';
import { dayPartingBidState } from '../migration/user_migrations/day_parting_bid_state.js';
import { advDayParting } from '../migration/user_migrations/adv_day_parting.js';
import { advInventoryGuardState } from '../migration/user_migrations/adv_inventory_guard_state.js';
import { fbaCustomerReturns } from '../migration/user_migrations/fba_customer_returns.js';
import { fbaFulfilledInventory } from '../migration/user_migrations/fba_fulfilled_inventory.js';
import { autopilotSettings } from '../migration/user_migrations/autopilot_settings.js';
import { autopilotPlans } from '../migration/user_migrations/autopilot_plans.js';
import { daypartingAutopilotPlans } from '../migration/user_migrations/dayparting_autopilot_plans.js';
import { amsSpTrafficHourly } from '../migration/user_migrations/ams/ams_sp_traffic_hourly.js';
import { amsSpConversionHourly } from '../migration/user_migrations/ams/ams_sp_conversion_hourly.js';
import { amsBudgetUsage } from '../migration/user_migrations/ams/ams_budget_usage.js';
import { automationBaseline } from '../migration/user_migrations/automation_baseline.js';
import { automationChangeSummary } from '../migration/user_migrations/automation_change_summary.js';
import { changeEvents } from '../migration/user_migrations/change_events.js';
import { accountMaxBids } from '../migration/user_migrations/account_max_bids.js';
import { productCosts } from '../migration/user_migrations/product_costs.js';
import { stockBidCaps } from '../migration/user_migrations/stock_bid_caps.js';
import { stockBidPctCaps } from '../migration/user_migrations/stock_bid_pct_caps.js';
import { allCampaignList } from '../migration/user_migrations/all_campaign_list.js';
import { advertisingCampaignAdGroups } from '../migration/user_migrations/advertising_campaign_ad_groups.js';
import { allTargetingList } from '../migration/user_migrations/advertising/all_targeting_list.js';
import { autopilotEvents } from '../migration/user_migrations/autopilot_events.js';
import { aiCheckRuns, aiKeywordLocks, aiSettings, bidDecisions, bidOutcomes } from '../migration/user_migrations/ai_check.js';
import { autopilotBudgetState } from '../migration/user_migrations/autopilot_budget_state.js';
import { autopilotHarvestCampaigns } from '../migration/user_migrations/autopilot_harvest_campaigns.js';
import { backfillChangeEventsFromLogs } from './change-event.service.js';
import { dayPartingHistoryLogs } from '../migration/user_migrations/day_parting_history_logs.js';
import { userRepository } from '../repositories/user.repository.js';
import { userDbMigrationQueue } from '../queues/user-db-migration.queue.js';
import { logger } from '../utils/logger.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { DATETIME_NUMBER_MIN, unixSecondsSql } from '../utils/sql-time.util.js';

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
      `${label}: could not restore a pooled connection to ${mainDb}, destroying it ` +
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

type IndexSpec = { name: string; columns: string[]; unique: boolean };

function getIndexSpecs(table: DrizzleTable): IndexSpec[] {
  const specs: IndexSpec[] = [];
  for (const indexBuilder of getTableIndexes(table)) {
    const name = indexBuilder.config?.name;
    const columns = indexBuilder.config?.columns?.map((column) => column.name).filter(Boolean) as string[] | undefined;
    if (!name || !columns || columns.length === 0) continue;
    specs.push({ name, columns, unique: Boolean(indexBuilder.config?.unique) });
  }
  return specs;
}

/**
 * Applies one table definition to the connection's current database.
 *
 * `fresh` is the signup path, where the database was created moments ago and the
 * table therefore cannot pre-exist. That lets us collapse what the idempotent path
 * needs — CREATE TABLE, an INFORMATION_SCHEMA column probe, SHOW INDEX, then one
 * CREATE INDEX per index — into a single CREATE TABLE carrying its indexes inline.
 * Across the 91 tenant tables that is ~500 sequential round-trips down to 91, and
 * the INFORMATION_SCHEMA probe is the slowest of them: it degrades as tenants are
 * added, since every tenant contributes another 91 rows to scan.
 *
 * Retry-safe despite the assumption: CREATE TABLE is atomic, so a table either
 * exists complete (indexes included) or not at all — a half-built table is not a
 * state this can leave behind. The caller still drops back to the idempotent path
 * on a retry (see the worker's attemptsMade check) so that a table created by an
 * older deploy, without inline indexes, still gets them.
 */
async function applyTable(
  connection: PoolConnection,
  table: DrizzleTable,
  opts: { fresh?: boolean } = {},
): Promise<void> {
  const tableName = getTableName(table);
  const columns = getTableColumns(table);
  const primaryColumns = columns.filter((col) => col.primary).map((col) => quoteIdentifier(col.name));

  const createTableParts = columns.map((col) => buildColumnDefinition(col));
  if (primaryColumns.length > 0) {
    createTableParts.push(`PRIMARY KEY (${primaryColumns.join(', ')})`);
  }

  if (opts.fresh) {
    for (const spec of getIndexSpecs(table)) {
      const keyword = spec.unique ? 'UNIQUE KEY' : 'KEY';
      createTableParts.push(
        `${keyword} ${quoteIdentifier(spec.name)} (${spec.columns.map(quoteIdentifier).join(', ')})`
      );
    }
    await connection.query(
      `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(tableName)} (${createTableParts.join(', ')}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );
    return;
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

  for (const spec of getIndexSpecs(table)) {
    if (existingIndexes.has(spec.name)) continue;

    const uniquePrefix = spec.unique ? 'UNIQUE ' : '';
    await connection.query(
      `CREATE ${uniquePrefix}INDEX ${quoteIdentifier(spec.name)} ON ${quoteIdentifier(tableName)} (${spec.columns.map(quoteIdentifier).join(', ')})`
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
      logger.warn(`enforceCredentialUniqueness: dedup step failed - ${(err as Error).message}`);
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

/**
 * The only tenant tables the onboarding flow touches, start to finish:
 *
 *   user_credentials       saveSpCredential / saveAdProfile, GET /onboarding/status,
 *                          getUserCredentials, and Email 5's structural insight
 *   user_timezone          saveSpCredential (findTimezone / insertTimezone)
 *   user_data_scheduler    notifyAccountConnected → seedDefaultConfigs
 *   system_event_processes seedDefaultConfigs
 *
 * Everything else in the tenant schema is report storage that nothing reads until
 * Amazon data lands hours later, which is what lets these four be created up front
 * while the other 87 are still being built in the background. Keep this list in
 * sync if onboarding ever starts writing somewhere new — a table missing from here
 * fails a user mid-connect rather than degrading quietly.
 */
const CORE_TABLES: DrizzleTable[] = [
  userCredentials    as unknown as DrizzleTable,
  userTimezone       as unknown as DrizzleTable,
  userDataScheduler  as unknown as DrizzleTable,
  systemEventProcesses as unknown as DrizzleTable,
];

const CORE_TABLE_NAMES = new Set(CORE_TABLES.map((table) => getTableName(table)));

export const userDbMigrationService = {
  /**
   * Creates just the tables onboarding needs, so a brand-new user can start
   * connecting Amazon immediately instead of waiting out the full schema.
   *
   * Roughly eleven statements, which is why this runs inline in the signup request
   * rather than through a queue — a Redis round-trip plus worker pickup would cost
   * more than the work itself. The full migration is enqueued in parallel by the
   * provisioner and keeps running while the user is in the OAuth flow.
   */
  async migrateCoreTables(dbName: string): Promise<void> {
    const connection = await pool.getConnection();
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);

      for (const table of CORE_TABLES) {
        await applyTable(connection, table, { fresh: true });
      }

      // The race-safe "one active account per marketplace" guard. Onboarding starts
      // inserting credentials the moment this returns, so it has to be in place now
      // and not with the background phase.
      await enforceCredentialUniqueness(connection);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'migrateCoreTables');
    }
  },

  /**
   * Applies the tenant schema.
   *
   * `skipCore` is the signup path: migrateCoreTables() has already built those four
   * tables and onboarding may be writing to them right now, so the background phase
   * leaves them alone rather than issuing concurrent DDL against a live table.
   *
   * `fresh` skips the per-table existence probes — only correct when the database
   * was just created. See applyTable().
   */
  async migrateDatabase(
    dbName: string,
    opts: { fresh?: boolean; skipCore?: boolean } = {},
  ): Promise<void> {
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      const migrationFiles = await resolveMigrationFiles();

      for (const migrationFile of migrationFiles) {
        const tables = await loadMigrationTables(migrationFile);
        for (const table of tables) {
          if (opts.skipCore && CORE_TABLE_NAMES.has(getTableName(table))) continue;
          await applyTable(connection, table, { fresh: opts.fresh ?? false });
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
      // Skipped on the signup path: migrateCoreTables() already applied it, and
      // re-running its dedup UPDATE against credentials onboarding is writing right
      // now would be a concurrent write for no gain.
      if (!opts.skipCore) {
        await enforceCredentialUniqueness(connection).catch((err: unknown) => {
          logger.warn(`migrateDatabase: enforceCredentialUniqueness failed for ${dbName} - ${(err as Error).message}`);
        });
      }
    } finally {
      // Reset database context to the main DB before returning to the pool.
      // Without this the connection stays pointed at the user's DB, and subsequent
      // Drizzle queries (UPDATE users SET migration_status ...) run against the
      // wrong schema, causing "Table not found" failures.
      //
      // This used to swallow a failed restore and release anyway, which quietly put
      // a tenant-pointed connection back into the MAIN pool — the next request to
      // draw it failed on `users` or `agency_seller_mapping` with an error naming
      // only the SQL. releaseOnMainDb destroys such a connection instead, which
      // costs one handshake and cannot poison other callers. That matters more now
      // than it did: this runs concurrently with live signup traffic rather than
      // alone in a worker.
      await releaseOnMainDb(connection, process.env['DB_NAME'] ?? 'bidbison', 'migrateDatabase');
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
        // Carries any newly-added user_credentials column to tenants that already exist —
        // migrateDatabase only runs at signup, so without this `reconnect_required_at`
        // would exist on new accounts and be missing everywhere a revoked grant is most
        // likely: an account that has been connected long enough for one to go stale.
        await applyTable(connection, userCredentials as unknown as DrizzleTable);
        applied += 1;
      } catch (err) {
        logger.warn(`credentialConstraint: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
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
      // Per-product pause/enable reads and writes product_ads_state keyed by
      // (marketplace_id, product_ad_id). The table has existed since signup but never
      // carried an index, so without this every list page load and every toggle would
      // full-scan it. The index is non-unique on purpose — see the table definition.
      advertisingProductAds               as unknown as DrizzleTable,
      // The rule-log table grows without bound (a row per entity per rule run) and
      // carried no index at all, so the Rule Book / Stock Rules log modal degraded
      // into a full scan that read every row's full width — 87s on a 593k-row tenant,
      // which the proxy cut off as a failure. Tenant migrations only run at signup,
      // so existing tenants only get these indexes from here.
      advAppliedRuleLogs                  as unknown as DrizzleTable,
      // last_run_at is a new column. Without it here, every existing tenant's rule
      // queries would fail with "Unknown column" the moment this ships.
      masterRuleData                      as unknown as DrizzleTable,
      // Central fetch step 2 added the SD per-product numbers (impressions, clicks, cost, sales,
      // purchases, units_sold_clicks). Tenant migrations only run at signup and the saver keeps
      // only columns the table has, so on every older tenant the numbers were dropped and
      // eStore Factory's per-product read answered every day `missing` (319 of 414 tenants,
      // Dec 2026). The nightly 30-day Ads re-download fills the numbers in once the columns exist.
      sdAsinsReport                       as unknown as DrizzleTable,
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
        logger.warn(`schemaIndexBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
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
/**
 * adv_applied_rule_logs.created_at / updated_at are Unix MILLISECONDS, but the harvest
 * writers stored a YYYYMMDDHHMMSS number (MySQL NOW() into a BIGINT) until Nov 2026, so time
 * sorts and ranges mixed two scales. Converts those rows once per tenant; idempotent (only
 * rows still in the old format match), so later boots change nothing.
 */
export const appliedRuleLogTimeBackfillService = {
  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    let rows = 0;
    let failed = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      try {
        const [res] = await getTenantPool(tenant.db_name).query(
          `UPDATE adv_applied_rule_logs
              SET created_at = ${unixSecondsSql('created_at')} * 1000,
                  updated_at = CASE WHEN updated_at >= ${DATETIME_NUMBER_MIN}
                                    THEN ${unixSecondsSql('updated_at')} * 1000 ELSE updated_at END
            WHERE created_at >= ${DATETIME_NUMBER_MIN}`,
        );
        rows += Number((res as { affectedRows?: number }).affectedRows ?? 0);
      } catch (err) {
        // A tenant without the table yet has nothing to convert.
        if ((err as { code?: string }).code !== 'ER_NO_SUCH_TABLE') {
          failed += 1;
          logger.warn(`appliedRuleLogTimeBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
        }
      }
    }
    logger.info(`appliedRuleLogTimeBackfill: ${rows} log rows converted to milliseconds (${failed} tenants failed)`);
  },
};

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
        logger.warn(`negativeCriteriaBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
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
        logger.warn(`dayPartingBroadcastMarkerBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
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
        // adv_day_parting.bid_ceiling — read by the executor's SELECT, so it must land with it.
        await applyTable(connection, advDayParting as unknown as DrizzleTable);
        applied += 1;
      } catch (err) {
        logger.warn(`dayPartingBidStateBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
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
            `inventoryGuardStateBackfill: fba_fulfilled_inventory index skipped for ${tenant.db_name} - ${err.message}`,
          ));
      } catch (err) {
        logger.warn(`inventoryGuardStateBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
      } finally {
        await releaseOnMainDb(connection, mainDb, 'inventoryGuardStateBackfill');
      }
    }
    logger.info(`inventoryGuardStateBackfill: ensured for ${applied}/${tenants.length} tenants`);
  },
};

/**
 * Creates `autopilot_settings` and `autopilot_plans` on every tenant DB provisioned before
 * Autopilot shipped.
 *
 * Load-bearing, and in a harsher way than the two backfills above. Those degrade to "that
 * feature is dead on this tenant". These do not: autopilotRepository.getSettings() is the
 * first thing both the settings endpoint and the weekly worker call, so without the tables
 * a pre-existing tenant gets a 500 on GET /autopilot/settings and a worker that exhausts
 * its 2 attempts and dies on every scheduled run — with no signal beyond a queue failure
 * count. It degrades to "endpoint broken", not "feature off".
 *
 * Which is why these tables and this backfill must ship in the SAME release. Never a
 * follow-up.
 *
 * Both tables share one connection because neither is useful without the other.
 */
export const autopilotSchemaBackfillService = {
  /**
   * Applies the two Autopilot tables to ONE tenant.
   *
   * Exposed separately so a single account can be migrated without sweeping every tenant —
   * needed to pilot the feature on one seller, and useful afterwards for support. Throws
   * rather than swallowing, because a caller asking for one specific tenant wants to know
   * it failed; the all-tenants sweep below does the catching.
   */
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, autopilotSettings as unknown as DrizzleTable);
      await applyTable(connection, autopilotPlans as unknown as DrizzleTable);
      await applyTable(connection, daypartingAutopilotPlans as unknown as DrizzleTable);
      // The change-history pair. They ride this backfill rather than getting their own
      // sweep because they are useless without Autopilot's own tables and would otherwise
      // double the per-tenant connection churn at every boot for no gain.
      await applyTable(connection, automationBaseline as unknown as DrizzleTable);
      await applyTable(connection, automationChangeSummary as unknown as DrizzleTable);
      // The History page's own table (every change, kept forever). Rides here for the same
      // reason as the pair above.
      await applyTable(connection, changeEvents as unknown as DrizzleTable);
      await applyTable(connection, accountMaxBids as unknown as DrizzleTable);
      await applyTable(connection, stockBidCaps as unknown as DrizzleTable);
      await applyTable(connection, stockBidPctCaps as unknown as DrizzleTable);
      await applyTable(connection, autopilotEvents as unknown as DrizzleTable);
      await applyTable(connection, autopilotBudgetState as unknown as DrizzleTable);
      // Autopilot's harvest campaigns (parent ASIN -> campaign), read by keyword harvesting.
      await applyTable(connection, autopilotHarvestCampaigns as unknown as DrizzleTable);
      await applyTable(connection, aiCheckRuns as unknown as DrizzleTable);
      await applyTable(connection, bidDecisions as unknown as DrizzleTable);
      await applyTable(connection, bidOutcomes as unknown as DrizzleTable);
      await applyTable(connection, aiSettings as unknown as DrizzleTable);
      await applyTable(connection, aiKeywordLocks as unknown as DrizzleTable);
      // Best-effort: History starting empty is a cosmetic loss, never a reason to fail the
      // backfill that the Autopilot endpoints depend on.
      await backfillChangeEventsFromLogs(connection).catch((err: Error) =>
        logger.warn(`change-events backfill skipped for ${dbName}: ${err.message}`));
      // Not a new table — this is here purely to add the (marketplace, date, schedule)
      // index the history rollup needs. applyTable only ever ADDs, so on a tenant that
      // already has it this is a SHOW INDEX and nothing more.
      await applyTable(connection, dayPartingHistoryLogs as unknown as DrizzleTable);

      // Raise the old 200 action cap on rows written before Autopilot was required to cover
      // every live campaign. A column default only applies to NEW rows, so without this the
      // accounts already piloting the feature would keep truncating their plans at 200 —
      // which on a 300-campaign account silently leaves a third of it unmanaged.
      //
      // Matching on the exact old default is safe: `max_actions_per_run` is reachable only
      // through the API, no UI sets it, and every row therefore still holds what the column
      // gave it. A seller who deliberately picks 200 later is writing it after this ran.
      await connection.query(
        `UPDATE autopilot_settings SET max_actions_per_run = 10000, updated_at = UNIX_TIMESTAMP()
          WHERE max_actions_per_run IN (200, 2000)`,
      );
    } finally {
      await releaseOnMainDb(connection, mainDb, 'autopilotSchemaBackfill');
    }
  },

  /**
   * `ensureForTenant` at most once per tenant per process (concurrent callers share one
   * run; a failure is forgotten so the next call retries). The boot sweep and the History
   * page both go through here, so a History request after the sweep has reached that
   * account runs none of the ~40 schema / import queries again, and the sweep skips an
   * account a History request already brought up to date.
   */
  ensureOnceForTenant(dbName: string): Promise<void> {
    let run = autopilotBackfillRuns.get(dbName);
    if (!run) {
      run = this.ensureForTenant(dbName).catch((err: unknown) => {
        autopilotBackfillRuns.delete(dbName);
        throw err;
      });
      autopilotBackfillRuns.set(dbName, run);
    }
    return run;
  },

  async ensureForAllTenants(): Promise<void> {
    const tenants = await userRepository.findActiveWithDb().catch(() => []);
    if (!tenants.length) return;

    let applied = 0;
    for (const tenant of tenants) {
      if (!tenant.db_name) continue;
      try {
        await this.ensureOnceForTenant(tenant.db_name);
        applied += 1;
      } catch (err) {
        logger.warn(`autopilotSchemaBackfill: failed for tenant ${tenant.db_name} - ${(err as Error).message}`);
      }
    }
    logger.info(`autopilotSchemaBackfill: ensured for ${applied}/${tenants.length} tenants`);
  },
};

/** Runs of autopilotSchemaBackfillService.ensureOnceForTenant, by tenant DB name. */
const autopilotBackfillRuns = new Map<string, Promise<void>>();

/**
 * Creates the Marketing Stream tables (ams_*) on a tenant. Called when a tenant is subscribed —
 * before Amazon can deliver anything — and lazily by the ingest worker, so a tenant subscribed
 * before a column was added still gets it. Existing tenants never re-run migrateDatabase().
 */
export const amsSchemaBackfillService = {
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, amsSpTrafficHourly as unknown as DrizzleTable);
      await applyTable(connection, amsSpConversionHourly as unknown as DrizzleTable);
      await applyTable(connection, amsBudgetUsage as unknown as DrizzleTable);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'amsSchemaBackfill');
    }
  },
};

/**
 * Creates the AI check tables (ai_check_runs, bid_decisions, bid_outcomes) on one tenant.
 * Called lazily by the rule-evaluation worker and the AI activity endpoints, so a tenant that
 * existed before these tables shipped still gets them without a sweep of every account.
 */
export const aiCheckSchemaService = {
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, aiCheckRuns as unknown as DrizzleTable);
      await applyTable(connection, bidDecisions as unknown as DrizzleTable);
      await applyTable(connection, bidOutcomes as unknown as DrizzleTable);
      await applyTable(connection, aiSettings as unknown as DrizzleTable);
      await applyTable(connection, aiKeywordLocks as unknown as DrizzleTable);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'aiCheckSchema');
    }
  },
};

/**
 * Creates `account_max_bids` and adds `all_campaign_list.cost_type` (which tells vCPM
 * campaigns apart) and the SD bid-control columns of `advertising_campaign_ad_groups` on one tenant; called lazily by max-bid.repository and campaign-sync.
 */
export const maxBidSchemaService = {
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, accountMaxBids as unknown as DrizzleTable);
      // stock_bid_caps (a stock rule's max bid by days of stock), read beside the max bid.
      await applyTable(connection, stockBidCaps as unknown as DrizzleTable);
      // stock_bid_pct_caps (percent bands, locked per keyword), read beside it.
      await applyTable(connection, stockBidPctCaps as unknown as DrizzleTable);
      await applyTable(connection, allCampaignList as unknown as DrizzleTable);
      // all_targeting_list.bid_synced_at (outside-change detection, bid-sync).
      await applyTable(connection, allTargetingList as unknown as DrizzleTable);
      // advertising_campaign_ad_groups.amazon_controls_bid / goal_cpc (SD bids Amazon sets).
      await applyTable(connection, advertisingCampaignAdGroups as unknown as DrizzleTable);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'maxBidSchema');
    }
  },
};

/** Creates `product_costs` (the seller's COGS per product) on one tenant; called lazily by product-cost.repository. */
export const productCostSchemaService = {
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, productCosts as unknown as DrizzleTable);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'productCostSchema');
    }
  },
};

/** Creates `fba_customer_returns` on one tenant that was provisioned before the returns report existed (list #63 / #64). */
export const returnsSchemaService = {
  async ensureForTenant(dbName: string): Promise<void> {
    const mainDb = process.env['DB_NAME'] ?? 'bidbison';
    const connection = await pool.getConnection();
    try {
      await connection.query(`USE ${quoteIdentifier(dbName)}`);
      await applyTable(connection, fbaCustomerReturns as unknown as DrizzleTable);
    } finally {
      await releaseOnMainDb(connection, mainDb, 'returnsSchema');
    }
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
        subscriptionPauses as unknown as DrizzleTable,
        lifecycleFlowState as unknown as DrizzleTable,
        lifecycleEvents as unknown as DrizzleTable,
        lifecycleEmailLog as unknown as DrizzleTable,
        amsSubscriptions as unknown as DrizzleTable,
        emailLogs as unknown as DrizzleTable,
        bmateConversations as unknown as DrizzleTable,
        bmateMessages as unknown as DrizzleTable,
        bmateActions as unknown as DrizzleTable,
        bmateTasks as unknown as DrizzleTable,
        bmateTaskSteps as unknown as DrizzleTable,
        bmateAdminSettings as unknown as DrizzleTable,
        keywordVolumeCache as unknown as DrizzleTable,
        accountNotices as unknown as DrizzleTable,
        scheduledReports as unknown as DrizzleTable,
        agencyBranding as unknown as DrizzleTable,
        accountManagerAccounts as unknown as DrizzleTable,
        accountManagerInvites as unknown as DrizzleTable,
        userPageViews as unknown as DrizzleTable,
        userActivityStatus as unknown as DrizzleTable,
        esfSharedDocuments as unknown as DrizzleTable,
        esfDataState as unknown as DrizzleTable,
      ];
      for (const table of mainTables) {
        await applyTable(connection, table);
      }
    } finally {
      connection.release();
    }
  },
};

/**
 * Re-drives tenants whose schema never fully landed.
 *
 * Signup now splits the schema in two — four tables inline so onboarding can start,
 * the remaining ~87 on the queue — which means a tenant can sit in a valid but
 * incomplete state. Normally the queue finishes the job; this exists for when it
 * cannot: Redis flushed, the process killed mid-deploy, or all five attempts burned
 * against a transient MySQL fault. Without it those tenants stay half-built with
 * nothing watching, invisible to the scheduler (findActiveWithDb keys on
 * migration_status = 1) and collecting no report data at all.
 *
 * Runs at startup, non-blocking. A failed core repair is logged and left alone —
 * that user is already sitting on the setup screen, which is the correct signal.
 */
export const migrationReconcileService = {
  async run(): Promise<void> {
    const stuck = await userRepository.findIncompleteMigrations().catch((err: unknown) => {
      logger.error(`migrationReconcile: could not list incomplete migrations - ${(err as Error).message}`);
      return [] as Awaited<ReturnType<typeof userRepository.findIncompleteMigrations>>;
    });
    if (!stuck.length) return;

    let coreRepaired = 0;
    let requeued = 0;

    for (const tenant of stuck) {
      if (tenant.core_migration_status !== 1) {
        try {
          await userDbMigrationService.migrateCoreTables(tenant.db_name);
          await userRepository.updateCoreMigrationStatus(tenant.id, 1);
          coreRepaired += 1;
        } catch (err) {
          logger.warn(`migrationReconcile: core repair failed for userId=${tenant.id} - ${(err as Error).message}`);
          continue;
        }
      }

      if (tenant.migration_status === 1) continue;

      try {
        // The deterministic jobId is what makes this safe to run on every boot: if
        // the job is still queued or running, this add is a no-op rather than a
        // second migration racing the first.
        await userDbMigrationQueue.add(
          'reconcile-user-db-migration',
          { userId: String(tenant.id), dbName: tenant.db_name },
          { jobId: `user-db-migration-${String(tenant.id)}` },
        );
        requeued += 1;
      } catch (err) {
        logger.warn(`migrationReconcile: re-enqueue failed for userId=${tenant.id} - ${(err as Error).message}`);
      }
    }

    logger.info(
      `migrationReconcile: ${stuck.length} incomplete tenant(s) - ${coreRepaired} core repaired, ${requeued} re-queued`,
    );
  },
};

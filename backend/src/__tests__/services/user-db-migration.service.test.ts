/**
 * Tests for the split tenant migration.
 *
 * WHY THE SCHEMA IS BUILT IN TWO HALVES
 * A tenant has 91 tables and the idempotent path spends four statements on each
 * (CREATE TABLE, an INFORMATION_SCHEMA column probe, SHOW INDEX, then a CREATE
 * INDEX per index) — around 500 sequential round-trips, minutes of DDL on a busy
 * instance. Signup used to block on all of it behind a spinner. It no longer does:
 * the four tables onboarding actually writes to are built inline, and the rest run
 * on a queue while the user is already in the Amazon OAuth flow.
 *
 * WHAT WOULD BREAK QUIETLY
 *  - A core table dropping off CORE_TABLES fails a user mid-connect, because
 *    onboarding writes to it before the background half has caught up.
 *  - The background half NOT skipping core would issue concurrent DDL against
 *    tables onboarding is inserting into right now.
 *  - fresh mode omitting inline indexes would produce tables that are never
 *    indexed at all — nothing later adds them, since the probes it skipped are
 *    exactly what would have noticed.
 * Each of those is asserted against the SQL actually issued, not just the outcome.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
const release = vi.fn();
const destroy = vi.fn();
const getConnection = vi.fn();
const queueAdd = vi.fn();
const findIncomplete = vi.fn();
const updateCore = vi.fn();

vi.mock('../../config/db.js', () => ({
  pool: { getConnection: (...a: unknown[]) => getConnection(...a) },
  db: {},
}));

vi.mock('../../queues/user-db-migration.queue.js', () => ({
  userDbMigrationQueue: { add: (...a: unknown[]) => queueAdd(...a) },
}));

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findIncompleteMigrations: (...a: unknown[]) => findIncomplete(...a),
    updateCoreMigrationStatus: (...a: unknown[]) => updateCore(...a),
    findActiveWithDb: vi.fn(async () => []),
  },
}));

vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { userDbMigrationService, migrationReconcileService } = await import(
  '../../services/user-db-migration.service.js'
);

/** Every statement issued on the tenant connection, in order. */
function issuedSql(): string[] {
  return query.mock.calls.map((call) => String(call[0]));
}

function createStatements(): string[] {
  return issuedSql().filter((sql) => sql.includes('CREATE TABLE'));
}

/** Table name out of a CREATE TABLE IF NOT EXISTS statement. */
function createdTableNames(): string[] {
  return createStatements()
    .map((sql) => /CREATE TABLE IF NOT EXISTS .([^`]+)./.exec(sql)?.[1] ?? '')
    .filter(Boolean);
}

beforeEach(() => {
  vi.clearAllMocks();
  query.mockResolvedValue([[], []]);
  getConnection.mockResolvedValue({ query, release, destroy });
});

describe('migrateCoreTables', () => {
  it('creates exactly the four tables onboarding writes to', async () => {
    await userDbMigrationService.migrateCoreTables('esf_db_test');

    expect(createdTableNames().sort()).toEqual([
      'system_event_processes',
      'user_credentials',
      'user_data_scheduler',
      'user_timezone',
    ]);
  });

  it('stays small enough to run inside the signup request', async () => {
    await userDbMigrationService.migrateCoreTables('esf_db_test');

    // The point of the split: this is the work a user waits on. The full schema is
    // ~500 statements; if this ever creeps toward that, the setup screen is back.
    expect(issuedSql().length).toBeLessThan(25);
  });

  it('applies the credential uniqueness guard, since onboarding inserts immediately', async () => {
    await userDbMigrationService.migrateCoreTables('esf_db_test');

    const sql = issuedSql().join('\n');
    expect(sql).toContain('active_marketplace_key');
    expect(sql).toContain('uq_active_marketplace_cred');
  });

  it('builds each table in a single statement, indexes inline', async () => {
    await userDbMigrationService.migrateCoreTables('esf_db_test');

    // system_event_processes carries four indexes. On the idempotent path those are
    // four separate CREATE INDEX statements plus two probes; fresh mode folds them
    // into the CREATE TABLE. If they vanish instead of moving, the table ships
    // unindexed and nothing downstream ever notices.
    const create = createStatements().find((sql) => sql.includes('system_event_processes'));
    expect(create).toBeDefined();
    expect(create).toContain('idx-system_event_processes-status_type');
    expect(issuedSql().some((sql) => sql.startsWith('CREATE INDEX'))).toBe(false);
    expect(issuedSql().some((sql) => sql.includes('INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME'))).toBe(false);
  });

  it('restores the connection to the main DB before releasing it', async () => {
    // mysql2 does not reset the selected schema on release. A connection handed back
    // still pointing at a tenant DB breaks the next caller query against `users`.
    await userDbMigrationService.migrateCoreTables('esf_db_test');

    const uses = issuedSql().filter((sql) => sql.startsWith('USE '));
    expect(uses[0]).toContain('esf_db_test');
    expect(uses[uses.length - 1]).not.toContain('esf_db_test');
    expect(release).toHaveBeenCalled();
  });
});

describe('migrateDatabase', () => {
  it('skips the core tables when asked, so the two halves never collide', async () => {
    await userDbMigrationService.migrateDatabase('esf_db_test', { fresh: true, skipCore: true });

    const created = createdTableNames();
    expect(created).not.toContain('user_credentials');
    expect(created).not.toContain('user_timezone');
    expect(created).not.toContain('user_data_scheduler');
    expect(created).not.toContain('system_event_processes');
    // …but it is still doing the bulk of the work.
    expect(created.length).toBeGreaterThan(50);
  });

  it('includes the core tables on a plain full run', async () => {
    await userDbMigrationService.migrateDatabase('esf_db_test');

    expect(createdTableNames()).toContain('user_credentials');
  });

  it('never returns a tenant-pointed connection to the main pool', async () => {
    // Both migration entry points borrow from the MAIN pool and run `USE <tenant>`
    // on it. mysql2 does not reset the schema on release, so if the restore fails
    // and the connection is released anyway, the next caller to draw it queries the
    // tenant database — and `users` / `agency_seller_mapping` are not there. The
    // failure surfaces as a query error naming only the SQL, nowhere near here.
    //
    // Destroying it costs one handshake; the pool just opens a fresh connection.
    query.mockImplementation((sql: string) =>
      String(sql).startsWith('USE') && !String(sql).includes('esf_db_test')
        ? Promise.reject(new Error('lost connection during restore'))
        : Promise.resolve([[], []]),
    );

    await userDbMigrationService.migrateDatabase('esf_db_test', { fresh: true, skipCore: true });

    expect(destroy).toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('restores the connection to the main DB on the happy path', async () => {
    await userDbMigrationService.migrateDatabase('esf_db_test', { fresh: true, skipCore: true });

    const uses = issuedSql().filter((sql) => sql.startsWith('USE '));
    expect(uses[uses.length - 1]).not.toContain('esf_db_test');
    expect(release).toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });

  it('probes for existing columns when not fresh', async () => {
    // The retry path cannot assume the database is empty — an earlier attempt, or an
    // older deploy, may have left tables that need columns or indexes added.
    await userDbMigrationService.migrateDatabase('esf_db_test', { fresh: false, skipCore: true });

    expect(issuedSql().some((sql) => sql.includes('INFORMATION_SCHEMA.COLUMNS'))).toBe(true);
    expect(issuedSql().some((sql) => sql.startsWith('SHOW INDEX'))).toBe(true);
  });
});

describe('migrationReconcileService', () => {
  it('does nothing when every tenant is complete', async () => {
    findIncomplete.mockResolvedValue([]);

    await migrationReconcileService.run();

    expect(queueAdd).not.toHaveBeenCalled();
    expect(getConnection).not.toHaveBeenCalled();
  });

  it('re-queues a tenant whose background half never landed', async () => {
    findIncomplete.mockResolvedValue([
      { id: 7, db_name: 'esf_db_seven', core_migration_status: 1, migration_status: 0 },
    ]);

    await migrationReconcileService.run();

    // Core was fine — it must not be rebuilt, only the missing half re-driven.
    expect(updateCore).not.toHaveBeenCalled();
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [, data, opts] = queueAdd.mock.calls[0] as [
      string,
      { userId: string; dbName: string },
      { jobId: string },
    ];
    expect(data).toEqual({ userId: '7', dbName: 'esf_db_seven' });
    // Deterministic jobId is what makes a boot-time sweep safe: a job already
    // queued or running is not duplicated.
    expect(opts.jobId).toBe('user-db-migration-7');
  });

  it('repairs a failed core half before re-queueing the rest', async () => {
    findIncomplete.mockResolvedValue([
      { id: 9, db_name: 'esf_db_nine', core_migration_status: 2, migration_status: 0 },
    ]);

    await migrationReconcileService.run();

    expect(createdTableNames()).toContain('user_credentials');
    expect(updateCore).toHaveBeenCalledWith(9, 1);
    expect(queueAdd).toHaveBeenCalledTimes(1);
  });

  it('leaves the background half alone when only core was missing', async () => {
    findIncomplete.mockResolvedValue([
      { id: 11, db_name: 'esf_db_eleven', core_migration_status: 0, migration_status: 1 },
    ]);

    await migrationReconcileService.run();

    expect(updateCore).toHaveBeenCalledWith(11, 1);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('keeps going after one tenant fails, and does not claim its core succeeded', async () => {
    findIncomplete.mockResolvedValue([
      { id: 1, db_name: 'esf_db_one', core_migration_status: 2, migration_status: 0 },
      { id: 2, db_name: 'esf_db_two', core_migration_status: 1, migration_status: 0 },
    ]);
    // First tenant core build blows up; the sweep runs over every tenant, so one
    // bad database must not abandon the rest.
    query.mockImplementation((sql: string) =>
      String(sql).includes('esf_db_one')
        ? Promise.reject(new Error('tenant db unreachable'))
        : Promise.resolve([[], []]),
    );

    await migrationReconcileService.run();

    expect(updateCore).not.toHaveBeenCalledWith(1, 1);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    expect((queueAdd.mock.calls[0] as [string, { userId: string }])[1].userId).toBe('2');
  });
});

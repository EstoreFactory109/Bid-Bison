/**
 * Tests that every row inserted into `users` sets core_migration_status explicitly.
 *
 * WHY THIS NEEDS A TEST OF ITS OWN
 * The column defaults to 1 on purpose: that is what lets the tenants that predate
 * the two-phase migration stay valid without a backfill. The cost of that default
 * is that any INSERT which omits the column silently claims the tenant's tables
 * already exist — and this column, not migration_status, is what the UI gate reads.
 *
 * The damage is not symmetric. An admin- or agency-created user is inserted with
 * email_verify = 1 and can sign in immediately, and its provisioning step is
 * best-effort (user-management.service swallows the failure). A row left at the
 * default therefore walks someone with no tenant database at all straight past the
 * setup screen and into onboarding, where the first credential insert fails.
 *
 * Asserting on the values handed to the insert is the point: a regression here
 * produces a valid, quiet row, not an error anything would surface.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const insertValues = vi.fn();
const updateSet = vi.fn();
/** Rows the next db.select() chain resolves to. Empty = "no such user". */
let selectRows: unknown[] = [];

vi.mock('../../config/db.js', () => {
  const selectChain = {
    from: () => selectChain,
    where: () => selectChain,
    limit: () => Promise.resolve(selectRows),
    orderBy: () => Promise.resolve(selectRows),
    then: (resolve: (v: unknown) => unknown) => Promise.resolve(selectRows).then(resolve),
  };
  return {
    pool: { getConnection: vi.fn() },
    db: {
      insert: () => ({
        values: (v: unknown) => {
          insertValues(v);
          return Promise.resolve([]);
        },
      }),
      update: () => ({
        set: (v: unknown) => {
          updateSet(v);
          return { where: () => Promise.resolve([]) };
        },
      }),
      select: () => selectChain,
    },
  };
});

const { userRepository } = await import('../../repositories/user.repository.js');
const { userManagementRepository } = await import(
  '../../repositories/user-management.repository.js'
);

beforeEach(() => {
  vi.clearAllMocks();
  selectRows = [];
});

describe('upsertPendingSignup', () => {
  it('marks a brand-new signup row as having no tenant tables yet', async () => {
    // No existing user → the INSERT branch, which is the one that must be explicit.
    selectRows = [];
    let captured: Record<string, unknown> | undefined;
    try {
      await userRepository.upsertPendingSignup({
        name: 'Test User',
        email: 'test@example.com',
        password: 'hashed',
        otpCode: 123456,
      });
    } catch {
      // The post-insert re-read finds nothing under this stub and throws; the
      // values handed to the insert are what this test is about.
    }
    captured = insertValues.mock.calls[0]?.[0] as Record<string, unknown> | undefined;

    expect(captured).toBeDefined();
    expect(captured!['core_migration_status']).toBe(0);
    expect(captured!['migration_status']).toBe(0);
  });
});

describe('userManagementRepository.create', () => {
  it('marks an admin/agency-created user as having no tenant tables yet', async () => {
    selectRows = [{ id: 1, email: 'client@example.com' }]; // the post-insert re-read
    await userManagementRepository.create({
      name: 'Client',
      email: 'client@example.com',
      hashedPassword: 'hashed',
      user_type: 'seller',
    } as Parameters<typeof userManagementRepository.create>[0]);

    const row = insertValues.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
    expect(row).toBeDefined();
    expect(row!['core_migration_status']).toBe(0);
    expect(row!['migration_status']).toBe(0);
  });
});

describe('saveUserDb', () => {
  it('resets core status when a tenant database is attached', async () => {
    // The database exists at this point but is empty — the caller builds the core
    // tables immediately after. Carrying a stale 1 through that gap would let the
    // gate open on a database with no tables in it.
    await userRepository.saveUserDb(42, 'esf_db_abc123_test');

    const set = updateSet.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(set['core_migration_status']).toBe(0);
    expect(set['migration_status']).toBe(0);
    expect(set['db_name']).toBe('esf_db_abc123_test');
  });
});

describe('the two statuses stay independent', () => {
  it('updateCoreMigrationStatus writes only the gate', async () => {
    // Flipping migration_status here would tell the scheduler a half-built tenant
    // is ready for report jobs.
    await userRepository.updateCoreMigrationStatus(42, 1);

    const set = updateSet.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(set['core_migration_status']).toBe(1);
    expect(set).not.toHaveProperty('migration_status');
  });

  it('updateMigrationStatus writes only the full-schema status', async () => {
    // The mirror of the above: a failed background migration must not be able to
    // throw a user who is already onboarding back to the setup screen.
    await userRepository.updateMigrationStatus(42, 2);

    const set = updateSet.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(set['migration_status']).toBe(2);
    expect(set).not.toHaveProperty('core_migration_status');
  });
});

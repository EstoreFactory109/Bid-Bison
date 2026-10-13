/**
 * Tests for the nightly rule-log trim.
 *
 * WHY THE TABLE NEEDS TRIMMING AT ALL
 * adv_applied_rule_logs gains a row per entity per rule run, and nothing has ever deleted
 * from it. The tenant this was written for reached 592,963 rows in 59 days -- 96% of them
 * from a single bid rule writing ~9,000 rows a night. Indexes made reading it fast again;
 * only deletion stops it growing back.
 *
 * WHY THE CHUNKING IS THE PART WORTH TESTING
 * The first run on a neglected tenant has half a million rows to remove, and the rule
 * workers are writing to the same table while it happens. One DELETE would hold locks for
 * the whole job. So it deletes in chunks and stops as soon as a pass comes back short --
 * and it needs a hard stop, because a loop that deletes on a predicate that never empties
 * would otherwise run forever.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: vi.fn(() => ({ query })),
}));

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findActiveWithDb: vi.fn() },
}));

/**
 * The change-history rollup rides this sweep, and it is mocked out here on purpose.
 *
 * It issues its own queries through the same pool, so leaving it real would make the
 * statement counts below a count of two features at once — and a change to either would
 * then break the other's tests for no reason. Its ORDERING relative to the purge is the
 * part that matters, and that gets a test of its own at the bottom of this file.
 */
vi.mock('../../services/change-history.service.js', () => ({
  changeHistoryService: { rollupForTenant: vi.fn(async () => 0) },
}));

const { logRetentionService, LOG_RETENTION_DAYS } = await import('../../services/log-retention.service.js');
const { userRepository } = await import('../../repositories/user.repository.js');
const { changeHistoryService } = await import('../../services/change-history.service.js');

const history = changeHistoryService as unknown as { rollupForTenant: ReturnType<typeof vi.fn> };

const repo = userRepository as unknown as { findActiveWithDb: ReturnType<typeof vi.fn> };

/** mysql2 returns [ResultSetHeader, fields]; only affectedRows is read. */
const deleted = (n: number) => [{ affectedRows: n }, []];

/** The DELETE statements issued, as [sql, params] pairs. */
const statements = () => query.mock.calls.map(c => ({ sql: String(c[0]), params: c[1] }));

beforeEach(() => {
  vi.clearAllMocks();
  repo.findActiveWithDb.mockResolvedValue([]);
  // mockReset wipes implementations between tests, so the default has to be reinstalled.
  history.rollupForTenant.mockResolvedValue(0);
});

describe('purgeForTenant', () => {
  it('stops after one pass when fewer than a full chunk are removed', async () => {
    query.mockResolvedValueOnce(deleted(12));

    const n = await logRetentionService.purgeForTenant('esf_db_test');

    expect(n).toBe(12);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('keeps going while each pass fills a chunk', async () => {
    query
      .mockResolvedValueOnce(deleted(5000))
      .mockResolvedValueOnce(deleted(5000))
      .mockResolvedValueOnce(deleted(137));

    const n = await logRetentionService.purgeForTenant('esf_db_test');

    expect(n).toBe(10137);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('does nothing further when the first pass finds nothing', async () => {
    query.mockResolvedValueOnce(deleted(0));

    const n = await logRetentionService.purgeForTenant('esf_db_test');

    expect(n).toBe(0);
    expect(query).toHaveBeenCalledTimes(1);
  });

  // Without this a predicate that never empties -- a clock skew, a mis-sized chunk --
  // would loop against production for as long as the process lived.
  it('gives up rather than looping forever if every pass stays full', async () => {
    query.mockResolvedValue(deleted(5000));

    const n = await logRetentionService.purgeForTenant('esf_db_test');

    expect(query.mock.calls.length).toBeLessThanOrEqual(200);
    expect(n).toBe(query.mock.calls.length * 5000);
  });

  it('deletes in bounded chunks, on the run date, at the retention window', async () => {
    query.mockResolvedValueOnce(deleted(1));

    await logRetentionService.purgeForTenant('esf_db_test');

    const [stmt] = statements();
    expect(stmt.sql).toMatch(/DELETE FROM adv_applied_rule_logs/);
    // `date` is the rule's own run date, which is what the UI filters and groups by --
    // created_at is the write time and can drift from the run it belongs to.
    expect(stmt.sql).toMatch(/WHERE date < DATE_SUB\(CURDATE\(\), INTERVAL \? DAY\)/);
    expect(stmt.sql).toMatch(/LIMIT \?/);
    expect(stmt.params).toEqual([LOG_RETENTION_DAYS, 5000]);
  });

  it('honours an explicit window', async () => {
    query.mockResolvedValueOnce(deleted(3));

    await logRetentionService.purgeForTenant('esf_db_test', 90);

    expect(statements()[0]!.params).toEqual([90, 5000]);
  });
});

describe('run — the nightly sweep', () => {
  // FOUR statements per tenant: the rule-log delete, the two Marketing Stream hourly deletes,
  // then the Autopilot blob strip. These counts assert "every tenant got a full pass".
  const STATEMENTS_PER_TENANT = 4;

  it('trims every tenant that has a database', async () => {
    repo.findActiveWithDb.mockResolvedValue([
      { db_name: 'esf_db_a' }, { db_name: 'esf_db_b' },
    ]);
    query.mockResolvedValue(deleted(4));

    await logRetentionService.run();

    expect(query).toHaveBeenCalledTimes(2 * STATEMENTS_PER_TENANT);
  });

  it('never touches change_events — History is kept forever', async () => {
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }]);
    query.mockResolvedValue(deleted(0));

    await logRetentionService.run();

    expect(statements().some(s => /change_events/i.test(s.sql))).toBe(false);
  });

  it('skips a tenant row with no database rather than failing', async () => {
    repo.findActiveWithDb.mockResolvedValue([
      { db_name: null }, { db_name: 'esf_db_b' },
    ]);
    query.mockResolvedValue(deleted(1));

    await logRetentionService.run();

    expect(query).toHaveBeenCalledTimes(1 * STATEMENTS_PER_TENANT);
  });

  // One unreachable tenant must not cost the other two hundred their trim.
  it('carries on after a tenant fails', async () => {
    repo.findActiveWithDb.mockResolvedValue([
      { db_name: 'esf_db_a' }, { db_name: 'esf_db_b' }, { db_name: 'esf_db_c' },
    ]);
    query
      .mockResolvedValueOnce(deleted(2))                            // A: rule logs
      .mockResolvedValueOnce(deleted(0))                            // A: ams traffic
      .mockResolvedValueOnce(deleted(0))                            // A: ams conversion
      .mockResolvedValueOnce(deleted(0))                            // A: autopilot blobs
      .mockRejectedValueOnce(new Error('Unknown database'))         // B: rule logs — throws
      .mockResolvedValueOnce(deleted(7))                            // C: rule logs
      .mockResolvedValueOnce(deleted(0))                            // C: ams traffic
      .mockResolvedValueOnce(deleted(0))                            // C: ams conversion
      .mockResolvedValueOnce(deleted(0));                           // C: autopilot blobs

    await expect(logRetentionService.run()).resolves.toBeUndefined();

    // B aborted after its first statement, so the rest of its pass never ran — A and C still
    // got their full pass, which is the property that matters.
    expect(query).toHaveBeenCalledTimes(1 + 2 * STATEMENTS_PER_TENANT);
  });

  it('a missing autopilot_plans table does not cost the tenant its rule-log trim', async () => {
    // Tenants provisioned before Autopilot shipped have no such table. That is expected,
    // not a fault, and must not abort the sweep that was already working for them.
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }, { db_name: 'esf_db_b' }]);
    query
      .mockResolvedValueOnce(deleted(3))
      .mockResolvedValueOnce(deleted(0))
      .mockResolvedValueOnce(deleted(0))
      .mockRejectedValueOnce(new Error("Table 'autopilot_plans' doesn't exist"))
      .mockResolvedValueOnce(deleted(3))
      .mockResolvedValueOnce(deleted(0))
      .mockResolvedValueOnce(deleted(0))
      .mockRejectedValueOnce(new Error("Table 'autopilot_plans' doesn't exist"));

    await expect(logRetentionService.run()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2 * STATEMENTS_PER_TENANT);
  });

  it('a tenant with no Marketing Stream tables still gets its full pass', async () => {
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }]);
    query
      .mockResolvedValueOnce(deleted(1))
      .mockRejectedValueOnce(new Error("Table 'ams_sp_traffic_hourly' doesn't exist"))
      .mockRejectedValueOnce(new Error("Table 'ams_sp_conversion_hourly' doesn't exist"))
      .mockResolvedValueOnce(deleted(0));

    await expect(logRetentionService.run()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(STATEMENTS_PER_TENANT);
  });

  it('touches nothing when the tenant list cannot be read', async () => {
    repo.findActiveWithDb.mockRejectedValue(new Error('main pool down'));

    await expect(logRetentionService.run()).resolves.toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });

  it('does nothing when there are no tenants', async () => {
    repo.findActiveWithDb.mockResolvedValue([]);

    await logRetentionService.run();

    expect(query).not.toHaveBeenCalled();
  });
});

describe('the change-history rollup rides this sweep', () => {
  it('runs for every tenant', async () => {
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }, { db_name: 'esf_db_b' }]);
    query.mockResolvedValue(deleted(0));

    await logRetentionService.run();

    expect(history.rollupForTenant).toHaveBeenCalledTimes(2);
    expect(history.rollupForTenant).toHaveBeenCalledWith('esf_db_a');
    expect(history.rollupForTenant).toHaveBeenCalledWith('esf_db_b');
  });

  it('rolls up BEFORE deleting, not after', async () => {
    // The ordering is the whole point. The weekly summaries exist to outlive these rows, so
    // a rollup running after the purge would be handed a window whose oldest week had just
    // been deleted -- the one week it was there to preserve.
    const order: string[] = [];
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }]);
    history.rollupForTenant.mockImplementation(async () => { order.push('rollup'); return 0; });
    query.mockImplementation(async () => { order.push('query'); return deleted(0); });

    await logRetentionService.run();

    expect(order[0]).toBe('rollup');
    expect(order.slice(1).every(x => x === 'query')).toBe(true);
  });

  it('a failing rollup still leaves the tenant its trim', async () => {
    // The rollup is bookkeeping; the purge is what keeps the table from growing without
    // bound. Losing one week of summary must never cost a tenant the delete.
    repo.findActiveWithDb.mockResolvedValue([{ db_name: 'esf_db_a' }]);
    history.rollupForTenant.mockRejectedValue(new Error('Unknown column'));
    query.mockResolvedValue(deleted(3));

    await expect(logRetentionService.run()).resolves.toBeUndefined();

    expect(query).toHaveBeenCalled();
    expect(statements()[0]!.sql).toMatch(/DELETE FROM adv_applied_rule_logs/);
  });
});

/**
 * The History page and the boot sweep share one schema/import run per tenant per process.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/db.js', () => ({ pool: { getConnection: vi.fn(), query: vi.fn() }, db: {} }));

const { autopilotSchemaBackfillService: svc } = await import('../../services/user-db-migration.service.js');

describe('autopilotSchemaBackfillService.ensureOnceForTenant', () => {
  it('runs once per tenant, shares a run in flight, and retries after a failure', async () => {
    const ensure = vi.spyOn(svc, 'ensureForTenant');
    ensure.mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);

    await expect(svc.ensureOnceForTenant('esf_db_a')).rejects.toThrow('db down');
    await Promise.all([svc.ensureOnceForTenant('esf_db_a'), svc.ensureOnceForTenant('esf_db_a')]);
    await svc.ensureOnceForTenant('esf_db_a');
    expect(ensure).toHaveBeenCalledTimes(2);

    await svc.ensureOnceForTenant('esf_db_b');
    expect(ensure).toHaveBeenCalledTimes(3);
  });
});

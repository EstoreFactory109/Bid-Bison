/**
 * The boot backfill adds the SD per-product number columns (central fetch step 2) to tenants made before them:
 * tenant migrations only run at signup, and the saver drops columns a table does not have.
 */
import { describe, expect, it, vi } from 'vitest';

const conn = { query: vi.fn(), release: vi.fn(), destroy: vi.fn() };
vi.mock('../../config/db.js', () => ({ pool: { getConnection: vi.fn(async () => conn), query: vi.fn() }, db: {} }));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findActiveWithDb: vi.fn(async () => [{ id: 1, db_name: 'esf_db_old', email: 'a', name: 'a' }]) },
}));

const { schemaIndexBackfillService } = await import('../../services/user-db-migration.service.js');

describe('schemaIndexBackfillService and sd_asins_report', () => {
  it('adds the six SD number columns a tenant made before step 2 lacks, and nothing it already has', async () => {
    const old = ['id', 'report_date', 'campaign_id', 'campaign_name', 'brand_id', 'profile_id', 'sales_brand_halo'];
    conn.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      if (/INFORMATION_SCHEMA\.COLUMNS/i.test(sql)) {
        return [params?.[0] === 'sd_asins_report' ? old.map((c) => ({ COLUMN_NAME: c })) : [], []];
      }
      return [[], []];
    });

    await schemaIndexBackfillService.ensureForAllTenants();

    const alters = conn.query.mock.calls.map((c) => String(c[0])).filter((s) => s.startsWith('ALTER TABLE `sd_asins_report` ADD COLUMN'));
    for (const col of ['impressions', 'clicks', 'cost', 'sales', 'purchases', 'units_sold_clicks']) {
      expect(alters.some((s) => s.includes(`\`${col}\``))).toBe(true);
    }
    expect(alters.some((s) => s.includes('`report_date`'))).toBe(false);
  });
});

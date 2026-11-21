import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn() }));

const { oldestDays } = await import('../../services/report-data-range.service.js');

describe('oldestDays', () => {
  it('takes the smallest day per marketplace and overall', () => {
    expect(oldestDays([
      { marketplace_id: 'US', d: '2026-10-17' },
      { marketplace_id: 'US', d: '2026-10-20' },
      { marketplace_id: 'UK', d: '2026-11-01' },
    ])).toEqual({ from: '2026-10-17', by_marketplace: { US: '2026-10-17', UK: '2026-11-01' } });
  });

  it('ignores empty days and missing marketplaces; no data = no limit', () => {
    expect(oldestDays([{ marketplace_id: 'US', d: null }, { marketplace_id: '', d: '2026-01-01' }]))
      .toEqual({ from: null, by_marketplace: {} });
  });
});

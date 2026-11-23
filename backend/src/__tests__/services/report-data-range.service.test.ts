import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn() }));

const { dataRanges, settledThrough } = await import('../../services/report-data-range.service.js');

describe('dataRanges', () => {
  it('takes the oldest day per marketplace and overall', () => {
    const r = dataRanges([
      { marketplace_id: 'US', d: '2026-10-17', t: '2026-11-21' },
      { marketplace_id: 'US', d: '2026-10-20', t: '2026-11-21' },
      { marketplace_id: 'UK', d: '2026-11-01', t: '2026-11-22' },
    ]);
    expect(r.from).toBe('2026-10-17');
    expect(r.by_marketplace).toEqual({ US: '2026-10-17', UK: '2026-11-01' });
  });

  it('ends on the day every running ad type has reached', () => {
    // SP landed for the 22nd, SB not yet: the 22nd would read low against the console.
    const r = dataRanges([
      { marketplace_id: 'US', d: '2026-10-01', t: '2026-11-22' },
      { marketplace_id: 'US', d: '2026-10-01', t: '2026-11-21' },
    ]);
    expect(r.through).toBe('2026-11-21');
    expect(r.through_by_marketplace).toEqual({ US: '2026-11-21' });
  });

  it('ignores empty days and missing marketplaces; no data = no limit', () => {
    expect(dataRanges([{ marketplace_id: 'US', d: null, t: null }, { marketplace_id: '', d: '2026-01-01', t: '2026-01-02' }]))
      .toEqual({ from: null, by_marketplace: {}, through: null, through_by_marketplace: {} });
  });
});

describe('settledThrough', () => {
  it('leaves out an ad type that stopped running', () => {
    expect(settledThrough(['2026-11-21', '2026-11-22', '2026-09-30'])).toBe('2026-11-21');
  });

  it('is null without days', () => {
    expect(settledThrough([])).toBeNull();
  });
});

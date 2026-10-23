import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { mergeDynamicBidding } = await import('../../lib/amazon-advertising.client.js');

describe('mergeDynamicBidding (SP v3 placement boosts)', () => {
  const live = { strategy: 'AUTO_FOR_SALES', placementBidding: [{ placement: 'PLACEMENT_PRODUCT_PAGE', percentage: 20 }] };

  it('changes one placement and keeps the others', () => {
    expect(mergeDynamicBidding(live, { adjustments: [{ predicate: 'PLACEMENT_TOP', percentage: 50 }] })).toEqual({
      strategy: 'AUTO_FOR_SALES',
      placementBidding: [{ placement: 'PLACEMENT_PRODUCT_PAGE', percentage: 20 }, { placement: 'PLACEMENT_TOP', percentage: 50 }],
    });
  });

  it('changes the strategy without touching the boosts', () => {
    expect(mergeDynamicBidding(live, { strategy: 'LEGACY_FOR_SALES' })).toEqual({ strategy: 'LEGACY_FOR_SALES', placementBidding: live.placementBidding });
  });

  it('drops a placement set to 0 percent', () => {
    expect(mergeDynamicBidding(live, { adjustments: [{ predicate: 'PLACEMENT_PRODUCT_PAGE', percentage: 0 }] }).placementBidding).toEqual([]);
  });
});

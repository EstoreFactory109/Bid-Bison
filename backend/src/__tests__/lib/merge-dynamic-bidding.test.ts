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

  // Amazon keeps a placement left out of the list at its old value (verified live, Nov 2026), so
  // a 0% the change asks for must be sent, or the boost could never be removed.
  it('sends a placement set to 0 percent as 0, not left out', () => {
    expect(mergeDynamicBidding(live, { adjustments: [{ predicate: 'PLACEMENT_PRODUCT_PAGE', percentage: 0 }] }).placementBidding)
      .toEqual([{ placement: 'PLACEMENT_PRODUCT_PAGE', percentage: 0 }]);
  });

  it('leaves out a 0 percent placement the change does not touch', () => {
    const zeroLive = { strategy: 'AUTO_FOR_SALES', placementBidding: [{ placement: 'PLACEMENT_TOP', percentage: 0 }] };
    expect(mergeDynamicBidding(zeroLive, { adjustments: [{ predicate: 'PLACEMENT_REST_OF_SEARCH', percentage: 10 }] }).placementBidding)
      .toEqual([{ placement: 'PLACEMENT_REST_OF_SEARCH', percentage: 10 }]);
  });
});

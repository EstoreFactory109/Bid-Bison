/**
 * The Placement page (That Mouse, UK, Oct 2026: adjustments of 1% to 20% fixed by hand in the
 * Amazon console, one campaign at a time):
 *  - each report row carries its placement's adjustment, the most a click can cost, and a
 *    warning above the strategy or account max bid;
 *  - bulk edits: one update per campaign, held at the account limit, up to 100 campaigns a
 *    call, and only what Amazon took is recorded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const bulkUpdateSPCampaigns = vi.fn(async (..._a: unknown[]): Promise<unknown> => []);
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class { constructor(_db: string, _mkt: string) {} bulkUpdateSPCampaigns = bulkUpdateSPCampaigns; },
}));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ id: '192', db_name: 'esf_db_test' })) } }));
const limits = { max_bid: { SP: 0.25 as number | null, SB: null, SD: null }, max_placement_pct: null as number | null, max_daily_budget: { SP: null, SB: null, SD: null }, lower_existing: false };
vi.mock('../../repositories/max-bid.repository.js', () => ({ maxBidRepository: { getLimits: vi.fn(async () => limits) } }));
const context = vi.fn(async (..._a: unknown[]): Promise<Map<string, unknown>> => new Map());
vi.mock('../../repositories/placement.repository.js', () => ({ placementRepository: { context: (...a: unknown[]) => context(...a) } }));
const listPlacementReport = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ rows: [], total: 0, sumData: {} }));
vi.mock('../../repositories/advertising.repository.js', () => ({ advertisingRepository: { listPlacementReport: (...a: unknown[]) => listPlacementReport(...a) } }));
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({ query: async (sql: string) => (/^\s*SELECT/.test(sql) ? [[{ campaign_name: 'C', ad_type: 'SPONSORED_PRODUCTS', placements_synced_at: 1 }]] : [{ affectedRows: 1 }]) }),
}));
const recorded: Row[][] = [];
vi.mock('../../services/change-event.service.js', async (orig) => {
  const real = await orig<typeof import('../../services/change-event.service.js')>();
  return { ...real, changeEventService: { ...real.changeEventService, recordInBackground: (_db: string, rows: Row[]) => { recorded.push(rows); } } };
});

const { advertisingService } = await import('../../services/advertising.service.js');

beforeEach(() => {
  recorded.length = 0; limits.max_placement_pct = null; limits.max_bid.SP = 0.25;
  bulkUpdateSPCampaigns.mockReset();
});

describe('Placement report rows', () => {
  it('carry the adjustment of their own placement, the most a click can cost, and the warning', async () => {
    listPlacementReport.mockResolvedValue({ rows: [
      { campaign_id: 'c1', placement_classification: 'Top of Search on-Amazon' },
      { campaign_id: 'c1', placement_classification: 'Other on-Amazon' },
      { campaign_id: 'c1', placement_classification: 'Off Amazon' },
      { campaign_id: 'c2', placement_classification: 'Detail Page on-Amazon' },
    ], total: 4, sumData: {} });
    context.mockResolvedValue(new Map([
      ['c1', { placements: { top: 20, rest: 10, product: 0 }, base_bid: 0.25, strategy_max: null }],
      ['c2', { placements: null, base_bid: 0.3, strategy_max: 0.25 }],
    ]));
    const r = await advertisingService.getPlacementReport('192', { marketplace_id: 'A1F83G8C2ARO7P', start_date: '2026-10-01', end_date: '2026-10-28' }) as unknown as { records: Row[]; placement_limits: Row };
    expect(r.records.map((x) => [x['placement_key'], x['adjustment_pct']])).toEqual([['top', 20], ['rest', 10], [null, null], ['product', null]]);
    expect(r.records[0]).toMatchObject({ max_possible_cpc: 0.3, cpc_warning: { max_possible_cpc: 0.3, limit: 0.25, limit_kind: 'account' } });
    // Placements not read yet: nothing is claimed about the cost per click.
    expect(r.records[3]).toMatchObject({ max_possible_cpc: null, cpc_warning: null });
    expect(r.placement_limits).toEqual({ account_max_bid: 0.25, max_placement_pct: null });
  });
});

describe('bulkUpdateCampaignPlacements', () => {
  it("one update per campaign (all its placements), held at the limit, only Amazon's successes recorded", async () => {
    limits.max_placement_pct = 10;
    bulkUpdateSPCampaigns.mockResolvedValue([{ code: 'SUCCESS', campaignId: 'c1' }, { code: 'INVALID_ARGUMENT', details: 'Campaign archived' }]);
    const r = await advertisingService.bulkUpdateCampaignPlacements('192', { marketplace_id: 'A1F83G8C2ARO7P', updates: [
      { campaign_id: 'c1', placement: 'PLACEMENT_TOP', percentage: 20 },
      { campaign_id: 'c1', placement: 'PLACEMENT_REST_OF_SEARCH', percentage: 0 },
      { campaign_id: 'c2', placement: 'PLACEMENT_TOP', percentage: 0 },
    ] }) as unknown as { affected_count: number; failed_count: number; held_count: number; actions: Row[] };
    expect(bulkUpdateSPCampaigns).toHaveBeenCalledTimes(1);
    expect(bulkUpdateSPCampaigns.mock.calls[0]![0]).toEqual([
      { campaignId: 'c1', bidding: { adjustments: [{ predicate: 'PLACEMENT_TOP', percentage: 10 }, { predicate: 'PLACEMENT_REST_OF_SEARCH', percentage: 0 }] } },
      { campaignId: 'c2', bidding: { adjustments: [{ predicate: 'PLACEMENT_TOP', percentage: 0 }] } },
    ]);
    expect(r).toMatchObject({ affected_count: 1, failed_count: 1, held_count: 1 });
    expect(r.actions[1]).toMatchObject({ status: 'failed', error: 'Campaign archived' });
    expect(recorded.flat().map((x) => [x['entity_id'], x['field'], x['new_value']])).toEqual([['c1', 'placement_top', 10], ['c1', 'placement_rest', 0]]);
  });

  it('sends at most 100 campaigns per Amazon call', async () => {
    bulkUpdateSPCampaigns.mockImplementation(async (list: unknown) => (list as Array<{ campaignId: string }>).map((c) => ({ code: 'SUCCESS', campaignId: c.campaignId })));
    const updates = Array.from({ length: 150 }, (_, i) => ({ campaign_id: `c${i}`, placement: 'PLACEMENT_TOP', percentage: 0 }));
    const r = await advertisingService.bulkUpdateCampaignPlacements('192', { marketplace_id: 'A1F83G8C2ARO7P', updates }) as unknown as { affected_count: number };
    expect(bulkUpdateSPCampaigns.mock.calls.map((c) => (c[0] as unknown[]).length)).toEqual([100, 50]);
    expect(r.affected_count).toBe(150);
  });

  it('refuses a bad placement name or percentage before calling Amazon', async () => {
    await expect(advertisingService.bulkUpdateCampaignPlacements('192', { marketplace_id: 'A1F83G8C2ARO7P', updates: [{ campaign_id: 'c1', placement: 'PLACEMENT_EVERYWHERE', percentage: 5 }] })).rejects.toThrow(/top of search, rest of search or product pages/);
    await expect(advertisingService.bulkUpdateCampaignPlacements('192', { marketplace_id: 'A1F83G8C2ARO7P', updates: [{ campaign_id: 'c1', placement: 'PLACEMENT_TOP', percentage: 950 }] })).rejects.toThrow(/between 0% and 900%/);
    expect(bulkUpdateSPCampaigns).not.toHaveBeenCalled();
  });

  it('an Amazon error for the whole call marks every campaign in it failed, nothing recorded', async () => {
    bulkUpdateSPCampaigns.mockRejectedValue(new Error('Amazon Ads API 500: x'));
    const r = await advertisingService.bulkUpdateCampaignPlacements('192', { marketplace_id: 'A1F83G8C2ARO7P', updates: [{ campaign_id: 'c1', placement: 'PLACEMENT_TOP', percentage: 5 }] }) as unknown as { failed_count: number; actions: Row[] };
    expect(r.failed_count).toBe(1);
    expect(r.actions[0]).toMatchObject({ status: 'failed', error: 'Amazon Ads API 500: x' });
    expect(recorded).toEqual([]);
  });
});

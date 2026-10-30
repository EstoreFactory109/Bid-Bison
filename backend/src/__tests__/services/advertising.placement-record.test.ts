/**
 * Bid Bison's own placement changes: recorded in History and written to the stored copy that
 * campaign-sync compares against, so they are never reported as outside changes. The old
 * value is shown only once a sync has read the placements (the columns default to 0).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Amazon's per-campaign answer: only a SUCCESS for the campaign counts as done.
const updateCampaignBidding = vi.fn(async (..._a: unknown[]): Promise<unknown> => [{ code: 'SUCCESS', campaignId: 'c1' }]);
const placementLimit = { value: null as number | null };
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidRepository: { getLimits: vi.fn(async () => ({ max_bid: { SP: null, SB: null, SD: null }, max_placement_pct: placementLimit.value, max_daily_budget: { SP: null, SB: null, SD: null }, lower_existing: false })) },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: '192', db_name: 'esf_db_test' })) },
}));
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _mkt: string) {}
    updateCampaignBidding = updateCampaignBidding;
  },
}));

type Row = Record<string, unknown>;
let campaign: Row | null = null;
const writes: Array<{ sql: string; params: unknown[] }> = [];
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      writes.push({ sql, params });
      if (/^\s*SELECT campaign_name, ad_type, top_of_search_placement/.test(sql)) return [[campaign].filter(Boolean)];
      return [{ affectedRows: 1 }];
    },
  }),
}));
const recorded: Row[][] = [];
vi.mock('../../services/change-event.service.js', async (orig) => {
  const real = await orig<typeof import('../../services/change-event.service.js')>();
  return { ...real, changeEventService: { ...real.changeEventService, recordInBackground: (_db: string, rows: Row[]) => { recorded.push(rows); } } };
});

const { advertisingService } = await import('../../services/advertising.service.js');

beforeEach(() => {
  writes.length = 0; recorded.length = 0; placementLimit.value = null;
  updateCampaignBidding.mockReset().mockResolvedValue([{ code: 'SUCCESS', campaignId: 'c1' }]);
});

describe('placement changes made by Bid Bison', () => {
  it('are recorded with the old value from the last sync, and stored, after Amazon took them', async () => {
    campaign = { campaign_name: 'Mice', ad_type: 'SPONSORED_PRODUCTS', top_of_search_placement: 20, rest_of_search_placement: 0, product_pages_placement: 0, placements_synced_at: 1_793_000_000 };
    await advertisingService.updateCampaignPlacement('192', { campaign_id: 'c1', marketplace_id: 'A1F83G8C2ARO7P', placement: 'PLACEMENT_TOP', percentage: 0 } as never, { source: 'max_bid' });
    expect(recorded.flat()).toEqual([expect.objectContaining({ entity_type: 'campaign', entity_id: 'c1', field: 'placement_top', old_value: 20, new_value: 0, source: 'max_bid' })]);
    expect(writes.some((w) => /UPDATE all_campaign_list SET top_of_search_placement = \?/.test(w.sql) && w.params[0] === 0)).toBe(true);
  });

  it('before any sync read the placements the old value is unknown, not 0', async () => {
    campaign = { campaign_name: 'Mice', ad_type: 'SPONSORED_PRODUCTS', top_of_search_placement: 0, placements_synced_at: null };
    await advertisingService.updateCampaignPlacement('192', { campaign_id: 'c1', marketplace_id: 'A1F83G8C2ARO7P', placement: 'PLACEMENT_REST_OF_SEARCH', percentage: 15 } as never);
    expect(recorded.flat()).toEqual([expect.objectContaining({ field: 'placement_rest', old_value: null, new_value: 15, source: 'you' })]);
  });

  it("is held at the account placement limit (That Mouse: 0%)", async () => {
    campaign = { campaign_name: 'Mice', ad_type: 'SPONSORED_PRODUCTS', top_of_search_placement: 0, placements_synced_at: 1_793_000_000 };
    placementLimit.value = 0;
    const r = await advertisingService.updateCampaignPlacement('192', { campaign_id: 'c1', marketplace_id: 'A1F83G8C2ARO7P', placement: 'PLACEMENT_TOP', percentage: 20 } as never) as unknown as { actions: Array<{ new_value: Record<string, unknown> }> };
    expect(updateCampaignBidding).toHaveBeenCalledWith('c1', [{ predicate: 'PLACEMENT_TOP', percentage: 0 }]);
    expect(r.actions[0]!.new_value).toMatchObject({ percentage: 0, held_at_limit: true });
  });

  it("an answer without a SUCCESS for the campaign is a refusal, with Amazon's reason", async () => {
    updateCampaignBidding.mockResolvedValue([{ code: 'INVALID_ARGUMENT', details: 'Placement percentage too high' }]);
    const r = await advertisingService.updateCampaignPlacement('192', { campaign_id: 'c1', marketplace_id: 'A1F83G8C2ARO7P', placement: 'PLACEMENT_TOP', percentage: 50 } as never) as unknown as { actions: Array<{ status: string; error: string }> };
    expect(r.actions[0]).toMatchObject({ status: 'failed', error: 'Placement percentage too high' });
    expect(recorded).toEqual([]);
  });

  it('a change Amazon refused is neither recorded nor stored', async () => {
    updateCampaignBidding.mockRejectedValue(new Error('Amazon Ads API 400: bad'));
    await advertisingService.updateCampaignPlacement('192', { campaign_id: 'c1', marketplace_id: 'A1F83G8C2ARO7P', placement: 'PLACEMENT_TOP', percentage: 50 } as never);
    expect(recorded).toEqual([]);
    expect(writes.some((w) => /UPDATE all_campaign_list/.test(w.sql))).toBe(false);
  });
});

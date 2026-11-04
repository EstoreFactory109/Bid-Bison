/**
 * Off-Amazon reach on the campaign list and in bulk: refused while the setting cannot be sent,
 * 100 campaigns per Amazon call once it can, only Amazon's successes stored and recorded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const bulkUpdateSPCampaigns = vi.fn(async (..._a: unknown[]): Promise<unknown> => []);
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class { constructor(_db: string, _mkt: string) {} bulkUpdateSPCampaigns = bulkUpdateSPCampaigns; },
}));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ id: '192', db_name: 'esf_db_test' })) } }));
const write = { increase: null as Row | null, limit: null as Row | null };
vi.mock('../../utils/off-amazon.util.js', async (orig) => {
  const real = await orig<typeof import('../../utils/off-amazon.util.js')>();
  return {
    ...real,
    offAmazonWritable: () => real.offAmazonWritable(write),
    offAmazonSettingsFor: (r: 'increase' | 'limit') => real.offAmazonSettingsFor(r, write),
  };
});
const updates: unknown[][] = [];
let stored: Row[] = [];
vi.mock('../../lib/tenant-db.js', () => ({
  getTenantPool: () => ({
    query: async (sql: string, params: unknown[]) => {
      if (/^\s*SELECT/.test(sql)) return [stored];
      updates.push(params); return [{ affectedRows: 1 }];
    },
  }),
}));
const recorded: Row[][] = [];
vi.mock('../../services/change-event.service.js', async (orig) => {
  const real = await orig<typeof import('../../services/change-event.service.js')>();
  return { ...real, changeEventService: { ...real.changeEventService, recordInBackground: (_db: string, rows: Row[]) => { recorded.push(rows); } } };
});

const { advertisingService } = await import('../../services/advertising.service.js');
const MKT = 'A1F83G8C2ARO7P';

beforeEach(() => {
  write.increase = null; write.limit = null; recorded.length = 0; updates.length = 0; stored = [];
  bulkUpdateSPCampaigns.mockReset();
});

describe('setOffAmazonReach', () => {
  it('is refused, before Amazon is called, while the setting cannot be sent', async () => {
    await expect(advertisingService.setOffAmazonReach('192', { marketplace_id: MKT, campaign_ids: ['c1'], reach: 'limit' })).rejects.toThrow(/not available yet/);
    await expect(advertisingService.setOffAmazonReach('192', { marketplace_id: MKT, campaign_ids: ['c1'], reach: 'off' })).rejects.toThrow(/increase or limit/);
    expect(bulkUpdateSPCampaigns).not.toHaveBeenCalled();
  });

  it("sends 100 a call; stores and records only what Amazon took", async () => {
    write.increase = {}; write.limit = { mode: 'X' };
    stored = [{ campaign_id: 'c0', campaign_name: 'Mice', off_amazon_settings: '{}' }];
    bulkUpdateSPCampaigns.mockImplementation(async (list: unknown) =>
      (list as Array<{ campaignId: string }>).map((c) => (c.campaignId === 'c1' ? { code: 'INVALID_ARGUMENT', details: 'nope' } : { code: 'SUCCESS', campaignId: c.campaignId })));
    const ids = Array.from({ length: 120 }, (_, i) => `c${i}`);
    const r = await advertisingService.setOffAmazonReach('192', { marketplace_id: MKT, campaign_ids: ids, reach: 'limit' }) as unknown as { affected_count: number; failed_count: number };
    expect(bulkUpdateSPCampaigns.mock.calls.map((c) => (c[0] as unknown[]).length)).toEqual([100, 20]);
    expect((bulkUpdateSPCampaigns.mock.calls[0]![0] as Row[])[0]).toEqual({ campaignId: 'c0', offAmazonSettings: { mode: 'X' } });
    expect(r).toMatchObject({ affected_count: 119, failed_count: 1 });
    expect(updates).toHaveLength(119);
    const rows = recorded.flat();
    expect(rows).toHaveLength(119);
    expect(rows[0]).toMatchObject({ entity_id: 'c0', field: 'reach', old_value: 'increase', new_value: 'limit', campaign_name: 'Mice' });
  });
});

describe('withOffAmazonReach', () => {
  it('adds each campaign its setting (null when not read) and whether it can be changed', async () => {
    stored = [{ campaign_id: 'c1', off_amazon_settings: '{}' }];
    const r = await advertisingService.withOffAmazonReach('192', MKT, { records: [{ campaign_id: 'c1' }, { campaign_id: 'c2' }] as Row[] });
    expect(r.records!.map((x) => x['off_amazon_reach'])).toEqual(['increase', null]);
    expect(r.off_amazon_writable).toBe(false);
  });
});

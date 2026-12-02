/**
 * The full campaign list carries the account's campaign count without the search / filters
 * (`total_unfiltered`), so the page can say "Showing 8 of 1,269 campaigns", and asks for it
 * only when something narrowed the list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ id: '192', db_name: 'esf_db_test' })) } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: async () => [[]] }) }));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const MKT = 'A1F83G8C2ARO7P';

let count: { mock: { calls: unknown[][] } };

beforeEach(() => {
  vi.spyOn(advertisingRepository, 'listAllCampaignsMeta').mockResolvedValue([{ campaign_id: 'c1', campaign_name: 'All products' }] as never);
  vi.spyOn(advertisingRepository, 'getCampaignListMetrics').mockResolvedValue({ sp: [], sb: [], sd: [] } as never);
  count = vi.spyOn(advertisingRepository, 'countCampaigns').mockResolvedValue(1269);
});

describe('getCampaignsList total_unfiltered', () => {
  it('a search asks for the account total without the search', async () => {
    const r = await advertisingService.getCampaignsList('192', { marketplace_id: MKT, profile_id: 'p1', campaign_name: 'All', no_pagination: 'true' }) as Record<string, any>;
    expect(r.total_unfiltered).toBe(1269);
    expect(count).toHaveBeenCalledWith('esf_db_test', { marketplace_id: MKT, profile_id: 'p1' });
    expect(r.sum_of_column_data.campaign_count).toBe(1);
  });

  it('nothing narrowing the list: no second query, the total is the list', async () => {
    const r = await advertisingService.getCampaignsList('192', { marketplace_id: MKT, no_pagination: 'true' }) as Record<string, any>;
    expect(r.total_unfiltered).toBe(1);
    expect(count).not.toHaveBeenCalled();
  });

  it('a metric filter counts as narrowing', async () => {
    const r = await advertisingService.getCampaignsList('192', {
      marketplace_id: MKT, no_pagination: 'true',
      metric_filter: JSON.stringify([{ attribute: 'clicks', operator: '>', value: '5' }]),
    }) as Record<string, any>;
    expect(r.total_unfiltered).toBe(1269);
    expect(r.records).toHaveLength(0);
  });
});

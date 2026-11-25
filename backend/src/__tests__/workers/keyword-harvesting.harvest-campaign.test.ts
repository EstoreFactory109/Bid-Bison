/**
 * Autopilot's harvest campaigns in the harvest run (AUTOPILOT_HARVEST_CAMPAIGNS, ad expert,
 * Nov 2026). The data side (services/harvest-campaign.service.ts) is mocked; this checks the
 * routing in executeHarvestRule:
 *   - `off`: exactly today's routing (manual campaign of the product), nothing new read;
 *   - an existing harvest campaign: keyword as EXACT in its keyword ad group, then a negative
 *     exact in the automatic ad group it came from, only once Amazon accepted the keyword;
 *   - "Do it for me": the campaign is created (budget from the terms' spend) and filled;
 *     a failed create falls back to today's routing;
 *   - "Ask me first": today's routing plus a suggestion; a paused harvest campaign is left alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';

const createKeywords = vi.fn();
const createNegativeKeywords = vi.fn();
const createSpAsinTargets = vi.fn();
const createSpNegativeAsinTargets = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({ createKeywords, createNegativeKeywords, createSpAsinTargets, createSpNegativeAsinTargets })),
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidResolver: vi.fn(async () => () => null),
}));
const record = vi.fn(async () => 1);
vi.mock('../../services/change-event.service.js', () => ({ changeEventService: { record } }));
const prepare = vi.fn();
const create = vi.fn();
const addProducts = vi.fn(async () => undefined);
vi.mock('../../services/harvest-campaign.service.js', () => ({
  harvestCampaignService: { prepare, create, addProducts, noteSuggested: vi.fn() },
}));

const { executeHarvestRule } = await import('../../workers/keyword-harvesting.worker.js');

const MKT = 'A1F83G8C2ARO7P';
const PARENT = 'B0PARENT01';
const job = (mode: 'live' | 'dry_run' = 'live') => ({ userId: '1', dbName: 'esf_db_test', marketplaceId: MKT, mode }) as never;
const rows = (r: unknown[]) => [r, []];

/** One automatic source campaign (auto1/ag1) and one enabled manual campaign (man1/kw1) of the same product. */
function makePool() {
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const s = String(sql);
    if (s.includes('FROM sp_search_term_report')) {
      return rows([{
        search_term: 'mouse mat', campaign_id: 'auto1', campaign_name: 'Auto', ad_group_id: 'ag1', ad_group_name: 'AG',
        impressions: 500, clicks: 20, spend: 90, sales: 60, orders: 3, acos: 16.67, roas: 6, cpc: 0.5, ctr: 4, cvr: 15,
      }]);
    }
    if (s.includes('MAX(targeting_settings) AS targeting_settings')) return rows([{ campaign_id: 'auto1', targeting_settings: 'AUTO' }]);
    if (s.includes('FROM advertising_product_ads')) {
      return rows(s.includes('AND campaign_id IN')
        ? [{ campaign_id: 'auto1', ad_group_id: 'ag1', asin: 'B0CHILD0001' }]
        : [{ campaign_id: 'auto1', ad_group_id: 'ag1', asin: 'B0CHILD0001' }, { campaign_id: 'man1', ad_group_id: 'kw1', asin: 'B0CHILD0001' }]);
    }
    if (s.includes('FROM all_campaign_list') && s.includes("ad_type = 'SPONSORED_PRODUCTS'")) {
      return rows([{ campaign_id: 'man1', name: 'Manual One', state: 'ENABLED', targeting: 'MANUAL', start: '2026-01-01' }]);
    }
    if (s.includes('FROM advertising_campaign_ad_groups') && s.includes(') AS state')) return rows([{ ad_group_id: 'kw1', name: 'KW1', state: 'ENABLED' }]);
    if (s.includes('SELECT DISTINCT ad_group_id FROM all_targeting_list') && s.includes("'EXACT', 'PHRASE', 'BROAD'")) return rows([{ ad_group_id: 'kw1' }]);
    void params;
    return rows([]);
  });
  return { query } as unknown as Pool;
}

const rule = () => ({
  id: 7,
  criteria: JSON.stringify([{ attribute: 'orders', operator: '>=', value: '1' }]),
  campaign_list: JSON.stringify({ auto1: 'Auto' }),
  filtered_by: JSON.stringify({ keyword_match_type: JSON.stringify(['EXACT', 'PHRASE']) }),
});
const harvestRef = (over: Record<string, unknown> = {}) => ({
  parentAsin: PARENT, campaignId: 'h1', campaignName: `BB Harvest | ${PARENT} | Exact`,
  keywordAdGroupId: 'hkw', targetAdGroupId: 'htg', asins: ['B0CHILD0001'], state: 'ENABLED', ...over,
});
const ctx = (campaigns: Array<ReturnType<typeof harvestRef>>) => ({
  parentFor: () => ({ parent: PARENT, children: ['B0CHILD0001'] }),
  campaigns: new Map(campaigns.map((c) => [c.parentAsin, c])),
});
const run = (mode: 'off' | 'create' | 'suggest', live: 'live' | 'dry_run' = 'live') =>
  executeHarvestRule(makePool(), job(live), 9, rule(), '2026-10-01', '2026-10-30', { routeAutoWinners: true, harvestCampaigns: mode });

beforeEach(() => {
  vi.clearAllMocks();
  createKeywords.mockImplementation(async (items: unknown[]) => items.map((_, i) => ({ code: 'SUCCESS', keywordId: `k${i}` })));
  createNegativeKeywords.mockImplementation(async (items: unknown[]) => items.map((_, i) => ({ code: 'SUCCESS', keywordId: `n${i}` })));
  createSpAsinTargets.mockResolvedValue([]);
  createSpNegativeAsinTargets.mockResolvedValue([]);
  prepare.mockResolvedValue(ctx([]));
});

describe('harvest campaigns switched off', () => {
  it('routes to the manual campaign as today, with the rule\'s match types and blocks the term in its automatic ad group', async () => {
    const r = await run('off');
    expect(prepare).not.toHaveBeenCalled();
    expect(createKeywords.mock.calls[0]![0].map((k: { campaign_id: string; match_type: string }) => `${k.campaign_id}:${k.match_type}`))
      .toEqual(['man1:EXACT', 'man1:PHRASE']);
    expect(createNegativeKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'auto1', ad_group_id: 'ag1', keyword_text: 'mouse mat', match_type: 'NEGATIVE_EXACT' },
    ]);
    expect(r.createdCampaigns).toEqual([]);
  });
});

describe('an existing harvest campaign', () => {
  it('gets the keyword as EXACT only, then the term is blocked in its automatic ad group', async () => {
    prepare.mockResolvedValue(ctx([harvestRef()]));
    await run('suggest');
    expect(createKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'h1', ad_group_id: 'hkw', keyword_text: 'mouse mat', match_type: 'EXACT', bid: 0.5, state: 'ENABLED' },
    ]);
    expect(createNegativeKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'auto1', ad_group_id: 'ag1', keyword_text: 'mouse mat', match_type: 'NEGATIVE_EXACT' },
    ]);
    expect(addProducts).toHaveBeenCalledTimes(1);
    const hist = (record.mock.calls[0] as unknown as [unknown, Array<Record<string, unknown>>])[1];
    expect(hist.map((h) => `${h['entity_type']}:${h['campaign_id']}:${h['source']}`)).toEqual([
      'keyword:h1:harvest', 'negative_keyword:auto1:harvest',
    ]);
  });

  it('no source negative when Amazon refused the keyword', async () => {
    prepare.mockResolvedValue(ctx([harvestRef()]));
    createKeywords.mockResolvedValue([{ code: 'INVALID_ARGUMENT', details: 'nope' }]);
    await run('create');
    expect(createNegativeKeywords).not.toHaveBeenCalled();
  });

  it('a dry run sends nothing at all', async () => {
    prepare.mockResolvedValue(ctx([harvestRef()]));
    await run('suggest', 'dry_run');
    expect(createKeywords).not.toHaveBeenCalled();
    expect(createNegativeKeywords).not.toHaveBeenCalled();
    expect(addProducts).not.toHaveBeenCalled();
  });

  it('a paused one is left alone: today\'s routing, no suggestion', async () => {
    prepare.mockResolvedValue(ctx([harvestRef({ state: 'PAUSED' })]));
    const r = await run('create');
    expect(create).not.toHaveBeenCalled();
    expect(createKeywords.mock.calls[0]![0][0].campaign_id).toBe('man1');
    expect(r.suggestedParents.size).toBe(0);
  });
});

describe('no harvest campaign yet', () => {
  it('"Do it for me" creates one (budget from the terms\' spend) and fills it', async () => {
    create.mockResolvedValue({ ok: true, ref: harvestRef({ campaignId: 'new1', keywordAdGroupId: 'nkw' }), budget: 10 });
    const r = await run('create');
    expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ masterId: 9 }), {
      parent: PARENT, children: ['B0CHILD0001'], spend30: 90, defaultBid: 0.5, keywords: 1,
    });
    expect(createKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'new1', ad_group_id: 'nkw', keyword_text: 'mouse mat', match_type: 'EXACT', bid: 0.5, state: 'ENABLED' },
    ]);
    expect(createNegativeKeywords.mock.calls[0]![0][0]).toMatchObject({ campaign_id: 'auto1', ad_group_id: 'ag1' });
    expect(r.createdCampaigns).toEqual([{ parent: PARENT, campaignName: `BB Harvest | ${PARENT} | Exact`, budget: 10, keywords: 1 }]);
  });

  it('a failed create falls back to the manual campaign', async () => {
    create.mockResolvedValue({ ok: false, reason: 'Amazon rejected campaign' });
    const r = await run('create');
    expect(createKeywords.mock.calls[0]![0][0].campaign_id).toBe('man1');
    expect(r.createdCampaigns).toEqual([]);
  });

  it('"Ask me first" keeps today\'s routing and suggests the campaign', async () => {
    const r = await run('suggest');
    expect(create).not.toHaveBeenCalled();
    expect(createKeywords.mock.calls[0]![0][0].campaign_id).toBe('man1');
    expect([...r.suggestedParents]).toEqual([PARENT]);
    expect(r.suggestedTerms).toBe(1);
  });

  it('an unreadable harvest table (prepare -> null) behaves as today', async () => {
    prepare.mockResolvedValue(null);
    await run('create');
    expect(create).not.toHaveBeenCalled();
    expect(createKeywords.mock.calls[0]![0][0].campaign_id).toBe('man1');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient, normalizeSbTargetUpdate } from '../../lib/amazon-advertising.client.js';
import { sdDefaultBid, toCompactDate, toSdTargetType, toSpTargetType, toStCampaign, toStTargets } from '../../utils/campaign-create.util.js';

describe('target type spellings', () => {
  it('SP v3 is UPPER_SNAKE, SD is lowerCamel', () => {
    expect(toSpTargetType('asinSameAs')).toBe('ASIN_SAME_AS');
    expect(toSpTargetType('asinCategorySameAs')).toBe('ASIN_CATEGORY_SAME_AS');
    expect(toSpTargetType('ASIN_SAME_AS')).toBe('ASIN_SAME_AS');
    expect(toSdTargetType('ASIN_CATEGORY_SAME_AS')).toBe('asinCategorySameAs');
    expect(toSdTargetType('similarProduct')).toBe('similarProduct');
  });
});

describe('dates and bids', () => {
  it('SD dates are YYYYMMDD', () => {
    expect(toCompactDate('2026-10-27')).toBe('20261027');
    expect(toCompactDate('20261027')).toBe('20261027');
    expect(toCompactDate('')).toBeUndefined();
  });

  it('a conversions target cost is never used as the bid', () => {
    expect(sdDefaultBid('CONVERSIONS', 0.02, 15)).toBe(1);
    expect(sdDefaultBid('PAGE_VISITS', 0.02, 1)).toBe(1);
    expect(sdDefaultBid('REACH', 0.02, 3)).toBe(3);
    expect(sdDefaultBid('REACH', 4.5, 3)).toBe(4.5);
  });

  it('ST sends an end date only with a start date, and never today as the start', () => {
    const c = toStCampaign({ name: 'x', budget: 5, currency: 'GBP', startDate: '2026-11-01', endDate: '2026-12-01', hasTargets: false });
    expect(c['startDate']).toBe('2026-11-01T00:00:00Z');
    expect(c['endDate']).toBe('2026-12-01T23:59:59Z');
    expect(c['targetingType']).toBe('AUTO_RELEVANT_TO_MY_BUSINESS');
    const today = new Date().toISOString().slice(0, 10);
    expect(toStCampaign({ name: 'x', budget: 5, currency: 'USD', startDate: today, hasTargets: true })['startDate']).toBeUndefined();
  });

  it('ST takes categories and genres, not single products', () => {
    expect(toStTargets('g', [
      { expression_type: 'ASIN_SAME_AS', expression_value: 'B0AAAAAAA1' },
      { expression_type: 'CONTENT_CATEGORY_SIMILAR_TO', expression_value: 'amzn1.iab-content.483' },
    ])).toEqual([{ adGroupId: 'g', state: 'ENABLED', expression: [{ type: 'CONTENT_CATEGORY_SIMILAR_TO', value: 'amzn1.iab-content.483' }] }]);
  });
});

describe('client routes', () => {
  it('SP product and category targets go to v3 /sp/targets, results in order', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const posts: Array<{ path: string; body: any; ct?: string }> = [];
    (client as any).post = vi.fn(async (path: string, body: any, ct?: string) => {
      posts.push({ path, body, ct });
      return { targetingClauses: { success: [{ index: 1, targetId: 't2' }], error: [{ index: 0, errors: [{ errorType: 'X', message: 'no' }] }] } };
    });
    const res = await client.createProductTargets([
      { campaign_id: 'c', ad_group_id: 'g', expression_type: 'asinSameAs', value: 'B0AAAAAAA1', bid: 0.5 },
      { campaign_id: 'c', ad_group_id: 'g', expression_type: 'ASIN_BRAND_SAME_AS', value: '123', bid: 0.5 },
    ]);
    expect(posts[0]!.path).toBe('/sp/targets');
    expect(posts[0]!.ct).toBe('application/vnd.spTargetingClause.v3+json');
    expect(posts[0]!.body.targetingClauses.map((t: any) => t.expression[0].type)).toEqual(['ASIN_SAME_AS', 'ASIN_BRAND_SAME_AS']);
    expect(res.map((r) => r.code)).toEqual(['X', 'SUCCESS']);

    posts.length = 0;
    await client.createCategoryTargets([{ campaign_id: 'c', ad_group_id: 'g', category_id: '999', bid: 0.4 }]);
    expect(posts[0]!.body.targetingClauses[0].expression).toEqual([{ type: 'ASIN_CATEGORY_SAME_AS', value: '999' }]);
  });

  it('Sponsored TV goes to /st with the v1 media types', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const posts: Array<{ path: string; body: any; ct?: string }> = [];
    (client as any).post = vi.fn(async (path: string, body: any, ct?: string) => { posts.push({ path, body, ct }); return {}; });
    await client.createTVCampaign({ name: 'x' });
    await client.createTVAdGroup({ name: 'y' });
    expect(posts.map((p) => [p.path, p.ct])).toEqual([
      ['/st/campaigns', 'application/vnd.stCampaign.v1+json'],
      ['/st/adGroups', 'application/vnd.stAdGroup.v1+json'],
    ]);
    expect(posts[0]!.body).toEqual({ campaigns: [{ name: 'x' }] });
  });
});

describe('campaign updates per ad type', () => {
  it('SD: numeric id, lower-case state, plain budget (the SP shape was refused)', async () => {
    const { toSdCampaignUpdate } = await import('../../utils/campaign-create.util.js');
    expect(toSdCampaignUpdate({ campaignId: '217026889449677', state: 'PAUSED', budget: { budgetType: 'DAILY', budget: 7 }, endDate: '2026-12-01' }))
      .toEqual({ campaignId: 217026889449677, state: 'paused', budget: 7, endDate: '20261201' });
  });

  it('TV: /st shape, end date only with the live start date, no ARCHIVED', async () => {
    const { toStCampaignUpdate } = await import('../../utils/campaign-create.util.js');
    expect(toStCampaignUpdate({ campaignId: '5', state: 'ARCHIVED', budget: { budgetType: 'DAILY', budget: 100 } }))
      .toEqual({ campaignId: '5', budgetSettings: { budget: { budgetValue: { amount: 100 }, recurrenceType: 'DAILY' } } });
    expect(toStCampaignUpdate({ campaignId: '5', endDate: '2026-12-01' }, '2026-10-26T09:20:21.013Z'))
      .toEqual({ campaignId: '5', startDate: '2026-10-26T09:20:21.013Z', endDate: '2026-12-01T23:59:59Z' });
  });

  it('the client sends them to the right routes', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const puts: Array<{ path: string; body: any; ct?: string }> = [];
    (client as any).put = vi.fn(async (path: string, body: any, ct?: string) => { puts.push({ path, body, ct }); return []; });
    await client.bulkUpdateSDCampaigns([{ campaignId: '1', state: 'ENABLED' }]);
    await client.bulkUpdateTVCampaigns([{ campaignId: '2', state: 'PAUSED' }]);
    expect(puts[0]).toEqual({ path: '/sd/campaigns', body: [{ campaignId: 1, state: 'enabled' }], ct: 'application/json' });
    expect(puts[1]).toEqual({ path: '/st/campaigns', body: { campaigns: [{ campaignId: '2', state: 'PAUSED' }] }, ct: 'application/vnd.stCampaign.v1+json' });
  });
});

describe('SD audience targets (T00030)', () => {
  it('builds Amazon clause grammar for remarketing, category and Amazon audiences', async () => {
    const { sdAudienceItems, toSdTargets } = await import('../../utils/campaign-create.util.js');
    const items = sdAudienceItems({
      categories: [{ category: 15735581, name: 'Full Exterior Covers' }],
      audiences: [{ category: 'Lifestyle', audiences: [{ audience: '425043177702158897', name: 'LS - SUV owners' }] }],
    });
    const byId = new Map(items.map((i) => [String(i['id']), i]));
    expect(byId.get('views-exact-30')!['expression']).toEqual([{ type: 'views', value: [{ type: 'exactProduct' }, { type: 'lookback', value: '30' }] }]);
    expect(byId.get('views-cat-15735581')!['expression']).toEqual([{ type: 'views', value: [{ type: 'asinCategorySameAs', value: '15735581' }, { type: 'lookback', value: '30' }] }]);
    expect(byId.get('aud-425043177702158897')).toMatchObject({ item_name: 'SUV owners', expression: [{ type: 'audience', value: [{ type: 'audienceSameAs', value: '425043177702158897' }] }] });
    // The whole expression goes to Amazon as is.
    const t = toSdTargets('9', [byId.get('purchases-exact-365') as never]);
    expect(t).toEqual([{ adGroupId: 9, state: 'enabled', expressionType: 'manual', expression: [{ type: 'purchases', value: [{ type: 'exactProduct' }, { type: 'lookback', value: '365' }] }] }]);
  });
});

describe('bulk campaign edits: portfolio and end date', () => {
  it('SP v3 sends portfolioId null to take a campaign out of its portfolio, and the end date', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const puts: any[] = [];
    (client as any).put = vi.fn(async (_p: string, body: any) => { puts.push(body); return { campaigns: { success: [], error: [] } }; });
    await client.bulkUpdateSPCampaigns([{ campaignId: '1', portfolioId: null }, { campaignId: '2', portfolioId: '77', endDate: '2026-12-31' }]);
    expect(puts[0].campaigns).toEqual([{ campaignId: '1', portfolioId: null }, { campaignId: '2', portfolioId: '77', endDate: '2026-12-31' }]);
  });

  it('SD sends portfolioId null the same way', async () => {
    const { toSdCampaignUpdate } = await import('../../utils/campaign-create.util.js');
    expect(toSdCampaignUpdate({ campaignId: '5', portfolioId: null })).toEqual({ campaignId: 5, portfolioId: null });
  });
});

describe('SB target update answer', () => {
  it('maps successes and errors back to the request order by targetRequestIndex', () => {
    const out = normalizeSbTargetUpdate({
      updateTargetSuccessResults: [{ targetId: 22, targetRequestIndex: 1 }],
      updateTargetErrorResults: [{ code: 'INVALID_ARGUMENT', details: 'Ad group was not found.', targetRequestIndex: 0 }],
    }, ['11', '22', '33']);
    expect(out[0]).toMatchObject({ code: 'INVALID_ARGUMENT', targetId: '11', details: 'Ad group was not found.' });
    expect(out[1]).toMatchObject({ code: 'SUCCESS', targetId: '22' });
    // Nothing said about the third: never counted as done.
    expect(out[2].code).not.toBe('SUCCESS');
  });

  it('PUT /sb/targets sends the wrapped body with numeric ids and the v3 accept', async () => {
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER');
    const put = vi.spyOn(client, 'put').mockResolvedValue({ updateTargetSuccessResults: [{ targetId: 5, targetRequestIndex: 0 }] });
    const res = await client.bulkUpdateSbTargetBids([{ targetId: '5', bid: 0.15, adGroupId: '6', campaignId: '7' }]);
    expect(put).toHaveBeenCalledWith('/sb/targets', { targets: [{ targetId: 5, adGroupId: 6, campaignId: 7, bid: 0.15 }] },
      'application/json', 'application/vnd.updatetargetsresponse.v3+json');
    expect(res[0].code).toBe('SUCCESS');
  });
});

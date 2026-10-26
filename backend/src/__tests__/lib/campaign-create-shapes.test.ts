import { describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';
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

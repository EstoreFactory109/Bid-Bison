/**
 * Campaign creation per ad type, against Amazon's own OpenAPI specs (sponsored-display 3.0,
 * SponsoredTV_prod_3p, SponsoredProducts_prod_3p). Each case pins a shape that, before the
 * fix, Amazon rejected outright when probed live:
 *   - SP product/category targets went to /v2/sp/targets      -> 404 Method Not Found
 *   - SD sent "PAUSED" and products/targets via SP routes      -> 400 Unrecognized state
 *   - ST went to /tv/campaigns                                 -> 403 (not an Ads API route)
 * and that a child (keyword, target) refused by Amazon now shows up in the result instead of
 * only in a log line.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ fn: string; arg: unknown }> = [];
const respond: Record<string, (arg: unknown) => unknown> = {};
const fake = (fn: string) => vi.fn(async (arg: unknown) => {
  calls.push({ fn, arg });
  return respond[fn] ? respond[fn]!(arg) : [];
});

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: '1', db_name: 'esf_db_test' })) },
}));

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string) {}
    createCampaign = fake('createCampaign');
    createSDCampaign = fake('createSDCampaign');
    createTVCampaign = fake('createTVCampaign');
    createSBCampaign = fake('createSBCampaign');
    createSPAdGroup = fake('createSPAdGroup');
    createSDAdGroup = fake('createSDAdGroup');
    createTVAdGroup = fake('createTVAdGroup');
    createKeywords = fake('createKeywords');
    createNegativeKeywords = fake('createNegativeKeywords');
    createProductAds = fake('createProductAds');
    createProductTargets = fake('createProductTargets');
    createCategoryTargets = fake('createCategoryTargets');
    createSDProductAds = fake('createSDProductAds');
    createSDTargets = fake('createSDTargets');
    createSTTargets = fake('createSTTargets');
  },
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    upsertCampaignLocal: vi.fn(async () => undefined),
    upsertSbCampaignsLocal: vi.fn(async () => undefined),
    upsertKeywordLocal: vi.fn(async () => undefined),
  },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const of = (fn: string) => calls.filter((c) => c.fn === fn).map((c) => c.arg);

beforeEach(() => {
  calls.length = 0;
  for (const k of Object.keys(respond)) delete respond[k];
});

describe('Sponsored Display create', () => {
  it('sends the SD shapes and puts products and targets on the /sd routes', async () => {
    respond['createSDCampaign'] = () => [{ code: 'SUCCESS', campaignId: 111 }];
    respond['createSDAdGroup'] = () => [{ code: 'SUCCESS', adGroupId: 222 }];
    respond['createSDProductAds'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', adId: 1 }));
    respond['createSDTargets'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', targetId: 1 }));

    const out = await advertisingService.createCampaign('1', {
      marketplace_id: 'ATVPDKIKX0DER',
      campaign_data: {
        campaign_ad_type: 'SPONSORED_DISPLAY', name: 'SD test', state: 'PAUSED', daily_budget: 10,
        start_date: '2026-11-01', end_date: '2026-12-01', optimization_strategy: 'REACH', cost_per_click: 3, tactic: 'T00020',
      },
      ad_groups_data: [{ name: 'AG', state: 'ENABLED', default_bid: 0.02, product_ads: [{ asin: 'B0AAAAAAA1', sku: 'SKU-1' }], keyword_targeting: [{ keyword: 'x' }] }],
    } as never) as unknown as Record<string, unknown>;

    expect(of('createSDCampaign')[0]).toEqual({
      name: 'SD test', state: 'paused', budgetType: 'daily', budget: 10, startDate: '20261101', endDate: '20261201', costType: 'vcpm', tactic: 'T00020',
    });
    expect(of('createSDAdGroup')[0]).toEqual({ campaignId: 111, name: 'AG', state: 'enabled', defaultBid: 3, bidOptimization: 'reach' });
    expect(of('createSDProductAds')[0]).toEqual([{ campaignId: 111, adGroupId: 222, state: 'enabled', sku: 'SKU-1' }]);
    // Nothing picked: Amazon's contextual default, so the ad group can serve.
    expect(of('createSDTargets')[0]).toEqual([{ adGroupId: 222, state: 'enabled', expressionType: 'manual', expression: [{ type: 'similarProduct' }] }]);
    // Never the SP routes.
    expect(of('createCampaign')).toHaveLength(0);
    expect(of('createProductAds')).toHaveLength(0);
    expect(of('createKeywords')).toHaveLength(0);
    expect(String(out['notes'])).toMatch(/no keyword targeting/);
  });
});

describe('Sponsored TV create', () => {
  it('uses the /st shapes and says the video is still needed', async () => {
    respond['createTVCampaign'] = () => ({ campaigns: { success: [{ campaignId: 'st1', index: 0 }], error: [] } });
    respond['createTVAdGroup'] = () => ({ adGroups: { success: [{ adGroupId: 'sg1', index: 0 }], error: [] } });
    respond['createSTTargets'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', targetId: 't' }));

    const out = await advertisingService.createCampaign('1', {
      marketplace_id: 'ATVPDKIKX0DER',
      campaign_data: { campaign_ad_type: 'SPONSORED_TV', name: 'TV test', state: 'PAUSED', daily_budget: 50 },
      ad_groups_data: [{ name: 'AG', default_bid: 12, product_targeting: [
        { expression_type: 'CONTENT_CATEGORY_SIMILAR_TO', expression_value: 'amzn1.iab-content.483' },
        { expression_type: 'ASIN_CATEGORY_SAME_AS', expression_value: '2617941011' },
      ] }],
    } as never) as unknown as Record<string, unknown>;

    expect(of('createTVCampaign')[0]).toEqual({
      name: 'TV test', state: 'PAUSED', targetingType: 'MANUAL', costType: 'CPM',
      budgetSettings: { budget: { budgetValue: { amount: 50, budgetCurrencyCode: 'USD' }, recurrenceType: 'DAILY' } },
    });
    expect(of('createTVAdGroup')[0]).toEqual({ campaignId: 'st1', name: 'AG', state: 'ENABLED', defaultBid: { bid: 12 } });
    // Amazon refuses category targets for TV ("not currently supported"): genres only.
    expect(of('createSTTargets')[0]).toEqual([{ adGroupId: 'sg1', state: 'ENABLED', expression: [{ type: 'CONTENT_CATEGORY_SIMILAR_TO', value: 'amzn1.iab-content.483' }] }]);
    expect(String(out['notes'])).toMatch(/need a video/);
    expect(String(out['notes'])).toMatch(/content genres only/);
  });
});

describe('Sponsored Products create', () => {
  it('keeps the SP path and reports refused targets and keywords instead of hiding them', async () => {
    respond['createCampaign'] = () => ({ campaigns: { success: [{ campaignId: 'c1', index: 0 }], error: [] } });
    respond['createSPAdGroup'] = () => ({ adGroups: { success: [{ adGroupId: 'g1', index: 0 }], error: [] } });
    respond['createKeywords'] = () => [{ code: 'SUCCESS', keywordId: 'k1' }, { code: 'INVALID_ARGUMENT', details: 'bid too low' }];
    respond['createProductTargets'] = () => [{ code: 'SUCCESS', targetId: 't1' }];
    respond['createCategoryTargets'] = () => [{ code: 'otherError', details: 'category not found' }];
    respond['createProductAds'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', adId: 'a' }));

    const out = await advertisingService.createCampaign('1', {
      marketplace_id: 'ATVPDKIKX0DER',
      campaign_data: { campaign_ad_type: 'SP', name: 'SP test', daily_budget: 10, targeting_type: 'MANUAL' },
      ad_groups_data: [{
        name: 'AG', default_bid: 0.5,
        keyword_targeting: [{ keyword: 'a', match_type: 'exact', bid: 0.5 }, { keyword: 'b', match_type: 'exact', bid: 0.01 }],
        product_targeting: [
          { expression_type: 'ASIN_SAME_AS', expression_value: 'B0AAAAAAA1', bid: 0.5 },
          { expression_type: 'ASIN_CATEGORY_SAME_AS', expression_value: '123', bid: 0.5 },
        ],
        product_ads: [{ asin: 'B0AAAAAAA1', sku: 'S1' }],
      }],
    } as never) as unknown as { actions: Array<{ entity_type: string; status: string; error?: string | null }> };

    expect(of('createCampaign')).toHaveLength(1);
    expect(of('createSDCampaign')).toHaveLength(0);
    const kw = out.actions.find((a) => a.entity_type === 'keyword')!;
    expect(kw.error).toMatch(/1 of 2 not added: bid too low/);
    const targets = out.actions.filter((a) => a.entity_type === 'target');
    expect(targets.map((t) => t.status)).toEqual(['failed', 'applied']);
    expect(targets[0]!.error).toMatch(/category not found/);
  });
});

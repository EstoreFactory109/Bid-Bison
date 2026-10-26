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
    createSBKeywords = fake('createSBKeywords');
    createNegativeKeywords = fake('createNegativeKeywords');
    createProductAds = fake('createProductAds');
    createProductTargets = fake('createProductTargets');
    createCategoryTargets = fake('createCategoryTargets');
    createSDProductAds = fake('createSDProductAds');
    createSDTargets = fake('createSDTargets');
    createSTTargets = fake('createSTTargets');
    createSTAds = fake('createSTAds');
    createSTCreatives = fake('createSTCreatives');
    createAssetUploadLocation = fake('createAssetUploadLocation');
    putFileToUploadLocation = fake('putFileToUploadLocation');
    registerAsset = fake('registerAsset');
    getSdTargetRecommendations = fake('getSdTargetRecommendations');
    getProductTargetingSuggestions = fake('getProductTargetingSuggestions');
    getCategoryTargetingSuggestions = fake('getCategoryTargetingSuggestions');
  },
}));

vi.mock('../../lib/tenant-db.js', () => ({
  // 30-day SP spend $10 over 20 clicks: the suggested bid is $0.50.
  getTenantPool: () => ({ query: async () => [[{ cost: 10, clicks: 20 }]] }),
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    upsertCampaignLocal: vi.fn(async () => undefined),
    upsertSbCampaignsLocal: vi.fn(async () => undefined),
    upsertKeywordLocal: vi.fn(async () => undefined),
    getCampaignAdTypes: vi.fn(async (_db: string, ids: string[]) => ids.map((id) => ({ campaign_id: id, ad_type: id.startsWith('sb') ? 'SPONSORED_BRANDS' : 'SPONSORED_PRODUCTS' }))),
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

describe('Sponsored TV video', () => {
  it('a TV ad group with an uploaded video gets an ad and the video creative', async () => {
    respond['createTVCampaign'] = () => ({ campaigns: { success: [{ campaignId: 'st1', index: 0 }], error: [] } });
    respond['createTVAdGroup'] = () => ({ adGroups: { success: [{ adGroupId: 'sg1', index: 0 }], error: [] } });
    respond['createSTAds'] = () => [{ code: 'SUCCESS', adId: 'ad1' }];
    respond['createSTCreatives'] = () => [{ code: 'SUCCESS' }];
    const out = await advertisingService.createCampaign('1', {
      marketplace_id: 'ATVPDKIKX0DER',
      campaign_data: { campaign_ad_type: 'SPONSORED_TV', name: 'TV', daily_budget: 100, video_asset: { asset_id: 'amzn1.asset.1', version_id: 'v1' } },
      ad_groups_data: [{ name: 'AG', product_ads: [{ asin: 'B0AAAAAAA1', sku: 'SKU-1' }] }],
    } as never) as unknown as Record<string, unknown>;
    // Sellers land on the SKU: Amazon refuses ASIN_DP for them.
    expect(of('createSTAds')[0]).toEqual([{ adGroupId: 'sg1', adName: 'TV ad', state: 'ENABLED', landingPageType: 'SKU_DP', landingPageValue: 'SKU-1' }]);
    expect(of('createSTCreatives')[0]).toEqual([{ adGroupId: 'sg1', assetId: 'amzn1.asset.1', assetVersion: 'v1' }]);
    expect(String(out['notes'])).toMatch(/reviews the video/);
  });

  it('a video that breaks the rules never reaches Amazon, and the temp file is removed', async () => {
    const { mp4 } = await import('../helpers/mp4-fixture.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = `${os.tmpdir()}/bmate-test-${Date.now()}.mp4`;
    fs.writeFileSync(path, mp4({ width: 1280, height: 720 }));
    const r = await advertisingService.uploadStVideo('1', { marketplace_id: 'ATVPDKIKX0DER', filePath: path, size: 1000, originalName: 'ad.mp4' });
    expect(r.accepted).toBe(false);
    expect(r.errors.join(' ')).toMatch(/1920x1080/);
    expect(calls).toHaveLength(0);
    expect(fs.existsSync(path)).toBe(false);
  });

  it('a good video is uploaded, then registered as a VIDEO asset', async () => {
    const { mp4 } = await import('../helpers/mp4-fixture.js');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = `${os.tmpdir()}/bmate-test-${Date.now()}-ok.mp4`;
    fs.writeFileSync(path, mp4());
    respond['createAssetUploadLocation'] = () => 'https://s3.example/upload';
    respond['registerAsset'] = () => ({ assetId: 'amzn1.asset.9', versionId: 'version_v1', failedSpecChecks: [] });
    const r = await advertisingService.uploadStVideo('1', { marketplace_id: 'ATVPDKIKX0DER', filePath: path, size: 120 * 1024 * 1024, originalName: 'Summer ad.mp4', asins: ['B0AAAAAAA1'] });
    expect(r).toMatchObject({ accepted: true, asset_id: 'amzn1.asset.9', version_id: 'version_v1' });
    expect(calls.map((c) => c.fn)).toEqual(['createAssetUploadLocation', 'putFileToUploadLocation', 'registerAsset']);
    expect(String(of('createAssetUploadLocation')[0])).toMatch(/^Summer_ad_\d+\.mp4$/);
    expect(fs.existsSync(path)).toBe(false);
  });
});

describe('targeting lists', () => {
  it('SD: the similar-products segment, then the categories and products Amazon recommends', async () => {
    respond['getSdTargetRecommendations'] = () => ({ recommendations: {
      products: [{ asin: 'B0CB1CFHPK', rank: 1 }],
      categories: [{ category: 15735581, name: 'Full Exterior Covers', path: ['Automotive', 'Covers'], rank: 1 }],
    } });
    const r = await advertisingService.getNewCampaignTargetingList('1', { marketplace_id: 'ATVPDKIKX0DER', ad_type: 'SD', asins: 'B0BB181SN1' });
    expect(r.records.map((x) => [x.kind, x.expression_type, x.expression_value])).toEqual([
      ['segment', 'similarProduct', 'similarProduct'],
      ['category', 'asinCategorySameAs', '15735581'],
      ['product', 'asinSameAs', 'B0CB1CFHPK'],
    ]);
  });

  it('TV: the content genres, with no Amazon call', async () => {
    const r = await advertisingService.getNewCampaignTargetingList('1', { marketplace_id: 'ATVPDKIKX0DER', ad_type: 'TV' });
    expect(r.records.length).toBe(28);
    expect(r.records.find((x) => x.item_name === 'Sports')?.expression_value).toBe('amzn1.iab-content.483');
    expect(calls).toHaveLength(0);
  });

  it('SP suggestions come back in the wizard shape with the account CPC as the bid', async () => {
    respond['getProductTargetingSuggestions'] = () => ({ recommendations: [{ recommendedAsin: 'B0C63YCMSF', themes: ['Top converting targets'] }], nextCursor: null });
    respond['getCategoryTargetingSuggestions'] = () => ({ categories: [{ id: '15735581', name: 'Full Exterior Covers', path: '/Automotive', canBeTargeted: true }, { id: 'x', name: 'No', canBeTargeted: false }] });
    const p = await advertisingService.getProductTargetingSuggestions('1', { marketplace_id: 'ATVPDKIKX0DER', asins: ['B0BB181SN1'] });
    expect(p.records[0]).toMatchObject({ asin: 'B0C63YCMSF', recommendedAsin: 'B0C63YCMSF', product_name: 'Top converting targets', suggested_bid: 0.5 });
    const c = await advertisingService.getCategoryTargetingSuggestions('1', { marketplace_id: 'ATVPDKIKX0DER', asins: ['B0BB181SN1'] });
    expect(c).toEqual([{ category_id: '15735581', category_name: 'Full Exterior Covers', path: '/Automotive', suggested_bid: 0.5 }]);
  });
});

describe('adding keywords to existing campaigns', () => {
  it('sends Sponsored Brands keywords to the SB route, the rest to SP, results in order', async () => {
    respond['createKeywords'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', keywordId: 'sp' }));
    respond['createSBKeywords'] = (a) => (a as unknown[]).map(() => ({ code: 'SUCCESS', keywordId: 'sb' }));
    const out = await advertisingService.createKeywords('1', {
      marketplace_id: 'ATVPDKIKX0DER',
      keywords: [
        { campaign_id: 'sp-1', ad_group_id: 'g1', keyword_text: 'blue shoes', match_type: 'EXACT', bid: 0.5 },
        { campaign_id: 'sb-1', ad_group_id: 'g2', keyword_text: 'red shoes', match_type: 'PHRASE', bid: 0.6 },
      ],
    } as never) as unknown as { actions: Array<{ status: string }> };
    expect((of('createKeywords')[0] as Array<{ keyword_text: string }>).map((k) => k.keyword_text)).toEqual(['blue shoes']);
    expect((of('createSBKeywords')[0] as Array<{ keyword_text: string }>).map((k) => k.keyword_text)).toEqual(['red shoes']);
    expect(out.actions.map((a) => a.status)).toEqual(['applied', 'applied']);
  });
});

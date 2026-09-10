/**
 * Tests for sb-creative.util — the Sponsored Brands creative mapping.
 *
 * WHY THIS MODULE IS TESTED AS A ROUND-TRIP
 * Three unrelated call sites share this mapping: campaign creation writes our shape out to
 * Amazon, the daily campaign sync reads Amazon's shape back in, and the creative edit
 * endpoint does both. If the two directions ever disagree, a creative edited through the UI
 * silently diverges from what the next sync writes over it — which is invisible in any one
 * call site and only shows up as "my headline reverted overnight".
 *
 * The other load-bearing behaviour is the difference between "absent" and "empty". Amazon
 * rejects an SB ad that carries a key it does not expect for the chosen ad format, so an
 * absent field must be omitted from the payload entirely rather than sent as null or [].
 */

import { describe, expect, it } from 'vitest';
import {
  buildSbAdPayload,
  mapAmazonSbAd,
  normalizeAdFormat,
  normalizeLandingPageType,
  parseJsonColumn,
  summarizeSbAds,
  toStringList,
} from '../../utils/sb-creative.util.js';
import type { SbAdRecord } from '../../types/advertising.types.js';

describe('normalizeAdFormat', () => {
  it.each([
    ['product', 'PRODUCT_COLLECTION'],
    ['store_spotlight', 'STORE_SPOTLIGHT'],
    ['video', 'VIDEO'],
    ['brand_video', 'BRAND_VIDEO'],
  ])('maps the wizard value %s to %s', (input, expected) => {
    expect(normalizeAdFormat(input)).toBe(expected);
  });

  it.each(['PRODUCT_COLLECTION', 'STORE_SPOTLIGHT', 'VIDEO', 'BRAND_VIDEO'])(
    'passes through the already-canonical %s',
    (value) => {
      expect(normalizeAdFormat(value)).toBe(value);
    },
  );

  it('is case-insensitive on Amazon values', () => {
    expect(normalizeAdFormat('product_collection')).toBe('PRODUCT_COLLECTION');
  });

  it.each([undefined, null, '', '   ', 'carousel', 42])(
    'returns undefined for the unmappable value %s',
    (value) => {
      expect(normalizeAdFormat(value)).toBeUndefined();
    },
  );
});

describe('normalizeLandingPageType', () => {
  it('maps the wizard landing_page_option values', () => {
    expect(normalizeLandingPageType('store_on_amazon')).toBe('STORE');
    expect(normalizeLandingPageType('new_landing_page')).toBe('DETAIL_PAGE');
  });

  it.each(['STORE', 'DETAIL_PAGE', 'CUSTOM_URL'])('passes through %s', (v) => {
    expect(normalizeLandingPageType(v)).toBe(v);
  });

  it('returns undefined rather than inventing a page type', () => {
    expect(normalizeLandingPageType('somewhere_else')).toBeUndefined();
    expect(normalizeLandingPageType('')).toBeUndefined();
  });
});

describe('toStringList', () => {
  it('passes an array through, trimming and dropping blanks', () => {
    expect(toStringList([' B01 ', '', 'B02'])).toEqual(['B01', 'B02']);
  });

  it('parses a JSON array read back out of the creative TEXT column', () => {
    expect(toStringList('["B01","B02"]')).toEqual(['B01', 'B02']);
  });

  it('splits the comma-separated form the UI collects', () => {
    expect(toStringList('B01, B02 ,B03')).toEqual(['B01', 'B02', 'B03']);
  });

  it('falls back to splitting when a bracketed string is not valid JSON', () => {
    expect(toStringList('[B01,B02')).toEqual(['[B01', 'B02']);
  });

  // The distinction the payload builder depends on: an empty result must be undefined,
  // never [], or an absent field would be sent to Amazon as an explicit empty array.
  it.each([undefined, null, '', '   ', ' , , ', []])(
    'returns undefined (not an empty array) for %s',
    (value) => {
      expect(toStringList(value)).toBeUndefined();
    },
  );
});

describe('parseJsonColumn', () => {
  it('parses a stored JSON string', () => {
    expect(parseJsonColumn<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
  });

  it('passes an already-parsed object through', () => {
    const obj = { a: 1 };
    expect(parseJsonColumn(obj)).toBe(obj);
  });

  it.each([null, undefined, ''])('returns undefined for the empty column value %s', (v) => {
    expect(parseJsonColumn(v)).toBeUndefined();
  });

  // A truncated column must degrade to "no creative stored" so the caller falls back to a
  // live Amazon read, rather than throwing inside a sync or a page load.
  it('returns undefined for corrupt JSON instead of throwing', () => {
    expect(parseJsonColumn('{"a":')).toBeUndefined();
  });
});

describe('buildSbAdPayload', () => {
  it('builds the full Amazon ad object', () => {
    const payload = buildSbAdPayload({
      campaignId: '111',
      adGroupId: '222',
      state: 'ENABLED',
      creative: {
        ad_format: 'product',
        ad_name: 'Spring ad',
        brand_name: 'Acme',
        headline: 'Everyday essentials',
        brand_logo_asset_id: 'asset-1',
        asins: ['B01', 'B02'],
        landing_page: { page_type: 'new_landing_page' },
      },
    });

    expect(payload).toEqual({
      campaignId: '111',
      adGroupId: '222',
      name: 'Spring ad',
      state: 'ENABLED',
      adFormat: 'PRODUCT_COLLECTION',
      creative: {
        brandName: 'Acme',
        headline: 'Everyday essentials',
        brandLogoAssetID: 'asset-1',
        asins: ['B01', 'B02'],
      },
      // "New landing page" means "we build the page from your products", so the landing
      // page carries the ad's ASINs. `page_type` is our own label and is never forwarded.
      landingPage: { asins: ['B01', 'B02'] },
    });
  });

  it('sends a Store landing page as its url, with no ASIN list', () => {
    const payload = buildSbAdPayload({
      campaignId: '1',
      adGroupId: '2',
      creative: {
        ad_format: 'product',
        headline: 'Hi',
        asins: ['B01'],
        landing_page: { page_type: 'store_on_amazon', url: 'https://amazon.com/stores/acme' },
      },
    });
    expect(payload['landingPage']).toEqual({ url: 'https://amazon.com/stores/acme' });
  });

  // Amazon addresses the landing page by content (url or asins), not by a label, and the
  // v4 ad resource does not define pageType — forwarding it risks a 400 on an unknown key.
  it('never forwards our own page_type label to Amazon', () => {
    const payload = buildSbAdPayload({
      campaignId: '1',
      adGroupId: '2',
      creative: {
        headline: 'Hi',
        asins: ['B01'],
        landing_page: { page_type: 'DETAIL_PAGE' },
      },
    });
    expect(payload['landingPage']).not.toHaveProperty('pageType');
  });

  it('omits the landing page entirely when there is nothing to point at', () => {
    const payload = buildSbAdPayload({
      campaignId: '1',
      adGroupId: '2',
      creative: { headline: 'Hi', landing_page: { page_type: 'DETAIL_PAGE' } },
    });
    expect(payload).not.toHaveProperty('landingPage');
  });

  // Amazon 400s on a key it does not expect for the chosen format, so absent fields must
  // not appear at all — not as null, not as [].
  it('omits every field the caller did not supply', () => {
    const payload = buildSbAdPayload({
      campaignId: '1',
      adGroupId: '2',
      creative: { headline: 'Hi' },
    });
    expect(payload).toEqual({
      campaignId: '1',
      adGroupId: '2',
      name: 'Ad 1',
      state: 'ENABLED',
      creative: { headline: 'Hi' },
    });
    expect(payload).not.toHaveProperty('adFormat');
    expect(payload).not.toHaveProperty('landingPage');
    expect(payload['creative']).not.toHaveProperty('asins');
  });

  it('infers STORE as the landing page for a Store Spotlight ad', () => {
    const payload = buildSbAdPayload({
      campaignId: '1',
      adGroupId: '2',
      creative: {
        ad_format: 'store_spotlight',
        headline: 'Visit us',
        landing_page: { url: 'https://amazon.com/stores/acme' },
      },
    });
    expect(payload['landingPage']).toEqual({
      url: 'https://amazon.com/stores/acme',
    });
  });

  it('falls back through ad_name → fallbackName → a default', () => {
    const base = { campaignId: '1', adGroupId: '2' };
    expect(buildSbAdPayload({ ...base, creative: { ad_name: 'A' }, fallbackName: 'B' })['name']).toBe('A');
    expect(buildSbAdPayload({ ...base, creative: {}, fallbackName: 'B' })['name']).toBe('B');
    expect(buildSbAdPayload({ ...base, creative: {} })['name']).toBe('Ad 1');
  });

  it('coerces the ids to strings — Amazon rejects numeric ids on this resource', () => {
    const payload = buildSbAdPayload({
      campaignId: 111 as unknown as string,
      adGroupId: 222 as unknown as string,
      creative: { headline: 'Hi' },
    });
    expect(payload['campaignId']).toBe('111');
    expect(payload['adGroupId']).toBe('222');
  });
});

describe('mapAmazonSbAd', () => {
  it('maps a full Amazon ad object into our record', () => {
    expect(
      mapAmazonSbAd({
        adId: '900',
        adGroupId: '222',
        name: 'Spring ad',
        state: 'enabled',
        adFormat: 'PRODUCT_COLLECTION',
        creative: {
          brandName: 'Acme',
          headline: 'Everyday essentials',
          brandLogoAssetID: 'asset-1',
          brandLogoUrl: 'https://img/logo.png',
          asins: ['B01'],
        },
        landingPage: { pageType: 'STORE', url: 'https://amazon.com/stores/acme' },
      }),
    ).toEqual({
      ad_id: '900',
      ad_group_id: '222',
      ad_name: 'Spring ad',
      state: 'ENABLED',
      ad_format: 'PRODUCT_COLLECTION',
      brand_name: 'Acme',
      headline: 'Everyday essentials',
      brand_logo_asset_id: 'asset-1',
      brand_logo_url: 'https://img/logo.png',
      asins: ['B01'],
      video_asset_ids: undefined,
      landing_page: { page_type: 'STORE', url: 'https://amazon.com/stores/acme' },
    });
  });

  // VERIFIED LIVE against /sb/v4/ads/list: the read shape puts the format on
  // creative.type, while the create payload uses a top-level adFormat. Both must map, or
  // synced ads show a blank format while created ones show it.
  it('reads the ad format from creative.type as Amazon returns it', () => {
    expect(mapAmazonSbAd({ creative: { type: 'BRAND_VIDEO' } }).ad_format).toBe('BRAND_VIDEO');
  });

  it('still reads a top-level adFormat, and prefers it when both are present', () => {
    expect(mapAmazonSbAd({ adFormat: 'VIDEO' }).ad_format).toBe('VIDEO');
    expect(
      mapAmazonSbAd({ adFormat: 'VIDEO', creative: { type: 'BRAND_VIDEO' } }).ad_format,
    ).toBe('VIDEO');
  });

  it('accepts either spelling of the brand logo asset id', () => {
    expect(mapAmazonSbAd({ creative: { brandLogoAssetId: 'a' } }).brand_logo_asset_id).toBe('a');
    expect(mapAmazonSbAd({ creative: { brandLogoAssetID: 'b' } }).brand_logo_asset_id).toBe('b');
  });

  it('survives an ad with no creative or landing page at all', () => {
    const mapped = mapAmazonSbAd({ adId: '1' });
    expect(mapped.ad_id).toBe('1');
    expect(mapped.headline).toBeUndefined();
    expect(mapped).not.toHaveProperty('landing_page');
  });

  // The invariant the three call sites rely on: what we send and what we read back must
  // describe the same ad, or a UI edit and the next sync will disagree.
  it('round-trips a payload built by buildSbAdPayload', () => {
    const creative = {
      ad_format: 'PRODUCT_COLLECTION',
      ad_name: 'Spring ad',
      brand_name: 'Acme',
      headline: 'Everyday essentials',
      brand_logo_asset_id: 'asset-1',
      asins: ['B01', 'B02'],
      landing_page: { page_type: 'DETAIL_PAGE' },
    };
    const payload = buildSbAdPayload({ campaignId: '1', adGroupId: '2', creative });
    const mapped = mapAmazonSbAd(payload);

    expect(mapped.ad_name).toBe(creative.ad_name);
    expect(mapped.ad_format).toBe(creative.ad_format);
    expect(mapped.brand_name).toBe(creative.brand_name);
    expect(mapped.headline).toBe(creative.headline);
    expect(mapped.brand_logo_asset_id).toBe(creative.brand_logo_asset_id);
    expect(mapped.asins).toEqual(creative.asins);
    // page_type is ours alone: it is not sent, so what comes back is the ASIN list that
    // Amazon actually stores for a generated landing page.
    expect(mapped.landing_page).toEqual({ asins: ['B01', 'B02'] });
  });
});

describe('summarizeSbAds', () => {
  const ad = (i: number): SbAdRecord => ({
    ad_id: String(i),
    ad_format: 'PRODUCT_COLLECTION',
    headline: `Headline ${i}`,
    landing_page: { page_type: 'STORE', url: 'https://amazon.com/stores/acme' },
  });

  it('returns nulls for an empty ad list so the COALESCE upsert keeps stored values', () => {
    expect(summarizeSbAds([])).toEqual({
      ad_format: null,
      creative: null,
      landing_page: null,
    });
  });

  it('serializes every ad and lifts the first ad format and landing page', () => {
    const summary = summarizeSbAds([ad(1), ad(2)]);
    expect(summary.ad_format).toBe('PRODUCT_COLLECTION');
    expect(JSON.parse(summary.creative!)).toHaveLength(2);
    expect(JSON.parse(summary.landing_page!)).toEqual({
      page_type: 'STORE',
      url: 'https://amazon.com/stores/acme',
    });
  });

  // `creative` is a MySQL TEXT column. An oversized value would be truncated into invalid
  // JSON (non-strict) or abort the whole batched upsert (strict), so it must fit.
  it('drops trailing ads so the serialized creative fits the TEXT column', () => {
    const fat: SbAdRecord[] = Array.from({ length: 400 }, (_, i) => ({
      ...ad(i),
      asins: Array.from({ length: 50 }, (_, j) => `B${i}-${j}-PADDINGPADDING`),
    }));
    const summary = summarizeSbAds(fat);
    expect(Buffer.byteLength(summary.creative!, 'utf8')).toBeLessThanOrEqual(60000);
    const kept = JSON.parse(summary.creative!);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(fat.length);
    // The first ad — the one whose format and landing page are lifted into their own
    // columns — is always the one kept.
    expect(kept[0].ad_id).toBe('0');
  });

  it('always keeps at least one ad even when a single ad exceeds the budget', () => {
    const huge: SbAdRecord = {
      ad_id: '1',
      headline: 'x'.repeat(70000),
    };
    const kept = JSON.parse(summarizeSbAds([huge]).creative!);
    expect(kept).toHaveLength(1);
  });
});

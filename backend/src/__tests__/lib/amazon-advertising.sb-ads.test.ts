/**
 * Tests for Sponsored Brands ad creation routing in AmazonAdvertisingClient.
 *
 * WHY THIS IS ROUTED AND NOT JUST POSTED
 * SB ad creation has NO generic endpoint. Probed against a live account:
 *
 *   POST /sb/v4/ads                    -> 403, an AWS SigV4 "Invalid key=value pair"
 *                                         error, i.e. the path is not an Ads API route
 *                                         at all and fell through to an AWS gateway
 *   POST /sb/v4/ads/productCollection  -> 400 "Ad list cannot be empty" (route is real)
 *   POST /sb/v4/ads/storeSpotlight     -> 400 (real)
 *   POST /sb/v4/ads/video              -> 400 (real)
 *   POST /sb/v4/ads/brandVideo         -> 400 (real)
 *
 * Updates are the exact opposite: PUT /sb/v4/ads is real and the format-specific PUTs are
 * the ones that 403. That asymmetry is not guessable from the endpoint names, and posting
 * to the wrong one produces an authentication-looking error that says nothing about
 * routing — which is precisely how it cost a debugging cycle. These tests pin it down.
 *
 * The format therefore lives in the URL, so `adFormat` must NOT also be sent in the body:
 * it is not a field on the resource (a read reports the format as `creative.type`).
 *
 * HOW THIS IS DRIVEN
 * The instance's own `post` / `put` are replaced, so the real routing, batching, body
 * construction and response normaliser all stay in play — only the HTTP hop is swapped.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
let calls: Array<{ path: string; body: any }>;

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  calls = [];
});

/** Amazon's v4 create response: ids echoed back at the request index. */
const stubPost = (respond?: (path: string, body: any) => unknown) => {
  const post = vi.fn(async (path: string, body: any) => {
    calls.push({ path, body });
    if (respond) return respond(path, body);
    return {
      ads: {
        success: body.ads.map((_: unknown, i: number) => ({ index: i, adId: `ad-${path}-${i}` })),
        error: [],
      },
    };
  });
  (client as any).post = post;
  return post;
};

const ad = (adFormat: string, name: string) => ({
  campaignId: 'c1',
  adGroupId: 'ag1',
  name,
  state: 'ENABLED',
  adFormat,
  creative: { headline: name },
});

describe('createSBAds - format routing', () => {
  it.each([
    ['PRODUCT_COLLECTION', '/sb/v4/ads/productCollection'],
    ['STORE_SPOTLIGHT', '/sb/v4/ads/storeSpotlight'],
    ['VIDEO', '/sb/v4/ads/video'],
    ['BRAND_VIDEO', '/sb/v4/ads/brandVideo'],
  ])('posts a %s ad to %s', async (format, path) => {
    stubPost();
    await client.createSBAds([ad(format, 'a')]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe(path);
  });

  it('never posts to the generic /sb/v4/ads, which is not an Ads API route', async () => {
    stubPost();
    await client.createSBAds([ad('VIDEO', 'a'), ad('PRODUCT_COLLECTION', 'b')]);
    expect(calls.map(c => c.path)).not.toContain('/sb/v4/ads');
  });

  it('defaults an ad with no format to product collection', async () => {
    stubPost();
    await client.createSBAds([{ campaignId: 'c1', adGroupId: 'ag1', name: 'a' }]);
    expect(calls[0]!.path).toBe('/sb/v4/ads/productCollection');
  });

  // Callers normally normalise through sb-creative.util first, but the routing uppercases
  // defensively so a caller that skips that step still lands on the right endpoint rather
  // than silently falling back to product collection.
  it('routes a lowercase format to the right endpoint', async () => {
    stubPost();
    await client.createSBAds([ad('brand_video', 'a')]);
    expect(calls[0]!.path).toBe('/sb/v4/ads/brandVideo');
  });

  // The endpoint already states the format; repeating it in the body risks a 400 on an
  // unexpected property.
  it('strips adFormat from the request body', async () => {
    stubPost();
    await client.createSBAds([ad('VIDEO', 'a')]);
    expect(calls[0]!.body.ads[0]).not.toHaveProperty('adFormat');
    expect(calls[0]!.body.ads[0]).toMatchObject({ campaignId: 'c1', adGroupId: 'ag1', name: 'a' });
  });

  it('sends the ads under an `ads` key - the shape Amazon validates', async () => {
    stubPost();
    await client.createSBAds([ad('VIDEO', 'a')]);
    expect(Array.isArray(calls[0]!.body.ads)).toBe(true);
  });
});

describe('createSBAds - grouping and index alignment', () => {
  it('groups mixed formats into one request per format', async () => {
    stubPost();
    await client.createSBAds([
      ad('VIDEO', 'a'),
      ad('PRODUCT_COLLECTION', 'b'),
      ad('VIDEO', 'c'),
    ]);
    expect(calls).toHaveLength(2);
    const video = calls.find(c => c.path === '/sb/v4/ads/video')!;
    const pc = calls.find(c => c.path === '/sb/v4/ads/productCollection')!;
    expect(video.body.ads.map((a: any) => a.name)).toEqual(['a', 'c']);
    expect(pc.body.ads.map((a: any) => a.name)).toEqual(['b']);
  });

  /**
   * The caller matches results to its inputs by position. Grouping reorders the requests,
   * so results must be written back at the ORIGINAL index — otherwise a mixed-format
   * launch attributes one ad's id (or failure) to a different ad.
   */
  it('returns results aligned to the input order, not the request order', async () => {
    stubPost((path, body) => ({
      ads: { success: body.ads.map((a: any, i: number) => ({ index: i, adId: `id-${a.name}` })), error: [] },
    }));
    const result = await client.createSBAds([
      ad('VIDEO', 'a'),
      ad('PRODUCT_COLLECTION', 'b'),
      ad('VIDEO', 'c'),
    ]);
    expect(result.map(r => r.adId)).toEqual(['id-a', 'id-b', 'id-c']);
  });

  it('isolates a failing format so the others still apply', async () => {
    stubPost((path, body) => {
      if (path === '/sb/v4/ads/video') throw new Error('Amazon Ads API 400: video is broken');
      return { ads: { success: body.ads.map((_: any, i: number) => ({ index: i, adId: 'ok' })), error: [] } };
    });
    const result = await client.createSBAds([ad('VIDEO', 'a'), ad('PRODUCT_COLLECTION', 'b')]);
    expect(result[0]).toMatchObject({ code: 'ERROR' });
    expect(result[0]!.details).toContain('video is broken');
    expect(result[1]).toMatchObject({ code: 'SUCCESS', adId: 'ok' });
  });

  it('reports an unsupported format without issuing a request', async () => {
    stubPost();
    const result = await client.createSBAds([ad('CAROUSEL', 'a'), ad('VIDEO', 'b')]);
    expect(calls.map(c => c.path)).toEqual(['/sb/v4/ads/video']);
    expect(result[0]).toMatchObject({ code: 'UNSUPPORTED_AD_FORMAT' });
    expect(result[0]!.details).toContain('CAROUSEL');
    expect(result[1]).toMatchObject({ code: 'SUCCESS' });
  });

  it('returns an empty array without calling Amazon when given no ads', async () => {
    const post = stubPost();
    expect(await client.createSBAds([])).toEqual([]);
    expect(post).not.toHaveBeenCalled();
  });
});

describe('updateSBAds - the opposite routing', () => {
  const stubPut = () => {
    const put = vi.fn(async (path: string, body: any) => {
      calls.push({ path, body });
      return { ads: { success: body.ads.map((a: any) => ({ adId: a.adId })), error: [] } };
    });
    (client as any).put = put;
    return put;
  };

  /**
   * Deliberately asserted: PUT is the generic path even though POST is not. Someone
   * "tidying up" the asymmetry by routing updates per format would break every edit,
   * and the resulting 403 would look like an auth problem rather than a routing one.
   */
  it('updates through the generic /sb/v4/ads regardless of format', async () => {
    stubPut();
    await client.updateSBAds([
      { adId: '1', creative: { headline: 'x' } },
      { adId: '2', creative: { headline: 'y' } },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe('/sb/v4/ads');
  });

  it('returns an empty array without calling Amazon when given no ads', async () => {
    const put = stubPut();
    expect(await client.updateSBAds([])).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });
});

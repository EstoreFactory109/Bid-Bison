/**
 * Request shapes and chunking for the SP product-target creates used by ASIN harvesting,
 * and the targeting-clause listing bid-sync mirrors.
 *
 * Amazon answers a wrong media type with 415 and a wrong body key with 400 for the whole
 * request, so the exact path / media type / wrapper key is the contract pinned here. Results
 * must stay index-aligned to the request across batches — callers log each term by position.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
let calls: Array<{ path: string; body: Record<string, unknown>; contentType?: string }>;

const stubPost = (respond: (path: string, body: Record<string, unknown>) => unknown) => {
  const post = vi.fn(async (path: string, body: Record<string, unknown>, contentType?: string) => {
    calls.push({ path, body, contentType });
    return respond(path, body);
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (client as any).post = post;
  return post;
};

/** A v3 create response: every item succeeds, ids echo the index. */
const allSucceed = (key: string) => (_p: string, body: Record<string, unknown>) => ({
  [key]: {
    success: (body[key] as unknown[]).map((_, index) => ({ index, targetId: `t${index}` })),
    error: [],
  },
});

const asins = (n: number) => Array.from({ length: n }, (_, i) => `B0${String(i).padStart(8, '0')}`);

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  calls = [];
});

describe('createSpAsinTargets', () => {
  it('posts a v3 targetingClauses body with an ASIN_SAME_AS manual expression', async () => {
    stubPost(allSucceed('targetingClauses'));
    const res = await client.createSpAsinTargets([
      { campaign_id: 'c1', ad_group_id: 'ag1', asin: 'b0abcdef12', bid: 0.75 },
    ]);

    expect(calls).toHaveLength(1);
    expect(calls[0]!.path).toBe('/sp/targets');
    expect(calls[0]!.contentType).toBe('application/vnd.spTargetingClause.v3+json');
    expect(calls[0]!.body).toEqual({
      targetingClauses: [{
        campaignId: 'c1', adGroupId: 'ag1',
        expression: [{ type: 'ASIN_SAME_AS', value: 'B0ABCDEF12' }], // canonical upper case
        expressionType: 'MANUAL', state: 'ENABLED', bid: 0.75,
      }],
    });
    expect(res).toEqual([expect.objectContaining({ code: 'SUCCESS', targetId: 't0' })]);
  });

  it('makes no call for an empty list', async () => {
    const post = stubPost(allSucceed('targetingClauses'));
    expect(await client.createSpAsinTargets([])).toEqual([]);
    expect(post).not.toHaveBeenCalled();
  });

  it('chunks at 100 and keeps results aligned when one batch throws', async () => {
    let n = 0;
    stubPost((p, body) => {
      n++;
      if (n === 2) throw new Error('Amazon Ads API 500: boom');
      return allSucceed('targetingClauses')(p, body);
    });
    const items = asins(250).map((asin) => ({ campaign_id: 'c', ad_group_id: 'ag', asin }));
    const res = await client.createSpAsinTargets(items);

    expect(calls.map((c) => (c.body['targetingClauses'] as unknown[]).length)).toEqual([100, 100, 50]);
    expect(res).toHaveLength(250);
    expect(res.slice(0, 100).every((r) => r.code === 'SUCCESS')).toBe(true);
    expect(res.slice(100, 200).every((r) => r.code === 'ERROR' && /boom/.test(r.details ?? ''))).toBe(true);
    expect(res.slice(200).every((r) => r.code === 'SUCCESS')).toBe(true);
  });

  it('places a per-item rejection at its own index', async () => {
    stubPost(() => ({
      targetingClauses: {
        success: [{ index: 1, targetId: 'ok' }],
        error: [{ index: 0, errors: [{ errorType: 'INVALID_ARGUMENT', message: 'keyword ad group' }] }],
      },
    }));
    const res = await client.createSpAsinTargets([
      { campaign_id: 'c', ad_group_id: 'kw-ag', asin: 'B0AAAAAAAA' },
      { campaign_id: 'c', ad_group_id: 'pt-ag', asin: 'B0BBBBBBBB' },
    ]);
    expect(res[0]).toMatchObject({ code: 'INVALID_ARGUMENT', details: 'keyword ad group' });
    expect(res[1]).toMatchObject({ code: 'SUCCESS', targetId: 'ok' });
  });
});

describe('createSpNegativeAsinTargets', () => {
  it('posts an ad-group-level negativeTargetingClauses body', async () => {
    stubPost(allSucceed('negativeTargetingClauses'));
    const res = await client.createSpNegativeAsinTargets([
      { campaign_id: 'c1', ad_group_id: 'ag1', asin: 'B0ABCDEF12' },
    ]);
    expect(calls[0]!.path).toBe('/sp/negativeTargets');
    expect(calls[0]!.contentType).toBe('application/vnd.spNegativeTargetingClause.v3+json');
    expect(calls[0]!.body).toEqual({
      negativeTargetingClauses: [{
        campaignId: 'c1', adGroupId: 'ag1',
        expression: [{ type: 'ASIN_SAME_AS', value: 'B0ABCDEF12' }], state: 'ENABLED',
      }],
    });
    expect(res[0]).toMatchObject({ code: 'SUCCESS', targetId: 't0' });
  });

  it('chunks at 100', async () => {
    stubPost(allSucceed('negativeTargetingClauses'));
    await client.createSpNegativeAsinTargets(asins(101).map((asin) => ({ campaign_id: 'c', ad_group_id: 'ag', asin })));
    expect(calls.map((c) => (c.body['negativeTargetingClauses'] as unknown[]).length)).toEqual([100, 1]);
  });
});

describe('listAllSpTargets', () => {
  it('pages by nextToken and flattens the first expression', async () => {
    stubPost((_p, body) => (body['nextToken']
      ? { targetingClauses: [{ targetId: 2, campaignId: 'c', adGroupId: 'ag', expressionType: 'AUTO', state: 'ENABLED',
          expression: [{ type: 'QUERY_HIGH_REL_MATCHES' }] }] }
      : { nextToken: 'n1', targetingClauses: [{ targetId: 1, campaignId: 'c', adGroupId: 'ag', expressionType: 'MANUAL',
          state: 'paused', bid: 0.4, expression: [{ type: 'asin_same_as', value: 'B0ABCDEF12' }] }] }));
    const out = await client.listAllSpTargets();

    expect(calls[0]!.path).toBe('/sp/targets/list');
    expect(calls[0]!.contentType).toBe('application/vnd.spTargetingClause.v3+json');
    expect(calls[1]!.body['nextToken']).toBe('n1');
    expect(out[0]).toMatchObject({
      targetId: '1', expressionType: 'ASIN_SAME_AS', expressionValue: 'B0ABCDEF12',
      targetingType: 'MANUAL', state: 'PAUSED', bid: 0.4,
    });
    expect(out[1]).toMatchObject({ targetId: '2', expressionType: 'QUERY_HIGH_REL_MATCHES', targetingType: 'AUTO', bid: null });
  });

  it('throws on a truncated listing so a partial list never replaces the mirror', async () => {
    stubPost(() => ({ nextToken: 'forever', targetingClauses: [{ targetId: 1 }] }));
    await expect(client.listAllSpTargets()).rejects.toThrow(/truncated/);
  });
});

/**
 * Tests for the negative keyword / target list + delete path in AmazonAdvertisingClient.
 *
 * WHY THESE TWO READERS ARE WORTH PINNING
 * Negatives are the one entity class whose only record is on Amazon's side — reports never
 * contain them. So `listNegatives` is the sole source of the ids a delete can be addressed
 * by, and `deleteNegatives` is the sole authority on whether a row may be soft-deleted
 * locally. A misread in either direction is silently destructive: a delete reported as
 * successful that Amazon never applied leaves a negative blocking impressions with no row
 * left in the UI to remove it.
 *
 * WHY THE READERS ARE DELIBERATELY LOOSE
 * This file has a documented history of Amazon disagreeing with its own docs about media
 * types, body keys and wrapper names (see the SB/SP notes on bulkUpdateSpTargetBids and
 * listAllSbKeywords). Both readers therefore fall back — any array-valued property for a
 * list, any object carrying success/error for a mutation — so a wrong key name degrades
 * to still-working instead of to an empty list or a false success.
 *
 * HOW THIS IS DRIVEN
 * The normalisers are module-private, so they are exercised through the public methods with
 * the instance's own `post` replaced. The real pagination loop, chunk arithmetic, id
 * matching and NOT_FOUND handling all stay in play — only the HTTP hop is swapped.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
let calls: Array<{ path: string; body: any; contentType?: string }>;

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  calls = [];
});

/** Replace the HTTP hop; `respond` sees each request body in turn. */
const stubPost = (respond: (body: any, path: string) => unknown) => {
  const post = vi.fn(async (path: string, body: unknown, contentType?: string) => {
    calls.push({ path, body, contentType });
    return respond(body, path);
  });
  (client as unknown as { post: typeof post }).post = post;
  return post;
};

describe('listNegatives', () => {
  it('flattens ad-group negative keywords into the shared row shape', async () => {
    stubPost(() => ({
      negativeKeywords: [
        { keywordId: '111', campaignId: 'c1', adGroupId: 'g1', keywordText: 'cheap', matchType: 'NEGATIVE_EXACT', state: 'enabled' },
      ],
    }));

    const rows = await client.listNegatives('SP_AD_GROUP_KEYWORD');

    expect(rows).toEqual([{
      amazon_id: '111',
      level: 'AD_GROUP',
      entity: 'keyword',
      campaign_id: 'c1',
      ad_group_id: 'g1',
      keyword_text: 'cheap',
      match_type: 'NEGATIVE_EXACT',
      expression_type: null,
      expression_value: null,
      state: 'ENABLED',
    }]);
  });

  it('reads a negative target subject out of its expression array', async () => {
    stubPost(() => ({
      negativeTargetingClauses: [
        { targetId: '222', campaignId: 'c1', adGroupId: 'g1', expression: [{ type: 'ASIN_SAME_AS', value: 'B00TEST' }], state: 'ENABLED' },
      ],
    }));

    const [row] = await client.listNegatives('SP_AD_GROUP_TARGET');

    expect(row).toMatchObject({
      amazon_id: '222',
      entity: 'target',
      expression_type: 'ASIN_SAME_AS',
      expression_value: 'B00TEST',
      keyword_text: null,
      match_type: null,
    });
  });

  it('tags campaign-level rows as CAMPAIGN so the delete routes to the right endpoint', async () => {
    stubPost(() => ({ campaignNegativeKeywords: [{ keywordId: '333', campaignId: 'c1', keywordText: 'free', matchType: 'NEGATIVE_PHRASE' }] }));

    const [row] = await client.listNegatives('SP_CAMPAIGN_KEYWORD');

    expect(row?.level).toBe('CAMPAIGN');
    expect(row?.ad_group_id).toBeNull();
    expect(calls[0]?.path).toBe('/sp/campaignNegativeKeywords/list');
  });

  it('still reads the rows when Amazon keys the array under an unexpected name', async () => {
    // The wrapper key is a guess against a moving API; falling back to "the first
    // array-valued property" is what keeps a wrong guess from looking like an empty account.
    stubPost(() => ({ someOtherKey: [{ keywordId: '444', keywordText: 'x' }] }));

    const rows = await client.listNegatives('SP_AD_GROUP_KEYWORD');

    expect(rows).toHaveLength(1);
    expect(rows[0]?.amazon_id).toBe('444');
  });

  it('drops rows with no id — they could never be deleted', async () => {
    stubPost(() => ({ negativeKeywords: [{ keywordText: 'orphan', campaignId: 'c1' }, { keywordId: '555', keywordText: 'ok' }] }));

    const rows = await client.listNegatives('SP_AD_GROUP_KEYWORD');

    expect(rows.map(r => r.amazon_id)).toEqual(['555']);
  });

  it('follows nextToken and stops when Amazon stops sending one', async () => {
    let page = 0;
    stubPost(() => {
      page++;
      return page === 1
        ? { negativeKeywords: [{ keywordId: 'a' }], nextToken: 'tok' }
        : { negativeKeywords: [{ keywordId: 'b' }] };
    });

    const rows = await client.listNegatives('SP_AD_GROUP_KEYWORD');

    expect(rows.map(r => r.amazon_id)).toEqual(['a', 'b']);
    expect(calls[1]?.body?.nextToken).toBe('tok');
  });

  it('does not send a stateFilter', async () => {
    // The four resources do not share a state enum, and an unsupported value is a 400 on an
    // endpoint we otherwise have no reason to fail on. Archived rows are filtered by the caller.
    stubPost(() => ({ negativeKeywords: [] }));

    await client.listNegatives('SP_AD_GROUP_KEYWORD');

    expect(calls[0]?.body).not.toHaveProperty('stateFilter');
  });
});

describe('deleteNegatives', () => {
  it('sends the ids as the resource-specific filter and reports each one', async () => {
    stubPost((body) => ({
      negativeKeywords: {
        success: body.negativeKeywordIdFilter.include.map((id: string, index: number) => ({ index, negativeKeywordId: id })),
        error: [],
      },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['1', '2']);

    expect(calls[0]?.path).toBe('/sp/negativeKeywords/delete');
    expect(calls[0]?.body).toEqual({ negativeKeywordIdFilter: { include: ['1', '2'] } });
    expect(out.get('1')).toEqual({ ok: true });
    expect(out.get('2')).toEqual({ ok: true });
  });

  it('treats NOT_FOUND as removed', async () => {
    // The entity is not on Amazon, which is exactly the state the caller asked for. Calling
    // it a failure would strand our row forever: un-deletable because the delete keeps
    // "failing" on something that is already gone.
    stubPost(() => ({
      negativeKeywords: { success: [], error: [{ index: 0, errors: [{ errorType: 'ENTITY_NOT_FOUND', message: 'gone' }] }] },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['1']);

    expect(out.get('1')?.ok).toBe(true);
  });

  /**
   * The exact body a live SP profile returned for a delete of a non-existent id, captured
   * with `probeNegatives.ts --probe-delete --raw`. Two things here defeated the first
   * implementation, and both are pinned below:
   *   - `errorType` is camelCase (`entityNotFoundError`), so a /NOT_FOUND/ pattern misses it
   *   - the message and entity id sit under errorValue.<errorType>, not on the error entry
   */
  const liveNotFound = (id: string, wrapperKey = 'negativeKeywords') => ({
    [wrapperKey]: {
      success: [],
      error: [{
        index: 0,
        errors: [{
          errorType: 'entityNotFoundError',
          errorValue: {
            entityNotFoundError: {
              cause: { location: '$.negativeKeywordIdFilter.include[0]', trigger: id },
              entityId: id,
              entityType: 'NEGATIVE_KEYWORD',
              message: `Could not find negative keyword with id: ${id}`,
              reason: 'ENTITY_NOT_FOUND',
            },
          },
        }],
      }],
    },
  });

  it("reads Amazon's real camelCase not-found entry as removed", async () => {
    stubPost(() => liveNotFound('892209382280196'));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['892209382280196']);

    expect(out.get('892209382280196')).toEqual({ ok: true, code: 'entityNotFoundError' });
  });

  it('matches a live error entry by its nested entityId, not just by index', async () => {
    // The real error entry carries no negativeKeywordId at the top level — the id is two
    // levels down. Without reading it, matching would fall back to index alone.
    stubPost(() => liveNotFound('892209382280196'));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['892209382280196', 'other']);

    expect(out.get('892209382280196')?.ok).toBe(true);
    expect(out.get('other')?.code).toBe('UNKNOWN_RESPONSE');
  });

  it('surfaces the nested message as the failure reason', async () => {
    // Before this, `details` read errors[0].message — undefined in every real response — so
    // the UI showed a failure with a blank reason and nothing to act on.
    stubPost(() => ({
      negativeKeywords: {
        success: [],
        error: [{
          index: 0,
          errors: [{
            errorType: 'accessDeniedError',
            errorValue: { accessDeniedError: { entityId: '5', message: 'Not authorized for this ad group', reason: 'ACCESS_DENIED' } },
          }],
        }],
      },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['5']);

    expect(out.get('5')).toEqual({ ok: false, code: 'accessDeniedError', details: 'Not authorized for this ad group' });
  });

  it('reports a real per-item error with its reason and does not mark it removed', async () => {
    stubPost(() => ({
      negativeKeywords: { success: [], error: [{ index: 0, errors: [{ errorType: 'INVALID_ARGUMENT', message: 'bad id' }] }] },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['1']);

    expect(out.get('1')).toEqual({ ok: false, code: 'INVALID_ARGUMENT', details: 'bad id' });
  });

  it('does not mistake a malformed-value rejection for a removal', async () => {
    // Observed live when an over-long id was sent. It means "your request was wrong", not
    // "the entity is gone" — soft-deleting our row here would lose a live negative.
    stubPost(() => ({
      negativeKeywords: {
        success: [],
        error: [{
          index: 0,
          errors: [{
            errorType: 'malformedValueError',
            errorValue: { malformedValueError: { message: 'Invalid value', reason: 'MALFORMED_VALUE' } },
          }],
        }],
      },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['999']);

    expect(out.get('999')).toEqual({ ok: false, code: 'malformedValueError', details: 'Invalid value' });
  });

  it('reads the target wrapper Amazon actually uses for negative targets', async () => {
    // The delete response for targets is keyed `negativeTargetingClauses`, not `negativeTargets`
    // — findResultWrapper locates it by shape rather than by name, which is why this works.
    stubPost(() => ({
      negativeTargetingClauses: { success: [{ index: 0, negativeTargetId: '77' }], error: [] },
    }));

    const out = await client.deleteNegatives('SP_AD_GROUP_TARGET', ['77']);

    expect(out.get('77')?.ok).toBe(true);
  });

  it('fails an id the response never mentions rather than assuming success', async () => {
    // An unconfirmed delete must never soft-delete our row — that is the one failure mode
    // that loses the user's ability to manage a negative that is still live on Amazon.
    stubPost(() => ({ negativeKeywords: { success: [{ index: 0, negativeKeywordId: '1' }], error: [] } }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['1', '2']);

    expect(out.get('1')?.ok).toBe(true);
    expect(out.get('2')?.ok).toBe(false);
    expect(out.get('2')?.code).toBe('UNKNOWN_RESPONSE');
  });

  it('isolates a thrown batch — later batches still run and still report success', async () => {
    let call = 0;
    stubPost((body) => {
      call++;
      if (call === 1) throw new Error('boom');
      return {
        negativeKeywords: {
          success: body.negativeKeywordIdFilter.include.map((id: string, index: number) => ({ index, negativeKeywordId: id })),
          error: [],
        },
      };
    });

    const ids = Array.from({ length: 150 }, (_, i) => String(i));
    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ids);

    expect(calls).toHaveLength(2);
    expect(out.get('0')).toMatchObject({ ok: false, details: 'boom' });
    expect(out.get('120')?.ok).toBe(true);
  });

  it('chunks at 100 ids per request', async () => {
    stubPost((body) => ({
      negativeKeywords: {
        success: body.negativeKeywordIdFilter.include.map((id: string, index: number) => ({ index, negativeKeywordId: id })),
        error: [],
      },
    }));

    const ids = Array.from({ length: 250 }, (_, i) => String(i));
    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ids);

    expect(calls.map(c => c.body.negativeKeywordIdFilter.include.length)).toEqual([100, 100, 50]);
    expect([...out.values()].every(o => o.ok)).toBe(true);
  });

  it('matches outcomes by index when the entry carries no id of its own', async () => {
    stubPost(() => ({ negativeKeywords: { success: [{ index: 1 }], error: [] } }));

    const out = await client.deleteNegatives('SP_AD_GROUP_KEYWORD', ['a', 'b']);

    expect(out.get('b')?.ok).toBe(true);
    expect(out.get('a')?.ok).toBe(false);
  });

  it('routes each level/entity pair to its own Amazon endpoint', async () => {
    stubPost(() => ({ x: { success: [{ index: 0 }], error: [] } }));

    await client.deleteNegatives('SP_CAMPAIGN_KEYWORD', ['1']);
    await client.deleteNegatives('SP_AD_GROUP_TARGET', ['2']);
    await client.deleteNegatives('SP_CAMPAIGN_TARGET', ['3']);

    expect(calls.map(c => c.path)).toEqual([
      '/sp/campaignNegativeKeywords/delete',
      '/sp/negativeTargets/delete',
      '/sp/campaignNegativeTargets/delete',
    ]);
    expect(Object.keys(calls[0]!.body)).toEqual(['campaignNegativeKeywordIdFilter']);
    expect(Object.keys(calls[1]!.body)).toEqual(['negativeTargetIdFilter']);
    expect(Object.keys(calls[2]!.body)).toEqual(['campaignNegativeTargetIdFilter']);
  });
});

describe('Sponsored Brands negative keywords', () => {
  const stubGet = (pages: unknown[][]) => {
    const get = vi.fn(async (_path: string) => pages.shift() ?? []);
    (client as unknown as { get: typeof get }).get = get;
    return get;
  };
  const stubDel = (respond: (path: string) => unknown) => {
    const del = vi.fn(async (path: string) => respond(path));
    (client as unknown as { del: typeof del }).del = del;
    return del;
  };

  it('lists them into the shared row shape, tagged SB, with the SP match-type names', async () => {
    const get = stubGet([[
      { keywordId: 9, campaignId: 'c9', adGroupId: 'g9', keywordText: 'free', matchType: 'negativePhrase', state: 'enabled' },
    ]]);

    const rows = await client.listSbNegativeKeywords();

    expect(String(get.mock.calls[0]?.[0])).toContain('/sb/negativeKeywords?startIndex=0&count=100');
    expect(rows).toEqual([expect.objectContaining({
      amazon_id: '9', level: 'AD_GROUP', entity: 'keyword', campaign_id: 'c9', ad_group_id: 'g9',
      keyword_text: 'free', match_type: 'NEGATIVE_PHRASE', state: 'ENABLED',
      advertising_type: 'SPONSORED_BRANDS',
    })]);
  });

  it('pages on until a short page', async () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ keywordId: `k${i}`, matchType: 'negativeExact' }));
    const get = stubGet([full, [{ keywordId: 'last', matchType: 'negativeExact' }]]);

    const rows = await client.listSbNegativeKeywords();

    expect(rows).toHaveLength(101);
    expect(String(get.mock.calls[1]?.[0])).toContain('startIndex=100');
  });

  it('archives one id per call and reads SUCCESS as gone', async () => {
    const del = stubDel(() => ({ keywordId: 'x', code: 'SUCCESS' }));
    const out = await client.deleteSbNegativeKeywords(['x', 'y']);
    expect(del.mock.calls.map(c => c[0])).toEqual(['/sb/negativeKeywords/x', '/sb/negativeKeywords/y']);
    expect(out.get('x')).toEqual({ ok: true, code: 'SUCCESS' });
  });

  it('treats a 404 as already gone, and any other failure as failed for that id only', async () => {
    stubDel((path) => {
      if (path.endsWith('/gone')) throw new Error('Amazon Ads API 404: {"code":"NOT_FOUND"}');
      if (path.endsWith('/bad')) throw new Error('Amazon Ads API 500: boom');
      return { code: 'SUCCESS' };
    });
    const out = await client.deleteSbNegativeKeywords(['gone', 'bad', 'ok']);
    expect(out.get('gone')?.ok).toBe(true);
    expect(out.get('bad')?.ok).toBe(false);
    expect(out.get('ok')?.ok).toBe(true);
  });
});

describe('createNegativeKeywords — ad-group vs campaign level', () => {
  it('sends items without an ad group to /sp/campaignNegativeKeywords, never adGroupId "undefined"', async () => {
    stubPost((body, path) => path === '/sp/campaignNegativeKeywords'
      ? { campaignNegativeKeywords: { success: body.campaignNegativeKeywords.map((_: unknown, index: number) => ({ index, campaignNegativeKeywordId: `cn${index}` })), error: [] } }
      : { negativeKeywords: { success: body.negativeKeywords.map((_: unknown, index: number) => ({ index, negativeKeywordId: `ag${index}` })), error: [] } });

    const out = await client.createNegativeKeywords([
      { campaign_id: 'c1', keyword_text: 'free', match_type: 'NEGATIVE_EXACT' },
      { campaign_id: 'c1', ad_group_id: 'g1', keyword_text: 'cheap', match_type: 'NEGATIVE_PHRASE' },
      { campaign_id: 'c2', keyword_text: 'used' },
    ]);

    const campaignCall = calls.find(c => c.path === '/sp/campaignNegativeKeywords')!;
    const adGroupCall  = calls.find(c => c.path === '/sp/negativeKeywords')!;
    expect(campaignCall.contentType).toBe('application/vnd.spCampaignNegativeKeyword.v3+json');
    expect(campaignCall.body.campaignNegativeKeywords).toEqual([
      { campaignId: 'c1', keywordText: 'free', matchType: 'NEGATIVE_EXACT', state: 'ENABLED' },
      { campaignId: 'c2', keywordText: 'used', matchType: 'NEGATIVE_EXACT', state: 'ENABLED' },
    ]);
    expect(adGroupCall.body.negativeKeywords).toEqual([
      { campaignId: 'c1', adGroupId: 'g1', keywordText: 'cheap', matchType: 'NEGATIVE_PHRASE', state: 'ENABLED' },
    ]);
    expect(JSON.stringify(calls)).not.toContain('undefined');

    // Results stay in request order across the two resources.
    expect(out.map(r => r.keywordId)).toEqual(['cn0', 'ag0', 'cn1']);
    expect(out.every(r => r.code === 'SUCCESS')).toBe(true);
  });

  it('makes no request for an empty list', async () => {
    stubPost(() => ({}));
    expect(await client.createNegativeKeywords([])).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

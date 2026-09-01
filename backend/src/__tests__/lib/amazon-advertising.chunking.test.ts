/**
 * Tests for the chunked bulk-update path in AmazonAdvertisingClient.
 *
 * WHY THE CHUNKING EXISTS
 * Amazon rejects an over-sized array with a 400 INVALID_ARGUMENT for the WHOLE
 * request — so one 5,000-keyword update loses all 5,000 changes, not just the
 * excess. `BULK_UPDATE_CHUNK = 100` sits at or below every endpoint's limit
 * (SP v3 allows ≤1000, SB/SD v2 only ≤100), so a single constant is safe
 * everywhere.
 *
 * WHY PER-BATCH ERROR ISOLATION IS THE POINT
 * A batch that throws must NOT abort the remaining batches. Instead every entity
 * in the failed batch gets a synthetic `code: 'ERROR'` carrying the real reason,
 * so the caller still logs those entities as failed while the batches that DID
 * apply are reported normally. Without this, a transient failure on batch 3 of
 * 52 would discard 49 successful batches' worth of results and the audit log
 * would show nothing for any of them.
 *
 * HOW THIS IS DRIVEN
 * `runChunkedUpdate` is private, so it is exercised through the public bulk
 * methods with the instance's own `put` replaced. That keeps the real chunk
 * arithmetic, the real error isolation and the real response normaliser in play
 * — only the HTTP hop is swapped.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

const CHUNK = 100;

/**
 * The runtime shape of an update-response row, kept deliberately wide so a
 * regression that reintroduces `description` is visible rather than a type error.
 *
 * Both fields are declared, but only `details` should ever be populated — see
 * the "one field, honestly declared" block at the bottom.
 */
type UpdateRow = {
  code?: string;
  campaignId?: string;
  keywordId?: string;
  targetId?: string;
  details?: string;
  /** Never set. Present only so the regression guards below can assert its absence. */
  description?: string;
};

const rows = (r: unknown): UpdateRow[] => r as UpdateRow[];

/** Ids Amazon would echo back, in the shape the v3 wrapper uses. */
const successWrapper = (ids: string[], key: 'keywords' | 'targets') => ({
  [key]: { success: ids.map((id) => ({ keywordId: id, targetId: id })), error: [] },
});

let client: AmazonAdvertisingClient;
/**
 * Every batch body the transport was handed, in order.
 *
 * The body shape differs by ad type: SP v3 wraps the items
 * (`{ keywords: [...] }` / `{ targets: [...] }`), while SB and SD v2 send a BARE
 * ARRAY. `itemsOf` below normalises both so the chunk assertions can be shared.
 */
let batches: unknown[];

/** The items in a batch body, whichever request shape it uses. */
const itemsOf = (body: unknown): Array<Record<string, unknown>> => {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  const w = body as Record<string, unknown>;
  return (w?.['keywords'] ?? w?.['targets'] ?? w?.['targetingClauses'] ?? []) as Array<
    Record<string, unknown>
  >;
};

const idsOf = (body: unknown): string[] =>
  itemsOf(body).map((i) => String(i['keywordId'] ?? i['targetId']));

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  batches = [];
});

/**
 * Replace the HTTP hop. `put` receives the already-chunked body, so recording it
 * is how the chunk boundaries are observed.
 */
const stubPut = (
  respond: (body: unknown) => unknown = (body) => {
    const items = itemsOf(body);
    const isKeyword = items.some((i) => i['keywordId'] !== undefined);
    return successWrapper(idsOf(body), isKeyword ? 'keywords' : 'targets');
  },
) => {
  const put = vi.fn(async (_path: string, body: unknown) => {
    batches.push(body);
    return respond(body);
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (client as any).put = put;
  return put;
};

const keywordUpdates = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ keywordId: String(from + i), bid: 1.5 }));

const batchSizes = () => batches.map((b) => itemsOf(b).length);

describe('chunk arithmetic', () => {
  it('sends a sub-chunk update as ONE request', async () => {
    const put = stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(50));

    expect(put).toHaveBeenCalledOnce();
    expect(batchSizes()).toEqual([50]);
  });

  it('sends exactly 100 as ONE request — no off-by-one split', async () => {
    const put = stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(CHUNK));

    expect(put).toHaveBeenCalledOnce();
    expect(batchSizes()).toEqual([100]);
  });

  it('splits 101 into 100 + 1', async () => {
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(CHUNK + 1));
    expect(batchSizes()).toEqual([100, 1]);
  });

  it('splits 250 into 100 + 100 + 50', async () => {
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(250));
    expect(batchSizes()).toEqual([100, 100, 50]);
  });

  it('an exact multiple produces no trailing empty batch', async () => {
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(300));
    expect(batchSizes()).toEqual([100, 100, 100]);
  });

  it('the real failing account size (5,102 keywords) becomes 52 batches', async () => {
    // The account size that exposed the original 400 INVALID_ARGUMENT.
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(5_102));

    expect(batches).toHaveLength(52);
    expect(batchSizes().slice(0, 51)).toEqual(Array(51).fill(100));
    expect(batchSizes().at(-1)).toBe(2);
  });

  it('NO batch ever exceeds the 100-item cap', async () => {
    // The invariant Amazon actually enforces.
    for (const n of [1, 99, 100, 101, 250, 1_000, 5_102]) {
      batches = [];
      stubPut();
      await client.bulkUpdateKeywordBids(keywordUpdates(n));
      for (const size of batchSizes()) {
        expect(size, `n=${n}`).toBeLessThanOrEqual(CHUNK);
      }
    }
  });

  it('an EMPTY update list makes no request at all', async () => {
    const put = stubPut();
    const result = await client.bulkUpdateKeywordBids([]);

    expect(put).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it('every entity is sent exactly once, in order, with nothing lost or duplicated', async () => {
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(250));

    const sent = batches.flatMap((b) => itemsOf(b).map((k) => String(k['keywordId'])));
    expect(sent).toHaveLength(250);
    expect(new Set(sent).size).toBe(250);
    expect(sent).toEqual(keywordUpdates(250).map((u) => u.keywordId));
  });

  it('carries the bid through to each batch payload', async () => {
    stubPut();
    await client.bulkUpdateKeywordBids([{ keywordId: '1', bid: 2.75 }]);
    expect(itemsOf(batches[0])[0]!['bid']).toBe(2.75);
  });

  it('SP v3 WRAPS the batch, while SB and SD v2 send a BARE ARRAY', async () => {
    // A real contract difference between the endpoints, and the reason the
    // chunker takes a per-method payload builder rather than wrapping centrally.
    // Sending the wrong shape is a 400 for the whole batch.
    stubPut();
    await client.bulkUpdateKeywordBids(keywordUpdates(1));
    expect(Array.isArray(batches[0])).toBe(false);
    expect((batches[0] as Record<string, unknown>)['keywords']).toBeDefined();

    batches = [];
    stubPut();
    await client.bulkUpdateSbKeywordBids([{ keywordId: '1', bid: 1 }]);
    expect(Array.isArray(batches[0])).toBe(true);

    batches = [];
    stubPut();
    await client.bulkUpdateSdTargetBids([{ targetId: '1', bid: 1 }]);
    expect(Array.isArray(batches[0])).toBe(true);
  });
});

describe('per-batch error isolation', () => {
  it('a failing batch does NOT abort the remaining batches', async () => {
    // The property that keeps 49 good batches from being discarded because of
    // one transient failure.
    let call = 0;
    const put = stubPut((body) => {
      call += 1;
      if (call === 2) throw new Error('429 Too Many Requests');
      return successWrapper(idsOf(body), 'keywords');
    });

    const result = await client.bulkUpdateKeywordBids(keywordUpdates(250));

    expect(put).toHaveBeenCalledTimes(3);
    expect(result).toHaveLength(250);
  });

  it('gives every entity in a failed batch a synthetic ERROR carrying the real reason', async () => {
    stubPut((body) => {
      const ids = idsOf(body);
      if (ids.includes('101')) throw new Error('400 INVALID_ARGUMENT: bid below minimum');
      return successWrapper(ids, 'keywords');
    });

    const failed = rows(await client.bulkUpdateKeywordBids(keywordUpdates(150))).filter(
      (r) => r.code === 'ERROR',
    );

    expect(failed).toHaveLength(50);
    for (const row of failed) {
      expect(row.details).toBe('400 INVALID_ARGUMENT: bid below minimum');
    }
  });

  it('keys the synthetic error on campaignId — what buildResultMap coalesces on', () => {
    // buildResultMap reads `keywordId ?? targetId ?? campaignId`, so putting the
    // id in campaignId makes the synthetic row resolvable for keywords, targets
    // and campaigns alike.
    return (async () => {
      stubPut(() => {
        throw new Error('boom');
      });
      const result = await client.bulkUpdateKeywordBids(keywordUpdates(3));

      expect(result).toHaveLength(3);
      expect(result.map((r) => r.campaignId)).toEqual(['1', '2', '3']);
    })();
  });

  it('the synthetic rows flow through buildResultMap as failures with the reason intact', async () => {
    // End-to-end: the client's error shape must be readable by the worker's
    // result map, or a failed batch would silently log nothing.
    const { buildResultMap } = await import('../../workers/rule-evaluation.worker.js');

    stubPut(() => {
      throw new Error('429 Too Many Requests');
    });
    const result = await client.bulkUpdateKeywordBids(keywordUpdates(2));
    const map = buildResultMap(result as never);

    expect(map.get('1')).toEqual({ ok: false, reason: '429 Too Many Requests' });
    expect(map.get('2')).toEqual({ ok: false, reason: '429 Too Many Requests' });
  });

  it('a mixed run reports successes and failures distinguishably', async () => {
    stubPut((body) => {
      const ids = idsOf(body);
      if (ids.includes('1')) throw new Error('first batch failed');
      return successWrapper(ids, 'keywords');
    });

    const { buildResultMap } = await import('../../workers/rule-evaluation.worker.js');
    const map = buildResultMap((await client.bulkUpdateKeywordBids(keywordUpdates(200))) as never);

    expect(map.get('1')?.ok).toBe(false);
    expect(map.get('100')?.ok).toBe(false);
    expect(map.get('101')?.ok).toBe(true);
    expect(map.get('200')?.ok).toBe(true);
  });

  it('EVERY batch failing still resolves rather than rejecting', async () => {
    // The caller has no try/catch around this; a rejection would lose the whole
    // run's bookkeeping.
    stubPut(() => {
      throw new Error('total outage');
    });

    const result = await client.bulkUpdateKeywordBids(keywordUpdates(250));
    expect(result).toHaveLength(250);
    expect(result.every((r) => r.code === 'ERROR')).toBe(true);
  });

  it('stringifies a non-Error rejection into the reason', async () => {
    stubPut(() => {
      throw 'a bare string';
    });
    const result = rows(await client.bulkUpdateKeywordBids(keywordUpdates(1)));
    expect(result[0]!.details).toBe('a bare string');
  });

  it('preserves output ORDER across a partial failure', async () => {
    // The caller zips this against its own pending list in places, so a
    // reordered result would attribute a failure to the wrong entity.
    stubPut((body) => {
      const ids = idsOf(body);
      if (ids.includes('101')) throw new Error('middle batch failed');
      return successWrapper(ids, 'keywords');
    });

    const result = await client.bulkUpdateKeywordBids(keywordUpdates(250));
    expect(result.map((r) => r.campaignId ?? r.keywordId)).toEqual(
      keywordUpdates(250).map((u) => u.keywordId),
    );
  });

  it('logs the failing batch INDEX and size, so the gap is diagnosable', async () => {
    const { logger } = await import('../../utils/logger.js');
    vi.mocked(logger.warn).mockClear();

    let call = 0;
    stubPut((body) => {
      call += 1;
      if (call === 2) throw new Error('boom');
      return successWrapper(idsOf(body), 'keywords');
    });

    await client.bulkUpdateKeywordBids(keywordUpdates(250));

    const logged = vi.mocked(logger.warn).mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('batch 1');       // zero-based index of the second batch
    expect(logged).toContain('100 items');
    expect(logged).toContain('boom');
  });
});

describe('the same chunking applies across every bulk method', () => {
  const cases: Array<[string, (n: number) => Promise<unknown>]> = [
    ['bulkUpdateKeywordBids', (n) => client.bulkUpdateKeywordBids(keywordUpdates(n))],
    [
      'bulkUpdateKeywordStates',
      (n) =>
        client.bulkUpdateKeywordStates(
          Array.from({ length: n }, (_, i) => ({ keywordId: String(i + 1), state: 'PAUSED' })),
        ),
    ],
    [
      'bulkUpdateSpTargetBids',
      (n) =>
        client.bulkUpdateSpTargetBids(
          Array.from({ length: n }, (_, i) => ({ targetId: String(i + 1), bid: 1.5 })),
        ),
    ],
    [
      'bulkUpdateSpTargetStates',
      (n) =>
        client.bulkUpdateSpTargetStates(
          Array.from({ length: n }, (_, i) => ({ targetId: String(i + 1), state: 'PAUSED' })),
        ),
    ],
    [
      'bulkUpdateSbKeywordBids',
      (n) =>
        client.bulkUpdateSbKeywordBids(
          Array.from({ length: n }, (_, i) => ({ keywordId: String(i + 1), bid: 1.5 })),
        ),
    ],
    [
      'bulkUpdateSdTargetBids',
      (n) =>
        client.bulkUpdateSdTargetBids(
          Array.from({ length: n }, (_, i) => ({ targetId: String(i + 1), bid: 1.5 })),
        ),
    ],
  ];

  it.each(cases)('%s splits 250 into 100 + 100 + 50', async (_name, run) => {
    stubPut();
    await run(250);
    expect(batchSizes()).toEqual([100, 100, 50]);
  });

  it.each(cases)('%s isolates a failing batch instead of aborting', async (_name, run) => {
    let call = 0;
    const put = stubPut((body) => {
      call += 1;
      if (call === 1) throw new Error('boom');
      const isKeyword = itemsOf(body).some((i) => i['keywordId'] !== undefined);
      return successWrapper(idsOf(body), isKeyword ? 'keywords' : 'targets');
    });

    const result = (await run(250)) as Array<{ code?: string }>;

    expect(put).toHaveBeenCalledTimes(3);
    expect(result.filter((r) => r.code === 'ERROR')).toHaveLength(100);
  });

  it.each(cases)('%s makes no request for an empty list', async (_name, run) => {
    const put = stubPut();
    await run(0);
    expect(put).not.toHaveBeenCalled();
  });

  it('SB and SD respect the SAME 100 cap as SP, which is the tighter limit', async () => {
    // SP v3 allows up to 1000, but SB/SD v2 only 100. A single constant at 100
    // is what makes one chunker safe for all of them — raising it for SP alone
    // would break SB/SD.
    for (const run of [
      () => client.bulkUpdateSbKeywordBids(Array.from({ length: 150 }, (_, i) => ({ keywordId: String(i + 1), bid: 1 }))),
      () => client.bulkUpdateSdTargetBids(Array.from({ length: 150 }, (_, i) => ({ targetId: String(i + 1), bid: 1 }))),
    ]) {
      batches = [];
      stubPut();
      await run();
      expect(Math.max(...batchSizes())).toBeLessThanOrEqual(CHUNK);
    }
  });
});

describe('response normalisation through the chunker', () => {
  it('flattens the v3 success wrapper into SUCCESS rows', async () => {
    stubPut();
    const result = await client.bulkUpdateKeywordBids(keywordUpdates(3));

    expect(result).toHaveLength(3);
    expect(result.every((r) => r.code === 'SUCCESS')).toBe(true);
  });

  it('surfaces Amazon-reported per-entity errors alongside successes', async () => {
    // Amazon can accept 99 of 100 and reject one; both arrive in the same
    // wrapper and must both reach the caller.
    stubPut(() => ({
      keywords: {
        success: [{ keywordId: '1' }, { keywordId: '2' }],
        error: [{ keywordId: '3', code: 'INVALID_ARGUMENT', details: 'bid below minimum' }],
      },
    }));

    const result = rows(await client.bulkUpdateKeywordBids(keywordUpdates(3)));
    expect(result).toHaveLength(3);
    expect(result.filter((r) => r.code === 'SUCCESS')).toHaveLength(2);
    expect(result.find((r) => r.code === 'INVALID_ARGUMENT')?.details).toBe('bid below minimum');
  });

  it('CONCATENATES results across batches rather than keeping only the last', async () => {
    stubPut();
    const result = await client.bulkUpdateKeywordBids(keywordUpdates(250));
    expect(result).toHaveLength(250);
  });

  it('a bare array response is passed through unchanged', async () => {
    stubPut(() => [{ code: 'SUCCESS', keywordId: '1' }]);
    const result = await client.bulkUpdateKeywordBids(keywordUpdates(1));
    expect(result).toEqual([{ code: 'SUCCESS', keywordId: '1' }]);
  });

  it('an unrecognised response shape yields NO rows for that batch, not a throw', async () => {
    // Degrades to "nothing reported" rather than crashing the run. The caller
    // then has no result for those entities — which its own result-map lookup
    // treats as unapplied.
    stubPut(() => ({ unexpected: 'shape' }));
    const result = await client.bulkUpdateKeywordBids(keywordUpdates(150));
    expect(result).toEqual([]);
  });

  it('an unrecognised shape on ONE batch does not lose the others', async () => {
    let call = 0;
    stubPut((body) => {
      call += 1;
      if (call === 1) return { unexpected: 'shape' };
      return successWrapper(idsOf(body), 'keywords');
    });

    const result = await client.bulkUpdateKeywordBids(keywordUpdates(250));
    // First batch contributed nothing; the other two contributed 150.
    expect(result).toHaveLength(150);
  });
});

describe('one field, honestly declared (regression guard for the details/description fix)', () => {
  /**
   * `AdApiUpdateResponse` declares `details`, and the whole client now emits
   * exactly that — the update path was previously writing `description` behind an
   * `as AdApiUpdateResponse` cast, so a reader that trusted the declared type saw
   * undefined for every row and Amazon's human-readable reason was replaced by
   * the bare code.
   *
   * The tests below fail if `description` is ever reintroduced.
   */
  it('a synthetic per-batch error carries the reason in `details`', async () => {
    stubPut(() => {
      throw new Error('429 Too Many Requests');
    });
    const [row] = rows(await client.bulkUpdateKeywordBids(keywordUpdates(1)));

    expect(row!.details).toBe('429 Too Many Requests');
    expect(row!.description).toBeUndefined();
  });

  it('an Amazon-reported per-entity error carries its reason in `details`', async () => {
    // normalizeUpdateResponse reads Amazon's own `details` and must pass it
    // through under the same name rather than renaming it.
    stubPut(() => ({
      keywords: {
        success: [],
        error: [{ keywordId: '1', code: 'INVALID_ARGUMENT', details: 'bid below minimum' }],
      },
    }));
    const [row] = rows(await client.bulkUpdateKeywordBids(keywordUpdates(1)));

    expect(row!.details).toBe('bid below minimum');
    expect(row!.description).toBeUndefined();
  });

  it('NO row anywhere in a mixed run carries a `description`', async () => {
    // The broad sweep: successes, Amazon errors and synthetic batch errors all
    // in one run, asserting the field is gone from every path.
    let call = 0;
    stubPut((body) => {
      call += 1;
      if (call === 2) throw new Error('batch blew up');
      if (call === 3) {
        return {
          keywords: {
            success: [{ keywordId: '201' }],
            error: [{ keywordId: '202', code: 'INVALID_ARGUMENT', details: 'too low' }],
          },
        };
      }
      return successWrapper(idsOf(body), 'keywords');
    });

    const result = rows(await client.bulkUpdateKeywordBids(keywordUpdates(250)));
    expect(result.length).toBeGreaterThan(0);
    for (const row of result) {
      expect(row.description, JSON.stringify(row)).toBeUndefined();
    }
  });

  it('the rule-evaluation worker reads the same field, so bid rules log the real reason', async () => {
    // buildResultMap's local BidResp type now declares `details` too. This is
    // the end-to-end link: client writes it, worker reads it, audit log shows it.
    const { buildResultMap } = await import('../../workers/rule-evaluation.worker.js');

    stubPut(() => {
      throw new Error('the real reason');
    });
    const map = buildResultMap((await client.bulkUpdateKeywordBids(keywordUpdates(1))) as never);

    expect(map.get('1')).toEqual({ ok: false, reason: 'the real reason' });
  });

  it('a `.details ?? .code` reader now gets the REASON, not the code', async () => {
    // What advertising.service.ts:1923 does. Before the fix `details` was always
    // undefined here, so the operator saw 'ERROR' instead of the Amazon message.
    stubPut(() => {
      throw new Error('429 Too Many Requests');
    });
    const [row] = rows(await client.bulkUpdateKeywordBids(keywordUpdates(1)));

    const surfaced = row!.details ?? row!.code ?? 'Amazon rejected the update';
    expect(surfaced).toBe('429 Too Many Requests');
  });

  it('the create path already used `details`, and still does', async () => {
    // normalizeCreateResponse was correct all along; the update path has now been
    // brought into line with it rather than the other way round.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (client as any).post = vi.fn(async () => ({
      keywords: { success: [], error: [{ index: 0, code: 'DUPLICATE_VALUE', details: 'already exists' }] },
    }));

    const [row] = rows(
      await client.createKeywords([
        { campaignId: '1', adGroupId: '2', keywordText: 'shoes', matchType: 'EXACT', bid: 1 } as never,
      ]),
    );
    expect(row!.details).toBe('already exists');
    expect(row!.description).toBeUndefined();
  });
});

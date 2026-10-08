/**
 * Tests for deleteNegativeTargeting — the orchestration between Amazon and our database.
 *
 * WHY THE ORDER IS THE WHOLE FEATURE
 * A negative removed only from our database would still be blocking impressions on Amazon,
 * while disappearing from the only screen that could remove it. So Amazon is asked first and
 * a row is soft-deleted ONLY for an id Amazon confirmed. Everything below exists to pin that
 * one property under partial failure, because partial failure is the normal case: Amazon
 * answers each id independently inside a single 200.
 *
 * WHY THE GROUPING MATTERS
 * Amazon exposes campaign-level and ad-group-level negatives, and keywords and product
 * targets, as four separate endpoints. A selection routinely spans several of them, so the
 * service splits the ids by (entity, level) and issues one call per bucket. Sending an
 * ad-group keyword id to the campaign endpoint does not error usefully — it reports
 * not-found, which this code (correctly) treats as "already gone" and would soft-delete a
 * negative that is still live. Hence the explicit routing assertions.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleteNegatives = vi.fn();
const deleteSbNegativeKeywords = vi.fn();
/** Every profile id a client was constructed with, in order. */
const clientProfiles: Array<string | undefined> = [];

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: '1', db_name: 'esf_db_test' })) },
}));

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: class {
    constructor(_db: string, _marketplace: string, profileId?: string) {
      clientProfiles.push(profileId);
    }
    deleteNegatives = deleteNegatives;
    deleteSbNegativeKeywords = deleteSbNegativeKeywords;
  },
}));

vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: {
    getNegativesByIds: vi.fn(),
    softDeleteNegativesByIds: vi.fn(async () => 0),
    revertNegativeHarvestLogs: vi.fn(async () => undefined),
  },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');

const repo = advertisingRepository as unknown as {
  getNegativesByIds: ReturnType<typeof vi.fn>;
  softDeleteNegativesByIds: ReturnType<typeof vi.fn>;
  revertNegativeHarvestLogs: ReturnType<typeof vi.fn>;
};

/** A stored negative as getNegativesByIds returns it. */
const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 'k-1', row_id: 1, entity: 'keyword', level: 'AD_GROUP',
  amazon_id: 'A1', value: 'cheap', campaign_id: 'c1', ad_group_id: 'g1',
  match_type: 'NEGATIVE_EXACT', profile_id: 'p1', ...over,
});

const allOk = (ids: string[]) => new Map(ids.map(id => [id, { ok: true }]));

const call = (ids: string[], extra: Record<string, unknown> = {}) =>
  advertisingService.deleteNegativeTargeting('1', {
    marketplace_id: 'ATVPDKIKX0DER', ids, ...extra,
  } as never) as unknown as Promise<Record<string, any>>;

beforeEach(() => {
  vi.clearAllMocks();
  clientProfiles.length = 0;
  repo.softDeleteNegativesByIds.mockResolvedValue(0);
  repo.revertNegativeHarvestLogs.mockResolvedValue(undefined);
});

describe('deleteNegativeTargeting — Amazon first, database second', () => {
  it('soft-deletes only the ids Amazon confirmed', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'A1' }),
      row({ id: 'k-2', row_id: 2, amazon_id: 'A2', value: 'free' }),
    ]);
    deleteNegatives.mockResolvedValue(new Map([
      ['A1', { ok: true }],
      ['A2', { ok: false, code: 'INVALID_ARGUMENT', details: 'nope' }],
    ]));

    const result = await call(['k-1', 'k-2']);

    // Row 2 stays listed so the user can retry — it is still live on Amazon.
    expect(repo.softDeleteNegativesByIds).toHaveBeenCalledWith('esf_db_test', 'keyword', [1]);
    expect(result.affected_count).toBe(1);
    expect(result.failed_count).toBe(1);
    expect(result.actions.find((a: any) => a.entity_id === 'free').error).toContain('INVALID_ARGUMENT');
  });

  it('touches nothing locally when Amazon rejects every id', async () => {
    repo.getNegativesByIds.mockResolvedValue([row()]);
    deleteNegatives.mockResolvedValue(new Map([['A1', { ok: false, details: 'rate limited' }]]));

    const result = await call(['k-1']);

    expect(repo.softDeleteNegativesByIds).not.toHaveBeenCalled();
    expect(repo.revertNegativeHarvestLogs).not.toHaveBeenCalled();
    expect(result.status).toBe('failed');
  });

  it('fails every id in a group when the Amazon call itself throws', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'A1' }),
      row({ id: 'k-2', row_id: 2, amazon_id: 'A2' }),
    ]);
    deleteNegatives.mockRejectedValue(new Error('token refresh failed'));

    const result = await call(['k-1', 'k-2']);

    expect(result.failed_count).toBe(2);
    expect(repo.softDeleteNegativesByIds).not.toHaveBeenCalled();
    expect(result.actions[0].error).toContain('token refresh failed');
  });
});

describe('deleteNegativeTargeting — routing across the four Amazon resources', () => {
  it('splits a mixed selection into one call per (entity, level) pair', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'A1', entity: 'keyword', level: 'AD_GROUP' }),
      row({ id: 'k-2', row_id: 2, amazon_id: 'A2', entity: 'keyword', level: 'CAMPAIGN' }),
      row({ id: 't-3', row_id: 3, amazon_id: 'A3', entity: 'target', level: 'AD_GROUP' }),
      row({ id: 't-4', row_id: 4, amazon_id: 'A4', entity: 'target', level: 'CAMPAIGN' }),
    ]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1', 'k-2', 't-3', 't-4']);

    expect(deleteNegatives.mock.calls).toEqual([
      ['SP_AD_GROUP_KEYWORD', ['A1']],
      ['SP_CAMPAIGN_KEYWORD', ['A2']],
      ['SP_AD_GROUP_TARGET', ['A3']],
      ['SP_CAMPAIGN_TARGET', ['A4']],
    ]);
  });

  it('soft-deletes each entity against its own table', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'A1', entity: 'keyword' }),
      row({ id: 't-9', row_id: 9, amazon_id: 'A9', entity: 'target', value: 'B00X' }),
    ]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1', 't-9']);

    expect(repo.softDeleteNegativesByIds).toHaveBeenCalledWith('esf_db_test', 'keyword', [1]);
    expect(repo.softDeleteNegativesByIds).toHaveBeenCalledWith('esf_db_test', 'target', [9]);
  });

  it('issues each row under the Advertising profile that owns it', async () => {
    // A marketplace can hold several profiles. A delete sent under the wrong one returns
    // NOT_FOUND, which the client reads as "already gone" — so the row would be soft-deleted
    // here while the negative stayed live on Amazon. Scoping by profile is what prevents that.
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'A1', profile_id: 'p1' }),
      row({ id: 'k-2', row_id: 2, amazon_id: 'A2', profile_id: 'p2' }),
    ]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1', 'k-2']);

    expect(clientProfiles).toEqual(['p1', 'p2']);
    expect(deleteNegatives.mock.calls.map(c => c[1])).toEqual([['A1'], ['A2']]);
  });

  it('falls back to the marketplace default credential for rows synced before profile_id existed', async () => {
    repo.getNegativesByIds.mockResolvedValue([row({ profile_id: null })]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1']);

    expect(clientProfiles).toEqual([undefined]);
  });

  it('batches a group into a single Amazon call rather than one per id', async () => {
    repo.getNegativesByIds.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => row({ id: `k-${i}`, row_id: i, amazon_id: `A${i}` })),
    );
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-0', 'k-1', 'k-2', 'k-3', 'k-4']);

    expect(deleteNegatives).toHaveBeenCalledTimes(1);
    expect(deleteNegatives.mock.calls[0]![1]).toHaveLength(5);
  });
});

describe('deleteNegativeTargeting — input handling', () => {
  it('reports an unresolvable id without blocking the rest of the batch', async () => {
    // A stale id from a tab left open must not cost the user the other 49 deletions.
    repo.getNegativesByIds.mockResolvedValue([row()]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    const result = await call(['k-1', 'k-999']);

    expect(result.affected_count).toBe(1);
    expect(result.failed_count).toBe(1);
    expect(result.actions.find((a: any) => a.entity_id === 'k-999').error).toMatch(/Not found/i);
  });

  it('deduplicates ids so one row is never deleted twice in a request', async () => {
    repo.getNegativesByIds.mockResolvedValue([row()]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1', 'k-1', 'k-1']);

    expect(repo.getNegativesByIds).toHaveBeenCalledWith('esf_db_test', 'ATVPDKIKX0DER', ['k-1']);
  });

  it('rejects an empty id list', async () => {
    await expect(call([])).rejects.toThrow(/ids\[\] is required/);
  });

  it('rejects a batch over the per-request cap', async () => {
    await expect(call(Array.from({ length: 1001 }, (_, i) => `k-${i}`))).rejects.toThrow(/at most 1000/);
  });

  it('rejects a missing marketplace', async () => {
    await expect(
      advertisingService.deleteNegativeTargeting('1', { ids: ['k-1'] } as never),
    ).rejects.toThrow(/marketplace_id is required/);
  });
});

describe('deleteNegativeTargeting — dry run', () => {
  it('previews without calling Amazon or writing anything', async () => {
    repo.getNegativesByIds.mockResolvedValue([row()]);

    const result = await call(['k-1'], { dry_run: true });

    expect(deleteNegatives).not.toHaveBeenCalled();
    expect(repo.softDeleteNegativesByIds).not.toHaveBeenCalled();
    expect(result.mode).toBe('dry_run');
    expect(result.actions[0].status).toBe('preview');
  });
});

describe('deleteNegativeTargeting — harvest-table dedupe release', () => {
  it('releases the "already negated" lock for deleted keywords', async () => {
    // getHarvestedTermsInfo greys out a term that has been negated before. Without this the
    // user could remove a negative and then never re-apply it — the harvest table would keep
    // refusing the term forever.
    repo.getNegativesByIds.mockResolvedValue([row({ value: 'cheap', campaign_id: 'c1' })]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['k-1']);

    expect(repo.revertNegativeHarvestLogs).toHaveBeenCalledWith(
      'esf_db_test', 'ATVPDKIKX0DER', [{ keyword_text: 'cheap', campaign_id: 'c1' }],
    );
  });

  it('does not touch the harvest log for product targets — they were never harvested terms', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 't-1', row_id: 1, entity: 'target', value: 'B00X', match_type: null }),
    ]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));

    await call(['t-1']);

    expect(repo.revertNegativeHarvestLogs).toHaveBeenCalledWith('esf_db_test', 'ATVPDKIKX0DER', []);
  });
});

describe('deleteNegativeTargeting — Sponsored Brands', () => {
  it('sends an SB keyword to the SB endpoint and an SP one to the SP endpoint', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-1', row_id: 1, amazon_id: 'SP1', advertising_type: 'SPONSORED_PRODUCTS' }),
      row({ id: 'k-2', row_id: 2, amazon_id: 'SB1', advertising_type: 'SPONSORED_BRANDS', value: 'free' }),
    ]);
    deleteNegatives.mockImplementation(async (_r: string, ids: string[]) => allOk(ids));
    deleteSbNegativeKeywords.mockImplementation(async (ids: string[]) => allOk(ids));

    await call(['k-1', 'k-2']);

    expect(deleteNegatives).toHaveBeenCalledWith('SP_AD_GROUP_KEYWORD', ['SP1']);
    expect(deleteSbNegativeKeywords).toHaveBeenCalledWith(['SB1']);
    expect(repo.softDeleteNegativesByIds).toHaveBeenCalledWith('esf_db_test', 'keyword', [1, 2]);
  });

  it('keeps an SB row Amazon did not confirm', async () => {
    repo.getNegativesByIds.mockResolvedValue([
      row({ id: 'k-2', row_id: 2, amazon_id: 'SB1', advertising_type: 'SPONSORED_BRANDS' }),
    ]);
    deleteSbNegativeKeywords.mockResolvedValue(new Map([['SB1', { ok: false, code: 'ERROR' }]]));

    const out = await call(['k-2']);

    const kwCall = repo.softDeleteNegativesByIds.mock.calls.find(c => c[1] === 'keyword');
    expect(kwCall?.[2] ?? []).toEqual([]);
    expect(JSON.stringify(out)).toContain('ERROR');
  });
});

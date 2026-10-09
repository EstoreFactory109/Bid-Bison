/**
 * The Keyword Harvesting page's create endpoints route ASIN search terms to product targets.
 *
 *  - Harvest: an ASIN item goes to createSpAsinTargets (never createKeywords), once per
 *    ad group + ASIN however many match types were picked; results stay in request order.
 *  - Negate: an SP ASIN item goes to createSpNegativeAsinTargets; it is logged with match type
 *    ASIN_SAME_AS and lands on Manage negatives as a negative TARGET row.
 *  - bid-sync's targeting-clause mirror only replaces after a listing that completed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createKeywords = vi.fn();
const createSpAsinTargets = vi.fn();
const createNegativeKeywords = vi.fn();
const createSBNegativeKeywords = vi.fn();
const createSpNegativeAsinTargets = vi.fn();

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({
    createKeywords, createSpAsinTargets, createNegativeKeywords, createSBNegativeKeywords, createSpNegativeAsinTargets,
  })),
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { logHarvestedKeywords: vi.fn(), upsertNegatives: vi.fn() },
}));

const { advertisingService, createKeywordsOrAsinTargets } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { userRepository } = await import('../../repositories/user.repository.js');
const { productTargetEntityRepository } = await import('../../repositories/product-target-entity.repository.js');
const { mirrorSpTargets } = await import('../../workers/bid-sync.worker.js');

const repo = advertisingRepository as unknown as {
  logHarvestedKeywords: ReturnType<typeof vi.fn>;
  upsertNegatives: ReturnType<typeof vi.fn>;
};

const MKT = 'ATVPDKIKX0DER';
const kw = (t: string, match_type: 'EXACT' | 'PHRASE' | 'BROAD' = 'EXACT', ad_group_id = 'ag1') =>
  ({ campaign_id: 'c1', ad_group_id, keyword_text: t, match_type, bid: 0.6 });

beforeEach(() => {
  vi.mocked(userRepository.findById).mockResolvedValue({ id: 1, db_name: 'esf_db_test' } as never);
  repo.logHarvestedKeywords.mockResolvedValue(undefined);
  repo.upsertNegatives.mockResolvedValue(0);
});

describe('createKeywordsOrAsinTargets', () => {
  it('leaves an all-keyword request exactly as before', async () => {
    createKeywords.mockResolvedValue([{ code: 'SUCCESS' }]);
    const client = { createKeywords, createSpAsinTargets };
    await createKeywordsOrAsinTargets(client as never, [kw('dog bed')]);
    expect(createKeywords).toHaveBeenCalledWith([kw('dog bed')]);
    expect(createSpAsinTargets).not.toHaveBeenCalled();
  });

  it('routes ASINs to product targets, once per ad group, and keeps request order', async () => {
    createKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'k1' }]);
    createSpAsinTargets.mockResolvedValue([
      { code: 'SUCCESS', targetId: 't1' },
      { code: 'INVALID_ARGUMENT', details: 'nope' },
    ]);
    const client = { createKeywords, createSpAsinTargets };
    const res = await createKeywordsOrAsinTargets(client as never, [
      kw('b0abcdef12', 'EXACT'), kw('dog bed'), kw('B0ABCDEF12', 'PHRASE'), kw('b0zzzzzzz9', 'EXACT', 'ag2'),
    ]);

    expect(createKeywords).toHaveBeenCalledWith([kw('dog bed')]);
    expect(createSpAsinTargets).toHaveBeenCalledWith([
      { campaign_id: 'c1', ad_group_id: 'ag1', asin: 'B0ABCDEF12', bid: 0.6, state: 'ENABLED' },
      { campaign_id: 'c1', ad_group_id: 'ag2', asin: 'B0ZZZZZZZ9', bid: 0.6, state: 'ENABLED' },
    ]);
    expect(res.map((r) => r?.code)).toEqual(['SUCCESS', 'SUCCESS', 'SUCCESS', 'INVALID_ARGUMENT']);
    expect(res[0]?.targetId).toBe('t1');
    expect(res[1]?.keywordId).toBe('k1');
  });
});

describe('createKeywords (harvest tab) with an ASIN term', () => {
  it('logs the harvested ASIN once, as a product target', async () => {
    createSpAsinTargets.mockResolvedValue([{ code: 'SUCCESS', targetId: 't1' }]);
    await advertisingService.createKeywords('1', {
      marketplace_id: MKT, keywords: [kw('b0abcdef12', 'EXACT'), kw('b0abcdef12', 'BROAD')],
    } as never);
    expect(createKeywords).not.toHaveBeenCalled();
    const rows = repo.logHarvestedKeywords.mock.calls[0]?.[1] as Array<{ keyword_text: string; match_type: string }>;
    expect(rows).toEqual([expect.objectContaining({ keyword_text: 'B0ABCDEF12', match_type: 'ASIN_SAME_AS' })]);
  });

  it('marks a rejected ASIN as failed, by the text the page sent', async () => {
    createSpAsinTargets.mockResolvedValue([{ code: 'INVALID_ARGUMENT', details: 'keyword ad group' }]);
    const out = await advertisingService.createKeywords('1', {
      marketplace_id: MKT, keywords: [kw('b0abcdef12')],
    } as never) as unknown as { actions: Array<{ entity_id: string; status: string; error?: string }> };
    const failed = out.actions.filter((a) => a.status === 'failed');
    expect(failed.map((a) => a.entity_id)).toEqual(['b0abcdef12']);
    expect(repo.logHarvestedKeywords.mock.calls[0]?.[1]).toEqual([]);
  });
});

describe('createNegativeKeywords (negative tab) with an ASIN term', () => {
  const neg = (t: string, extra: Record<string, unknown> = {}) =>
    ({ campaign_id: 'c1', ad_group_id: 'ag1', keyword_text: t, match_type: 'NEGATIVE_EXACT' as const, ...extra });

  it('creates a negative product target, not a negative keyword', async () => {
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'nk1' }]);
    createSpNegativeAsinTargets.mockResolvedValue([{ code: 'SUCCESS', targetId: 'nt1' }]);
    await advertisingService.createNegativeKeywords('1', {
      marketplace_id: MKT, negative_keywords: [neg('b0abcdef12'), neg('cheap junk')],
    } as never);

    expect(createSpNegativeAsinTargets).toHaveBeenCalledWith([{ campaign_id: 'c1', ad_group_id: 'ag1', asin: 'B0ABCDEF12' }]);
    expect(createNegativeKeywords).toHaveBeenCalledWith([expect.objectContaining({ keyword_text: 'cheap junk' })]);

    const logged = repo.logHarvestedKeywords.mock.calls[0]?.[1] as Array<{ keyword_text: string; match_type: string; is_negative: boolean }>;
    expect(logged).toContainEqual(expect.objectContaining({ keyword_text: 'B0ABCDEF12', match_type: 'ASIN_SAME_AS', is_negative: true }));

    const rows = repo.upsertNegatives.mock.calls[0]?.[3] as Array<Record<string, unknown>>;
    expect(rows).toContainEqual(expect.objectContaining({
      amazon_id: 'nt1', entity: 'target', expression_type: 'ASIN_SAME_AS', expression_value: 'B0ABCDEF12',
    }));
    expect(rows).toContainEqual(expect.objectContaining({ amazon_id: 'nk1', entity: 'keyword' }));
  });

  it('refuses a Sponsored Brands ASIN negative instead of creating a useless negative keyword', async () => {
    const out = await advertisingService.createNegativeKeywords('1', {
      marketplace_id: MKT, negative_keywords: [neg('b0abcdef12', { advertising_type: 'SPONSORED_BRANDS' })],
    } as never) as unknown as { actions: Array<{ status: string }> };
    expect(createSBNegativeKeywords).not.toHaveBeenCalled();
    expect(createSpNegativeAsinTargets).not.toHaveBeenCalled();
    expect(out.actions[0]!.status).toBe('failed');
  });
});

describe('bid-sync mirrorSpTargets', () => {
  it('replaces the mirror with a completed listing', async () => {
    const replace = vi.spyOn(productTargetEntityRepository, 'replaceProductTargetEntities').mockResolvedValue(1);
    const listed = [{ targetId: '1' }] as never;
    const ok = await mirrorSpTargets({ listAllSpTargets: vi.fn().mockResolvedValue(listed) }, 'esf_db_test', MKT, '1');
    expect(ok).toBe(true);
    expect(replace).toHaveBeenCalledWith('esf_db_test', MKT, listed);
  });

  it('keeps the previous mirror when the listing fails', async () => {
    const replace = vi.spyOn(productTargetEntityRepository, 'replaceProductTargetEntities').mockResolvedValue(0);
    const ok = await mirrorSpTargets(
      { listAllSpTargets: vi.fn().mockRejectedValue(new Error('truncated')) }, 'esf_db_test', MKT, '1',
    );
    expect(ok).toBe(false);
    expect(replace).not.toHaveBeenCalled();
  });
});

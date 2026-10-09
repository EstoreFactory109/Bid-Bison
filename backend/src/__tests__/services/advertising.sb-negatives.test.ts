/**
 * Tests for Sponsored Brands negative keywords from the Keyword Harvesting page.
 *
 * SB negatives are a different Amazon resource from SP ones, so the service splits one request
 * across two endpoints. What has to hold:
 *
 *  1. Each item reaches the endpoint for its own ad type — an SB negative sent to the SP
 *     endpoint is rejected, and an SP one sent to SB likewise.
 *  2. Results come back in the REQUEST's order. Every per-item check after the call (failed
 *     vs accepted, what gets logged) indexes by position; a mis-ordered merge would mark the
 *     wrong row failed and log a keyword Amazon refused.
 *  3. SB negatives ARE written to the Manage negatives list, tagged SB — that tag is what
 *     sends their Remove to the SB endpoint instead of the SP one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const createNegativeKeywords = vi.fn();
const createSBNegativeKeywords = vi.fn();

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({ createNegativeKeywords, createSBNegativeKeywords })),
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { logHarvestedKeywords: vi.fn(), upsertNegatives: vi.fn() },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { userRepository } = await import('../../repositories/user.repository.js');
const { validateNegativeKeywordMutation } = await import('../../utils/mutation-validation.util.js');

const repo = advertisingRepository as unknown as {
  logHarvestedKeywords: ReturnType<typeof vi.fn>;
  upsertNegatives: ReturnType<typeof vi.fn>;
};

const MKT = 'ATVPDKIKX0DER';
const sp = (t: string) => ({ campaign_id: 'sp-c', ad_group_id: 'sp-ag', keyword_text: t, match_type: 'NEGATIVE_EXACT' as const });
const sb = (t: string) => ({ ...sp(t), campaign_id: 'sb-c', ad_group_id: 'sb-ag', advertising_type: 'SPONSORED_BRANDS' as const });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(userRepository.findById).mockResolvedValue({ id: 1, db_name: 'esf_db_test' } as never);
  repo.logHarvestedKeywords.mockResolvedValue(undefined);
  repo.upsertNegatives.mockResolvedValue(0);
});

describe('createNegativeKeywords — SP and SB together', () => {
  it('sends each item to its own ad type endpoint', async () => {
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'n1' }]);
    createSBNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'n2' }]);

    await advertisingService.createNegativeKeywords('1', {
      marketplace_id: MKT, negative_keywords: [sp('cheap top'), sb('free parts')],
    } as never);

    expect(createNegativeKeywords).toHaveBeenCalledWith([expect.objectContaining({ keyword_text: 'cheap top' })]);
    expect(createSBNegativeKeywords).toHaveBeenCalledWith([expect.objectContaining({ keyword_text: 'free parts' })]);
  });

  it('keeps results in the request order, so the right row is logged', async () => {
    // Request: SB, SP, SB. The SB endpoint refuses its FIRST item only.
    createSBNegativeKeywords.mockResolvedValue([
      { code: 'INVALID_ARGUMENT', details: 'bad' },
      { code: 'SUCCESS', keywordId: 'sb2' },
    ]);
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'sp1' }]);

    await advertisingService.createNegativeKeywords('1', {
      marketplace_id: MKT, negative_keywords: [sb('a'), sp('b'), sb('c')],
    } as never);

    const logged = repo.logHarvestedKeywords.mock.calls[0]?.[1] as Array<{ keyword_text: string; advertising_type: string }>;
    expect(logged.map(l => l.keyword_text)).toEqual(['b', 'c']);
    expect(logged.find(l => l.keyword_text === 'c')?.advertising_type).toBe('SPONSORED_BRANDS');
    expect(logged.find(l => l.keyword_text === 'b')?.advertising_type).toBe('SPONSORED_PRODUCTS');
  });

  it('puts SB negatives on the Manage negatives list, tagged SB', async () => {
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'sp1' }]);
    createSBNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'sb1' }]);

    await advertisingService.createNegativeKeywords('1', {
      marketplace_id: MKT, negative_keywords: [sp('x'), sb('y')],
    } as never);

    const rows = repo.upsertNegatives.mock.calls[0]?.[3] as Array<{ amazon_id: string; advertising_type: string }>;
    expect(rows.map(r => [r.amazon_id, r.advertising_type])).toEqual([
      ['sp1', 'SPONSORED_PRODUCTS'], ['sb1', 'SPONSORED_BRANDS'],
    ]);
  });

  it('calls only the SP endpoint when nothing is SB, as before', async () => {
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'n1' }]);
    await advertisingService.createNegativeKeywords('1', { marketplace_id: MKT, negative_keywords: [sp('z')] } as never);
    expect(createSBNegativeKeywords).not.toHaveBeenCalled();
  });
});

describe('validateNegativeKeywordMutation', () => {
  it('requires an ad group for a Sponsored Brands negative', () => {
    const v = validateNegativeKeywordMutation({ campaign_id: 'c', keyword_text: 't', advertising_type: 'SPONSORED_BRANDS' });
    expect(v.valid).toBe(false);
    expect(v.errors.join()).toMatch(/ad_group_id/);
  });

  it('still allows an SP negative without one', () => {
    expect(validateNegativeKeywordMutation({ campaign_id: 'c', keyword_text: 't' }).valid).toBe(true);
  });
});

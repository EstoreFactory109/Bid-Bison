/**
 * B Mate product targeting (That Mouse, 3 Nov 2026): product targets added with "block it in the
 * source campaign" in one card, negative product targets in an ad group or the whole campaign,
 * and the source block held back when the target was not added.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const META = [
  { campaign_id: 'pat', campaign_name: 'UK-STELLAR-SP-PAT', ad_type: 'SPONSORED_PRODUCTS', state: 'ENABLED' },
  { campaign_id: 'auto', campaign_name: '[ProductAI] UK-STELLAR-SP-Auto', ad_type: 'SPONSORED_PRODUCTS', state: 'ENABLED' },
  { campaign_id: 'sb', campaign_name: 'SB brand', ad_type: 'SPONSORED_BRANDS', state: 'ENABLED' },
];
vi.mock('../../repositories/advertising.repository.js', async (orig) => ({
  ...(await orig<object>()),
  advertisingRepository: { ...((await orig<Record<string, object>>())['advertisingRepository']), listAllCampaignsMeta: async () => META },
}));

const createProductTargets = vi.fn();
const createNegativeKeywords = vi.fn();
vi.mock('../../services/advertising.service.js', async (orig) => ({
  ...(await orig<object>()),
  advertisingService: {
    ...((await orig<Record<string, object>>())['advertisingService']),
    createProductTargets: (...a: unknown[]) => createProductTargets(...a),
    createNegativeKeywords: (...a: unknown[]) => createNegativeKeywords(...a),
  },
}));

const { bmateWriteTools, BMATE_TOOLS } = await import('../../services/bmate-tools.service.js');
const ctx = { userId: '192', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P' };
const applied = (entity: string, id: string) => ({ entity_type: entity, entity_id: id, status: 'applied', error: null });

beforeEach(() => { createProductTargets.mockReset(); createNegativeKeywords.mockReset(); });

describe('B Mate product targeting', () => {
  it('has the negative product target tool, and the harvest option on both target tools', () => {
    const byName = new Map(BMATE_TOOLS.map((t) => [t.name, t]));
    expect(byName.get('add_negative_product_targets')?.kind).toBe('write');
    for (const n of ['create_sp_campaign', 'add_product_targets']) {
      expect(JSON.stringify(byName.get(n)!.parameters)).toContain('negate_in_source');
    }
    expect(JSON.stringify(byName.get('create_sp_campaign')!.parameters)).toContain('product_targets');
  });

  it('blocks ASINs in one ad group or in the whole campaign', async () => {
    const tool = bmateWriteTools['add_negative_product_targets']!;
    const camp = await tool.prepare(ctx, { campaign_id: 'auto', asins: ['b0flcwj1vk'] });
    expect(camp.summary).toContain('every ad group of the campaign');
    expect(camp.args).toEqual({ negative_keywords: [{ campaign_id: 'auto', keyword_text: 'B0FLCWJ1VK', match_type: 'NEGATIVE_EXACT' }] });
    const ag = await tool.prepare(ctx, { campaign_id: 'auto', ad_group_id: 'ag1', asins: ['B0FLCWJ1VK'] });
    expect((ag.args as any).negative_keywords[0].ad_group_id).toBe('ag1');
    await expect(tool.prepare(ctx, { campaign_id: 'auto', asins: ['NOT-AN-ASIN'] })).rejects.toThrow(/does not look like an ASIN/);
    await expect(tool.prepare(ctx, { campaign_id: 'sb', asins: ['B0FLCWJ1VK'] })).rejects.toThrow(/Sponsored Products/);
  });

  it('adds the target, then blocks it in the source campaign, as one result', async () => {
    const tool = bmateWriteTools['add_product_targets']!;
    const p = await tool.prepare(ctx, { campaign_id: 'pat', ad_group_id: 'agP', asins: ['B0FLCWJ1VK'], bid: 0.2, negate_in_source: { campaign_id: 'auto' } });
    expect(p.summary).toContain('Then block B0FLCWJ1VK in "[ProductAI] UK-STELLAR-SP-Auto" (every ad group)');
    createProductTargets.mockResolvedValue({ status: 'completed', affected_count: 1, failed_count: 0, actions: [applied('target', 'B0FLCWJ1VK')] });
    createNegativeKeywords.mockResolvedValue({ status: 'completed', affected_count: 1, failed_count: 0, actions: [applied('keyword', 'B0FLCWJ1VK')] });
    const out = await tool.execute(ctx, p.args) as any;
    expect(createNegativeKeywords).toHaveBeenCalledWith('192', expect.objectContaining({
      negative_keywords: [{ campaign_id: 'auto', keyword_text: 'B0FLCWJ1VK', match_type: 'NEGATIVE_EXACT' }],
    }));
    expect(out.affected_count).toBe(2);
    expect(out.actions).toHaveLength(2);
  });

  it('does not block in the source when the target was refused', async () => {
    const tool = bmateWriteTools['add_product_targets']!;
    const p = await tool.prepare(ctx, { campaign_id: 'pat', ad_group_id: 'agP', asins: ['B0FLCWJ1VK'], bid: 0.2, negate_in_source: { campaign_id: 'auto' } });
    createProductTargets.mockResolvedValue({ status: 'failed', affected_count: 0, failed_count: 1, actions: [{ entity_type: 'target', status: 'failed', error: 'Ad group has keywords' }] });
    const out = await tool.execute(ctx, p.args) as any;
    expect(createNegativeKeywords).not.toHaveBeenCalled();
    expect(out.actions.at(-1).error).toMatch(/Not blocked in .*the product target was not added/);
  });

  it('refuses a source that is the destination campaign', async () => {
    await expect(bmateWriteTools['add_product_targets']!.prepare(ctx, { campaign_id: 'pat', ad_group_id: 'agP', asins: ['B0FLCWJ1VK'], bid: 0.2, negate_in_source: { campaign_id: 'pat' } }))
      .rejects.toThrow(/would stop the new target/);
  });
});

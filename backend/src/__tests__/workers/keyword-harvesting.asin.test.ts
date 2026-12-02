/**
 * ASIN search terms in keyword harvesting.
 *
 * A search term that is an ASIN ("b0c1x2y3z4") means the ad showed on that product's page.
 * Amazon practice is to harvest it as a manual PRODUCT target (ASIN_SAME_AS) and to block it
 * with a negative PRODUCT target — a keyword (or negative keyword) of the ten characters acts
 * on shoppers typing them, not on the placement. What has to hold:
 *
 *  1. Detection is exact: b0 + 8 alphanumerics, case-insensitive, nothing else.
 *  2. A converting ASIN term reaches createSpAsinTargets (never createKeywords) in its own ad
 *     group, at the keyword bid, once — whatever match types the rule selects.
 *  3. An ASIN already product-targeted (or negated) in the campaign is not sent again.
 *  4. A wasteful ASIN term becomes a negative product target in each ad group of the
 *     exclusion campaigns, skipping ad groups where it is already negated.
 *  5. Amazon's per-item rejections are logged as failed for that term only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';

const createKeywords = vi.fn();
const createNegativeKeywords = vi.fn();
const createSpAsinTargets = vi.fn();
const createSpNegativeAsinTargets = vi.fn();

vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({
    createKeywords, createNegativeKeywords, createSpAsinTargets, createSpNegativeAsinTargets,
  })),
}));

const { executeHarvestRule } = await import('../../workers/keyword-harvesting.worker.js');
const { asinFromSearchTerm, asinFromTargetingText } = await import(
  '../../repositories/product-target-entity.repository.js'
);
const { ASIN_TERM_RE } = await import('../../repositories/keyword-entity.repository.js');

const MKT = 'ATVPDKIKX0DER';
const ASIN = 'B0ABCDEF12';

interface Fixture {
  searchTerms: Array<Record<string, unknown>>;
  reportedTargets?: string[];          // all_targeting_list targeting texts in campaign c1
  mirroredAsins?: string[];            // advertising_product_targeting values
  negatedRows?: Array<{ level: string; ad_group_id: string; asin: string }>;
  negAdGroups?: string[];
  targeting?: Record<string, string>;  // campaign → AUTO/MANUAL
}

/** A pool that answers each query by what it reads, and records the rule-log inserts. */
function makePool(f: Fixture) {
  const logs: unknown[][] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const s = String(sql);
    const rows = (r: unknown[]) => [r, []];
    if (s.includes('INSERT INTO adv_applied_rule_logs')) { logs.push(params ?? []); return rows([]); }
    if (s.includes('FROM sp_search_term_report')) return rows(f.searchTerms);
    if (s.includes('FROM all_campaign_list')) {
      return rows(Object.entries(f.targeting ?? {}).map(([campaign_id, targeting_settings]) => ({ campaign_id, targeting_settings })));
    }
    if (s.includes('FROM advertising_campaign_ad_groups')) {
      return rows((f.negAdGroups ?? []).map((ad_group_id) => ({ ad_group_id })));
    }
    if (s.includes('FROM advertising_negative_product_targeting') && s.includes('level')) {
      return rows(f.negatedRows ?? []);
    }
    if (s.includes('FROM all_targeting_list') && s.includes("match_type = 'TARGETING_EXPRESSION'")) {
      return rows((f.reportedTargets ?? []).map((t) => ({ asin: asinFromTargetingText(t) })));
    }
    if (s.includes('FROM advertising_product_targeting')) {
      return rows((f.mirroredAsins ?? []).map((a) => ({ asin: a.toLowerCase() })));
    }
    return rows([]);
  });
  return { pool: { query } as unknown as Pool, query, logs };
}

const term = (search_term: string, over: Record<string, unknown> = {}) => ({
  search_term, campaign_id: 'c1', campaign_name: 'Camp 1', ad_group_id: 'ag1', ad_group_name: 'AG 1',
  impressions: 500, clicks: 20, spend: 10, sales: 60, orders: 3, acos: 16.67, roas: 6, cpc: 0.5, ctr: 4, cvr: 15,
  ...over,
});

const subRule = (over: Record<string, unknown> = {}) => ({
  id: 7,
  criteria: JSON.stringify([{ attribute: 'unit_ordered', operator: '>=', value: '2' }]),
  campaign_list: JSON.stringify({ c1: 'Camp 1' }),
  filtered_by: JSON.stringify({ keyword_match_type: JSON.stringify(['EXACT', 'PHRASE']) }),
  ...over,
});

const withNegatives = () => subRule({
  // Nothing qualifies as a winner; everything with spend and no sales is negated.
  criteria: JSON.stringify([{ attribute: 'unit_ordered', operator: '>=', value: '100' }]),
  negative_criteria: JSON.stringify([{ attribute: 'sales', operator: '==', value: '0' }]),
  move_to_negative_targeting_ids: JSON.stringify(['neg-c']),
  move_to_negative_targeting_type: JSON.stringify(['NEGATIVE_EXACT']),
});

const job = (mode: 'live' | 'dry_run' = 'live') =>
  ({ userId: '1', dbName: 'esf_db_test', marketplaceId: MKT, mode }) as never;

/** [keyword_text, match_type, display_change_text, remark, status] of each logged row. */
const logged = (logs: unknown[][]) => logs.map((p) => [p[9], p[10], p[12], p[13], p[15]]);

beforeEach(() => {
  createKeywords.mockResolvedValue([]);
  createNegativeKeywords.mockResolvedValue([]);
  createSpAsinTargets.mockImplementation(async (items: unknown[]) => items.map(() => ({ code: 'SUCCESS', targetId: 't1' })));
  createSpNegativeAsinTargets.mockImplementation(async (items: unknown[]) => items.map(() => ({ code: 'SUCCESS', targetId: 'n1' })));
});

describe('ASIN detection', () => {
  it.each([
    ['B0ABCDEF12', 'B0ABCDEF12'],
    ['b0abcdef12', 'B0ABCDEF12'],
    ['  b0AbCdEf12 ', 'B0ABCDEF12'],
  ])('%j is an ASIN', (input, canonical) => {
    expect(asinFromSearchTerm(input)).toBe(canonical);
  });

  it.each([
    'b0abcdef1', 'b0abcdef123', 'a0abcdef12', 'b0abc def1', 'b0abcdef1!', 'dog bed', '', '0123456789',
  ])('%j is not an ASIN', (input) => {
    expect(asinFromSearchTerm(input)).toBeNull();
    expect(ASIN_TERM_RE.test(input.trim())).toBe(false);
  });

  it('reads the ASIN out of a report product-target expression, and only asin="…"', () => {
    expect(asinFromTargetingText('asin="B0ABCDEF12"')).toBe('b0abcdef12');
    expect(asinFromTargetingText('asin-expanded="B0ABCDEF12"')).toBeNull();
    expect(asinFromTargetingText('category="123"')).toBeNull();
    expect(asinFromTargetingText('close-match')).toBeNull();
  });
});

describe('executeHarvestRule, ASIN terms become product targets', () => {
  it('routes a converting ASIN to createSpAsinTargets, never createKeywords', async () => {
    const { pool, logs } = makePool({ searchTerms: [term('b0abcdef12'), term('dog bed')] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');

    expect(createSpAsinTargets).toHaveBeenCalledOnce();
    // ONE target despite two selected match types — a product target has no match type.
    expect(createSpAsinTargets.mock.calls[0]![0]).toEqual([
      { campaign_id: 'c1', ad_group_id: 'ag1', asin: ASIN, bid: 0.5, state: 'ENABLED' },
    ]);
    const kwTexts = (createKeywords.mock.calls[0]![0] as Array<{ keyword_text: string }>).map((k) => k.keyword_text);
    expect(kwTexts).toEqual(['dog bed', 'dog bed']);

    const asinLog = logged(logs).find((l) => l[0] === ASIN)!;
    expect(asinLog[1]).toBe('ASIN_SAME_AS');
    expect(String(asinLog[2])).toMatch(/^Harvest ASIN "B0ABCDEF12" as product target/);
    expect(asinLog[4]).toBe('success');
  });

  it('reads search terms with their accents: "pokémon" and "pokemon" are two terms (That Mouse, Dec 2026)', async () => {
    const { pool, query } = makePool({ searchTerms: [] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    const sql = String(query.mock.calls.find(([q]) => String(q).includes('FROM sp_search_term_report'))?.[0] ?? '');
    expect(sql).toContain('GROUP BY CAST(LOWER(search_term) AS BINARY), campaign_id');
    expect(sql).toContain('MIN(search_term) AS search_term');
  });

  it('applies the keyword bid floor to the product target', async () => {
    const { pool } = makePool({ searchTerms: [term(ASIN, { cpc: 0.001 })] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect((createSpAsinTargets.mock.calls[0]![0] as Array<{ bid: number }>)[0]!.bid).toBe(0.02);
  });

  it('skips an ASIN already a product target in the campaign (report-derived)', async () => {
    const { pool } = makePool({ searchTerms: [term(ASIN)], reportedTargets: ['asin="B0ABCDEF12"'] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect(createSpAsinTargets).not.toHaveBeenCalled();
  });

  it('skips an ASIN already a product target in the bid-sync mirror', async () => {
    const { pool } = makePool({ searchTerms: [term(ASIN)], mirroredAsins: [ASIN] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect(createSpAsinTargets).not.toHaveBeenCalled();
  });

  it('does not treat asin-expanded targets as the same ASIN', async () => {
    const { pool } = makePool({ searchTerms: [term(ASIN)], reportedTargets: ['asin-expanded="B0ABCDEF12"'] });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect(createSpAsinTargets).toHaveBeenCalledOnce();
  });

  it('sends the same ASIN only once per campaign within a run', async () => {
    const { pool } = makePool({
      searchTerms: [term(ASIN), term('b0abcdef12', { ad_group_id: 'ag2' })],
    });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect((createSpAsinTargets.mock.calls[0]![0] as unknown[]).length).toBe(1);
  });

  it('does not place an ASIN from an auto campaign (its ad group cannot hold a manual target)', async () => {
    const { pool } = makePool({ searchTerms: [term(ASIN)], targeting: { c1: 'AUTO' } });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    expect(createSpAsinTargets).not.toHaveBeenCalled();
    expect(createKeywords).not.toHaveBeenCalled();
  });

  it('logs Amazon’s per-item rejection as failed for that term only', async () => {
    createSpAsinTargets.mockResolvedValue([
      { code: 'SUCCESS', targetId: 't1' },
      { code: 'INVALID_ARGUMENT', details: 'ad group holds keywords' },
    ]);
    const { pool, logs } = makePool({
      searchTerms: [term(ASIN), term('B0ZZZZZZZ9', { ad_group_id: 'ag2' })],
    });
    await executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30');
    const byAsin = new Map(logged(logs).map((l) => [l[0], l]));
    expect(byAsin.get(ASIN)![4]).toBe('success');
    expect(byAsin.get('B0ZZZZZZZ9')![4]).toBe('failed');
    expect(String(byAsin.get('B0ZZZZZZZ9')![3])).toContain('INVALID_ARGUMENT: ad group holds keywords');
  });

  it('a whole-call failure fails the ASIN terms without throwing', async () => {
    createSpAsinTargets.mockRejectedValue(new Error('Amazon Ads API 500'));
    const { pool, logs } = makePool({ searchTerms: [term(ASIN)] });
    await expect(executeHarvestRule(pool, job(), 1, subRule(), '2026-09-01', '2026-09-30')).resolves.toMatchObject({ harvested: 1 });
    expect(logged(logs)[0]![4]).toBe('failed');
  });

  it('dry run sends nothing and logs dry_run', async () => {
    const { pool, logs } = makePool({ searchTerms: [term(ASIN)] });
    await executeHarvestRule(pool, job('dry_run'), 1, subRule(), '2026-09-01', '2026-09-30');
    expect(createSpAsinTargets).not.toHaveBeenCalled();
    expect(logged(logs)[0]![4]).toBe('dry_run');
  });
});

describe('executeHarvestRule, negated ASIN terms become negative product targets', () => {
  const wasteful = (s: string) => term(s, { orders: 0, sales: 0, acos: 0, roas: 0 });

  it('creates one negative product target per ad group of the exclusion campaign', async () => {
    const { pool, logs } = makePool({ searchTerms: [wasteful(ASIN)], negAdGroups: ['nag1', 'nag2'] });
    await executeHarvestRule(pool, job(), 1, withNegatives(), '2026-09-01', '2026-09-30');

    expect(createSpNegativeAsinTargets.mock.calls[0]![0]).toEqual([
      { campaign_id: 'neg-c', ad_group_id: 'nag1', asin: ASIN },
      { campaign_id: 'neg-c', ad_group_id: 'nag2', asin: ASIN },
    ]);
    // Never a negative KEYWORD of the ASIN text.
    expect(createNegativeKeywords).not.toHaveBeenCalled();
    const l = logged(logs)[0]!;
    expect(String(l[2])).toMatch(/^Negate ASIN "B0ABCDEF12"/); // export/exclusions read "Negate %"
    expect(l[4]).toBe('success');
  });

  it('skips ad groups where the ASIN is already negated, and campaign-level negatives cover all', async () => {
    const { pool } = makePool({
      searchTerms: [wasteful(ASIN)],
      negAdGroups: ['nag1', 'nag2'],
      negatedRows: [{ level: 'AD_GROUP', ad_group_id: 'nag1', asin: 'b0abcdef12' }],
    });
    await executeHarvestRule(pool, job(), 1, withNegatives(), '2026-09-01', '2026-09-30');
    expect(createSpNegativeAsinTargets.mock.calls[0]![0]).toEqual([
      { campaign_id: 'neg-c', ad_group_id: 'nag2', asin: ASIN },
    ]);

    createSpNegativeAsinTargets.mockClear();
    const second = makePool({
      searchTerms: [wasteful(ASIN)],
      negAdGroups: ['nag1', 'nag2'],
      negatedRows: [{ level: 'CAMPAIGN', ad_group_id: '', asin: 'b0abcdef12' }],
    });
    await executeHarvestRule(second.pool, job(), 1, withNegatives(), '2026-09-01', '2026-09-30');
    expect(createSpNegativeAsinTargets).not.toHaveBeenCalled();
    expect(second.logs).toHaveLength(0);
  });

  it('logs a failure when no ad group is known for the exclusion campaign', async () => {
    const { pool, logs } = makePool({ searchTerms: [wasteful(ASIN)], negAdGroups: [] });
    await executeHarvestRule(pool, job(), 1, withNegatives(), '2026-09-01', '2026-09-30');
    expect(createSpNegativeAsinTargets).not.toHaveBeenCalled();
    expect(logged(logs)[0]![4]).toBe('failed');
  });

  it('a keyword term on the same run still becomes a negative keyword', async () => {
    const { pool } = makePool({ searchTerms: [wasteful('cheap junk'), wasteful(ASIN)], negAdGroups: ['nag1'] });
    await executeHarvestRule(pool, job(), 1, withNegatives(), '2026-09-01', '2026-09-30');
    expect(createNegativeKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'neg-c', keyword_text: 'cheap junk', match_type: 'NEGATIVE_EXACT' },
    ]);
    expect(createSpNegativeAsinTargets).toHaveBeenCalledOnce();
  });
});

describe('executeHarvestRule, a block-only rule (Autopilot with harvesting switched off)', () => {
  const blockOnly = () => subRule({
    criteria: JSON.stringify([]),
    negative_criteria: JSON.stringify([{ attribute: 'sales', operator: '==', value: '0' }]),
    move_to_negative_targeting_ids: JSON.stringify(['neg-c']),
    move_to_negative_targeting_type: JSON.stringify(['NEGATIVE_EXACT']),
  });

  it('blocks wasteful terms and harvests nothing (empty criteria must not pass every term)', async () => {
    const { pool } = makePool({
      searchTerms: [term('cheap junk', { orders: 0, sales: 0, acos: 0, roas: 0 }), term('good seller')],
      negAdGroups: ['nag1'],
    });
    await executeHarvestRule(pool, job(), 1, blockOnly(), '2026-09-01', '2026-09-30');
    expect(createKeywords).not.toHaveBeenCalled();
    expect(createNegativeKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'neg-c', keyword_text: 'cheap junk', match_type: 'NEGATIVE_EXACT' },
    ]);
  });
});

describe('executeHarvestRule, blocking in the campaign where the term wasted money (Autopilot)', () => {
  const sourceMode = () => subRule({
    campaign_list: JSON.stringify({ c1: 'Camp 1', c2: 'Camp 2' }),
    criteria: JSON.stringify([]),
    negative_criteria: JSON.stringify([{ attribute: 'sales', operator: '==', value: '0' }]),
    move_to_negative_targeting_ids: JSON.stringify(['__source__']),
    move_to_negative_targeting_type: JSON.stringify(['NEGATIVE_EXACT']),
  });
  const wasted = (s: string, campaign_id: string) => term(s, { campaign_id, orders: 0, sales: 0, acos: 0, roas: 0 });

  it('negates each term only in its own campaign', async () => {
    const { pool } = makePool({ searchTerms: [wasted('cheap junk', 'c2')] });
    await executeHarvestRule(pool, job(), 1, sourceMode(), '2026-09-01', '2026-09-30');
    expect(createNegativeKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'c2', keyword_text: 'cheap junk', match_type: 'NEGATIVE_EXACT' },
    ]);
  });
});

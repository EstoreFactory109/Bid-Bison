/**
 * Winning search terms from AUTOMATIC campaigns (That Mouse, Nov 2026: Autopilot's harvest
 * rule blocked terms for a week and added none, every campaign in it being automatic).
 *
 *  - pickHarvestDestination: an enabled manual campaign advertising the same product, an ad
 *    group of the right kind (keywords vs product targets), deterministic choice.
 *  - executeHarvestRule with routeAutoWinners: the winner is created there (dedupe, max bid,
 *    match types from the rule), logged with the destination; none -> counted as skipped.
 *  - Rule Book rules (no routeAutoWinners) leave auto winners out, as before.
 *  - Every create, negative keywords included, is logged only after Amazon answered.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';

const createKeywords = vi.fn();
const createNegativeKeywords = vi.fn();
const createSpAsinTargets = vi.fn();
const createSpNegativeAsinTargets = vi.fn();
vi.mock('../../lib/amazon-advertising.client.js', () => ({
  AmazonAdvertisingClient: vi.fn(() => ({ createKeywords, createNegativeKeywords, createSpAsinTargets, createSpNegativeAsinTargets })),
}));
const maxBid = { SP: null as number | null };
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidResolver: vi.fn(async () => (t: 'SP' | 'SB' | 'SD') => maxBid[t as 'SP'] ?? null),
}));
const record = vi.fn(async () => 1);
vi.mock('../../services/change-event.service.js', () => ({ changeEventService: { record } }));

const { executeHarvestRule, itemOutcome } = await import('../../workers/keyword-harvesting.worker.js');
const { pickHarvestDestination } = await import('../../utils/harvest-destination.util.js');

const MKT = 'A1F83G8C2ARO7P';
const job = (mode: 'live' | 'dry_run' = 'live') => ({ userId: '1', dbName: 'esf_db_test', marketplaceId: MKT, mode }) as never;
const rows = (r: unknown[]) => [r, []];

// ─── the pure picker ─────────────────────────────────────────────────────────

const group = (over: Partial<Parameters<typeof pickHarvestDestination>[0]['candidates'][number]>) => ({
  campaignId: 'm1', campaignName: 'Manual 1', adGroupId: 'g1', adGroupName: 'G1', asins: new Set(['B0AAAAAAA1']),
  sales30: 0, holdsKeywords: true, holdsTargets: false, campaignStart: '2026-01-01', ...over,
});
const indexWith = (candidates: ReturnType<typeof group>[]) => ({
  sourceAsins: new Map([['auto1|ag1', new Set(['B0AAAAAAA1'])], ['auto1|*', new Set(['B0AAAAAAA1'])]]),
  candidates,
});

describe('pickHarvestDestination', () => {
  it('keyword -> an ad group holding keywords; ASIN -> one holding product targets', () => {
    const idx = indexWith([group({ adGroupId: 'kw' }), group({ adGroupId: 'pt', holdsKeywords: false, holdsTargets: true })]);
    expect(pickHarvestDestination(idx, { campaignId: 'auto1', adGroupId: 'ag1', kind: 'keyword' })?.adGroupId).toBe('kw');
    expect(pickHarvestDestination(idx, { campaignId: 'auto1', adGroupId: 'ag1', kind: 'asin' })?.adGroupId).toBe('pt');
  });

  it('never an ad group of another product, an empty one, or the source campaign', () => {
    const idx = indexWith([
      group({ asins: new Set(['B0OTHER0001']) }),
      group({ adGroupId: 'empty', holdsKeywords: false }),
      group({ campaignId: 'auto1' }),
    ]);
    expect(pickHarvestDestination(idx, { campaignId: 'auto1', adGroupId: 'ag1', kind: 'keyword' })).toBeNull();
  });

  it('null when the source product is unknown', () => {
    expect(pickHarvestDestination(indexWith([group({})]), { campaignId: 'other', adGroupId: 'x', kind: 'keyword' })).toBeNull();
  });

  it('most 30-day sales wins, then the newest campaign, and says why', () => {
    const idx = indexWith([
      group({ campaignId: 'old', campaignStart: '2025-01-01', sales30: 50 }),
      group({ campaignId: 'new', campaignStart: '2026-05-01', sales30: 50 }),
      group({ campaignId: 'small', campaignStart: '2026-09-01', sales30: 10 }),
    ]);
    const d = pickHarvestDestination(idx, { campaignId: 'auto1', adGroupId: 'ag1', kind: 'keyword' })!;
    expect(d.campaignId).toBe('new');
    expect(d.campaignIds).toEqual(['new', 'old', 'small']);
    expect(d.why).toMatch(/highest 30-day ad sales of 3 enabled manual campaigns/);
  });
});

// ─── the worker ──────────────────────────────────────────────────────────────

interface Fx {
  terms: Array<Record<string, unknown>>;
  campaigns?: Array<Record<string, unknown>>;      // all_campaign_list rows for destinations
  adGroupStates?: Record<string, string>;
  existingKeywordsIn?: Record<string, string[]>;   // campaign -> keyword texts (all_targeting_list)
}

function makePool(f: Fx) {
  const logs: unknown[][] = [];
  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    const s = String(sql);
    if (s.includes('INSERT INTO adv_applied_rule_logs')) { logs.push(params); return rows([]); }
    if (s.includes('FROM sp_search_term_report')) return rows(f.terms);
    // getTargetingTypes for the rule's campaigns
    if (s.includes('MAX(targeting_settings) AS targeting_settings')) return rows([{ campaign_id: 'auto1', targeting_settings: 'AUTO' }]);
    // product ads: source campaign by campaign_id, destinations by ASIN
    if (s.includes('FROM advertising_product_ads')) {
      const bySource = s.includes('AND campaign_id IN');
      return rows(bySource
        ? [{ campaign_id: 'auto1', ad_group_id: 'ag1', asin: 'B0AAAAAAA1' }]
        : [
          { campaign_id: 'auto1', ad_group_id: 'ag1', asin: 'B0AAAAAAA1' },
          { campaign_id: 'man1', ad_group_id: 'kw1', asin: 'B0AAAAAAA1' },
          { campaign_id: 'man1', ad_group_id: 'pt1', asin: 'B0AAAAAAA1' },
          { campaign_id: 'paused', ad_group_id: 'kw2', asin: 'B0AAAAAAA1' },
        ]);
    }
    if (s.includes('FROM all_campaign_list') && s.includes("ad_type = 'SPONSORED_PRODUCTS'")) {
      return rows(f.campaigns ?? [
        { campaign_id: 'man1', name: 'Manual One', state: 'ENABLED', targeting: 'MANUAL', start: '2026-01-01' },
        { campaign_id: 'paused', name: 'Paused', state: 'PAUSED', targeting: 'MANUAL', start: '2026-06-01' },
      ]);
    }
    if (s.includes('FROM advertising_campaign_ad_groups') && s.includes(') AS state')) {
      const st = f.adGroupStates ?? { kw1: 'ENABLED', pt1: 'ENABLED', kw2: 'ENABLED' };
      return rows(Object.entries(st).map(([ad_group_id, state]) => ({ ad_group_id, name: ad_group_id.toUpperCase(), state })));
    }
    if (s.includes('SELECT DISTINCT ad_group_id FROM all_targeting_list') && s.includes("'EXACT', 'PHRASE', 'BROAD'")) {
      return rows([{ ad_group_id: 'kw1' }, { ad_group_id: 'kw2' }]);
    }
    if (s.includes('SELECT DISTINCT ad_group_id FROM all_targeting_list') && s.includes('TARGETING_EXPRESSION')) {
      return rows([{ ad_group_id: 'pt1' }]);
    }
    if (s.includes('FROM sp_advertised_product_report') && s.includes('GROUP BY ad_group_id')) return rows([]);
    // getExistingKeywords (report-derived keywords of one campaign)
    if (s.includes('COALESCE(NULLIF(keyword') && s.includes('FROM all_targeting_list')) {
      const cid = String(params[0]);
      return rows((f.existingKeywordsIn?.[cid] ?? []).map((kw) => ({ kw })));
    }
    return rows([]);
  });
  return { pool: { query } as unknown as Pool, logs };
}

const term = (search_term: string, over: Record<string, unknown> = {}) => ({
  search_term, campaign_id: 'auto1', campaign_name: 'Auto', ad_group_id: 'ag1', ad_group_name: 'AG',
  impressions: 500, clicks: 20, spend: 10, sales: 60, orders: 3, acos: 16.67, roas: 6, cpc: 0.5, ctr: 4, cvr: 15, ...over,
});
const winners = (over: Record<string, unknown> = {}) => ({
  id: 7,
  criteria: JSON.stringify([{ attribute: 'unit_ordered', operator: '>=', value: '2' }]),
  campaign_list: JSON.stringify({ auto1: 'Auto' }),
  ...over,
});
/** [campaign_id, ad_group_id, keyword_text, match_type, display, remark, status] */
const logged = (logs: unknown[][]) => logs.map((p) => [p[5], p[7], p[9], p[10], p[12], p[13], p[15]]);

beforeEach(() => {
  vi.clearAllMocks();
  maxBid.SP = null;
  createKeywords.mockImplementation(async (items: unknown[]) => items.map((_, i) => ({ code: 'SUCCESS', keywordId: `k${i}` })));
  createNegativeKeywords.mockImplementation(async (items: unknown[]) => items.map((_, i) => ({ code: 'SUCCESS', keywordId: `n${i}` })));
  createSpAsinTargets.mockImplementation(async (items: unknown[]) => items.map(() => ({ code: 'SUCCESS', targetId: 't1' })));
  createSpNegativeAsinTargets.mockResolvedValue([]);
});

describe('Autopilot rule: winners from automatic campaigns', () => {
  it('adds a keyword to the enabled manual campaign of the same product, in its keyword ad group', async () => {
    const { pool, logs } = makePool({ terms: [term('mouse mat')] });
    const run = await executeHarvestRule(pool, job(), 9, winners({
      filtered_by: JSON.stringify({ keyword_match_type: JSON.stringify(['EXACT', 'PHRASE']) }),
    }), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect(createKeywords.mock.calls[0]![0]).toEqual([
      { campaign_id: 'man1', ad_group_id: 'kw1', keyword_text: 'mouse mat', match_type: 'EXACT', bid: 0.5, state: 'ENABLED' },
      { campaign_id: 'man1', ad_group_id: 'kw1', keyword_text: 'mouse mat', match_type: 'PHRASE', bid: 0.5, state: 'ENABLED' },
    ]);
    expect(run.harvested).toBe(1);
    expect(run.skippedAutoTerms.size).toBe(0);
    const l = logged(logs)[0]!;
    expect(l.slice(0, 4)).toEqual(['man1', 'kw1', 'mouse mat', 'EXACT/PHRASE']);
    expect(String(l[4])).toContain('into "Manual One" / "KW1"');
    expect(String(l[4])).toContain('sold in automatic campaign "Auto"');
    expect(l[6]).toBe('success');
    // History row in the destination, source harvest.
    expect((record.mock.calls[0] as unknown[])[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ entity_type: 'keyword', campaign_id: 'man1', ad_group_id: 'kw1', source: 'harvest', field: 'created' }),
    ]));
  });

  it('an ASIN goes to the product-target ad group, never as a keyword', async () => {
    const { pool } = makePool({ terms: [term('B0ZZZZZZZ9')] });
    await executeHarvestRule(pool, job(), 9, winners(), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect(createSpAsinTargets.mock.calls[0]![0]).toEqual([
      { campaign_id: 'man1', ad_group_id: 'pt1', asin: 'B0ZZZZZZZ9', bid: 0.5, state: 'ENABLED' },
    ]);
    expect(createKeywords).not.toHaveBeenCalled();
  });

  it('holds the bid at the account max bid', async () => {
    maxBid.SP = 0.3;
    const { pool } = makePool({ terms: [term('mouse mat')] });
    await executeHarvestRule(pool, job(), 9, winners(), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect((createKeywords.mock.calls[0]![0] as Array<{ bid: number }>)[0]!.bid).toBe(0.3);
  });

  it('skips a term already a keyword in that manual campaign', async () => {
    const { pool } = makePool({ terms: [term('Mouse  Mat')], existingKeywordsIn: { man1: ['mouse mat'] } });
    const run = await executeHarvestRule(pool, job(), 9, winners(), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect(createKeywords).not.toHaveBeenCalled();
    expect(run.harvested).toBe(0);
    expect(run.skippedAutoTerms.size).toBe(0); // it has a home, it is just already there
  });

  it('a paused ad group / paused or automatic campaign is never a destination: counted as no destination', async () => {
    const { pool } = makePool({
      terms: [term('mouse mat')],
      adGroupStates: { kw1: 'PAUSED', pt1: 'ENABLED', kw2: 'ENABLED' },
    });
    const run = await executeHarvestRule(pool, job(), 9, winners(), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect(createKeywords).not.toHaveBeenCalled();
    expect([...run.skippedAutoTerms]).toEqual(['mouse mat']);
  });

  it('dry run sends nothing and logs dry_run with the destination', async () => {
    const { pool, logs } = makePool({ terms: [term('mouse mat')] });
    await executeHarvestRule(pool, job('dry_run'), 9, winners(), '2026-10-01', '2026-10-30', { routeAutoWinners: true });
    expect(createKeywords).not.toHaveBeenCalled();
    expect(logged(logs)[0]!.slice(0, 2)).toEqual(['man1', 'kw1']);
    expect(logged(logs)[0]![6]).toBe('dry_run');
  });

  it('a Rule Book rule (no routing) still leaves auto winners out', async () => {
    const { pool } = makePool({ terms: [term('mouse mat')] });
    const run = await executeHarvestRule(pool, job(), 9, winners(), '2026-10-01', '2026-10-30');
    expect(createKeywords).not.toHaveBeenCalled();
    expect([...run.skippedAutoTerms]).toEqual(['mouse mat']);
  });
});

describe('creates are logged after Amazon answered', () => {
  const blockRule = () => winners({
    criteria: JSON.stringify([]),
    negative_criteria: JSON.stringify([{ attribute: 'sales', operator: '==', value: '0' }]),
    move_to_negative_targeting_ids: JSON.stringify(['__source__']),
    move_to_negative_targeting_type: JSON.stringify(['NEGATIVE_EXACT']),
  });
  const waste = (t: string) => term(t, { orders: 0, sales: 0, acos: 0, roas: 0 });

  it('a refused negative keyword is logged failed with Amazon\'s reason', async () => {
    createNegativeKeywords.mockResolvedValue([{ code: 'SUCCESS', keywordId: 'n1' }, { code: 'DUPLICATE_VALUE', details: 'already exists' }]);
    const { pool, logs } = makePool({ terms: [waste('cheap junk'), waste('free stuff')] });
    await executeHarvestRule(pool, job(), 9, blockRule(), '2026-10-01', '2026-10-30');
    const byTerm = new Map(logged(logs).map((l) => [l[2], l]));
    expect(byTerm.get('cheap junk')![6]).toBe('success');
    expect(byTerm.get('free stuff')![6]).toBe('failed');
    expect(String(byTerm.get('free stuff')![5])).toContain('DUPLICATE_VALUE: already exists');
    // Written only after the call: the inserts come after Amazon was asked.
    expect(createNegativeKeywords).toHaveBeenCalledOnce();
  });

  it('a whole-call failure fails every negative with the error, without throwing', async () => {
    createNegativeKeywords.mockRejectedValue(new Error('Amazon Ads API 500'));
    const { pool, logs } = makePool({ terms: [waste('cheap junk')] });
    await executeHarvestRule(pool, job(), 9, blockRule(), '2026-10-01', '2026-10-30');
    expect(logged(logs)[0]![6]).toBe('failed');
    expect(String(logged(logs)[0]![5])).toContain('Amazon Ads API 500');
  });

  it('itemOutcome: partial refusal stays success with a remark; no answer is a failure', () => {
    expect(itemOutcome([{ code: 'SUCCESS' }, { code: 'X', details: 'no' }], [0, 1])).toEqual({ status: 'success', remark: '1/2 rejected by Amazon - X: no' });
    expect(itemOutcome([], [0]).status).toBe('failed');
  });
});

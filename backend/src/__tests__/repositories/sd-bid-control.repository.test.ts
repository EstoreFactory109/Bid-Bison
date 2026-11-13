/**
 * SD ad groups whose bids Amazon sets: the stored flag, the campaign-sync check, and every
 * reader that must leave those bids alone (max bid list) or label them (report rows).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = { flagged: [] as Row[], adGroups: [] as Row[], failFlagRead: false, sql: [] as Array<{ s: string; p: unknown[] }> };
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = norm(sql);
  state.sql.push({ s, p });
  if (s.includes('amazon_controls_bid = 1 AND ad_group_id IS NOT NULL')) {
    if (state.failFlagRead) throw new Error("Unknown column 'amazon_controls_bid'");
    return [state.flagged];
  }
  if (s.startsWith('SELECT ad_group_id, MIN(COALESCE(bid_control_checked_at, 0))')) return [state.adGroups];
  if (s.startsWith('SELECT DISTINCT ad_group_id FROM advertising_campaign_ad_groups')) {
    const ids = p[1] as string[];
    return [state.adGroups.filter((r) => ids.includes(String(r['ad_group_id'])))];
  }
  if (s.startsWith('SELECT keyword_id, COALESCE(keyword, targeting) AS keyword')) {
    return [[
      { keyword_id: 't1', keyword: 'asin', campaign_type: 'SPONSORED_DISPLAY', campaign_id: 'c1', ad_group_id: 'gA', keyword_bid: 0.28 },
      { keyword_id: 't2', keyword: 'asin', campaign_type: 'SPONSORED_DISPLAY', campaign_id: 'c1', ad_group_id: 'gB', keyword_bid: 0.3 },
      { keyword_id: 'k1', keyword: 'mouse', campaign_type: 'SPONSORED_PRODUCTS', campaign_id: 'c2', ad_group_id: 'gA', keyword_bid: 0.5 },
    ]];
  }
  if (s.startsWith('SELECT DISTINCT campaign_id FROM all_campaign_list')) return [[]]; // nothing vCPM
  // Keyword Report (all_targeting_list) and Product & Audience Targeting rows.
  if (s.startsWith("SELECT id, COALESCE(NULLIF(keyword, ''), NULLIF(targeting, '')) AS keyword")) {
    return [[
      { keyword_id: 't1', campaign_type: 'SPONSORED_DISPLAY', ad_group_id: 'gA', marketplace_id: MKT, keyword_bid: 0.28 },
      { keyword_id: 'k1', campaign_type: 'SPONSORED_PRODUCTS', ad_group_id: 'gA', marketplace_id: MKT, keyword_bid: 0.5 },
    ]];
  }
  if (s.startsWith('SELECT x.target_id')) {
    return [[
      { target_id: 't1', campaign_type: 'SPONSORED_DISPLAY', ad_group_id: 'gA', marketplace_id: MKT, bid: 0.28 },
      { target_id: 't3', campaign_type: 'SPONSORED_DISPLAY', ad_group_id: 'gC', marketplace_id: MKT, bid: 0.4 },
    ]];
  }
  if (s.startsWith('SELECT COUNT(*) AS total')) return [[{ total: 2 }]];
  return [[]];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({ maxBidSchemaService: { ensureForTenant: vi.fn(async () => undefined) } }));

const { sdBidControlRepository, clearSdBidControlCache } = await import('../../repositories/sd-bid-control.repository.js');
const { checkSdBidControl, MAX_BID_CONTROL_CHECKS, resetSdBidControlLog, flagFromRefusals } = await import('../../services/sd-bid-control.service.js');
const { maxBidRepository, clearMaxBidCache } = await import('../../repositories/max-bid.repository.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { targetingReportRepository } = await import('../../repositories/targeting-report.repository.js');

const DB = 'esf_db_test';
const MKT = 'A1F83G8C2ARO7P';

beforeEach(() => {
  state.flagged = [];
  state.adGroups = [];
  state.failFlagRead = false;
  state.sql = [];
  clearSdBidControlCache();
  clearMaxBidCache();
  resetSdBidControlLog();
});

describe('sdBidControlRepository', () => {
  it('reads flagged ad groups with their goal', async () => {
    state.flagged = [{ ad_group_id: 'gA', goal_cpc: '0.1500' }, { ad_group_id: 'gB', goal_cpc: null }];
    const m = await sdBidControlRepository.controlledAdGroups(DB, MKT);
    expect([...m]).toEqual([['gA', 0.15], ['gB', null]]);
  });

  it('fails open when the columns are not there yet', async () => {
    state.failFlagRead = true;
    expect((await sdBidControlRepository.controlledAdGroups(DB, MKT)).size).toBe(0);
  });

  it('annotates SD rows only, by ad group', async () => {
    state.flagged = [{ ad_group_id: 'gA', goal_cpc: 0.15 }];
    const rows = await sdBidControlRepository.annotate(DB, [
      { campaign_type: 'SPONSORED_DISPLAY', ad_group_id: 'gA', marketplace_id: MKT },
      { campaign_type: 'SPONSORED_DISPLAY', ad_group_id: 'gB', marketplace_id: MKT },
      { campaign_type: 'SPONSORED_PRODUCTS', ad_group_id: 'gA', marketplace_id: MKT },
    ]);
    expect(rows.map((r) => [r.amazon_controls_bid, r.goal_cpc])).toEqual([[1, 0.15], [0, null], [0, null]]);
  });

  it('flags refused ad groups: updates the synced row, adds a row for one not synced yet', async () => {
    state.adGroups = [{ ad_group_id: 'gA' }];
    const n = await flagFromRefusals(DB, MKT, [
      { reason: 'Cannot update bid for this targeting clause when the ad group has an enabled optimization rule.', adGroupId: 'gA' },
      { reason: 'Cannot update bid ... enabled optimization rule', adGroupId: 'gNew', campaignId: 'c9' },
      { reason: 'bid too low', adGroupId: 'gOther' },
    ]);
    expect(n).toBe(2);
    const upd = state.sql.find((q) => q.s.startsWith('UPDATE advertising_campaign_ad_groups SET amazon_controls_bid = 1'));
    expect(upd?.p).toEqual([MKT, ['gA']]);
    const ins = state.sql.find((q) => q.s.startsWith('INSERT INTO advertising_campaign_ad_groups'));
    expect((ins?.p[0] as unknown[][])[0]).toEqual(['SPONSORED_DISPLAY', 'c9', 'gNew', MKT, 1, expect.any(Number), expect.any(Number)]);
  });

  it('flags nothing for other refusals', async () => {
    expect(await flagFromRefusals(DB, MKT, [{ reason: 'bid too low', adGroupId: 'g1' }])).toBe(0);
    expect(state.sql).toHaveLength(0);
  });
});

describe('checkSdBidControl (campaign-sync)', () => {
  const updates = () => state.sql.filter((q) => q.s.startsWith('UPDATE advertising_campaign_ad_groups'));

  it('checks never-checked ad groups first and stores the goal', async () => {
    state.adGroups = [{ ad_group_id: 'old', checked: 100 }, { ad_group_id: 'new', checked: 0 }];
    const read = vi.fn(async (id: string) => (id === 'new'
      ? [{ state: 'enabled', ruleConditions: [{ metricName: 'COST_PER_CLICK', threshold: 0.15 }] }]
      : []));
    const out = await checkSdBidControl({ getSdAdGroupOptimizationRules: read }, { dbName: DB, marketplaceId: MKT, userId: '192' }, ['old', 'new']);
    expect(read.mock.calls.map((c) => c[0])).toEqual(['new', 'old']);
    expect(out).toEqual({ checked: 2, controlled: 1 });
    expect(updates()[0]!.s).toContain('amazon_controls_bid = 1, goal_cpc = ?');
    expect(updates()[0]!.p.slice(0, 1)).toEqual([0.15]);
    expect(updates()[1]!.s).toContain('amazon_controls_bid = 0');
  });

  it(`reads at most ${MAX_BID_CONTROL_CHECKS} per sync`, async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `g${i}`);
    const read = vi.fn(async () => []);
    await checkSdBidControl({ getSdAdGroupOptimizationRules: read }, { dbName: DB, marketplaceId: MKT, userId: '1' }, ids);
    expect(read).toHaveBeenCalledTimes(MAX_BID_CONTROL_CHECKS);
  });

  it('a read error or an unknown answer keeps the previous value (only the checked time moves)', async () => {
    const read = vi.fn(async (id: string) => {
      if (id === 'err') throw new Error('Amazon Ads API 500');
      return { weird: true };
    });
    const out = await checkSdBidControl({ getSdAdGroupOptimizationRules: read }, { dbName: DB, marketplaceId: MKT, userId: '1' }, ['err', 'odd']);
    expect(out.controlled).toBe(0);
    for (const u of updates()) expect(u.s).toBe('UPDATE advertising_campaign_ad_groups SET bid_control_checked_at = ? WHERE ad_group_id = ? AND marketplace_id = ?');
  });

  it('stops after three errors in a row', async () => {
    const read = vi.fn(async () => { throw new Error('404'); });
    await checkSdBidControl({ getSdAdGroupOptimizationRules: read }, { dbName: DB, marketplaceId: MKT, userId: '1' }, ['a', 'b', 'c', 'd', 'e']);
    expect(read).toHaveBeenCalledTimes(3);
  });
});

describe('max bid list leaves Amazon-set SD bids alone', () => {
  it('overMax skips targets in a flagged SD ad group', async () => {
    state.flagged = [{ ad_group_id: 'gA', goal_cpc: 0.15 }];
    vi.spyOn(maxBidRepository, 'vcpmCampaignIds').mockResolvedValue(new Set());
    const rows = await maxBidRepository.overMax(DB, MKT, { SP: 0.25, SB: null, SD: 0.25, lower_existing: true });
    expect(rows.map((r) => r.keyword_id)).toEqual(['t2', 'k1']);
  });

  it('lists them as before when the flag cannot be read (fails open)', async () => {
    state.failFlagRead = true;
    vi.spyOn(maxBidRepository, 'vcpmCampaignIds').mockResolvedValue(new Set());
    const rows = await maxBidRepository.overMax(DB, MKT, { SP: 0.25, SB: null, SD: 0.25, lower_existing: true });
    expect(rows.map((r) => r.keyword_id)).toEqual(['t1', 't2', 'k1']);
  });
});

describe('report rows carry amazon_controls_bid / goal_cpc', () => {
  it('Keyword Report rows (listAllTargetingKeywords)', async () => {
    state.flagged = [{ ad_group_id: 'gA', goal_cpc: 0.15 }];
    const { rows } = await advertisingRepository.listAllTargetingKeywords(DB, { marketplace_id: MKT }, 20, 0);
    expect(rows.map((r) => [r['keyword_id'], r['amazon_controls_bid'], r['goal_cpc']])).toEqual([['t1', 1, 0.15], ['k1', 0, null]]);
    // ad_group_id is selected so the flag can be matched.
    expect(state.sql.find((q) => q.s.startsWith("SELECT id, COALESCE"))!.s).toContain('ad_group_id, ad_group_name');
  });

  it('Product & Audience Targeting rows', async () => {
    state.flagged = [{ ad_group_id: 'gA', goal_cpc: null }];
    const { rows } = await targetingReportRepository.listProductAudienceTargets(
      DB, { marketplace_id: MKT, start_date: '2026-10-01', end_date: '2026-10-30' } as never, 20, 0,
    );
    expect(rows.map((r) => [r['target_id'], r['amazon_controls_bid'], r['goal_cpc']])).toEqual([['t1', 1, null], ['t3', 0, null]]);
  });

  it('rows are returned unflagged when the flag cannot be read', async () => {
    state.failFlagRead = true;
    const { rows } = await advertisingRepository.listAllTargetingKeywords(DB, { marketplace_id: MKT }, 20, 0);
    expect(rows.map((r) => r['amazon_controls_bid'])).toEqual([0, 0]);
  });
});

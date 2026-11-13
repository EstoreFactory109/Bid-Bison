/**
 * The outside-change service with the tenant DB, Amazon and the other services faked:
 * History rows with Amazon's times, Bid Bison's own changes left out, no duplicates across
 * syncs, a failed history call falling back, the limits, Autopilot's note, and putting
 * budgets/placements back only when the seller asked for it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = { changes: [] as Row[], dayparted: [] as string[] };
const query = vi.fn(async (sql: string, p: unknown[] = []) => {
  const s = sql.replace(/\s+/g, ' ').trim();
  if (s.startsWith('INSERT INTO change_events')) {
    const cols = /\(([^)]+)\) VALUES/.exec(s)![1]!.split(',').map((c) => c.trim());
    for (let i = 0; i < p.length; i += cols.length) db.changes.push(Object.fromEntries(cols.map((c, j) => [c, p[i + j]])));
    return [{ insertId: db.changes.length }];
  }
  if (s.startsWith("SELECT entity_id, field, new_value, created_at FROM change_events WHERE marketplace_id = ? AND source <> 'outside'")) {
    const ids = p[2] as string[];
    return [db.changes.filter((c) => c['source'] !== 'outside' && ids.includes(String(c['entity_id'])) && Number(c['created_at']) >= Number(p[1]))];
  }
  if (s.startsWith("SELECT entity_id, field, new_value, created_at FROM change_events WHERE marketplace_id = ? AND source = 'outside'")) {
    const ids = p[2] as string[];
    return [db.changes.filter((c) => c['source'] === 'outside' && ids.includes(String(c['entity_id'])))];
  }
  if (s.startsWith('SELECT DISTINCT campaign_id FROM day_parting_campaign')) return [db.dayparted.map((campaign_id) => ({ campaign_id }))];
  if (s.startsWith('SELECT DISTINCT campaign_id FROM adv_day_parting')) return [[]];
  throw new Error(`unexpected SQL: ${s.slice(0, 90)}`);
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown[]) => query(s, p) }) }));

const limits = { max_bid: { SP: 0.25, SB: null, SD: null }, max_placement_pct: 0, max_daily_budget: { SP: 20, SB: null, SD: null }, lower_existing: false };
const getLimits = vi.fn(async () => ({ ...limits }));
const campaignsOverLimits = vi.fn(async () => [] as Row[]);
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidRepository: {
    getLimits: () => getLimits(), campaignsOverLimits: (...a: unknown[]) => campaignsOverLimits(...(a as [])),
    vcpmCampaignIds: async () => new Set<string>(),
  },
}));
const controlledAdGroups = vi.fn(async () => new Map<string, number | null>());
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({ sdBidControlRepository: { controlledAdGroups: () => controlledAdGroups() } }));
const addEvent = vi.fn();
const getSettings = vi.fn(async () => ({ mode: 'auto' }) as Row | null);
vi.mock('../../repositories/autopilot.repository.js', () => ({ autopilotRepository: { addEvent: (...a: unknown[]) => addEvent(...a), getSettings: () => getSettings() } }));
const paused = vi.fn(async () => false);
vi.mock('../../services/subscription-pause-gate.service.js', () => ({ subscriptionPauseGate: { shouldSkip: () => paused() } }));
const updateCampaign = vi.fn(async () => ({ affected_count: 1 }));
const updateCampaignPlacement = vi.fn(async () => ({ affected_count: 1 }));
vi.mock('../../services/advertising.service.js', () => ({ advertisingService: { updateCampaign: (...a: unknown[]) => updateCampaign(...(a as [])), updateCampaignPlacement: (...a: unknown[]) => updateCampaignPlacement(...(a as [])) } }));

const { outsideChangeService } = await import('../../services/outside-change.service.js');

const T0 = 1_793_000_000;
const ctxOf = (history: (() => Promise<Row[]>) | null) => ({
  userId: '192', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P',
  client: history ? { changeHistory: vi.fn(history) } : null,
});
const snapRow = (o: Row = {}) => ({ bid: 0.25, confirmed_at: T0, campaign_id: 'c1', campaign_name: '[ProductAI] Mice', ad_group_id: 'g1', ad_group_name: 'Ad group', label: 'gaming mouse', match_type: 'EXACT', campaign_type: 'SPONSORED_PRODUCTS', ...o });
const amazonEvents = [
  { entityType: 'KEYWORD', entityId: 'k1', changeType: 'BID_AMOUNT', previousValue: '0.25', newValue: '0.3', timestamp: (T0 + 11_340) * 1000 },
  { entityType: 'KEYWORD', entityId: 'k1', changeType: 'BID_AMOUNT', previousValue: '0.3', newValue: '0.45', timestamp: (T0 + 22_440) * 1000 },
];

beforeEach(() => {
  db.changes = []; db.dayparted = [];
  addEvent.mockReset(); getSettings.mockReset().mockResolvedValue({ mode: 'auto' }); paused.mockReset().mockResolvedValue(false);
  getLimits.mockReset().mockResolvedValue({ ...limits }); campaignsOverLimits.mockReset().mockResolvedValue([]);
  updateCampaign.mockClear(); updateCampaignPlacement.mockClear();
  controlledAdGroups.mockReset().mockResolvedValue(new Map());
});

describe('afterBidSync', () => {
  it("records each outside edit at Amazon's time, flags the 25p cap, and tells Autopilot", async () => {
    const snapshot = new Map([['k1', snapRow()], ['k2', snapRow({ label: 'mouse pad' })]]);
    const ctx = ctxOf(async () => amazonEvents);
    // k2 moved too, but Bid Bison set that value itself (a rule): not outside.
    db.changes.push({ entity_id: 'k2', field: 'bid', new_value: '0.2', created_at: T0 + 500, source: 'rule' });
    const r = await outsideChangeService.afterBidSync(ctx, snapshot, [{ keywordId: 'k1', bid: 0.45 }, { keywordId: 'k2', bid: 0.2 }, { keywordId: 'k3', bid: 0.9 }]);
    expect(r).toMatchObject({ found: 1, recorded: 2, timed: 2, over_limit: [{ entity_id: 'k1', value: 0.45, limit: 0.25 }] });
    const outside = db.changes.filter((c) => c['source'] === 'outside');
    expect(outside.map((c) => [c['entity_id'], c['field'], c['old_value'], c['new_value'], Number(c['created_at']) - T0])).toEqual([
      ['k1', 'bid', '0.25', '0.3', 11_340], ['k1', 'bid', '0.3', '0.45', 22_440],
    ]);
    expect(outside[0]).toMatchObject({ entity_type: 'keyword', entity_label: 'gaming mouse', campaign_name: '[ProductAI] Mice', source_name: 'Amazon console or another tool' });
    expect(ctx.client!.changeHistory).toHaveBeenCalledWith(['c1'], expect.any(Number), expect.any(Number));
    expect(addEvent).toHaveBeenCalledWith('esf_db_test', expect.objectContaining({ kind: 'outside_changes', message: expect.stringMatching(/2 change\(s\) to bids on 1 campaign\(s\) were made outside Bid Bison.*1 are above your account limits/) }));
  });

  it('a second sync over the same window writes nothing again', async () => {
    const snapshot = new Map([['k1', snapRow()]]);
    await outsideChangeService.afterBidSync(ctxOf(async () => amazonEvents), snapshot, [{ keywordId: 'k1', bid: 0.45 }]);
    const again = await outsideChangeService.afterBidSync(ctxOf(async () => amazonEvents), snapshot, [{ keywordId: 'k1', bid: 0.45 }]);
    expect(again.recorded).toBe(0);
    expect(db.changes.filter((c) => c['source'] === 'outside')).toHaveLength(2);
  });

  it('without Amazon history (failed call) it still records one row at the time it was found', async () => {
    const r = await outsideChangeService.afterBidSync(ctxOf(async () => { throw new Error('Amazon Ads API 429'); }), new Map([['k1', snapRow()]]), [{ keywordId: 'k1', bid: 0.45 }]);
    expect(r).toMatchObject({ recorded: 1, timed: 0 });
    expect(db.changes.at(-1)).toMatchObject({ old_value: '0.25', new_value: '0.45', source: 'outside' });
  });

  it('day-parted campaigns are not asked about in Amazon history', async () => {
    db.dayparted = ['c1'];
    const ctx = ctxOf(async () => amazonEvents);
    const r = await outsideChangeService.afterBidSync(ctx, new Map([['k1', snapRow()]]), [{ keywordId: 'k1', bid: 0.45 }]);
    expect(ctx.client!.changeHistory).not.toHaveBeenCalled();
    expect(r).toMatchObject({ recorded: 1, timed: 0 });
  });

  it('an SD bid in an ad group whose bid Amazon sets (cost control) is never compared', async () => {
    controlledAdGroups.mockResolvedValue(new Map([['gCtl', 0.15]]));
    const sd = (o: Row) => snapRow({ campaign_type: 'SPONSORED_DISPLAY', match_type: 'TARGETING_EXPRESSION', ...o });
    const r = await outsideChangeService.afterBidSync(ctxOf(null),
      new Map([['t1', sd({ ad_group_id: 'gCtl' })], ['t2', sd({ ad_group_id: 'g2' })]]),
      [{ keywordId: 't1', bid: 0.45 }, { keywordId: 't2', bid: 0.45 }]);
    expect(r.found).toBe(1);
    expect(db.changes.filter((c) => c['source'] === 'outside').map((c) => c['entity_id'])).toEqual(['t2']);
  });

  it('nothing moved: no query beyond the snapshot, no note', async () => {
    query.mockClear();
    const r = await outsideChangeService.afterBidSync(ctxOf(null), new Map([['k1', snapRow()]]), [{ keywordId: 'k1', bid: 0.25 }]);
    expect(r.found).toBe(0);
    expect(query).not.toHaveBeenCalled();
    expect(addEvent).not.toHaveBeenCalled();
  });

  it('Autopilot off: no diary line', async () => {
    getSettings.mockResolvedValue(null);
    await outsideChangeService.afterBidSync(ctxOf(null), new Map([['k1', snapRow()]]), [{ keywordId: 'k1', bid: 0.45 }]);
    expect(addEvent).not.toHaveBeenCalled();
  });
});

describe('afterCampaignSync', () => {
  const snap = (o: Row = {}) => new Map([['c1', { name: '[ProductAI] Mice', ad_type: 'SPONSORED_PRODUCTS', budget: 10, budget_at: T0, top: 0, rest: 0, product: 0, placements_at: T0, ...o }]]);

  it('placements changed outside are recorded (found time) and flagged against the 0% limit', async () => {
    const r = await outsideChangeService.afterCampaignSync(ctxOf(null), snap(), [{ campaign_id: 'c1', budget: 10, placements: { top: 20, rest: 0, product: 6 } }]);
    expect(r).toMatchObject({ found: 2, recorded: 2, timed: 0 });
    expect(r.over_limit.map((o) => o.field).sort()).toEqual(['placement_product', 'placement_top']);
    expect(db.changes.map((c) => [c['entity_type'], c['field'], c['old_value'], c['new_value']])).toEqual([
      ['campaign', 'placement_top', '0', '20'], ['campaign', 'placement_product', '0', '6'],
    ]);
  });

  it('placements never read before are not compared (first sync only sets the baseline)', async () => {
    const r = await outsideChangeService.afterCampaignSync(ctxOf(null), snap({ placements_at: null }), [{ campaign_id: 'c1', budget: 10, placements: { top: 20, rest: 0, product: 0 } }]);
    expect(r.found).toBe(0);
  });

  it("a budget Bid Bison set (the budget pacer) is not outside; Amazon's budget rule change is", async () => {
    db.changes.push({ entity_id: 'c1', field: 'budget', new_value: '12', created_at: T0 + 100, source: 'autopilot' });
    expect((await outsideChangeService.afterCampaignSync(ctxOf(null), snap(), [{ campaign_id: 'c1', budget: 12, placements: null }])).found).toBe(0);
    const r = await outsideChangeService.afterCampaignSync(ctxOf(null), snap(), [{ campaign_id: 'c1', budget: 30, placements: null }]);
    expect(r).toMatchObject({ found: 1, over_limit: [{ field: 'budget', value: 30, limit: 20 }] });
  });
});

describe('enforceCampaignLimits', () => {
  const over = [
    { campaign_id: 'c1', campaign_name: 'A', ad_type: 'SP', field: 'budget', value: 30, limit: 20 },
    { campaign_id: 'c1', campaign_name: 'A', ad_type: 'SP', field: 'placement_top', value: 20, limit: 0 },
  ];

  it('only when the seller asked for it: budgets and placements back to the limit, as "your account limit"', async () => {
    campaignsOverLimits.mockResolvedValue(over);
    expect(await outsideChangeService.enforceCampaignLimits('192', 'esf_db_test', 'A1F83G8C2ARO7P')).toBe(0);
    getLimits.mockResolvedValue({ ...limits, lower_existing: true });
    expect(await outsideChangeService.enforceCampaignLimits('192', 'esf_db_test', 'A1F83G8C2ARO7P')).toBe(2);
    expect(updateCampaign).toHaveBeenCalledWith('192', expect.objectContaining({ campaign_id: 'c1', budget: 20 }), { source: 'max_bid' });
    expect(updateCampaignPlacement).toHaveBeenCalledWith('192', expect.objectContaining({ placement: 'PLACEMENT_TOP', percentage: 0 }), { source: 'max_bid' });
  });

  it('never while the subscription is paused', async () => {
    getLimits.mockResolvedValue({ ...limits, lower_existing: true });
    campaignsOverLimits.mockResolvedValue(over);
    paused.mockResolvedValue(true);
    expect(await outsideChangeService.enforceCampaignLimits('192', 'esf_db_test', 'A1F83G8C2ARO7P')).toBe(0);
    expect(updateCampaign).not.toHaveBeenCalled();
  });
});

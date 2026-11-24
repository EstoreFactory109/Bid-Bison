/**
 * A stock rule's bands after a live guard run: amount bands cap the ad groups, percent bands
 * lock a cap per keyword from its bid on entry and keep it while the product stays in the band.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PctLock } from '../../utils/stock-rule.util.js';

let locks = new Map<string, PctLock>();
const targets = [
  { keyword_id: 'k1', ad_group_id: 'ag1', campaign_id: 'c1', bid: 0.4 },
  { keyword_id: 'k2', ad_group_id: 'ag1', campaign_id: 'c1', bid: 1 },
];
const replaceForRule = vi.fn(async (..._a: unknown[]) => undefined);
vi.mock('../../repositories/stock-bid-cap.repository.js', () => ({
  stockBidCapRepository: {
    replaceForRule: (...a: unknown[]) => replaceForRule(...a),
    pctLocks: async () => locks,
    spTargetsInAdGroups: async () => targets,
  },
}));
const enforceStockCaps = vi.fn(async () => ({ attempted: 2, lowered: 2, failed: 0, reason: null }));
vi.mock('../../services/max-bid.service.js', () => ({ maxBidService: { enforceStockCaps: () => enforceStockCaps() } }));

const { applyStockBidBands } = await import('../../services/stock-band-caps.service.js');

const bands = [{ min_days: 0, max_days: 14, bid_pct: 50 }, { min_days: 14, max_days: 30, bid_pct: 75 }, { min_days: 30, max_days: 60, max_bid: 0.5 }];
const run = (daysOfCover: number | null) => applyStockBidBands({
  userId: '192', dbName: 'db', marketplaceId: 'A1F83G8C2ARO7P', ruleId: 7, bands,
  judged: [{ asin: 'B0X', daysOfCover, spAdGroups: [{ ad_group_id: 'ag1', campaign_id: 'c1' }] }],
});
const pctRows = () => (replaceForRule.mock.calls.at(-1)![5] as Array<Record<string, unknown>>);
const amountRows = () => (replaceForRule.mock.calls.at(-1)![4] as Array<Record<string, unknown>>);

beforeEach(() => { locks = new Map(); replaceForRule.mockClear(); enforceStockCaps.mockClear(); });

describe('applyStockBidBands', () => {
  it('a percent band locks each keyword at that share of its bid, then lowers bids above it', async () => {
    const r = await run(20);
    expect(pctRows().map((x) => [x['keyword_id'], x['base_bid'], x['max_bid']])).toEqual([['k1', 0.4, 0.3], ['k2', 1, 0.75]]);
    expect(amountRows()).toEqual([]);
    expect(enforceStockCaps).toHaveBeenCalledOnce();
    expect(r).toMatchObject({ products: 1, pctProducts: 1 });
  });

  it('keeps the locked amount on the next check (the bid was lowered to it, the cap does not follow)', async () => {
    locks = new Map([['B0X|k1', { band_min_days: 14, bid_pct: 75, base_bid: 0.4, max_bid: 0.3, locked_at: 5 }]]);
    targets[0]!.bid = 0.3;
    await run(18);
    expect(pctRows().find((x) => x['keyword_id'] === 'k1')).toMatchObject({ max_bid: 0.3, base_bid: 0.4, locked_at: 5 });
    targets[0]!.bid = 0.4;
  });

  it('entering the 50% band takes 50% of the bid before the first cap', async () => {
    locks = new Map([['B0X|k1', { band_min_days: 14, bid_pct: 75, base_bid: 0.4, max_bid: 0.3, locked_at: 5 }]]);
    await run(9);
    expect(pctRows().find((x) => x['keyword_id'] === 'k1')).toMatchObject({ max_bid: 0.2, base_bid: 0.4, bid_pct: 50 });
  });

  it('an amount band caps the ad group, and out of every band the caps lift', async () => {
    await run(40);
    expect(amountRows()).toEqual([expect.objectContaining({ ad_group_id: 'ag1', max_bid: 0.5 })]);
    expect(pctRows()).toEqual([]);
    await run(90);
    expect(replaceForRule.mock.calls.at(-1)!.slice(3)).toEqual([['B0X'], [], []]);
  });

  it('a rule with no bands only clears what bands left behind', async () => {
    const r = await applyStockBidBands({ userId: '1', dbName: 'db', marketplaceId: 'A1F83G8C2ARO7P', ruleId: 7, bands: [], judged: [{ asin: 'B0X', daysOfCover: 3, spAdGroups: [] }] });
    expect(replaceForRule.mock.calls.at(-1)!.slice(3)).toEqual([['B0X'], []]);
    expect(r.lowered).toBeNull();
  });
});

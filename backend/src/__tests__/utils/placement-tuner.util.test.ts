/**
 * The AI's Top of Search tuning (ad expert, Nov 2026) and the spend-aware bid hold.
 */
import { describe, expect, it } from 'vitest';
import { decideTopOfSearch, topCeiling, type TunerInput } from '../../utils/placement-tuner.util.js';
import { holdForPlacements, placementHoldPct } from '../../utils/placement-cpc.util.js';
import { headlineFor, type CheckCounts } from '../../utils/ai-check.util.js';
import { placementWindow, tunableCampaigns } from '../../services/placement-tuner.service.js';
import { aiCheckStore, aiPlacementHold, type MasterScope } from '../../services/ai-check.service.js';

const base = (o: Partial<TunerInput> = {}): TunerInput => ({
  placements: { top: 20, rest: 5, product: 0 },
  // Top of Search ACoS 20%, Rest of Search ACoS 40%.
  top: { clicks: 40, spend: 20, sales: 100, orders: 5 },
  rest: { clicks: 20, spend: 20, sales: 50, orders: 2 },
  daysSinceLastChange: null,
  accountMaxPct: null,
  ...o,
});

describe('decideTopOfSearch: trigger', () => {
  it('raises by 10 points when Top of Search ACoS is 25%+ lower', () => {
    const d = decideTopOfSearch(base());
    expect(d).toMatchObject({ action: 'raise', from: 20, to: 30 });
    expect(d.reason).toContain('raised from 20% to 30%');
    expect(d.reason).not.toContain('—');
  });

  it('lowers by 10 points when Top of Search ACoS is 25%+ higher', () => {
    // Top 50%, Rest 20%.
    const d = decideTopOfSearch(base({ top: { clicks: 40, spend: 50, sales: 100, orders: 3 }, rest: { clicks: 20, spend: 10, sales: 50, orders: 2 } }));
    expect(d).toMatchObject({ action: 'lower', from: 20, to: 10 });
  });

  it('leaves a gap under 25% alone (both edges)', () => {
    // Top 32%, Rest 40%: 20% lower.
    expect(decideTopOfSearch(base({ top: { clicks: 40, spend: 32, sales: 100, orders: 4 } })).action).toBe('none');
    // Top exactly 0.75 x Rest: raises.
    expect(decideTopOfSearch(base({ top: { clicks: 40, spend: 30, sales: 100, orders: 4 } })).action).toBe('raise');
    // Top 48%, Rest 40%: 20% higher.
    expect(decideTopOfSearch(base({ top: { clicks: 40, spend: 48, sales: 100, orders: 4 } })).action).toBe('none');
  });

  it('needs 30 clicks on Top of Search and 10 on Rest of Search, with a sale there', () => {
    expect(decideTopOfSearch(base({ top: { clicks: 29, spend: 20, sales: 100, orders: 5 } })).action).toBe('none');
    expect(decideTopOfSearch(base({ top: null })).action).toBe('none');
    expect(decideTopOfSearch(base({ rest: { clicks: 9, spend: 20, sales: 50, orders: 2 } })).action).toBe('none');
    expect(decideTopOfSearch(base({ rest: { clicks: 30, spend: 20, sales: 0, orders: 0 } })).reason).toContain('no sale to compare');
  });

  it('Top of Search with no sale: lowers only once spend is 1.25 x Rest of Search cost per order', () => {
    // Rest pays 10 per order (20 spend, 2 orders): 12.5 is the line.
    const noSale = (spend: number) => decideTopOfSearch(base({ top: { clicks: 35, spend, sales: 0, orders: 0 } }));
    expect(noSale(12.4).action).toBe('none');
    expect(noSale(12.5)).toMatchObject({ action: 'lower', to: 10 });
  });

  it('never moves without the adjustments read from Amazon', () => {
    expect(decideTopOfSearch(base({ placements: null })).action).toBe('none');
  });
});

describe('decideTopOfSearch: limits', () => {
  it('one change per campaign every 14 days', () => {
    expect(decideTopOfSearch(base({ daysSinceLastChange: 13.9 })).action).toBe('none');
    expect(decideTopOfSearch(base({ daysSinceLastChange: 14 })).action).toBe('raise');
  });

  it('stays within 0% to 100%', () => {
    expect(decideTopOfSearch(base({ placements: { top: 95, rest: 0, product: 0 } }))).toMatchObject({ action: 'raise', to: 100 });
    expect(decideTopOfSearch(base({ placements: { top: 100, rest: 0, product: 0 } })).action).toBe('none');
    const worse = { top: { clicks: 40, spend: 50, sales: 100, orders: 3 }, rest: { clicks: 20, spend: 10, sales: 50, orders: 2 } };
    expect(decideTopOfSearch(base({ ...worse, placements: { top: 5, rest: 0, product: 0 } }))).toMatchObject({ action: 'lower', to: 0 });
    expect(decideTopOfSearch(base({ ...worse, placements: { top: 0, rest: 0, product: 0 } })).action).toBe('none');
  });

  it('a value above the max is only ever lowered', () => {
    expect(decideTopOfSearch(base({ placements: { top: 150, rest: 0, product: 0 } })).action).toBe('none');
    const worse = { top: { clicks: 40, spend: 50, sales: 100, orders: 3 }, rest: { clicks: 20, spend: 10, sales: 50, orders: 2 } };
    expect(decideTopOfSearch(base({ ...worse, placements: { top: 150, rest: 0, product: 0 } }))).toMatchObject({ action: 'lower', to: 140 });
  });

  it('respects the account placement limit, never above 100', () => {
    expect(topCeiling(null)).toBe(100);
    expect(topCeiling(50)).toBe(50);
    expect(topCeiling(250)).toBe(100);
    expect(decideTopOfSearch(base({ accountMaxPct: 25 }))).toMatchObject({ action: 'raise', to: 25 });
    expect(decideTopOfSearch(base({ accountMaxPct: 20 })).action).toBe('none');
    expect(decideTopOfSearch(base({ accountMaxPct: 250, placements: { top: 100, rest: 0, product: 0 } })).action).toBe('none');
  });

  it('never touches Rest of Search or Product pages (only the top % is returned)', () => {
    const d = decideTopOfSearch(base({ placements: { top: 20, rest: 70, product: 40 } }));
    expect(d.from).toBe(20);
    expect(d.to).toBe(30);
  });
});

describe('placementHoldPct (the 50% rule)', () => {
  const pl = { top: 50, rest: 20, product: 10 };
  it('the highest adjustment when Top of Search takes more than half the spend', () => {
    expect(placementHoldPct(pl, { top: 60, rest: 30, product: 10 })).toBe(50);
  });
  it('otherwise the adjustment of the placement that takes most of the spend', () => {
    expect(placementHoldPct(pl, { top: 50, rest: 50 })).toBe(50); // exactly half: tie, top first
    expect(placementHoldPct(pl, { top: 30, rest: 50, product: 20 })).toBe(20);
    expect(placementHoldPct(pl, { top: 10, rest: 20, product: 70 })).toBe(10);
  });
  it('no hold when Off Amazon takes most of the spend', () => {
    expect(placementHoldPct(pl, { top: 10, rest: 10, off: 80 })).toBeNull();
  });
  it('no spend known: the highest adjustment, as before', () => {
    expect(placementHoldPct(pl, null)).toBe(50);
    expect(placementHoldPct(pl, {})).toBe(50);
    expect(placementHoldPct(null, { top: 10 })).toBeNull();
  });
  it('holdForPlacements uses it', () => {
    // 0.30 max, rest +20% takes most spend: ceiling 0.25 (not 0.20 from the top +50%).
    expect(holdForPlacements(0.3, [0.3], pl, 0.02, 2, { top: 20, rest: 80 })).toEqual({ bid: 0.25, held: true });
    expect(holdForPlacements(0.3, [0.3], pl, 0.02, 2, { top: 80, rest: 20 })).toEqual({ bid: 0.2, held: true });
    expect(holdForPlacements(0.3, [0.3], pl, 0.02, 2, { off: 80, rest: 20 })).toEqual({ bid: 0.3, held: false });
  });
});

describe('check report and scope', () => {
  const c: CheckCounts = {
    strategies: 1, campaigns: 3, seen: 10, raised: 0, lowered: 0, measuring: 0, kept: 0, left_alone: 10,
    judged_worked: 0, judged_flat: 0, judged_worse: 0,
  };
  it('the headline counts placement changes', () => {
    expect(headlineFor({ ...c, placement_raised: 2, placement_lowered: 1 })).toContain('Top of Search boost raised on 2 campaigns, lowered on 1 campaign');
    expect(headlineFor({ ...c, seen: 0, placement_raised: 1 })).toContain('Top of Search boost raised on 1 campaign');
    expect(headlineFor(c)).not.toContain('Top of Search');
  });

  it('only SP AI bid strategies, the lowest master owning a shared campaign', () => {
    const m = tunableCampaigns([
      { id: 9, rule_mode: 'AI_STRATEGY', rule_type: 'bid', description: '{"ad_type":"SPONSORED_PRODUCTS"}', campaign_list: '{"c1":"A","c2":"B"}' },
      { id: 4, rule_mode: 'AI_STRATEGY', rule_type: 'bid', description: '', campaign_list: '{"c2":"B"}' },
      { id: 5, rule_mode: 'AI_STRATEGY', rule_type: 'bid', description: '{"ad_type":"SPONSORED_BRANDS"}', campaign_list: '{"c3":"C"}' },
      { id: 6, rule_mode: 'auto-run', rule_type: 'bid', description: '', campaign_list: '{"c4":"D"}' },
      { id: 7, rule_mode: 'AI_STRATEGY', rule_type: 'search_term', description: '', campaign_list: '{"c5":"E"}' },
    ]);
    expect([...m]).toEqual([['c2', 4], ['c1', 9]]);
  });

  it('reads 14 settled days (SP lag 3)', () => {
    expect(placementWindow('2026-11-24')).toEqual({ start: '2026-11-07', end: '2026-11-20' });
  });

  it('bids wait in a campaign whose placement this check changed, only inside an AI scope', () => {
    const scope = { check: { placementChanged: new Map([['c1', { direction: 'raise', from: 0, to: 10, campaignName: null }]]) } } as unknown as MasterScope;
    expect(aiCheckStore.run(scope, () => aiPlacementHold('c1'))).toBe(true);
    expect(aiCheckStore.run(scope, () => aiPlacementHold('c2'))).toBe(false);
    expect(aiPlacementHold('c1')).toBe(false);
  });
});

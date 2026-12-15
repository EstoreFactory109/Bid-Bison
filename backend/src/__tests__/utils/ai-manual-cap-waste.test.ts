/**
 * Tester follow-ups (Nov 2026):
 *  A. That Mouse capped low-stock products at 13p in the Amazon console and the AI raised them
 *     again: a person's own lower bid is now the AI's ceiling (manualCeilings and friends), and a
 *     stock rule can cap bids by days of stock (stock-rule.util bands).
 *  B. Vitalura's "collagen peptide powder" spent $19.05 with no order on a $49.99 product at a
 *     25% target and was "on track": the no-sale tier now also acts on spend above what an
 *     order may cost (wasteVerdict), and says why when it waits.
 */
import { describe, expect, it } from 'vitest';
import {
  MANUAL_CAP_HOLD_DAYS, WASTE_MIN_CLICKS, allowedCostPerOrder, applyManualCeiling, capDay, heldText,
  isNoConvertTier, manualCapRestore, manualCapText, manualCeilings, manualRestoreText, raiseBrokeCeiling,
  ROLLBACK_PREFIX, tierMinClicks, wasteVerdict, type PriorBidChange,
} from '../../utils/ai-raise.util.js';
import {
  bandFor, bandLabel, parseStockBidBands, stockBidBandsProblem, stockCapText, summarizeStockRule,
} from '../../utils/stock-rule.util.js';
import { headlineFor, type CheckCounts } from '../../utils/ai-check.util.js';

const at = (ymd: string): number => Date.parse(`${ymd}T00:15:00Z`) / 1000;

describe('manualCeilings', () => {
  it('keeps the newest human change per keyword when it lowered the bid', () => {
    const m = manualCeilings([
      { entity_id: 'k1', old_value: '0.18', new_value: '0.13', source: 'outside', created_at: at('2026-11-10') },
      { entity_id: 'k2', old_value: '0.20', new_value: '0.15', source: 'you', created_at: at('2026-11-08') },
      { entity_id: 'k2', old_value: '0.15', new_value: '0.22', source: 'you', created_at: at('2026-11-09') }, // raised again: no ceiling
      { entity_id: 'k3', old_value: '0.30', new_value: '0.10', source: 'rule', created_at: at('2026-11-09') }, // automation: ignored
      { entity_id: 'k4', old_value: '0.30', new_value: '0.25', source: 'bmate', created_at: at('2026-11-09') },
      { entity_id: 'k5', old_value: null, new_value: '0.25', source: 'you', created_at: at('2026-11-09') }, // unknown old: no ceiling
    ]);
    expect([...m.keys()].sort()).toEqual(['k1', 'k4']);
    expect(m.get('k1')).toEqual({ bid: 0.13, at: at('2026-11-10'), source: 'outside' });
  });

  it('a later AI change does not lift it; the window is two weeks', () => {
    expect(MANUAL_CAP_HOLD_DAYS).toBe(14);
    const m = manualCeilings([
      { entity_id: 'k1', old_value: '0.18', new_value: '0.13', source: 'outside', created_at: at('2026-11-10') },
      { entity_id: 'k1', old_value: '0.13', new_value: '0.15', source: 'rule', created_at: at('2026-11-10') + 3600 },
    ]);
    expect(m.get('k1')?.bid).toBe(0.13);
  });
});

describe('applyManualCeiling', () => {
  const cap = { bid: 0.13, at: at('2026-11-10'), source: 'outside' };
  it('holds a raise at the seller bid, never above it', () => {
    expect(applyManualCeiling(0.13, 0.15, cap)).toEqual({ bid: 0.13, held: true });
    expect(applyManualCeiling(0.11, 0.15, cap)).toEqual({ bid: 0.13, held: true });
    expect(applyManualCeiling(0.11, 0.12, cap)).toEqual({ bid: 0.12, held: false });
  });
  it('never touches a cut, or a keyword without a ceiling', () => {
    expect(applyManualCeiling(0.13, 0.1, cap)).toEqual({ bid: 0.1, held: false });
    expect(applyManualCeiling(0.13, 0.2, undefined)).toEqual({ bid: 0.2, held: false });
  });
  it('a bid already above it is not raised further', () => {
    expect(applyManualCeiling(0.15, 0.17, cap)).toEqual({ bid: 0.15, held: true });
  });
  it('says whose bid and when', () => {
    expect(capDay(cap.at)).toBe('10 Nov');
    expect(manualCapText(cap, '£')).toBe('held at your own bid of £0.13, set in the Amazon console on 10 Nov');
  });
});

describe('manualCapRestore', () => {
  const cap = { bid: 0.13, at: at('2026-11-10'), source: 'outside' };
  const raise: PriorBidChange = { verdict: 'measuring', direction: 'raise', oldBid: 0.13, newBid: 0.15, date: '2026-11-10' };
  it('takes an AI raise above the seller bid back to it while it stands', () => {
    expect(raiseBrokeCeiling(raise, cap)).toBe(true);
    expect(manualCapRestore(raise, cap, 0.15)).toBe(0.13);
    expect(manualRestoreText(raise, cap, '£').startsWith(ROLLBACK_PREFIX)).toBe(true);
  });
  it('leaves it when the bid moved since, the raise came first, or it was a cut', () => {
    expect(manualCapRestore(raise, cap, 0.14)).toBeNull();
    expect(manualCapRestore({ ...raise, date: '2026-11-09' }, cap, 0.15)).toBeNull();
    expect(manualCapRestore({ ...raise, direction: 'lower', oldBid: 0.2, newBid: 0.15 }, cap, 0.15)).toBeNull();
    expect(manualCapRestore(raise, undefined, 0.15)).toBeNull();
  });
});

describe('the waste rule', () => {
  const m4 = [{ attribute: 'clicks', operator: '>=', value: 20 }, { attribute: 'unit_ordered', operator: '=', value: 0 }];
  it('finds the no-sale tier and its click minimum', () => {
    expect(isNoConvertTier(m4, 'DECREASE')).toBe(true);
    expect(isNoConvertTier(m4, 'SET_TO')).toBe(true);
    expect(isNoConvertTier(m4, 'INCREASE')).toBe(false);
    expect(isNoConvertTier([{ attribute: 'acos', operator: '>', value: 30 }], 'DECREASE')).toBe(false);
    expect(tierMinClicks(m4)).toBe(20);
    expect(tierMinClicks([{ attribute: 'clicks', operator: '>', value: 9 }])).toBe(10);
  });

  it('allowed cost per order is price x target ACoS', () => {
    expect(allowedCostPerOrder(49.99, 25)).toBe(12.5);
    expect(allowedCostPerOrder(49.99, 33)).toBe(16.5);
    expect(allowedCostPerOrder(null, 25)).toBeNull();
    expect(allowedCostPerOrder(49.99, null)).toBeNull();
  });

  it('cuts the Vitalura keyword: $19.05 spent, no order, $12.50 allowed', () => {
    const v = wasteVerdict({ clicks: WASTE_MIN_CLICKS, spend: 19.05, orders: 0, allowedCpo: 12.5, minClicks: 20, cur: '$' });
    expect(v?.act).toBe(true);
    expect(v?.reason).toContain('$19.05');
    expect(v?.reason).toContain('$12.50');
  });

  it('never for a keyword with an order, or with no spend', () => {
    expect(wasteVerdict({ clicks: 30, spend: 90, orders: 1, allowedCpo: 12.5, minClicks: 20, cur: '$' })).toBeNull();
    expect(wasteVerdict({ clicks: 3, spend: 0, orders: 0, allowedCpo: 12.5, minClicks: 20, cur: '$' })).toBeNull();
  });

  it("waits for the account's own click threshold when given", () => {
    expect(wasteVerdict({ clicks: 12, spend: 19.05, orders: 0, allowedCpo: 12.5, minClicks: 20, cur: '$', wasteClicks: 15 })?.act).toBe(false);
    expect(wasteVerdict({ clicks: 15, spend: 19.05, orders: 0, allowedCpo: 12.5, minClicks: 20, cur: '$', wasteClicks: 15 })?.act).toBe(true);
  });

  it('says why it waits', () => {
    const few = wasteVerdict({ clicks: WASTE_MIN_CLICKS - 1, spend: 20, orders: 0, allowedCpo: 12.5, minClicks: 20, cur: '£' });
    expect(few).toEqual({ act: false, reason: expect.stringContaining(`only ${WASTE_MIN_CLICKS - 1} clicks so far`) });
    const under = wasteVerdict({ clicks: 8, spend: 5, orders: 0, allowedCpo: 16.5, minClicks: 20, cur: '£' });
    expect(under?.act).toBe(false);
    expect(under?.reason).toBe('8 clicks, £5.00 spent with no sale yet, under the 20-click minimum; spend is under the £16.50 an order may cost, so the AI is waiting');
    expect(wasteVerdict({ clicks: 8, spend: 5, orders: 0, allowedCpo: null, minClicks: 20, cur: '£' })?.reason).toContain('no order value known');
  });

  it('held reasons read plainly, without em dashes', () => {
    const text = heldText('above_target', { clicks: 30, orders: 3, acos: 40 }, 25);
    expect(text).toBe('Raise held: ACoS 40% is above the 25% target');
    expect(heldText('step_capped', { clicks: 1, orders: 1, acos: 1 }, null)).toBeNull();
  });
});

describe('max bid by days of stock (bands)', () => {
  const bands = [{ min_days: 10, max_days: null, max_bid: 0.18 }, { min_days: 5, max_days: 10, max_bid: 0.13 }];
  it('reads bands from the sub-rule or its filtered_by, sorted, dropping bad rows', () => {
    expect(parseStockBidBands({ filtered_by: JSON.stringify({ max_bid_bands: bands }) })).toEqual([bands[1], bands[0]]);
    expect(parseStockBidBands({ max_bid_bands: [...bands, { min_days: 3, max_days: 2, max_bid: 0.1 }, { min_days: 1, max_bid: 0 }] })).toHaveLength(2);
    expect(parseStockBidBands({ filtered_by: '[]' })).toEqual([]);
    expect(summarizeStockRule([{ rule_type: 'products', criteria: '[]', filtered_by: { max_bid_bands: bands } }]).max_bid_bands).toHaveLength(2);
  });

  it('validates on save: minimum bid, order, overlap', () => {
    expect(stockBidBandsProblem(bands, 0.02)).toBeNull();
    expect(stockBidBandsProblem([], 0.02)).toBeNull();
    expect(stockBidBandsProblem([{ min_days: 5, max_days: 10, max_bid: 0.01 }], 0.02)).toContain('at least 0.02');
    expect(stockBidBandsProblem([{ min_days: 10, max_days: 5, max_bid: 0.1 }], 0.02)).toContain('end above 10');
    expect(stockBidBandsProblem([{ min_days: 5, max_days: 12, max_bid: 0.13 }, { min_days: 10, max_days: null, max_bid: 0.18 }], 0.02)).toContain('overlap');
    expect(stockBidBandsProblem([{ min_days: 5, max_days: null, max_bid: 0.13 }, { min_days: 10, max_days: null, max_bid: 0.18 }], 0.02)).toContain('overlap');
    expect(stockBidBandsProblem([{ max_days: 5, max_bid: 0.13 }], 0.02)).toContain('starts at');
  });

  it('picks the band for the days of cover (unlimited cover = open-ended band)', () => {
    const b = parseStockBidBands({ max_bid_bands: bands });
    expect(bandFor(b, 4.9)).toBeNull();
    expect(bandFor(b, 5)?.max_bid).toBe(0.13);
    expect(bandFor(b, 9.99)?.max_bid).toBe(0.13);
    expect(bandFor(b, 10)?.max_bid).toBe(0.18);
    expect(bandFor(b, null)?.max_bid).toBe(0.18);
    expect(bandFor([b[0]!], null)).toBeNull();
    expect(bandLabel(b[0]!)).toBe('5 to 10 days');
    expect(stockCapText(7, 0.13, '£')).toBe('stock rule: 7 days of cover, max £0.13');
  });
});

describe('check headline', () => {
  const base: CheckCounts = {
    strategies: 1, campaigns: 2, seen: 97, raised: 0, lowered: 1, measuring: 0, kept: 0, left_alone: 90,
    judged_worked: 0, judged_flat: 0, judged_worse: 0,
  };
  it('names waste cuts inside the cuts, and keywords being watched', () => {
    // Raises stopped at the seller's bid are rows under Held back (or a smaller raise), not a group of their own.
    const line = headlineFor({ ...base, waste_cut: 1, manual_cap: 2, watching: 6 });
    expect(line).toContain('1 bid adjusted (1 lowered; 1 keyword with no sale cut for spending more than an order may cost)');
    expect(line).not.toContain('stopped at your own lower bid');
    expect(line).toContain('6 with spend and no sale yet, watched');
    expect(line).not.toContain('—');
  });
});

describe('wasteStep', () => {
  it('limits a waste-only cut to 20% a check and leaves raises and small cuts alone', async () => {
    const { wasteStep } = await import('../../utils/ai-raise.util.js');
    expect(wasteStep(1.0, 0.02, 2)).toBe(0.8);   // a "set to the floor" tier
    expect(wasteStep(2.24, 1.79, 2)).toBe(1.79); // the tier's own 20% stays as it is
    expect(wasteStep(1.0, 0.9, 2)).toBe(0.9);
    expect(wasteStep(1.0, 1.2, 2)).toBe(1.2);
  });
});

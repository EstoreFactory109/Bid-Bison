/**
 * Max bid bands as a percent of the bid (ad expert review, Nov 2026): parsing, the save check,
 * and the lock that keeps a percent cap from stepping the bid down every check.
 */
import { describe, expect, it } from 'vitest';
import {
  bandFor, bandLimitText, DEFAULT_STOCK_BID_BANDS, lockPctCap, parseStockBidBands, stockBidBandsProblem, stockCapText,
  type PctLock, type StockBidBand,
} from '../../utils/stock-rule.util.js';

const limits = { minBid: 0.02, decimals: 2 };
const pct = (min: number, max: number | null, bid_pct: number) => ({ min_days: min, max_days: max, bid_pct });

describe('parseStockBidBands with percent bands', () => {
  it('reads amount and percent bands side by side, sorted', () => {
    const bands = parseStockBidBands({ max_bid_bands: [{ min_days: 14, max_days: 30, bid_pct: 75 }, { min_days: 0, max_days: 14, max_bid: 0.1 }] });
    expect(bands).toEqual([{ min_days: 0, max_days: 14, max_bid: 0.1 }, { min_days: 14, max_days: 30, bid_pct: 75 }]);
  });
  it('drops a row with both an amount and a percent, or a percent out of 1 to 100', () => {
    expect(parseStockBidBands({ max_bid_bands: [{ min_days: 0, max_days: 7, max_bid: 0.1, bid_pct: 50 }] })).toEqual([]);
    expect(parseStockBidBands({ max_bid_bands: [{ min_days: 0, max_days: 7, bid_pct: 0 }, { min_days: 7, max_days: 9, bid_pct: 101 }] })).toEqual([]);
  });
  it('saved amount-only rules read exactly as before', () => {
    expect(parseStockBidBands({ filtered_by: '{"max_bid_bands":[{"min_days":5,"max_days":10,"max_bid":0.13}]}' }))
      .toEqual([{ min_days: 5, max_days: 10, max_bid: 0.13 }]);
  });
});

describe('stockBidBandsProblem with percent bands', () => {
  it('accepts the new defaults', () => {
    expect(stockBidBandsProblem(DEFAULT_STOCK_BID_BANDS, 0.02)).toBeNull();
  });
  it('refuses a percent outside 1 to 100', () => {
    expect(stockBidBandsProblem([pct(0, 14, 0)], 0.02)).toMatch(/between 1 and 100/);
    expect(stockBidBandsProblem([pct(0, 14, 120)], 0.02)).toMatch(/between 1 and 100/);
  });
  it('refuses a band with both an amount and a percent', () => {
    expect(stockBidBandsProblem([{ min_days: 0, max_days: 14, max_bid: 0.1, bid_pct: 50 }], 0.02)).toMatch(/not both/);
  });
  it('refuses a band with neither', () => {
    expect(stockBidBandsProblem([{ min_days: 0, max_days: 14 }], 0.02)).toMatch(/max bid or a % of the bid/);
  });
  it('refuses overlap between an amount and a percent band', () => {
    expect(stockBidBandsProblem([pct(0, 14, 50), { min_days: 10, max_days: 20, max_bid: 0.2 }], 0.02)).toMatch(/overlap/);
  });
  it('does not apply the minimum bid to a percent', () => {
    expect(stockBidBandsProblem([pct(0, 14, 1)], 0.02)).toBeNull();
  });
});

describe('words for a band', () => {
  it('names the limit', () => {
    expect(bandLimitText(pct(0, 14, 50), '£')).toBe('50% of the bid');
    expect(bandLimitText({ min_days: 0, max_days: 14, max_bid: 0.13 }, '£')).toBe('£0.13');
  });
  it('History reason says the percent', () => {
    expect(stockCapText(9, 0.1, '£', 50)).toBe('stock rule: 9 days of cover, max £0.1, 50% of the bid');
    expect(stockCapText(9, 0.13, '£')).toBe('stock rule: 9 days of cover, max £0.13');
  });
});

describe('lockPctCap: the amount is locked when the product enters the band', () => {
  const b75 = pct(14, 30, 75) as StockBidBand & { bid_pct: number };
  const b50 = pct(0, 14, 50) as StockBidBand & { bid_pct: number };

  it('first entry takes the percent of the bid now', () => {
    expect(lockPctCap(null, b75, 0.4, limits, 100)).toEqual({ band_min_days: 14, bid_pct: 75, base_bid: 0.4, max_bid: 0.3, locked_at: 100 });
  });

  it('later checks in the same band keep the locked amount, even after the bid was lowered to it', () => {
    const first = lockPctCap(null, b75, 0.4, limits, 100)!;
    // The bid is now 0.30 (lowered by the cap). Recomputing would give 0.22, then 0.16 ...
    const again = lockPctCap(first, b75, 0.3, limits, 200);
    expect(again).toBe(first);
    expect(again!.max_bid).toBe(0.3);
  });

  it('moving to another percent band starts from the bid before the first cap', () => {
    const first = lockPctCap(null, b75, 0.4, limits, 100)!;
    const next = lockPctCap(first, b50, 0.3, limits, 300)!;
    expect(next).toEqual({ band_min_days: 0, bid_pct: 50, base_bid: 0.4, max_bid: 0.2, locked_at: 300 });
    // And back up to the 75% band: 75% of the same original bid again.
    expect(lockPctCap(next, b75, 0.2, limits, 400)!.max_bid).toBe(0.3);
  });

  it('a changed percent on the same band re-locks from the same base', () => {
    const first = lockPctCap(null, b75, 0.4, limits, 100)!;
    expect(lockPctCap(first, { ...b75, bid_pct: 60 }, 0.3, limits, 200)!.max_bid).toBe(0.24);
  });

  it('never under the minimum bid, and nothing without a bid', () => {
    expect(lockPctCap(null, pct(0, 14, 10) as StockBidBand & { bid_pct: number }, 0.05, limits, 1)!.max_bid).toBe(0.02);
    expect(lockPctCap(null, b75, null, limits, 1)).toBeNull();
    expect(lockPctCap(null, b75, 0, limits, 1)).toBeNull();
  });

  it('rounds down to the currency, so the cap is never above the percent', () => {
    expect(lockPctCap(null, b75, 0.33, limits, 1)!.max_bid).toBe(0.24);
    expect(lockPctCap(null, b75, 133, { minBid: 2, decimals: 0 }, 1)!.max_bid).toBe(99);
  });

  it('the default bands cover under 30 days, 50% under 14', () => {
    expect(bandFor(DEFAULT_STOCK_BID_BANDS, 20)?.bid_pct).toBe(75);
    expect(bandFor(DEFAULT_STOCK_BID_BANDS, 9)?.bid_pct).toBe(50);
    expect(bandFor(DEFAULT_STOCK_BID_BANDS, 30)).toBeNull();
    const lock: PctLock = { band_min_days: 0, bid_pct: 50, base_bid: 1, max_bid: 0.5, locked_at: 1 };
    expect(lockPctCap(lock, bandFor(DEFAULT_STOCK_BID_BANDS, 3) as StockBidBand & { bid_pct: number }, 0.5, limits, 2)).toBe(lock);
  });
});

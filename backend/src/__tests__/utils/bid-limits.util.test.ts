/**
 * Tests for bid-limits.util — the per-marketplace bid floor.
 *
 * The property that matters is not any single figure: it is that EVERY marketplace we
 * support resolves to something, and that nothing silently falls back to a US cent in a
 * currency where a cent is not a bid. Those are the tests that survive the table being
 * corrected against Amazon's console.
 */
import { describe, it, expect } from 'vitest';
import {
  minBidFromRefusal,
  getBidLimits,
  getBidLimitsForCurrency,
  roundBidForMarketplace,
} from '../../utils/bid-limits.util.js';
import { MARKETPLACE_LIST } from '../../utils/marketplace.data.js';

const US = 'ATVPDKIKX0DER';
const JP = 'A1VC38T7YXB528';
const IN = 'A21TJRUUN4KGV';
const DE = 'A1PA6795UKMFR9';
const ZA = 'AE08WJ6YKNBMC'; // the one with no currency recorded

describe('getBidLimits', () => {
  it('gives every marketplace that has a currency a floor', () => {
    const missing = MARKETPLACE_LIST
      .filter((m) => m.currency_code)
      .filter((m) => getBidLimits(m.id).minBid == null)
      .map((m) => `${m.name} (${m.currency_code})`);
    expect(missing).toEqual([]);
  });

  it('never returns a floor of zero or a negative one', () => {
    for (const m of MARKETPLACE_LIST) {
      const { minBid } = getBidLimits(m.id);
      if (minBid != null) expect(minBid).toBeGreaterThan(0);
    }
  });

  it('denominates the floor in the marketplace currency, not dollars', () => {
    expect(getBidLimits(US).minBid).toBe(0.02);
    expect(getBidLimits(DE)).toMatchObject({ currency: 'EUR', minBid: 0.02 });
    // The whole point of the table: 0.02 is not a bid in yen or rupees.
    expect(getBidLimits(JP).minBid).toBeGreaterThan(0.02);
    expect(getBidLimits(IN).minBid).toBeGreaterThan(0.02);
  });

  it('marks yen as having no minor unit', () => {
    expect(getBidLimits(JP).decimals).toBe(0);
    expect(getBidLimits(US).decimals).toBe(2);
  });

  it('reports "unknown" rather than guessing when the currency is not recorded', () => {
    expect(getBidLimits(ZA)).toEqual({ currency: null, minBid: null, decimals: 2 });
  });

  it('reports "unknown" for an unrecognised marketplace id, null or empty string', () => {
    for (const id of ['not-a-marketplace', '', null, undefined]) {
      expect(getBidLimits(id as string).minBid).toBeNull();
    }
  });

  it('keeps the currency it was given even when it has no entry, so logs name it', () => {
    expect(getBidLimitsForCurrency('XYZ')).toEqual({ currency: 'XYZ', minBid: null, decimals: 2 });
  });

  it('is case-insensitive about currency codes', () => {
    expect(getBidLimitsForCurrency('jpy')).toEqual(getBidLimitsForCurrency('JPY'));
  });
});

describe('roundBidForMarketplace', () => {
  it('rounds to cents where the currency has them', () => {
    expect(roundBidForMarketplace(1.2349, US)).toBe(1.23);
  });

  it('rounds to whole yen, a fractional yen is not a bid Amazon accepts', () => {
    expect(roundBidForMarketplace(12.34, JP)).toBe(12);
    expect(roundBidForMarketplace(12.6, JP)).toBe(13);
  });

  it('falls back to cents for an unknown marketplace', () => {
    expect(roundBidForMarketplace(1.239, 'nope')).toBe(1.24);
  });
});

describe('minBidFromRefusal', () => {
  it("reads Amazon's minimum from a refusal", () => {
    expect(minBidFromRefusal('Keyword was specified with a wrong bid or empty value : 0.14 [minBid: 0.15, maxBid: 31.0]')).toBe(0.15);
    expect(minBidFromRefusal('Bid is lower than the minimum allowed by the marketplace')).toBeNull();
    expect(minBidFromRefusal(null)).toBeNull();
  });
});

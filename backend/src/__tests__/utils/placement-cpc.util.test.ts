/**
 * Placement adjustments and the real cost per click (That Mouse, UK, Oct 2026): Amazon charges
 * up to bid x (1 + placement %), so 25p bids with Top of search at +20% cost up to 30p.
 */
import { describe, expect, it } from 'vitest';
import {
  cpcWarning, highestPlacement, holdForPlacements, maxPossibleCpc, placementAwareCeiling, placementOfLabel, placementToSend,
} from '../../utils/placement-cpc.util.js';
import { campaignIdsOf } from '../../repositories/placement.repository.js';

describe('placementOfLabel', () => {
  it('reads the SP placement report labels (and the newer names)', () => {
    expect(placementOfLabel('Top of Search on-Amazon')).toBe('top');
    expect(placementOfLabel('Other on-Amazon')).toBe('rest');
    expect(placementOfLabel('Detail Page on-Amazon')).toBe('product');
    expect(placementOfLabel('Rest of Search')).toBe('rest');
    expect(placementOfLabel('Product Pages')).toBe('product');
    expect(placementOfLabel('Off Amazon')).toBeNull();
    expect(placementOfLabel('')).toBeNull();
  });
});

describe('the most one click can cost', () => {
  it('bid x (1 + the highest placement %)', () => {
    expect(highestPlacement({ top: 20, rest: 10, product: 6 })).toBe(20);
    expect(highestPlacement(null)).toBe(0);
    expect(maxPossibleCpc(0.25, 20)).toBe(0.3);
    expect(maxPossibleCpc(0.25, 0)).toBe(0.25);
  });

  it('warns against the lower of the strategy and the account max', () => {
    expect(cpcWarning(0.25, 20, null, 0.25)).toEqual({ max_possible_cpc: 0.3, limit: 0.25, limit_kind: 'account' });
    expect(cpcWarning(0.25, 20, 0.28, 0.3)).toEqual({ max_possible_cpc: 0.3, limit: 0.28, limit_kind: 'strategy' });
    expect(cpcWarning(0.2, 20, null, 0.25)).toBeNull();
    expect(cpcWarning(0.25, 20, null, null)).toBeNull();
    expect(cpcWarning(null, 20, 0.25, 0.25)).toBeNull();
  });
});

describe('AI strategy bids allow for placements', () => {
  it('the ceiling is the lowest max / (1 + highest %), rounded down', () => {
    expect(placementAwareCeiling([0.25], 20)).toBe(0.2);
    expect(placementAwareCeiling([0.3, 0.25, null], 20)).toBe(0.2);
    expect(placementAwareCeiling([0.25], 0)).toBe(0.25);
    expect(placementAwareCeiling([0.25], 7)).toBe(0.23);
    expect(placementAwareCeiling([null, undefined], 20)).toBeNull();
    expect(placementAwareCeiling([100], 0, 0)).toBe(100);
  });

  it('holds a bid that would cost more than the max at the top placement', () => {
    const pl = { top: 20, rest: 0, product: 0 };
    expect(holdForPlacements(0.25, [0.25], pl, 0.02)).toEqual({ bid: 0.2, held: true });
    expect(holdForPlacements(0.18, [0.25], pl, 0.02)).toEqual({ bid: 0.18, held: false });
    // Placements never read: nothing is assumed.
    expect(holdForPlacements(0.25, [0.25], null, 0.02)).toEqual({ bid: 0.25, held: false });
    // No max anywhere: unchanged.
    expect(holdForPlacements(0.5, [null], pl, 0.02)).toEqual({ bid: 0.5, held: false });
    // Never below Amazon's minimum (the % itself is then what is too high).
    expect(holdForPlacements(0.05, [0.03], { top: 900, rest: 0, product: 0 }, 0.02)).toEqual({ bid: 0.02, held: true });
  });
});

describe('placementToSend', () => {
  it('whole percent, 0 to 900, held at the account limit', () => {
    expect(placementToSend(20, null)).toEqual({ value: 20, held: false });
    expect(placementToSend(12.6, null)).toEqual({ value: 13, held: false });
    expect(placementToSend(20, 0)).toEqual({ value: 0, held: true });
    expect(placementToSend(5, 10)).toEqual({ value: 5, held: false });
    expect(() => placementToSend(-1, null)).toThrow(/between 0% and 900%/);
    expect(() => placementToSend(901, null)).toThrow(/between 0% and 900%/);
    expect(() => placementToSend('', null)).toThrow();
  });
});

describe('campaignIdsOf', () => {
  it('reads a rule campaign list as an object, an array or JSON', () => {
    expect(campaignIdsOf({ c1: 'A', c2: 'B' })).toEqual(['c1', 'c2']);
    expect(campaignIdsOf('["c1", {"campaign_id": "c2"}]')).toEqual(['c1', 'c2']);
    expect(campaignIdsOf('not json')).toEqual([]);
    expect(campaignIdsOf(null)).toEqual([]);
  });
});

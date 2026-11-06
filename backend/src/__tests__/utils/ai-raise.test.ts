import { describe, expect, it } from 'vitest';
import { RAISE_MAX_STEP_PCT, cautiousRaise, rollbackBid, rollbackText, type PriorBidChange } from '../../utils/ai-raise.util.js';
import { headlineFor } from '../../utils/ai-check.util.js';

const prior = (p: Partial<PriorBidChange>): PriorBidChange => ({ verdict: 'worse', direction: 'raise', oldBid: 0.5, newBid: 0.6, date: '2026-10-20', ...p });
const base = { currentBid: 1, proposedBid: 1.1, clicks: 40, orders: 3, acos: 20, targetAcos: 30 };

describe('cautious raises', () => {
  it('lets a well-evidenced raise under target through', () => {
    expect(cautiousRaise(base)).toEqual({ bid: 1.1, note: null });
  });

  it('never touches a cut', () => {
    expect(cautiousRaise({ ...base, proposedBid: 0.8, clicks: 0, orders: 0 })).toEqual({ bid: 0.8, note: null });
  });

  it('needs clicks and orders', () => {
    expect(cautiousRaise({ ...base, clicks: 10 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
    expect(cautiousRaise({ ...base, orders: 1 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
  });

  it('does not raise above the target ACoS', () => {
    expect(cautiousRaise({ ...base, acos: 35 })).toEqual({ bid: 1, note: 'above_target' });
    expect(cautiousRaise({ ...base, acos: 35, targetAcos: null }).bid).toBe(1.1);
  });

  it('does not raise again after a raise that did not pay off', () => {
    expect(cautiousRaise({ ...base, prior: prior({ verdict: 'flat' }) }).note).toBe('last_raise_failed');
    expect(cautiousRaise({ ...base, prior: prior({ verdict: 'worse' }) }).note).toBe('last_raise_failed');
    expect(cautiousRaise({ ...base, prior: prior({ verdict: 'worked' }) }).note).toBeNull();
    expect(cautiousRaise({ ...base, prior: prior({ verdict: 'flat', direction: 'lower' }) }).note).toBeNull();
  });

  it(`moves at most ${RAISE_MAX_STEP_PCT}% a step`, () => {
    expect(cautiousRaise({ ...base, proposedBid: 2 })).toEqual({ bid: 1.15, note: 'step_capped' });
    expect(cautiousRaise({ ...base, currentBid: 0.02, proposedBid: 0.1 })).toEqual({ bid: 0.02, note: 'step_capped' });
    expect(cautiousRaise({ ...base, currentBid: 100, proposedBid: 200, decimals: 0 })).toEqual({ bid: 115, note: 'step_capped' });
  });
});

describe('rolling back a raise that made things worse', () => {
  it('goes back when the bid still stands where the raise put it', () => {
    expect(rollbackBid(prior({}), 0.6)).toBe(0.5);
  });

  it('leaves it when someone moved the bid, the raise worked, or it was a cut', () => {
    expect(rollbackBid(prior({}), 0.65)).toBeNull();
    expect(rollbackBid(prior({ verdict: 'worked' }), 0.6)).toBeNull();
    expect(rollbackBid(prior({ verdict: 'flat' }), 0.6)).toBeNull();
    expect(rollbackBid(prior({ direction: 'lower', oldBid: 0.7 }), 0.6)).toBeNull();
    expect(rollbackBid(undefined, 0.6)).toBeNull();
  });

  it('says what it did in plain words', () => {
    expect(rollbackText(prior({}), '£')).toBe('Rolled back the raise of 2026-10-20 (£0.5 → £0.6): it brought spend without enough sales');
  });

  it('is named in the check headline', () => {
    const line = headlineFor({ strategies: 1, campaigns: 1, seen: 50, raised: 0, lowered: 3, measuring: 0, kept: 0, left_alone: 40, raise_held: 7, rolled_back: 2, judged_worked: 0, judged_flat: 0, judged_worse: 0 });
    expect(line).toContain('3 bids adjusted (2 of them taking back an earlier raise that did not pay off)');
    expect(line).toContain('7 raises held back until there is more evidence');
  });
});

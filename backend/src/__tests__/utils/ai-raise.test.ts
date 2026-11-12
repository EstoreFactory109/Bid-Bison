import { describe, expect, it } from 'vitest';
import {
  CUT_MAX_STEP_PCT, RAISE_MAX_STEP_PCT, ROLLBACK_PREFIX, cautiousCut, cautiousRaise, changeText, directionGuard, rollbackBid, rollbackText,
  type PriorBidChange,
} from '../../utils/ai-raise.util.js';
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

  it('leaves it when someone moved the bid or the raise worked', () => {
    expect(rollbackBid(prior({}), 0.65)).toBeNull();
    expect(rollbackBid(prior({ verdict: 'worked' }), 0.6)).toBeNull();
    expect(rollbackBid(prior({ verdict: 'flat' }), 0.6)).toBeNull();
    expect(rollbackBid(undefined, 0.6)).toBeNull();
  });

  it('says what it did in plain words', () => {
    expect(rollbackText(prior({}), '£')).toBe('Rolled back the raise of 2026-10-20 (£0.5 → £0.6): it brought spend without enough sales');
  });

  it('is named in the check headline', () => {
    const line = headlineFor({ strategies: 1, campaigns: 1, seen: 50, raised: 0, lowered: 3, measuring: 0, kept: 0, left_alone: 40, raise_held: 7, rolled_back: 2, judged_worked: 0, judged_flat: 0, judged_worse: 0 });
    expect(line).toContain('3 bids adjusted (2 of them taking back an earlier change that did not pay off)');
    expect(line).toContain('7 raises held back until there is more evidence');
    expect(headlineFor({ strategies: 1, campaigns: 1, seen: 50, raised: 0, lowered: 1, measuring: 0, kept: 0, left_alone: 40, cut_held: 4, judged_worked: 0, judged_flat: 0, judged_worse: 0 }))
      .toContain('4 cuts held back because the keyword still sells');
  });
});

describe('a rule moves a bid only the way it says (directionGuard)', () => {
  it('a raise rule never lowers: Best Connections, $1.15 under a $1 ceiling went to $0.83', () => {
    expect(directionGuard('INCREASE', 1.15, 0.83)).toBe(1.15);
    expect(directionGuard('INCREASE', 1, 1.04)).toBe(1.04);
  });
  it('a cut rule never raises', () => {
    expect(directionGuard('DECREASE', 0.02, 0.05)).toBe(0.02);
    expect(directionGuard('DECREASE', 1, 0.85)).toBe(0.85);
  });
  it('set-to rules are left as they are', () => {
    expect(directionGuard('SET_TO', 1, 0.02)).toBe(0.02);
  });
});

describe('cautious cuts', () => {
  const cut = { currentBid: 1, proposedBid: 0.85, clicks: 40, orders: 3 };

  it('leaves cuts on keywords with no orders exactly as the rule asked', () => {
    expect(cautiousCut({ ...cut, orders: 0, clicks: 12, proposedBid: 0.5 })).toEqual({ bid: 0.5, note: null });
  });

  it('never touches a raise', () => {
    expect(cautiousCut({ ...cut, proposedBid: 1.2, clicks: 1 })).toEqual({ bid: 1.2, note: null });
  });

  it('limits a cut on a keyword that sells to ' + CUT_MAX_STEP_PCT + '%', () => {
    expect(cautiousCut(cut)).toEqual({ bid: 0.9, note: 'step_capped' });
    expect(cautiousCut({ ...cut, proposedBid: 0.92 })).toEqual({ bid: 0.92, note: null });
    // never more than the cap, after rounding
    expect(cautiousCut({ ...cut, currentBid: 0.23, proposedBid: 0.18 }).bid).toBe(0.21);
  });

  it('needs clicks, and more of them when there was only one order', () => {
    expect(cautiousCut({ ...cut, clicks: 15 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
    expect(cautiousCut({ ...cut, orders: 1, clicks: 25 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
    expect(cautiousCut({ ...cut, orders: 1, clicks: 30 }).bid).toBe(0.9);
  });

  it('does not cut again after a cut that cost sales', () => {
    expect(cautiousCut({ ...cut, prior: prior({ direction: 'lower', verdict: 'worse' }) }).note).toBe('last_cut_failed');
    expect(cautiousCut({ ...cut, prior: prior({ direction: 'lower', verdict: 'flat' }) }).note).toBe('step_capped');
  });

  it('keeps a tiny bid where a 10% step rounds to nothing', () => {
    expect(cautiousCut({ ...cut, currentBid: 0.05, proposedBid: 0.02 })).toEqual({ bid: 0.05, note: 'step_capped' });
  });
});

describe('rolling back a cut that cost sales', () => {
  const lower = prior({ direction: 'lower', oldBid: 0.7, newBid: 0.6 });
  it('restores the bid when it still stands where the cut put it', () => {
    expect(rollbackBid(lower, 0.6)).toBe(0.7);
  });
  it('leaves it when moved since, when the cut worked, or when it was itself a rollback', () => {
    expect(rollbackBid(lower, 0.55)).toBeNull();
    expect(rollbackBid({ ...lower, verdict: 'worked' }, 0.6)).toBeNull();
    expect(rollbackBid({ ...lower, rollback: true }, 0.6)).toBeNull();
    expect(rollbackBid(prior({ rollback: true }), 0.6)).toBeNull();
  });
  it('says what it did', () => {
    const t = rollbackText(lower, '$');
    expect(t).toBe('Rolled back the cut of 2026-10-20 ($0.7 → $0.6): it cost sales');
    expect(t.startsWith(ROLLBACK_PREFIX)).toBe(true);
    expect(rollbackText(prior({}), '$').startsWith(ROLLBACK_PREFIX)).toBe(true);
  });
});

describe('the change line says what was really sent', () => {
  it('keeps the rule label when the step is the one the rule asked for', () => {
    expect(changeText('DECREASE 8%', '£', 1, 0.92, false)).toBe('Bid DECREASE 8%: £1 → £0.92');
  });
  it('names the smaller step when it was made smaller', () => {
    const t = changeText('DECREASE 25%', '$', 1, 0.9, true);
    expect(t).toBe("Bid DECREASE 10% (smaller step than the rule's 25%, to be safe): $1 → $0.9");
    expect(t).not.toMatch(/—/);
  });
});

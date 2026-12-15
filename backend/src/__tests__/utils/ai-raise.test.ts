import { describe, expect, it } from 'vitest';
import {
  CUT_MIN_STEP_PCT, RAISE_MAX_STEP_PCT, ROLLBACK_PREFIX, cautiousCut, cautiousRaise, changeText, directionGuard, rollbackBid, rollbackText,
  cutStepPct, idealCutBid, notAppliedText, raiseStepPct, raiseStillPays, rollbackLimit, wasteMinClicks,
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

  it('needs 20 clicks and 2 orders, or 10 clicks and 1 order well under target', () => {
    // ACoS 25 of a 30 target is not "well under" (0.7 x target = 21).
    expect(cautiousRaise({ ...base, acos: 25, clicks: 10 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
    expect(cautiousRaise({ ...base, acos: 25, orders: 1 })).toEqual({ bid: 1, note: 'not_enough_evidence' });
    // ACoS 20 of a 30 target is: 10 clicks and 1 order are enough (small accounts, ad expert).
    expect(cautiousRaise({ ...base, clicks: 10, orders: 1 }).note).toBeNull();
    expect(cautiousRaise({ ...base, clicks: 9, orders: 1 }).note).toBe('not_enough_evidence');
    // Without a target the easy rule never applies.
    expect(cautiousRaise({ ...base, clicks: 10, orders: 1, targetAcos: null }).note).toBe('not_enough_evidence');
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

  it(`steps 10% close to target, up to ${RAISE_MAX_STEP_PCT}% far under it`, () => {
    expect(raiseStepPct(27, 30)).toBe(10);
    expect(raiseStepPct(15, 30)).toBe(25);
    expect(raiseStepPct(21, 30)).toBe(18);
    expect(raiseStepPct(20, null)).toBe(10);
    expect(cautiousRaise({ ...base, acos: 27, proposedBid: 2 })).toEqual({ bid: 1.1, note: 'step_capped' });
    expect(cautiousRaise({ ...base, acos: 15, proposedBid: 2 })).toEqual({ bid: 1.25, note: 'step_capped' });
    expect(cautiousRaise({ ...base, currentBid: 0.02, proposedBid: 0.1 })).toEqual({ bid: 0.02, note: 'step_capped' });
    expect(cautiousRaise({ ...base, acos: 27, currentBid: 100, proposedBid: 200, decimals: 0 })).toEqual({ bid: 110, note: 'step_capped' });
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
    const line = headlineFor({ strategies: 1, campaigns: 1, seen: 50, raised: 0, lowered: 3, measuring: 0, kept: 0, left_alone: 40, held: 7, raise_held: 7, rolled_back: 2, judged_worked: 0, judged_flat: 0, judged_worse: 0 });
    expect(line).toContain('3 bids adjusted (3 lowered; 2 taking back an earlier change that did not pay off)');
    expect(line).toContain('7 changes held back (7 raises)');
    expect(headlineFor({ strategies: 1, campaigns: 1, seen: 50, raised: 0, lowered: 1, measuring: 0, kept: 0, left_alone: 40, held: 9, raise_held: 5, cut_held: 4, judged_worked: 0, judged_flat: 0, judged_worse: 0 }))
      .toContain('9 changes held back (5 raises, 4 cuts)');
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

  it('still cuts a selling keyword over target when the window CPC is above the bid (review, Nov 2026)', () => {
    // bid 0.50, CPC 0.70 (placement boost / recent cut), ACoS 40 vs target 30: used to send nothing.
    const r = cautiousCut({ currentBid: 0.5, proposedBid: 0.45, clicks: 40, orders: 3, cpc: 0.7, acos: 40, targetAcos: 30 });
    expect(r.bid).toBeLessThan(0.5);
  });

  it('cuts a keyword with no orders by at most 40%, 25% in the AI\'s first weeks', () => {
    expect(cautiousCut({ ...cut, orders: 0, clicks: 12, proposedBid: 0.02 })).toEqual({ bid: 0.6, note: 'step_capped' });
    expect(cautiousCut({ ...cut, orders: 0, clicks: 12, proposedBid: 0.02, early: true })).toEqual({ bid: 0.75, note: 'step_capped' });
    expect(cautiousCut({ ...cut, orders: 0, clicks: 12, proposedBid: 0.8 })).toEqual({ bid: 0.8, note: null });
    // never below the floor
    expect(cautiousCut({ ...cut, orders: 0, currentBid: 0.12, proposedBid: 0.02, floor: 0.1 }).bid).toBe(0.1);
  });

  it('never touches a raise', () => {
    expect(cautiousCut({ ...cut, proposedBid: 1.2, clicks: 1 })).toEqual({ bid: 1.2, note: null });
  });

  it('limits a cut on a keyword that sells to ' + CUT_MIN_STEP_PCT + '% without a target', () => {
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

  it('moves towards the bid that puts the keyword on target, 5% to 25% a step by the gap', () => {
    expect(idealCutBid(0.8, 60, 30)).toBeCloseTo(0.4);
    expect(idealCutBid(0.8, 25, 30)).toBeNull();
    expect(cutStepPct(60, 30)).toBe(25);
    expect(cutStepPct(45, 30)).toBe(15);
    // 1.1 to 1.25 x target: a 5% step; under 1.1 x: no cut (ad expert).
    expect(cutStepPct(33, 30)).toBe(5);
    expect(cutStepPct(32, 30)).toBe(0);
    expect(cautiousCut({ ...cut, acos: 32, cpc: 0.8, targetAcos: 30 })).toEqual({ bid: 1, note: 'near_target' });
    // Twice the target: a 25% step (the rule only asked for 15%).
    expect(cautiousCut({ ...cut, acos: 60, cpc: 0.8, targetAcos: 30 })).toEqual({ bid: 0.75, note: 'step_capped' });
    // Just over target: a 5% step at most.
    expect(cautiousCut({ ...cut, acos: 33, cpc: 0.8, targetAcos: 30 })).toEqual({ bid: 0.95, note: 'step_capped' });
    // The ideal bid within one step is sent as it is.
    expect(cautiousCut({ ...cut, acos: 33, cpc: 1, currentBid: 0.95, targetAcos: 30 })).toEqual({ bid: 0.91, note: 'step_capped' });
  });
});

describe('after a rollback', () => {
  it('blocks the same move for 30 days, then allows half a step until day 60', () => {
    expect(rollbackLimit({ undid: 'raise', daysAgo: 5 }, 'raise')).toBe('blocked');
    expect(rollbackLimit({ undid: 'raise', daysAgo: 45 }, 'raise')).toBe('half');
    expect(rollbackLimit({ undid: 'raise', daysAgo: 61 }, 'raise')).toBeNull();
    expect(rollbackLimit({ undid: 'raise', daysAgo: 5 }, 'lower')).toBeNull();
    expect(cautiousRaise({ ...base, rollback: 'blocked' })).toEqual({ bid: 1, note: 'rolled_back_recently' });
    expect(cautiousRaise({ ...base, acos: 27, proposedBid: 2, rollback: 'half' }).bid).toBe(1.05);
    expect(cautiousCut({ currentBid: 1, proposedBid: 0.85, clicks: 40, orders: 3, rollback: 'blocked' })).toEqual({ bid: 1, note: 'rolled_back_recently' });
  });
});

describe('waste needs clicks in line with the account\'s conversion rate', () => {
  it('1.5 / conversion rate, never under 10', () => {
    expect(wasteMinClicks(0.1)).toBe(15);
    expect(wasteMinClicks(0.25)).toBe(10);
    expect(wasteMinClicks(0.03)).toBe(50);
    expect(wasteMinClicks(null)).toBe(10);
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
    expect(t).toBe('Bid DECREASE 10% (a smaller step than the rule asked for, to be safe): $1 → $0.9');
    expect(t).not.toMatch(/—/);
  });
  it('says so when the AI went further than the rule, towards the target', () => {
    expect(changeText('DECREASE 15%', '$', 1, 0.75, true, 0.85))
      .toBe("Bid DECREASE 25% (instead of the rule's 15%, towards the bid that puts it on your target ACoS): $1 → $0.75");
  });
});

describe('a raise that now pays is not rolled back', () => {
  // Replay, 15 Dec 2026: 41 of 70 raise rollbacks since 1 Nov were on keywords selling at or
  // under target (e.g. 14 orders at 8.85% ACoS, target 12%); 19 of those cuts were judged worse.
  it('keeps a raise on a keyword selling at or under target', () => {
    expect(raiseStillPays(prior({}), { orders: 14, acos: 8.85 }, 12)).toBe(true);
    expect(raiseStillPays(prior({}), { orders: 2, acos: 12 }, 12)).toBe(true);
  });

  it('still rolls back over target, with no sale, or without a target', () => {
    expect(raiseStillPays(prior({}), { orders: 5, acos: 13 }, 12)).toBe(false);
    expect(raiseStillPays(prior({}), { orders: 0, acos: 0 }, 12)).toBe(false);
    expect(raiseStillPays(prior({}), { orders: 5, acos: 8 }, null)).toBe(false);
  });

  it('never applies to a cut', () => {
    expect(raiseStillPays(prior({ direction: 'lower' }), { orders: 5, acos: 8 }, 12)).toBe(false);
  });
});

describe('notAppliedText: why a wanted change did not go through (Dec 2026)', () => {
  it('names Amazon\'s refusal first', () => {
    expect(notAppliedText({ refused: 'Bid below minimum', raiseNote: 'step_capped' })).toBe('Amazon refused the change: Bid below minimum');
    expect(notAppliedText({ refused: '' })).toBe('Amazon refused the change');
  });
  it('then the seller\'s own bid and the learning period', () => {
    expect(notAppliedText({ manualHeld: true, watchHeld: true })).toMatch(/your own lower bid/);
    expect(notAppliedText({ watchHeld: true })).toMatch(/Learning period/);
  });
  it('words each guard note, raise or cut', () => {
    expect(notAppliedText({ raiseNote: 'step_capped' })).toBe('The raise came out too small to move the bid');
    expect(notAppliedText({ cutNote: 'step_capped' })).toBe('The cut came out too small to move the bid');
    expect(notAppliedText({ cutNote: 'near_target' })).toMatch(/close to the target/);
    expect(notAppliedText({})).toBe('A limit kept the bid where it was');
  });
  it('never uses an em dash', () => {
    for (const n of ['safety_check', 'rolled_back_recently', 'last_cut_failed'] as const) {
      expect(notAppliedText({ raiseNote: n })).not.toContain('\u2014');
    }
  });
});

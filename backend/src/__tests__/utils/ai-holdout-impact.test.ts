import { describe, expect, it } from 'vitest';
import { DEFAULT_HOLDOUT_PCT, MAX_HOLDOUT_PCT, holdoutBucket, holdoutPct, inHoldout } from '../../utils/ai-holdout.util.js';
import { diffInDiff, effectVerdict, enoughData, isMature, moveOf, type Windows } from '../../utils/ai-impact.util.js';
import { headlineFor } from '../../utils/ai-check.util.js';

const w = (b: [number, number, number], a: [number, number, number]): Windows => ({
  before: { clicks: b[0], spend: b[1], sales: b[2], orders: 0 },
  after: { clicks: a[0], spend: a[1], sales: a[2], orders: 0 },
});

describe('holdout group', () => {
  it('reads the share from the environment, default 10, capped, 0 switches it off', () => {
    expect(holdoutPct({})).toBe(DEFAULT_HOLDOUT_PCT);
    expect(holdoutPct({ AI_HOLDOUT_PCT: '0' })).toBe(0);
    expect(holdoutPct({ AI_HOLDOUT_PCT: 'abc' })).toBe(0);
    expect(holdoutPct({ AI_HOLDOUT_PCT: '15' })).toBe(15);
    expect(holdoutPct({ AI_HOLDOUT_PCT: '80' })).toBe(MAX_HOLDOUT_PCT);
  });

  it('is stable for a keyword and close to the share over many keywords', () => {
    expect(holdoutBucket('ATVPDKIKX0DER', '123')).toBe(holdoutBucket('ATVPDKIKX0DER', '123'));
    let n = 0;
    for (let i = 0; i < 10_000; i++) if (inHoldout('ATVPDKIKX0DER', String(400000000000 + i * 7919), 10)) n++;
    expect(n).toBeGreaterThan(850);
    expect(n).toBeLessThan(1150);
  });

  it('holds nothing back at 0 or without an id', () => {
    expect(inHoldout('X', '', 10)).toBe(false);
    for (let i = 0; i < 200; i++) expect(inHoldout('X', String(i), 0)).toBe(false);
  });

  it('says so in the check headline', () => {
    const line = headlineFor({ strategies: 1, campaigns: 1, seen: 100, raised: 0, lowered: 5, measuring: 0, kept: 0, left_alone: 85, holdout: 10, judged_worked: 0, judged_flat: 0, judged_worse: 0 });
    expect(line).toContain('10 held back unchanged as a comparison group');
  });
});

describe('difference in differences', () => {
  it('takes the season out: both groups fell, the AI keywords fell more', () => {
    // AI keywords: ACoS 50% -> 30%. Comparison: 40% -> 36%. Effect -16 points.
    const ai = w([200, 100, 200], [200, 60, 200]);
    const ctl = w([400, 160, 400], [400, 144, 400]);
    const e = diffInDiff(ai, ctl);
    expect(e.acos_pts).toBe(-16);
    expect(e.sales_pts).toBe(0);
    expect(effectVerdict('lower', e, enoughData(ai, ctl))).toBe('helped');
  });

  it('a seasonal drop alone is no clear effect', () => {
    const ai = w([200, 100, 200], [200, 80, 200]);   // 50 -> 40
    const ctl = w([400, 200, 400], [400, 160, 400]); // 50 -> 40
    expect(effectVerdict('lower', diffInDiff(ai, ctl), true)).toBe('no_clear_effect');
  });

  it('lowering that lost far more sales than the comparison is hurt', () => {
    const ai = w([200, 100, 200], [150, 50, 100]);    // sales -50%
    const ctl = w([400, 200, 400], [400, 200, 400]);  // flat
    const e = diffInDiff(ai, ctl);
    expect(effectVerdict('lower', e, true)).toBe('hurt');
  });

  it('raising that added sales at a similar ACoS helped', () => {
    const ai = w([200, 100, 200], [300, 130, 260]);   // 50 -> 50, sales +30%
    const ctl = w([400, 200, 400], [400, 200, 400]);
    expect(effectVerdict('raise', diffInDiff(ai, ctl), true)).toBe('helped');
  });

  it('a better ACoS bought with clearly fewer sales is a trade, not a win', () => {
    const ai = w([200, 100, 200], [100, 20, 80]);     // 50 -> 25, sales -60%
    const ctl = w([400, 200, 400], [400, 200, 400]);
    expect(effectVerdict('lower', diffInDiff(ai, ctl), true)).toBe('mixed');
    const up = w([200, 100, 200], [300, 200, 260]);   // sales +30% at 77% ACoS
    expect(effectVerdict('raise', diffInDiff(up, ctl), true)).toBe('mixed');
  });

  it('too few clicks is not a finding', () => {
    const ai = w([20, 10, 20], [20, 5, 20]);
    const ctl = w([400, 200, 400], [400, 200, 400]);
    expect(enoughData(ai, ctl)).toBe(false);
    expect(effectVerdict('lower', diffInDiff(ai, ctl), false)).toBe('not_enough_data');
  });

  it('no sales means no ACoS', () => {
    expect(moveOf(w([10, 5, 0], [10, 5, 0])).acos_before).toBeNull();
    expect(diffInDiff(w([10, 5, 0], [10, 5, 0]), w([10, 5, 10], [10, 5, 10])).acos_pts).toBeNull();
  });

  it('measures only changes with 14 complete days after', () => {
    expect(isMature('2026-10-01', '2026-10-15')).toBe(true);
    expect(isMature('2026-10-02', '2026-10-15')).toBe(false);
  });
});

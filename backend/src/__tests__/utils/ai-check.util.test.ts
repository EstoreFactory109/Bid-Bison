/**
 * The AI's 48-hour check: when it may touch a keyword it changed before, and what it tells
 * the seller afterwards.
 *
 * THE RULES THESE PIN. A change is never judged before MATURE_MIN_DAYS days and
 * MATURE_MIN_CLICKS clicks (Amazon's reports lag; judging early means reacting to noise). A
 * change that worked is left alone, but only for KEEP_MAX_DAYS — a keyword must never be
 * frozen forever. A change that did nothing or hurt hands the keyword back to the rules.
 * And the headline may only say what the counts say.
 */

import { describe, expect, it } from 'vitest';
import {
  CHECK_EVERY_DAYS,
  KEEP_MAX_DAYS, LOW_TRAFFIC_RELEASE_DAYS,
  aiScheduleOf,
  checkLine,
  resultsLine,
  successRate,
  headlineFor,
  judgeChange,
  peerTrend,
  planFor,
  type CheckCounts,
  type WindowStats,
  INCONCLUSIVE_PREFIX,
  ordersShortfall,
} from '../../utils/ai-check.util.js';
import { isRuleDueToday } from '../../utils/rule-schedule.util.js';

const w = (p: Partial<WindowStats> = {}): WindowStats => ({ days: 14, clicks: 40, spend: 20, sales: 100, orders: 5, ...p });

describe('judgeChange, maturity', () => {
  it('waits when fewer than 7 days have passed, whatever the numbers say', () => {
    const j = judgeChange({ direction: 'lower', daysSince: 5, before: w({ spend: 40 }), after: w({ spend: 10, days: 5 }), targetAcos: 30 });
    expect(j.verdict).toBe('measuring');
    expect(j.reason).toContain('5 of 7 days');
  });

  it('waits when there are too few clicks, until the keep window ends', () => {
    const j = judgeChange({ direction: 'lower', daysSince: 9, before: w(), after: w({ clicks: 8, days: 9 }), targetAcos: 30 });
    expect(j.verdict).toBe('measuring');
    expect(j.reason).toContain('8 of 20 clicks');
  });

  it('gives up waiting after 21 days of too little traffic instead of freezing the keyword', () => {
    // Still measuring at 14 days (was the give-up point before the ad expert's advice).
    expect(judgeChange({ direction: 'lower', daysSince: KEEP_MAX_DAYS, before: w(), after: w({ clicks: 8 }), targetAcos: 30 }).verdict).toBe('measuring');
    const j = judgeChange({ direction: 'lower', daysSince: LOW_TRAFFIC_RELEASE_DAYS, before: w(), after: w({ clicks: 8 }), targetAcos: 30 });
    expect(j.verdict).toBe('flat');
    expect(planFor(j, LOW_TRAFFIC_RELEASE_DAYS).action).toBe('free');
  });
});

describe('judgeChange, a lowered bid', () => {
  it('worked: ACoS fell and sales held', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 40, sales: 100 }), after: w({ spend: 20, sales: 95, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worked');
    expect(j.acosBefore).toBe(40);
    expect(j.acosAfter).toBe(21.1);
  });

  it('worse: sales per day fell by more than 10% with no ACoS gain', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 20, sales: 140, clicks: 140, orders: 14 }), after: w({ spend: 20, sales: 60, clicks: 40, orders: 3, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worse');
  });

  it('worse: every order dried up', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 10,
      before: w({ orders: 8, clicks: 140 }), after: w({ orders: 0, sales: 0, spend: 12, clicks: 40, days: 10 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worse');
  });

  it('flat: ACoS barely moved', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 30, sales: 100 }), after: w({ spend: 40, sales: 105, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('flat');
  });

  it('normalises sales per day, so a shorter after-window is not unfairly small', () => {
    // 14 days → 100 sales (7.1/day); 8 days → 60 sales (7.5/day): sales held.
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 40, sales: 100 }), after: w({ spend: 15, sales: 60, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worked');
  });
});

describe('judgeChange, a raised bid', () => {
  it('worked: sales grew and ACoS stayed near target', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 8,
      before: w({ spend: 15, sales: 70 }), after: w({ spend: 28, sales: 130, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worked');
  });

  it('worse: spent more and ACoS ran far past target without a sales gain', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 8,
      before: w({ spend: 15, sales: 100 }), after: w({ spend: 30, sales: 60, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worse');
  });

  it('worse: spend with no sales at all', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 9,
      before: w(), after: w({ spend: 10, sales: 0, orders: 0, days: 9 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worse');
  });

  it('flat: nothing much changed', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 8,
      before: w({ spend: 20, sales: 100 }), after: w({ spend: 12, sales: 58, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('flat');
  });
});

describe('planFor', () => {
  const worked = judgeChange({
    direction: 'lower', daysSince: 8,
    before: w({ spend: 40, sales: 100 }), after: w({ spend: 20, sales: 95, days: 8 }), targetAcos: 30,
  });

  it('keeps a change that worked, but only for 14 days', () => {
    expect(planFor(worked, 8).action).toBe('kept');
    expect(planFor(worked, KEEP_MAX_DAYS - 1).action).toBe('kept');
    expect(planFor(worked, KEEP_MAX_DAYS).action).toBe('free');
  });

  it('holds while measuring, frees after a flat or worse verdict', () => {
    const measuring = judgeChange({ direction: 'lower', daysSince: 3, before: w(), after: w({ days: 3 }), targetAcos: 30 });
    expect(planFor(measuring, 3).action).toBe('measuring');
    const flat = judgeChange({
      direction: 'lower', daysSince: 8, before: w({ spend: 30, sales: 100 }), after: w({ spend: 40, sales: 105, days: 8 }), targetAcos: 30,
    });
    expect(planFor(flat, 8).action).toBe('free');
  });
});

describe('cadence', () => {
  const master = { schedule_type: 'daily', created_at: 1_700_000_000, previous_execution_time: Date.parse('2026-10-10T00:00:00Z') / 1000 };

  it('overrides any schedule with a 48-hour one', () => {
    const cfg = aiScheduleOf(master);
    expect(cfg['schedule_day']).toBe(CHECK_EVERY_DAYS);
    expect(isRuleDueToday(cfg, '2026-10-11').due).toBe(false);
    expect(isRuleDueToday(cfg, '2026-10-12').due).toBe(true);
  });

  it('runs a strategy that has never run', () => {
    expect(isRuleDueToday(aiScheduleOf({ schedule_type: 'daily' }), '2026-10-11').due).toBe(true);
  });

  it('does not mutate the master row', () => {
    aiScheduleOf(master);
    expect(master.schedule_type).toBe('daily');
  });
});

describe('headlineFor', () => {
  const base: CheckCounts = {
    strategies: 2, campaigns: 8, seen: 312, raised: 11, lowered: 7, measuring: 48, kept: 6, left_alone: 240,
    judged_worked: 12, judged_flat: 2, judged_worse: 1,
  };

  it('says what happened, in the counts it was given', () => {
    const h = headlineFor(base);
    expect(h).toContain('312 keywords');
    expect(h).toContain('240 already fine and left alone');
    expect(h).toContain('18 bids adjusted');
    expect(h).toContain('48 still being measured');
    expect(h).toContain('Of 15 earlier changes with results in, 12 worked.');
  });

  it('explains a check that changed nothing', () => {
    const h = headlineFor({ ...base, raised: 0, lowered: 0, measuring: 0, kept: 0, left_alone: 312, judged_worked: 0, judged_flat: 0, judged_worse: 0 });
    expect(h).toBe('AI checked 312 keywords: 312 already fine and left alone.');
  });

  it('never claims a result when none came in, and handles an empty account', () => {
    expect(headlineFor({ ...base, judged_worked: 0, judged_flat: 0, judged_worse: 0 })).not.toContain('earlier change');
    expect(headlineFor({ ...base, seen: 0 })).toContain('no active keywords');
  });
});

describe('successRate', () => {
  it('stays hidden until there are enough verdicts, so one lucky result is not "100%"', () => {
    expect(successRate({ worked: 1, flat: 0, worse: 0 })).toEqual({ total: 1, rate: null });
    expect(successRate({ worked: 3, flat: 1, worse: 0 }).rate).toBeNull();
  });

  it('is the share that worked once there are MIN_VERDICTS_FOR_RATE', () => {
    expect(successRate({ worked: 4, flat: 1, worse: 0 })).toEqual({ total: 5, rate: 80 });
    expect(successRate({ worked: 12, flat: 2, worse: 1 }).rate).toBe(80);
  });
});

describe('timeline lines', () => {
  it('describes a check from its counts only', () => {
    expect(checkLine({ n: 14, seen: 312, raised: 11, lowered: 7, measuring: 48, kept: 6, left_alone: 240 }))
      .toBe('Check #14 · 312 keywords checked · 11 raised, 7 lowered · 240 left alone · 6 kept · 48 measuring');
    expect(checkLine({ n: 2, seen: 1, raised: 0, lowered: 0, measuring: 0, kept: 0, left_alone: 1 }))
      .toBe('Check #2 · 1 keyword checked · 1 left alone');
  });

  it('describes results coming in, naming the ones that did not help', () => {
    expect(resultsLine({ worked: 9, flat: 2, worse: 1 }))
      .toBe('Results are in for 12 earlier changes: 9 worked, 2 made little difference, 1 did not help and will be tried again.');
    expect(resultsLine({ worked: 1, flat: 0, worse: 0 })).toBe('Results are in for 1 earlier change: 1 worked.');
  });
});

describe('judgeChange against the campaign trend (peer)', () => {
  it('does not blame a cut for a fall the whole campaign had (Jack, Nov 2026: untouched keywords -37%)', () => {
    const input = {
      direction: 'lower' as const, daysSince: 8,
      before: w({ spend: 20, sales: 140, clicks: 140, orders: 14 }), after: w({ spend: 20, sales: 60, clicks: 40, orders: 3, days: 8 }), targetAcos: 30,
    };
    expect(judgeChange(input).verdict).toBe('worse');
    expect(judgeChange({ ...input, peer: { salesRatio: 0.6, acosRatio: 1 } }).verdict).not.toBe('worse');
  });

  it('calls a cut worse when the campaign grew and this keyword did not', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 40, sales: 100, clicks: 140, orders: 14 }), after: w({ spend: 15, sales: 57, clicks: 40, orders: 3, days: 8 }), targetAcos: 30,
      peer: { salesRatio: 1.5, acosRatio: 1 },
    });
    expect(j.verdict).toBe('worse');
    expect(j.reason).toContain('other keywords in the campaign: sales +50%');
    const acct = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 40, sales: 100, clicks: 140, orders: 14 }), after: w({ spend: 15, sales: 57, clicks: 40, orders: 3, days: 8 }), targetAcos: 30,
      peer: { salesRatio: 1.5, acosRatio: 1, scope: 'account' },
    });
    expect(acct.reason).toContain('other keywords in the account: sales +50%');
  });

  it('needs ACoS to beat the campaign ACoS move to count as worked', () => {
    const input = {
      direction: 'lower' as const, daysSince: 8,
      before: w({ spend: 40, sales: 100 }), after: w({ spend: 20, sales: 60, days: 8 }), targetAcos: 30,
    };
    expect(judgeChange(input).verdict).toBe('worked');
    expect(judgeChange({ ...input, peer: { salesRatio: 1, acosRatio: 0.7 } }).verdict).toBe('flat');
  });

  it('a raise must beat the campaign sales trend to count as worked', () => {
    const input = {
      direction: 'raise' as const, daysSince: 8,
      before: w({ spend: 20, sales: 100 }), after: w({ spend: 15, sales: 64, days: 8 }), targetAcos: 30,
    };
    expect(judgeChange(input).verdict).toBe('worked');
    expect(judgeChange({ ...input, peer: { salesRatio: 1.4, acosRatio: 1 } }).verdict).not.toBe('worked');
  });

  it('no peer data means the old judgement exactly', () => {
    const input = {
      direction: 'lower' as const, daysSince: 8,
      before: w({ spend: 20, sales: 140 }), after: w({ spend: 20, sales: 60, days: 8 }), targetAcos: 30,
    };
    expect(judgeChange({ ...input, peer: { salesRatio: null, acosRatio: null } })).toEqual(judgeChange(input));
  });
});

describe('judgeChange, a cut on a keyword with no sales', () => {
  it('worked when the wasted spend came down', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 28, sales: 0, orders: 0 }), after: w({ spend: 4, sales: 0, orders: 0, clicks: 22, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worked');
    expect(j.reason).toContain('cut wasted spend');
  });
  it('flat when the spend did not come down', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 8,
      before: w({ spend: 14, sales: 0, orders: 0 }), after: w({ spend: 8, sales: 0, orders: 0, clicks: 22, days: 8 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('flat');
  });
});

describe('peerTrend', () => {
  it('says nothing from too few clicks', () => {
    expect(peerTrend(w({ clicks: 30 }), w({ clicks: 200 }))).toEqual({ salesRatio: null, acosRatio: null });
  });
  it('reads sales per day and ACoS moves', () => {
    const t = peerTrend(w({ clicks: 100, sales: 140, spend: 28 }), w({ clicks: 80, sales: 40, spend: 12, days: 8 }));
    expect(t.salesRatio).toBeCloseTo(0.5, 2);
    expect(t.acosRatio).toBeCloseTo(1.5, 2);
  });
  it('is clamped so one odd week cannot excuse everything', () => {
    const t = peerTrend(w({ clicks: 100, sales: 1000, spend: 10 }), w({ clicks: 100, sales: 10, spend: 100 }));
    expect(t.salesRatio).toBe(0.33);
    expect(t.acosRatio).toBe(2);
  });
});

describe('judgeChange: only what the bid caused (Dec 2026, "Made it worse" review)', () => {
  it('a raise after which clicks fell is inconclusive, not worse (Jack: £0.17 -> £0.18, clicks 147 -> 29)', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 11,
      before: w({ clicks: 147, orders: 13, spend: 20, sales: 190 }), after: w({ clicks: 29, orders: 1, spend: 5, sales: 12, days: 11 }), targetAcos: 20,
    });
    expect(j.verdict).toBe('flat');
    expect(j.reason.startsWith(INCONCLUSIVE_PREFIX)).toBe(true);
    expect(j.reason).toContain('clicks fell after the raise');
  });

  it('a raise after which clicks fell is not called worked either', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 7,
      before: w({ clicks: 108, orders: 7, sales: 100 }), after: w({ clicks: 35, orders: 4, sales: 120, spend: 8, days: 7 }), targetAcos: 30,
    });
    expect(j.reason.startsWith(INCONCLUSIVE_PREFIX)).toBe(true);
  });

  it('a raise with more clicks but one or two orders is inconclusive', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 7,
      before: w({ clicks: 40, orders: 2, spend: 6, sales: 60 }), after: w({ clicks: 40, orders: 0, spend: 8, sales: 0, days: 7 }), targetAcos: 20,
    });
    expect(j.reason).toContain('too few to say it wasted money');
  });

  it('a raise whose new clicks clearly did not convert is worse', () => {
    const j = judgeChange({
      direction: 'raise', daysSince: 7,
      before: w({ clicks: 140, orders: 14, spend: 20, sales: 200 }), after: w({ clicks: 100, orders: 2, spend: 30, sales: 30, days: 7 }), targetAcos: 20,
    });
    expect(j.verdict).toBe('worse');
  });

  it('a cut whose clicks did not fall is inconclusive: the sales went for another reason', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 11,
      before: w({ clicks: 136, orders: 11, spend: 20, sales: 140 }), after: w({ clicks: 150, orders: 1, spend: 18, sales: 15, days: 11 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('flat');
    expect(j.reason).toContain('clicks did not');
  });

  it('a cut on a keyword with a few orders is inconclusive (2 orders before, 1 after)', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 9,
      before: w({ clicks: 45, orders: 2, spend: 6, sales: 33 }), after: w({ clicks: 21, orders: 1, spend: 3, sales: 17, days: 9 }), targetAcos: 30,
    });
    expect(j.reason).toContain('too few to say it cost sales');
  });

  it('a big cut that took the clicks and the orders is still worse (470 -> 24 clicks, 19 -> 0 orders)', () => {
    const j = judgeChange({
      direction: 'lower', daysSince: 11,
      before: w({ clicks: 470, orders: 19, spend: 80, sales: 365 }), after: w({ clicks: 24, orders: 0, spend: 4, sales: 0, days: 11 }), targetAcos: 30,
    });
    expect(j.verdict).toBe('worse');
  });

  it('the untouched keywords\' click trend is allowed for', () => {
    const input = {
      direction: 'raise' as const, daysSince: 14,
      before: w({ clicks: 100, orders: 10 }), after: w({ clicks: 70, orders: 7 }), targetAcos: 30,
    };
    expect(judgeChange(input).reason.startsWith(INCONCLUSIVE_PREFIX)).toBe(true);
    expect(judgeChange({ ...input, peer: { salesRatio: null, acosRatio: null, clicksRatio: 0.6 } }).reason.startsWith(INCONCLUSIVE_PREFIX)).toBe(false);
  });

  it('ordersShortfall needs 3 expected orders and a clear gap', () => {
    expect(ordersShortfall(2.9, 0)).toBe(false);
    expect(ordersShortfall(3, 0)).toBe(true);
    expect(ordersShortfall(8, 4)).toBe(false);
    expect(ordersShortfall(8, 3)).toBe(true);
  });
});

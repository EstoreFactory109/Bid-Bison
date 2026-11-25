/**
 * Ad expert review (Nov 2026): the spend safety check and the monthly budget at 90% / 100%.
 *   - breakerLevel: spend up 50%+ with ACoS worse AND above target stops raises; 100%+ pauses;
 *   - nextSafety: at least 7 days from the start, and 3 clear days, before it ends;
 *   - raisesStoppedFrom: what the rule engine reads;
 *   - paceMonth / capAction: 90% stops raises, the cap pauses or drops to the minimum budget;
 *   - safetyOf: the Autopilot page banner.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import {
  breakerLevel, nextSafety, safetyClearsAt, safetyMarkOf, raisesStoppedFrom, monthKeyOf,
  SAFETY_MIN_DAYS, SAFETY_CLEAR_DAYS, type SafetyMark,
} from '../../utils/autopilot-guard.util.js';
import { paceMonth, capAction, BUDGET_TIGHT_PCT } from '../../services/budget-pacer.service.js';
import { safetyOf, statusOf, type StatusInput } from '../../services/autopilot-insights.service.js';
import { safetyWords } from '../../services/autopilot.service.js';
import type { AutopilotSettings } from '../../types/autopilot.types.js';

const DAY = 86_400;
const T0 = 1_763_000_000;

describe('breakerLevel: the trigger levels', () => {
  const w = (spend: number, acos: number) => ({ spend, acos });

  it('needs ACoS above the target: a Prime Day spike that still meets the goal does not trip', () => {
    expect(breakerLevel(w(180, 22), w(100, 18), 25).level).toBe('none');
    expect(breakerLevel(w(180, 28), w(100, 18), 25).level).toBe('raises');
  });

  it('spend up more than 50% with ACoS worse and above target stops raises only', () => {
    const v = breakerLevel(w(160, 40), w(100, 30), 25);
    expect(v.level).toBe('raises');
    expect(v.trip).toBe(true);
    expect(v.spendChangePct).toBeCloseTo(60);
    expect(v.reason).toMatch(/above the 25% target/);
  });

  it('spend up 100% or more pauses', () => {
    expect(breakerLevel(w(200, 40), w(100, 30), 25).level).toBe('pause');
    expect(breakerLevel(w(199, 40), w(100, 30), 25).level).toBe('raises');
  });

  it('nothing at exactly 50%, with ACoS better, or with no prior spend', () => {
    expect(breakerLevel(w(150, 40), w(100, 30), 25).level).toBe('none');
    expect(breakerLevel(w(300, 20), w(100, 30), 10).level).toBe('none');
    expect(breakerLevel(w(300, 90), w(0, 0), 25).level).toBe('none');
  });

  it('without a known target the old rule applies (spend up and ACoS worse)', () => {
    expect(breakerLevel(w(160, 40), w(100, 30), null).level).toBe('raises');
  });
});

describe('nextSafety: when it starts and when it ends', () => {
  const none: SafetyMark = { state: null, since: null, clearSince: null };

  it('starts a raises stop or a pause', () => {
    expect(nextSafety(none, 'raises', T0)).toEqual({ mark: { state: 'raises_stopped', since: T0, clearSince: null }, step: 'stop_raises' });
    expect(nextSafety(none, 'pause', T0).step).toBe('pause');
    expect(nextSafety(none, 'none', T0).step).toBe('none');
  });

  it('starts nothing in the week after the seller resumed', () => {
    expect(nextSafety(none, 'pause', T0, true).step).toBe('none');
  });

  it('a raises stop becomes a pause when spend doubles', () => {
    const cur: SafetyMark = { state: 'raises_stopped', since: T0, clearSince: null };
    expect(nextSafety(cur, 'pause', T0 + DAY)).toEqual({ mark: { state: 'paused', since: T0 + DAY, clearSince: null }, step: 'escalate' });
  });

  it('stays at least 7 days even when the numbers clear the next day', () => {
    let mark: SafetyMark = { state: 'raises_stopped', since: T0, clearSince: null };
    const steps: string[] = [];
    for (let d = 1; d <= SAFETY_MIN_DAYS; d++) {
      const r = nextSafety(mark, 'none', T0 + d * DAY);
      steps.push(r.step);
      mark = r.mark;
    }
    expect(steps.slice(0, -1).every((s) => s === 'clearing')).toBe(true);
    expect(steps.at(-1)).toBe('clear');
  });

  it('then needs 3 clear days in a row; a trip in between starts the count again', () => {
    let mark: SafetyMark = { state: 'paused', since: T0, clearSince: null };
    // Still tripping until day 9.
    for (let d = 1; d <= 9; d++) mark = nextSafety(mark, 'raises', T0 + d * DAY).mark;
    expect(mark.clearSince).toBeNull();
    mark = nextSafety(mark, 'none', T0 + 10 * DAY).mark;   // clear since day 10
    mark = nextSafety(mark, 'none', T0 + 11 * DAY).mark;
    mark = nextSafety(mark, 'raises', T0 + 12 * DAY).mark; // tripped again: count restarts
    expect(mark.clearSince).toBeNull();
    for (let d = 13; d < 13 + SAFETY_CLEAR_DAYS; d++) expect(nextSafety(mark = nextSafety(mark, 'none', T0 + d * DAY).mark, 'none', T0 + d * DAY).step).toBe('clearing');
    expect(nextSafety(mark, 'none', T0 + (13 + SAFETY_CLEAR_DAYS) * DAY).step).toBe('clear');
  });

  it('a daily tick a few minutes early still counts as a full day', () => {
    const mark: SafetyMark = { state: 'raises_stopped', since: T0, clearSince: T0 + 4 * DAY };
    expect(nextSafety(mark, 'none', T0 + 7 * DAY - 600).step).toBe('clear');
  });

  it('the earliest end is 7 days from the start or 3 clear days, whichever is later', () => {
    const slack = 6 * 3600;
    expect(safetyClearsAt({ state: 'raises_stopped', since: T0, clearSince: null }, T0 + DAY)).toBe(T0 + 7 * DAY - slack);
    expect(safetyClearsAt({ state: 'raises_stopped', since: T0, clearSince: null }, T0 + 6 * DAY)).toBe(T0 + 9 * DAY - slack);
  });

  it('a breaker pause from before the mark existed counts as a pause since paused_at', () => {
    expect(safetyMarkOf({ paused_at: T0, paused_reason: 'Circuit breaker: Spend rose 80%' })).toEqual({ state: 'paused', since: T0, clearSince: null });
    expect(safetyMarkOf({ paused_at: T0, paused_reason: 'Paused by user' }).state).toBeNull();
  });
});

describe('raisesStoppedFrom: what the rule engine reads', () => {
  const now = Date.UTC(2026, 10, 24) / 1000;

  it('the safety check stops raises while on, not when Autopilot is off', () => {
    expect(raisesStoppedFrom({ mode: 'auto', safety_state: 'raises_stopped' }, now)).toBe(true);
    expect(raisesStoppedFrom({ mode: 'suggest', safety_state: 'paused' }, now)).toBe(true);
    expect(raisesStoppedFrom({ mode: 'off', safety_state: 'raises_stopped' }, now)).toBe(false);
    expect(raisesStoppedFrom(null, now)).toBe(false);
  });

  it('the monthly budget stops raises for its own month only', () => {
    expect(raisesStoppedFrom({ mode: 'auto', budget_raises_month: '2026-11' }, now)).toBe(true);
    expect(raisesStoppedFrom({ mode: 'auto', budget_raises_month: '2026-10' }, now)).toBe(false);
    expect(monthKeyOf(now)).toBe('2026-11');
  });
});

describe('the monthly budget at 90% and at the cap', () => {
  const d = new Date(Date.UTC(2026, 9, 21)); // the 21st of a 31-day month

  it('below 90% keeps today\'s pacing and leaves raises alone', () => {
    const p = paceMonth(3000, 2000, d);
    expect(p.tight).toBe(false);
    expect(capAction(p, false)).toBe('pace');
  });

  it('at 90% shares what is left evenly and stops raises', () => {
    const p = paceMonth(3000, 2700, d);
    expect(p.spentPct).toBe(BUDGET_TIGHT_PCT);
    expect(p.tight).toBe(true);
    expect(p.status).not.toBe('reached');
    // (3000 x 95% - 2700) / 11 days left, the same arithmetic as before.
    expect(p.allowedToday).toBeCloseTo(150 / 11, 2);
    expect(capAction(p, false)).toBe('tight');
    expect(capAction(p, true)).toBe('tight');
  });

  it('at the cap pauses only when the seller asked for it, otherwise the minimum budget', () => {
    const p = paceMonth(3000, 3000, d);
    expect(p.status).toBe('reached');
    expect(p.tight).toBe(true);
    expect(capAction(p, true)).toBe('pause');
    expect(capAction(p, false)).toBe('floor');
  });
});

const settings = (over: Partial<AutopilotSettings> = {}): AutopilotSettings => ({
  marketplace_id: 'M', mode: 'auto', target_acos: 25, break_even_acos: null, bid_floor: 0.02, bid_ceiling: 1,
  aggressiveness: 'balanced', max_actions_per_run: 100, max_bid_change_pct: 25, excluded_campaigns: [],
  harvesting_enabled: true, negation_enabled: true, harvest_min_clicks: null, harvest_max_acos_multiple: null,
  negation_min_clicks_no_sale: null, negation_match_type: null, dayparting_enabled: false, dayparting_min_mult: 0.6,
  dayparting_max_mult: 1.4, dayparting_last_planned_at: null, last_planned_at: null, paused_at: null, paused_reason: null,
  included_asins: [], monthly_budget_cap: null, created_at: 1_760_000_000, ...over,
});

describe('safetyOf: the Autopilot page banner', () => {
  const now = Date.UTC(2026, 10, 24) / 1000;

  it('says nothing when nothing is on', () => {
    expect(safetyOf(settings(), now)).toBeNull();
    expect(safetyOf(settings({ mode: 'off', safety_state: 'raises_stopped' }), now)).toBeNull();
  });

  it('a raises stop carries what happened and the earliest end', () => {
    const b = safetyOf(settings({
      safety_state: 'raises_stopped', safety_since: now - DAY, safety_clear_since: null,
      safety_detail: { spend_up_pct: 62, acos: 31.5, prior_acos: 22, target_acos: 25, reason: 'x' },
    }), now);
    expect(b).toMatchObject({ state: 'raises_stopped', reason: 'spend', spend_up_pct: 62, acos: 31.5, target_acos: 25 });
    expect(b!.clears_earliest).toBeGreaterThan(now);
  });

  it('the monthly budget banner ends on the 1st', () => {
    const b = safetyOf(settings({ budget_raises_month: '2026-11' }), now);
    expect(b).toMatchObject({ state: 'raises_stopped', reason: 'budget' });
    expect(b!.clears_earliest).toBe(Date.UTC(2026, 11, 1) / 1000);
    expect(safetyOf(settings({ budget_raises_month: '2026-10' }), now)).toBeNull();
  });

  it('rides on the status the page reads', () => {
    const i: StatusInput = {
      platformEnabled: true, settings: settings({ budget_raises_month: '2026-11' }), latestPlan: null,
      activeStrategies: 0, dataProgress: null, changesSoFar: 0, nextCheckAt: null, now,
    };
    expect(statusOf(i).safety?.reason).toBe('budget');
  });
});

describe('safetyWords: the emails and diary say it plainly', () => {
  const d = { spend_up_pct: 62.4, acos: 31.5, target_acos: 25 };

  it('names the numbers, what the AI does and when it may end, with no em dash', () => {
    for (const step of ['stop_raises', 'pause', 'clear'] as const) {
      const w = safetyWords(step, d, Date.UTC(2026, 11, 1) / 1000);
      const all = [w.subject, w.heading, ...w.paragraphs, w.diary].join(' ');
      expect(all).not.toMatch(/—/);
      if (step !== 'clear') {
        expect(all).toMatch(/up 62%/);
        expect(all).toMatch(/above your 25% target/);
        expect(all).toMatch(/1 December at the earliest/);
      }
    }
    expect(safetyWords('stop_raises', d, 0).paragraphs.join(' ')).toMatch(/not raising any bids/);
  });
});

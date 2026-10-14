/**
 * autopilot.test.ts (worker)
 *
 * Only the two pure helpers the worker exports are tested, following the convention set
 * by keyword-harvesting.test.ts and rule-evaluation.*.test.ts: `processJob` itself is not
 * exercised, because the decision-making it would prove lives in autopilot.service.ts and
 * is covered there.
 *
 * `shouldSkip` is worth its own test despite being five lines. The Autopilot schedule is
 * registered for EVERY user, so this function is the thing standing between "a weekly
 * no-op for the majority who never enabled Autopilot" and "a full snapshot build per
 * tenant per week for nothing".
 */

import { describe, it, expect } from 'vitest';
import { snapshotWindow, shouldSkip } from '../../workers/autopilot.worker.js';
import type { AutopilotSettings } from '../../types/autopilot.types.js';

function settings(over: Partial<AutopilotSettings> = {}): AutopilotSettings {
  return {
    marketplace_id: 'ATVPDKIKX0DER',
    mode: 'suggest',
    target_acos: 30,
    break_even_acos: null,
    bid_floor: 0.2,
    bid_ceiling: 2.5,
    aggressiveness: 'balanced',
    max_actions_per_run: 200,
    max_bid_change_pct: 25,
    excluded_campaigns: [],
    harvesting_enabled: true,
    negation_enabled: true,
    harvest_min_clicks: null,
    harvest_max_acos_multiple: null,
    negation_min_clicks_no_sale: null,
    negation_match_type: null,
    dayparting_enabled: false,
    dayparting_min_mult: 0.6,
    dayparting_max_mult: 1.4,
    dayparting_last_planned_at: null,
    last_planned_at: null,
    paused_at: null,
    included_asins: [],
    monthly_budget_cap: null,
    paused_reason: null,
    ...over,
  };
}

describe('snapshotWindow', () => {
  it('ends yesterday, never today — today has incomplete report data', () => {
    const now = Date.UTC(2026, 8, 17, 23, 59, 0) / 1000;
    expect(snapshotWindow(now, 30).end).toBe('2026-09-16');
  });

  it('spans exactly the requested number of days, inclusive', () => {
    const now = Date.UTC(2026, 8, 17, 12, 0, 0) / 1000;
    const w = snapshotWindow(now, 30);
    const days = (Date.parse(w.end) - Date.parse(w.start)) / 86_400_000 + 1;
    expect(days).toBe(30);
  });

  it('handles a month boundary without drifting', () => {
    const now = Date.UTC(2026, 2, 1, 6, 0, 0) / 1000; // 1 March
    expect(snapshotWindow(now, 7)).toEqual({ start: '2026-02-22', end: '2026-02-28' });
  });
});

describe('shouldSkip', () => {
  it('skips a tenant that never configured Autopilot', () => {
    expect(shouldSkip(null)).toEqual({ skip: true, reason: 'not configured' });
  });

  it('skips when the mode is off', () => {
    expect(shouldSkip(settings({ mode: 'off' })).skip).toBe(true);
  });

  it('skips when paused, and says why', () => {
    const r = shouldSkip(settings({ paused_at: 123, paused_reason: 'Circuit breaker: spend spike' }));
    expect(r.skip).toBe(true);
    expect(r.reason).toContain('Circuit breaker');
  });

  it('skips a paused account even though its mode is still auto — the kill switch wins', () => {
    expect(shouldSkip(settings({ mode: 'auto', paused_at: 1 })).skip).toBe(true);
  });

  it('runs for suggest and auto', () => {
    expect(shouldSkip(settings({ mode: 'suggest' })).skip).toBe(false);
    expect(shouldSkip(settings({ mode: 'auto' })).skip).toBe(false);
  });
});

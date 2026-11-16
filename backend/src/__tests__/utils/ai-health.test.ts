import { describe, expect, it } from 'vitest';
import { problemsOf, sortRows, type AiHealthFacts } from '../../utils/ai-health.util.js';

const NOW = Date.parse('2026-11-05T10:00:00Z') / 1000;
const ok: AiHealthFacts = {
  data_through: '2026-11-04', today: '2026-11-05', active_strategies: 2, empty_strategies: 0, overlapping_campaigns: 0,
  last_check_at: NOW - 86_400, last_failed_at: null, sent_7d: 50, refused_7d: 1, top_refusal: null,
  reconnect_reason: null, autopilot_status: null, breaker_paused: false, worked: 5, flat: 3, worse: 2,
};

describe('AI health problems', () => {
  it('a healthy account has none', () => {
    expect(problemsOf(ok, NOW)).toEqual([]);
  });

  it('flags stale data, a reconnect, missed and failed checks', () => {
    const p = problemsOf({ ...ok, data_through: '2026-10-15', reconnect_reason: 'profile_access', last_check_at: NOW - 5 * 86_400, last_failed_at: NOW }, NOW);
    expect(p.map((x) => x.text)).toEqual([
      'Amazon Advertising needs reconnecting (profile_access).',
      'Report data stopped on 2026-10-15.',
      'No finished AI check for 5 days.',
      'The last AI check failed.',
    ]);
    expect(p.every((x) => x.level === 'error')).toBe(true);
  });

  it('flags a high refusal share only with enough changes', () => {
    expect(problemsOf({ ...ok, sent_7d: 20, refused_7d: 5, top_refusal: 'Bid is lower than the minimum' }, NOW)[0]!.text)
      .toBe('Amazon refused 5 of 20 AI bid changes (25%) in 7 days: "Bid is lower than the minimum".');
    expect(problemsOf({ ...ok, sent_7d: 5, refused_7d: 4 }, NOW)).toEqual([]);
  });

  it('flags empty and overlapping strategies, the breaker and a poor record', () => {
    const t = problemsOf({ ...ok, empty_strategies: 1, overlapping_campaigns: 3, breaker_paused: true, worked: 2, flat: 15, worse: 10 }, NOW).map((x) => x.text);
    expect(t).toContain('1 active AI strategy has no rules inside.');
    expect(t).toContain('3 campaigns are in two or more active AI strategies.');
    expect(t).toContain('Autopilot paused itself (spend jumped with a worse ACoS).');
    expect(t).toContain('Only 2 of 27 judged AI changes worked (7%).');
  });

  it('does not expect checks from an account with no strategy', () => {
    expect(problemsOf({ ...ok, active_strategies: 0, last_check_at: null }, NOW)).toEqual([]);
  });

  it('says when Autopilot is on but nothing runs yet', () => {
    expect(problemsOf({ ...ok, active_strategies: 0, autopilot_status: 'auto' }, NOW).map((x) => x.text))
      .toEqual(['Autopilot is on but nothing is running yet (no plan applied).']);
    expect(problemsOf({ ...ok, active_strategies: 0, autopilot_status: 'paused' }, NOW)).toEqual([]);
  });

  it('sorts errors first, then warnings, then the rest', () => {
    const rows = sortRows([
      { name: 'b', problems: [] },
      { name: 'a', problems: [{ level: 'warn' as const, text: '' }] },
      { name: 'c', problems: [{ level: 'error' as const, text: '' }] },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['c', 'a', 'b']);
  });
});

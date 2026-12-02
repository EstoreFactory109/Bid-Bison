import { describe, expect, it } from 'vitest';
import { pauseHeir, type OtherRuleState } from '../../utils/inventory-guard.util.js';

const rule = (o: Partial<OtherRuleState>): OtherRuleState => ({
  ruleId: 2, masterId: 20, name: 'Strict', isPaused: false, consecutiveBelowDays: 0, lastEvalDate: '2026-12-02', ...o,
});

describe('pauseHeir (two stock rules on one product)', () => {
  it('hands the pause to a rule still below its own level (stricter wins)', () => {
    const heir = pauseHeir([rule({ consecutiveBelowDays: 3 })], '2026-12-02');
    expect(heir?.masterId).toBe(20);
  });

  it('prefers a rule that already holds the product paused', () => {
    const heir = pauseHeir([
      rule({ masterId: 30, consecutiveBelowDays: 5 }),
      rule({ masterId: 40, isPaused: true, consecutiveBelowDays: 0 }),
    ], '2026-12-02');
    expect(heir?.masterId).toBe(40);
  });

  it('resumes as before when no other rule wants it off', () => {
    expect(pauseHeir([], '2026-12-02')).toBeNull();
    expect(pauseHeir([rule({ consecutiveBelowDays: 0, isPaused: false })], '2026-12-02')).toBeNull();
  });

  it('ignores a rule that has not run recently (stale state)', () => {
    expect(pauseHeir([rule({ consecutiveBelowDays: 2, lastEvalDate: '2026-11-25' })], '2026-12-02')).toBeNull();
    expect(pauseHeir([rule({ consecutiveBelowDays: 2, lastEvalDate: null })], '2026-12-02')).toBeNull();
    expect(pauseHeir([rule({ consecutiveBelowDays: 2, lastEvalDate: '2026-11-30' })], '2026-12-02')).not.toBeNull();
  });
});

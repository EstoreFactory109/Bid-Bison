import { describe, expect, it } from 'vitest';
import { aiCheckDueToday, nextAiCheckAt, DAILY_RUN_HOUR_UTC } from '../../utils/ai-check.util.js';

const at = (ymd: string, hour = 12) => Date.parse(`${ymd}T${String(hour).padStart(2, '0')}:10:00Z`) / 1000;

describe('one AI check cycle per account', () => {
  it('is due with no check yet, and every 2 days after the last scheduled one', () => {
    expect(aiCheckDueToday(null, '2026-10-21')).toBe(true);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-21')).toBe(false);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-22')).toBe(false);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-23')).toBe(true);
    expect(aiCheckDueToday(at('2026-10-15'), '2026-10-23')).toBe(true);
  });

  it('the next check is two days after the last, at the daily run, never in the past', () => {
    const run = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 1000 + DAILY_RUN_HOUR_UTC * 3600;
    expect(nextAiCheckAt(at('2026-10-21'), at('2026-10-21', 14))).toBe(run('2026-10-23'));
    expect(nextAiCheckAt(at('2026-10-21'), at('2026-10-22', 9))).toBe(run('2026-10-23'));
    // Overdue, today's run not yet: today. Overdue, today's run already past: tomorrow.
    expect(nextAiCheckAt(at('2026-10-10'), at('2026-10-22', 9))).toBe(run('2026-10-22'));
    expect(nextAiCheckAt(at('2026-10-10'), at('2026-10-22', 15))).toBe(run('2026-10-23'));
    expect(nextAiCheckAt(null, at('2026-10-22', 9))).toBe(run('2026-10-22'));
  });
});

import { describe, expect, it } from 'vitest';
import { aiCheckDueToday, nextAiCheckAt } from '../../utils/ai-check.util.js';

const at = (ymd: string, hour = 12) => Date.parse(`${ymd}T${String(hour).padStart(2, '0')}:10:00Z`) / 1000;

describe('one AI check cycle per account', () => {
  it('is due with no check yet, and every 2 days after the last scheduled one', () => {
    expect(aiCheckDueToday(null, '2026-10-21')).toBe(true);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-21')).toBe(false);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-22')).toBe(false);
    expect(aiCheckDueToday(at('2026-10-21'), '2026-10-23')).toBe(true);
    expect(aiCheckDueToday(at('2026-10-15'), '2026-10-23')).toBe(true);
  });

  it('the next check is two days after the last, at the time it really ran, never in the past', () => {
    // A check that ran at 06:36 UTC (the 12:xx IST slot) is next due 06:36 two days later.
    const ran = Date.parse('2026-10-21T06:36:00Z') / 1000;
    const due = Date.parse('2026-10-23T06:36:00Z') / 1000;
    expect(nextAiCheckAt(ran, at('2026-10-21', 14))).toBe(due);
    expect(nextAiCheckAt(ran, at('2026-10-22', 9))).toBe(due);
    // Overdue (a run was missed): the same time on the next day still ahead.
    expect(nextAiCheckAt(ran, Date.parse('2026-10-23T09:00:00Z') / 1000)).toBe(due + 86_400);
    // No check yet: the server's noon slot, today or tomorrow.
    const midnightUtc = (t: number) => Math.floor(t / 86_400) * 86_400;
    expect(nextAiCheckAt(null, at('2026-10-22', 9), midnightUtc)).toBe(Date.parse('2026-10-22T12:30:00Z') / 1000);
    expect(nextAiCheckAt(null, at('2026-10-22', 15), midnightUtc)).toBe(Date.parse('2026-10-23T12:30:00Z') / 1000);
  });
});

/**
 * Tests that flow 1's send schedule matches the spec's table, to the minute.
 *
 *   01 immediately · 02 +4h (09:00 if 22:00-07:00) · 03 +1 day · 04 +3 days
 *   05 +5 days · 06 +8 days — day-based ones at 09:00 local, all counted from
 *   signed_up (never from the previous email).
 */

import { describe, expect, it, vi } from 'vitest';
import { LIFECYCLE_FLOWS, enabledLifecycleFlows, isLifecycleFlowEnabled } from '../../config/lifecycle-flows.js';

const iso = (u: number) => new Date(u * 1000).toISOString();
const flow1 = LIFECYCLE_FLOWS[1]!;

function scheduleFor(signupIso: string, timeZone: string): Record<string, string> {
  const enteredAt = Date.parse(signupIso) / 1000;
  return Object.fromEntries(flow1.emails.map((e) => [e.key, iso(e.dueAt({ enteredAt, timeZone }))]));
}

describe('flow 1 schedule', () => {
  it('matches the spec for a mid-morning signup in Los Angeles', () => {
    expect(scheduleFor('2026-10-05T17:00:00Z', 'America/Los_Angeles')).toEqual({ // Mon 10:00 PDT
      flow1_email01: '2026-10-05T17:00:00.000Z', // immediately
      flow1_email02: '2026-10-05T21:00:00.000Z', // 14:00, +4h
      flow1_email03: '2026-10-06T16:00:00.000Z', // Tue 09:00
      flow1_email04: '2026-10-08T16:00:00.000Z', // Thu 09:00
      flow1_email05: '2026-10-10T16:00:00.000Z', // Sat 09:00
      flow1_email06: '2026-10-13T16:00:00.000Z', // next Tue 09:00
    });
  });

  it('moves email 02 out of the night for a late-evening signup in India', () => {
    const s = scheduleFor('2026-10-05T16:30:00Z', 'Asia/Kolkata'); // 22:00 IST → +4h = 02:00
    expect(s['flow1_email01']).toBe('2026-10-05T16:30:00.000Z');
    expect(s['flow1_email02']).toBe('2026-10-06T03:30:00.000Z'); // 09:00 IST next morning
    expect(s['flow1_email03']).toBe('2026-10-06T03:30:00.000Z'); // also 09:00 IST, +1 day
  });

  it('marks who signs each email and which count toward the daily limit', () => {
    const by = Object.fromEntries(flow1.emails.map((e) => [e.key, e]));
    expect(by['flow1_email03']!.sender).toBe('jimi');
    expect(by['flow1_email06']!.sender).toBe('jimi');
    expect(flow1.emails.filter((e) => e.sender === 'jimi')).toHaveLength(2);
    expect(by['flow1_email01']!.countsTowardCap).toBe(false);
    expect(flow1.emails.filter((e) => !e.countsTowardCap)).toHaveLength(1);
    expect(flow1.emails.every((e) => e.category === 'marketing')).toBe(true);
  });

  it('keeps email 04 blocked until the template has real figures', () => {
    expect(flow1.emails.find((e) => e.key === 'flow1_email04')!.blockedReason).toBeTruthy();
    expect(flow1.emails.filter((e) => e.blockedReason)).toHaveLength(1);
  });
});

describe('LIFECYCLE_FLOWS switch', () => {
  it('is off when unset', () => {
    vi.stubEnv('LIFECYCLE_FLOWS', '');
    expect(enabledLifecycleFlows().size).toBe(0);
    expect(isLifecycleFlowEnabled(1)).toBe(false);
  });

  it('enables only flows that exist, ignoring junk', () => {
    vi.stubEnv('LIFECYCLE_FLOWS', ' 1, 9, x,,');
    expect([...enabledLifecycleFlows()]).toEqual([1]);
    expect(isLifecycleFlowEnabled(1)).toBe(true);
  });
});

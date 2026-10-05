/**
 * Tests that flow 1's send schedule matches the spec's table, to the minute.
 *
 *   01 immediately · 02 +4h (09:00 if 22:00-07:00) · 03 +1 day · 04 +3 days
 *   05 +5 days · 06 +8 days — day-based ones at 09:00 local, all counted from
 *   signed_up (never from the previous email).
 */

import { describe, expect, it, vi } from 'vitest';
import { LIFECYCLE_FLOWS, beforeYouGoVariant, enabledLifecycleFlows, honestFirstWeek, isLifecycleFlowEnabled, noCardTrialCopy } from '../../config/lifecycle-flows.js';
import { loadTemplate, placeholdersIn } from '../../services/email-template.service.js';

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

  it('needs no approval: email 04 quotes real audits, never figures written into the template', () => {
    expect(flow1.emails.filter((e) => e.approvalRequired)).toHaveLength(0);
    const used = placeholdersIn(loadTemplate('flow-1/04-what-bidbison-finds.html').html.replace(/<!--[\s\S]*?-->/g, ''));
    expect(used).toEqual(expect.arrayContaining(['example_wasted_spend', 'example_zero_sale_keywords', 'example_high_acos_campaigns', 'example_missed_terms']));
    expect(loadTemplate('flow-1/04-what-bidbison-finds.html').html).not.toContain('$2,340');
  });
});

describe('flow 2 schedule and conditions', () => {
  const flow2 = LIFECYCLE_FLOWS[2]!;
  const by = Object.fromEntries(flow2.emails.map((e) => [e.key, e]));

  it('sends 01 at audit_ready, any time of day, then 09:00 local on days 2, 4, 6, 8, 11, 14', () => {
    const enteredAt = Date.parse('2026-10-05T23:15:00Z') / 1000; // 16:15 PDT, an evening audit
    const at = (key: string) => iso(by[key]!.dueAt({ enteredAt, timeZone: 'America/Los_Angeles' }));
    expect(at('flow2_email01')).toBe('2026-10-05T23:15:00.000Z');
    expect(at('flow2_email02')).toBe('2026-10-07T16:00:00.000Z');
    expect(at('flow2_email03')).toBe('2026-10-09T16:00:00.000Z');
    expect(at('flow2_email04')).toBe('2026-10-11T16:00:00.000Z');
    expect(at('flow2_email05')).toBe('2026-10-13T16:00:00.000Z');
    expect(at('flow2_email06')).toBe('2026-10-16T16:00:00.000Z');
    expect(at('flow2_email07')).toBe('2026-10-19T16:00:00.000Z');
  });

  it('has seven emails — the real-case-study 04 is not sent — and only 06 from Jimi', () => {
    expect(flow2.emails.map((e) => e.file)).not.toContain('flow-2/04-case-study-real-version.html');
    expect(flow2.emails).toHaveLength(7);
    expect(flow2.emails.filter((e) => e.sender === 'jimi').map((e) => e.key)).toEqual(['flow2_email06']);
  });

  it('applies the spec\'s per-email conditions', () => {
    expect(by['flow2_email02']!.skipIf!({ worst_keyword: null })).toBeTruthy();
    expect(by['flow2_email02']!.skipIf!({ worst_keyword: 'kids toys' })).toBeNull();
    expect(by['flow2_email03']!.skipIf!({ est_loss: 0 })).toBeTruthy();
    expect(by['flow2_email03']!.skipIf!({ est_loss: 12 })).toBeNull();
    expect(by['flow2_email05']!.skipIf!({ yearly_savings: -40 })).toBeTruthy();
    expect(by['flow2_email05']!.skipIf!({ yearly_savings: 900 })).toBeNull();
    // Unknown is not "not positive": the email is held for its missing field instead.
    expect(by['flow2_email05']!.skipIf!({ yearly_savings: null })).toBeNull();
  });

  it('swaps in no-card trial copy for the five emails that carry card-at-checkout wording', () => {
    const withCopy = flow2.emails.filter((e) => e.transform).map((e) => e.key);
    expect(withCopy).toEqual(['flow2_email01', 'flow2_email03', 'flow2_email04', 'flow2_email05', 'flow2_email07']);
    expect(by['flow2_email01']!.transform!({ collect_card: false, trial_end_known: true })).toBe(noCardTrialCopy);
    expect(by['flow2_email01']!.transform!({ collect_card: false, trial_end_known: false })).not.toBe(noCardTrialCopy);
    expect(by['flow2_email01']!.transform!({ collect_card: true })).toBeNull();
  });

  it('the no-card copy replaces every 14-day promise with the real trial end', () => {
    for (const key of ['flow2_email01', 'flow2_email03', 'flow2_email04', 'flow2_email05', 'flow2_email07']) {
      const html = noCardTrialCopy(loadTemplate(by[key]!.file).html);
      expect(html, key).not.toMatch(/14 day|14 days|Start my free trial/);
      expect(placeholdersIn(html), key).toContain('trial_end');
    }
  });
});

describe('flow 3 schedule and conditions', () => {
  const flow3 = LIFECYCLE_FLOWS[3]!;
  const by = Object.fromEntries(flow3.emails.map((e) => [e.key, e]));

  it('sends 01 at card_added, then 09:00 local on days 2, 7, 14, 21, 30, 45, 60, 75', () => {
    const enteredAt = Date.parse('2026-10-05T18:00:00Z') / 1000; // 11:00 PDT
    const days = flow3.emails.slice(1).map((e) =>
      (e.dueAt({ enteredAt, timeZone: 'UTC' }) - Date.parse('2026-10-05T09:00:00Z') / 1000) / 86_400);
    expect(by['flow3_email01']!.dueAt({ enteredAt, timeZone: 'UTC' })).toBe(enteredAt);
    expect(days).toEqual([2, 7, 14, 21, 30, 45, 60, 75]);
  });

  it('signs only 09 as Jimi, and only 01 skips the daily limit', () => {
    expect(flow3.emails.filter((e) => e.sender === 'jimi').map((e) => e.key)).toEqual(['flow3_email09']);
    expect(flow3.emails.filter((e) => !e.countsTowardCap).map((e) => e.key)).toEqual(['flow3_email01']);
  });

  it('has no copy waiting on approval, and waits on missing data or programs for 05-09', () => {
    expect(flow3.emails.filter((e) => e.approvalRequired)).toHaveLength(0);
    expect(by['flow3_email05']!.holdIf).toBeUndefined(); // cross sold to everyone
    expect(by['flow3_email06']!.skipIf!({ uses_fba: false })).toBeTruthy();
    expect(by['flow3_email06']!.skipIf!({ uses_fba: true })).toBeNull();
    expect(by['flow3_email07']!.skipIf!({ on_monthly_plan: true, saved_to_date: 500 })).toBe('hidden until annual plans can be bought');
    expect(by['flow3_email09']!.skipIf!({ saved_to_date: 500, recent_support_request: true })).toBeTruthy();
    expect(by['flow3_email09']!.skipIf!({ saved_to_date: 500, recent_support_request: false })).toBeNull();
    expect(by['flow3_email08']!.skipIf!({})).toBe('the referral program is not live');
  });

  it('03 waits for week 1 data, and switches to the honest copy for a flat week', () => {
    const e = by['flow3_email03']!;
    expect(e.notReadyIf!({ week1_data_ready: false })).toBeTruthy();
    expect(e.notReadyIf!({ week1_data_ready: true })).toBeNull();
    expect(e.transform!({ week1_honest: false })).toBeNull();
    expect(e.transform!({ week1_honest: true })).toBe(honestFirstWeek);
  });

  it('the honest copy drops the headline stats, keeping only the bid-change count', () => {
    const html = loadTemplate('flow-3/03-first-week.html').html;
    const honest = honestFirstWeek(html);
    const used = placeholdersIn(honest.replace(/<!--[\s\S]*?-->/g, ''));
    expect(used).toContain('bid_changes_week1');
    for (const gone of ['saved_week1', 'paused_week1', 'new_keywords_week1', 'acos_start', 'acos_now']) {
      expect(used, gone).not.toContain(gone);
    }
    expect(honest).toContain('Week one was mostly clean up.');
  });
});

describe('flow 4 schedule and conditions', () => {
  const flow4 = LIFECYCLE_FLOWS[4]!;
  const by = Object.fromEntries(flow4.emails.map((e) => [e.key, e]));
  const REQ = Date.parse('2026-10-05T18:00:00Z') / 1000;           // cancel request, 11:00 PDT
  const CANCEL = Date.parse('2026-10-20T07:00:00Z') / 1000;        // paid period ends (00:00 PDT)
  const tz = 'America/Los_Angeles';
  const at = (key: string, data: Record<string, unknown>) => iso(by[key]!.dueAt({ enteredAt: REQ, timeZone: tz, data }));

  it('01 at once; 02 at the confirm click, else 24h later', () => {
    expect(at('flow4_email01', { cancel_date: CANCEL })).toBe('2026-10-05T18:00:00.000Z');
    expect(at('flow4_email02', { cancel_date: CANCEL })).toBe('2026-10-06T18:00:00.000Z');
    expect(at('flow4_email02', { cancel_date: CANCEL, finalised_at: REQ + 600 })).toBe('2026-10-05T18:10:00.000Z');
    expect(by['flow4_email02']!.category).toBe('transactional');
  });

  it('03s go 09:00 the day after the reason click; without one they fall due with 04', () => {
    const reasonAt = Date.parse('2026-10-06T22:00:00Z') / 1000; // 15:00 PDT
    expect(at('flow4_email03b', { cancel_date: CANCEL, reason_at: reasonAt })).toBe('2026-10-07T16:00:00.000Z');
    expect(at('flow4_email03b', { cancel_date: CANCEL })).toBe('2026-10-27T16:00:00.000Z'); // cancel_date + 7
  });

  it('05 and 06 count from cancel_date: +30, +60 days at 09:00 (04 is not sent)', () => {
    expect(by['flow4_email04']).toBeUndefined();
    expect(at('flow4_email05', { cancel_date: CANCEL })).toBe('2026-11-19T17:00:00.000Z'); // PST by then
    expect(at('flow4_email06', { cancel_date: CANCEL })).toBe('2026-12-19T17:00:00.000Z');
  });

  it('sends each 03 only for its own reason — none for "other" or no answer', () => {
    // 03a is the annual offer, hidden for now even for its own reason.
    expect(by['flow4_email03a']!.skipIf!({ cancel_reason_key: 'price' })).toContain('hidden until');
    expect(by['flow4_email03a']!.skipIf!({ cancel_reason_key: 'other' })).toBe('cancel reason is not "price"');
    for (const [key, reason] of [['flow4_email03b', 'results'], ['flow4_email03c', 'complex'], ['flow4_email03d', 'no_need']]) {
      expect(by[key]!.skipIf!({ cancel_reason_key: reason }), key).toBeNull();
      expect(by[key]!.skipIf!({ cancel_reason_key: 'other' }), key).toBeTruthy();
      expect(by[key]!.skipIf!({ cancel_reason_key: null }), key).toBeTruthy();
    }
    expect(by['flow4_email03b']!.sender).toBe('jimi');
  });

  it('05 skips a "no longer needed" cancellation, and any reason without a tailored answer', () => {
    expect(by['flow4_email05']!.skipIf!({ cancel_reason_key: 'no_need', reason_reply: 'x' })).toBeTruthy();
    expect(by['flow4_email05']!.skipIf!({ cancel_reason_key: 'other', reason_reply: null })).toBeTruthy();
    expect(by['flow4_email05']!.skipIf!({ cancel_reason_key: 'results', reason_reply: 'x' })).toBeNull();
  });

  it('hides the two offer emails until their offers exist', () => {
    expect(by['flow4_email03a']!.skipIf!({ cancel_reason_key: 'price' })).toContain('hidden until');
    expect(by['flow4_email06']!.skipIf!({})).toContain('hidden until');
  });

  it('01 always drops the pause option, and drops the stats with their intro when there are none', () => {
    const html = loadTemplate('flow-4/01-before-you-go.html').html;
    const withStats = beforeYouGoVariant(true)(html);
    expect(withStats).not.toContain('{{pause_url}}');
    expect(withStats).toContain('{{saved_to_date}}');

    const bare = beforeYouGoVariant(false)(html);
    const used = placeholdersIn(bare.replace(/<!--[\s\S]*?-->/g, ''));
    for (const gone of ['pause_url', 'saved_to_date', 'bid_changes_total', 'paused_total', 'hours_saved']) {
      expect(used, gone).not.toContain(gone);
    }
    expect(bare).toContain('It goes through on {{cancel_date}}.');
    expect(bare).toContain('{{confirm_cancel_url}}');
    expect((bare.match(/<table/g) ?? []).length).toBe((bare.match(/<\/table>/g) ?? []).length);
  });
});

describe('LIFECYCLE_FLOWS switch', () => {
  it('runs every flow, weekly report included, when unset', () => {
    vi.stubEnv('LIFECYCLE_FLOWS', undefined);
    expect([...enabledLifecycleFlows()].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('is off when set to "off" or empty', () => {
    for (const value of ['off', '']) {
      vi.stubEnv('LIFECYCLE_FLOWS', value);
      expect(enabledLifecycleFlows().size).toBe(0);
      expect(isLifecycleFlowEnabled(1)).toBe(false);
    }
  });

  it('enables only flows that exist, ignoring junk', () => {
    vi.stubEnv('LIFECYCLE_FLOWS', ' 1, 9, x,,');
    expect([...enabledLifecycleFlows()]).toEqual([1]);
    expect(isLifecycleFlowEnabled(1)).toBe(true);
  });
});

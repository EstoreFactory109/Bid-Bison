/** Multi-day Ads reports: which day events share one Amazon report (utils/advMultiDay.ts). */
import { describe, it, expect } from 'vitest';
import { planAdvChunks, multiDayEnabledFor, ADV_MAX_REPORT_DAYS } from '../../utils/advMultiDay';
import { ADVERTISING_REPORT, type EventRow } from '../../types';

const TODAY = '2026-11-27';
const dayAgo = (n: number) => { const d = new Date(`${TODAY}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

let nextId = 1;
function ev(day: string, opts: { name?: string; profile?: string; retry?: number; single?: boolean; record?: string; type?: string } = {}): EventRow {
  return {
    id: nextId++, event_date: new Date(day), event_name: opts.name ?? 'SP Targets', event_type: ADVERTISING_REPORT,
    event_details: JSON.stringify({
      campaign_type: opts.type ?? 'SPONSORED_PRODUCTS', record_type: opts.record ?? 'targets',
      data_start_time: day, data_end_time: day, ...(opts.single ? { single_day: true } : {}),
    }),
    retry_count: opts.retry ?? 0, marketplace: 'usa', marketplace_id: 'ATVPDKIKX0DER', profile_id: opts.profile ?? 'p1', status: 1,
  };
}
/** Days 1..n ago, newest first (the order getPhase1Events gives). */
const window = (n: number, opts?: Parameters<typeof ev>[1]) => Array.from({ length: n }, (_, i) => ev(dayAgo(i + 1), opts));
const spans = (chunks: ReturnType<typeof planAdvChunks>) => chunks.map((c) => `${c.start}..${c.end}:${c.events.length}`);

describe('planAdvChunks', () => {
  it('a 30-day window is two reports: yesterday on its own, then the 29 days before it', () => {
    const chunks = planAdvChunks(window(30), { today: TODAY, limit: 60 });
    expect(spans(chunks)).toEqual([`${dayAgo(1)}..${dayAgo(1)}:1`, `${dayAgo(30)}..${dayAgo(2)}:29`]);
  });

  it('the weekly 59-day window is three reports, none longer than Amazon allows (32 days)', () => {
    const chunks = planAdvChunks(window(59), { today: TODAY, limit: 60 });
    expect(spans(chunks)).toEqual([`${dayAgo(1)}..${dayAgo(1)}:1`, `${dayAgo(33)}..${dayAgo(2)}:32`, `${dayAgo(59)}..${dayAgo(34)}:26`]);
    expect(ADV_MAX_REPORT_DAYS).toBe(32);
  });

  it('once yesterday is done, the day before it is packed with the rest, not sent alone (192, Nov 2026)', () => {
    // Pending: 2..30 days ago. Yesterday already has an event (done / in flight).
    const pending = window(30).slice(1);
    const newestDays = new Map([['SP Targets', dayAgo(1)]]);
    expect(spans(planAdvChunks(pending, { today: TODAY, limit: 60, newestDays }))).toEqual([`${dayAgo(30)}..${dayAgo(2)}:29`]);
    // Without the newest days known: as before, the newest pending day alone.
    expect(spans(planAdvChunks(pending, { today: TODAY, limit: 60 }))).toEqual([`${dayAgo(2)}..${dayAgo(2)}:1`, `${dayAgo(30)}..${dayAgo(3)}:28`]);
  });

  it('yesterday still goes alone when it is the newest day known', () => {
    const newestDays = new Map([['SP Targets', dayAgo(1)]]);
    expect(spans(planAdvChunks(window(30), { today: TODAY, limit: 60, newestDays }))).toEqual([`${dayAgo(1)}..${dayAgo(1)}:1`, `${dayAgo(30)}..${dayAgo(2)}:29`]);
  });

  it('each day event is in exactly one report', () => {
    const events = window(59);
    const ids = planAdvChunks(events, { today: TODAY, limit: 60 }).flatMap((c) => c.events.map((e) => e.id)).sort((a, b) => a - b);
    expect(ids).toEqual(events.map((e) => e.id).sort((a, b) => a - b));
  });

  it('different report types, profiles and ad types never share a report', () => {
    const events = [...window(3), ...window(3, { name: 'SP Keywords', record: 'keywords' }), ...window(3, { profile: 'p2' }), ...window(3, { type: 'SPONSORED_BRANDS', name: 'SB Campaigns', record: 'campaigns' })];
    const chunks = planAdvChunks(events, { today: TODAY, limit: 60 });
    for (const c of chunks) {
      const kinds = new Set(c.events.map((e) => `${e.event_name}|${e.profile_id}|${JSON.parse(e.event_details!).campaign_type}`));
      expect(kinds.size).toBe(1);
    }
    expect(chunks).toHaveLength(8); // per kind: yesterday + the other two days
  });

  it('a day whose multi-day report failed goes on its own; a plain retry (5xx) stays packed', () => {
    const events = [ev(dayAgo(1)), ev(dayAgo(2)), ev(dayAgo(3), { retry: 1 }), ev(dayAgo(4), { single: true }), ev(dayAgo(5))];
    expect(spans(planAdvChunks(events, { today: TODAY, limit: 60 }))).toEqual([
      `${dayAgo(1)}..${dayAgo(1)}:1`, `${dayAgo(5)}..${dayAgo(2)}:3`, `${dayAgo(4)}..${dayAgo(4)}:1`,
    ]);
  });

  it('days with gaps share a report while the range fits in 32 days', () => {
    const events = [ev(dayAgo(3)), ev(dayAgo(10)), ev(dayAgo(34)), ev(dayAgo(40))];
    // The newest is not recent (3 days ago), so it is packed with the others.
    expect(spans(planAdvChunks(events, { today: TODAY, limit: 60 }))).toEqual([`${dayAgo(34)}..${dayAgo(3)}:3`, `${dayAgo(40)}..${dayAgo(40)}:1`]);
  });

  it('keeps the caller order (retention edge first) and stops at the limit', () => {
    const edge = [ev(dayAgo(58), { name: 'SB Campaigns', type: 'SPONSORED_BRANDS', record: 'campaigns' })];
    const chunks = planAdvChunks([...edge, ...window(30)], { today: TODAY, limit: 2 });
    expect(spans(chunks)).toEqual([`${dayAgo(58)}..${dayAgo(58)}:1`, `${dayAgo(1)}..${dayAgo(1)}:1`]);
  });

  it('an event with unreadable details is passed on alone, for the requester to fail as before', () => {
    const bad: EventRow = { ...ev(dayAgo(2)), event_details: '{oops' };
    const chunks = planAdvChunks([bad, ...window(2)], { today: TODAY, limit: 60 });
    expect(chunks[0]!.events).toEqual([bad]);
  });
});

describe('multiDayEnabledFor', () => {
  it('off unless ADV_MULTI_DAY_REPORTS=true, then only the listed users when a list is set', () => {
    expect(multiDayEnabledFor(192, {})).toBe(false);
    expect(multiDayEnabledFor(192, { ADV_MULTI_DAY_REPORTS: 'true' })).toBe(true);
    expect(multiDayEnabledFor(192, { ADV_MULTI_DAY_REPORTS: 'true', ADV_MULTI_DAY_USER_IDS: '192, 255' })).toBe(true);
    expect(multiDayEnabledFor(593, { ADV_MULTI_DAY_REPORTS: 'true', ADV_MULTI_DAY_USER_IDS: '192, 255' })).toBe(false);
    expect(multiDayEnabledFor(192, { ADV_MULTI_DAY_REPORTS: 'false', ADV_MULTI_DAY_USER_IDS: '192' })).toBe(false);
  });
});

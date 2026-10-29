/**
 * Coverage, freshness, attribution and paging statements for B Mate reads: what the data
 * covers is said from the evidence, unknown stays unknown, and a page is never "the whole".
 */
import { describe, expect, it } from 'vitest';
import { attributionOf, combineCoverage, coverageOf, pageInfo, spWindowOf, STALE_AFTER_DAYS } from '../../utils/bmate-data-quality.util.js';

const today = new Date('2026-10-29T10:00:00Z'); // yesterday = 2026-10-28
const per = { from: '2026-09-29', to: '2026-10-28' }; // 30 days

describe('coverageOf', () => {
  it('fresh and complete: every day has rows, newest is yesterday', () => {
    const c = coverageOf('SP', per, '2026-01-01', '2026-10-28', 30, today);
    expect(c).toMatchObject({ complete: true, stale: false, missing_days: 0, data_through: '2026-10-28', note: null });
  });

  it('stale: newest report far behind yesterday is flagged, and the late days are named', () => {
    const c = coverageOf('SP', per, '2026-01-01', '2026-10-20', 22, today);
    expect(c.stale).toBe(true);
    expect(c.complete).toBe(false);
    expect(c.note).toMatch(/newest SP report day is 2026-10-20; 2026-10-21 to 2026-10-28 has not arrived/);
    expect(c.note).toMatch(/8 days behind yesterday/);
  });

  it('the usual delay is not stale', () => {
    const last = new Date(today.getTime() - (STALE_AFTER_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
    expect(coverageOf('SP', per, '2026-01-01', last, null, today).stale).toBe(false);
  });

  it('no stored data at all: freshness unknown, not zero', () => {
    const c = coverageOf('SP', per, null, null, null, today);
    expect(c).toMatchObject({ available: null, stale: null, data_through: null, complete: false });
    expect(c.note).toMatch(/cannot be told.*not the same as no sales/);
  });

  it('gaps inside the stored range are missing days, never proof of zero', () => {
    const c = coverageOf('SP', per, '2026-01-01', '2026-10-28', 27, today);
    expect(c).toMatchObject({ missing_days: 3, gap_days: 3, complete: false });
    expect(c.note).toMatch(/3 day\(s\).*not proof of zero/);
  });

  it('data starting inside the period says so; a period with no data at all says that', () => {
    const late = coverageOf('SP', per, '2026-10-19', '2026-10-28', 10, today);
    expect(late.note).toMatch(/starts on 2026-10-19/);
    expect(late.note).not.toMatch(/day\(s\) inside/);
    const none = coverageOf('SP', { from: '2025-01-01', to: '2025-01-31' }, '2026-01-01', '2026-10-28', 0, today);
    expect(none.complete).toBe(false);
    expect(none.note).toMatch(/No SP data exists for 2025-01-01 to 2025-01-31/);
  });

  it('a late tail is not a gap; a hole inside is, and survives combining with a late source', () => {
    const lateOnly = coverageOf('SD', per, '2026-01-01', '2026-10-27', 29, today);
    expect(lateOnly).toMatchObject({ missing_days: 1, gap_days: 0 });
    const hole = coverageOf('SB', per, '2026-01-01', '2026-10-28', 29, today);
    expect(hole).toMatchObject({ missing_days: 1, gap_days: 1 });
    expect(combineCoverage([lateOnly, hole])).toMatchObject({ missing_days: 1, gap_days: 1, data_through: '2026-10-27' });
  });

  // Found on a real chat: orders coverage always said complete: false, because order days are
  // not counted (a day with no orders is normal).
  it('a source whose days are not counted is complete when its first and newest days cover the period', () => {
    expect(coverageOf('orders', per, '2026-01-01', '2026-10-28', null, today, false)).toMatchObject({ complete: true, missing_days: null, gap_days: null });
    expect(coverageOf('orders', per, '2026-01-01', '2026-10-25', null, today, false).complete).toBe(false);
  });

  it('days that could not be counted are unknown, not complete', () => {
    expect(coverageOf('SP', per, '2026-01-01', '2026-10-28', null, today)).toMatchObject({ missing_days: null, complete: false });
  });

  it('combined: complete only if every source is; the oldest newest-day wins', () => {
    const a = coverageOf('SP', per, '2026-01-01', '2026-10-28', 30, today);
    const b = coverageOf('SB', per, '2026-01-01', '2026-10-20', 22, today);
    const c = combineCoverage([a, b])!;
    expect(c).toMatchObject({ complete: false, data_through: '2026-10-20', stale: true, missing_days: 8, gap_days: 0 });
    expect(combineCoverage([a])!.complete).toBe(true);
  });
});

describe('attributionOf', () => {
  it('SP defaults to 7d and says which days may still rise', () => {
    const a = attributionOf('SP', undefined, per, today);
    expect(a).toMatchObject({ window: '7d', requested: null, applies: true, still_settling_from: '2026-10-22' });
    expect(a.note).toMatch(/7-day.*\(the default/);
  });

  it('SP 14d is honoured with a 14-day settling window', () => {
    expect(attributionOf('SP', '14d', per, today)).toMatchObject({ window: '14d', requested: '14d', still_settling_from: '2026-10-15' });
    expect(spWindowOf('14d')).toBe('14d');
    expect(spWindowOf(undefined)).toBe('7d');
  });

  it('a period that ended before the settling window has nothing still settling', () => {
    expect(attributionOf('SP', '7d', { from: '2026-08-01', to: '2026-08-31' }, today).still_settling_from).toBeNull();
    // A period that ends inside it: settling starts at the window, not before the period.
    expect(attributionOf('SP', '7d', { from: '2026-10-25', to: '2026-10-28' }, today).still_settling_from).toBe('2026-10-25');
  });

  it('SB is 14-day only: a 7d request does not apply and says so', () => {
    const a = attributionOf('SB', '7d', per, today);
    expect(a).toMatchObject({ window: '14d', applies: false });
    expect(a.note).toMatch(/only a 14-day.*7d window asked for does not apply/);
  });

  it('SD has no recorded window: nothing is made up', () => {
    const a = attributionOf('SD', undefined, per, today);
    expect(a).toMatchObject({ window: null, still_settling_from: null });
    expect(a.note).toMatch(/does not record its attribution window/);
  });

  it('campaign totals are mixed windows', () => {
    expect(attributionOf('MIXED', '14d', per, today)).toMatchObject({ window: 'mixed', applies: false });
  });
});

describe('pageInfo', () => {
  it('whole set, a first page, a later page, past the end', () => {
    expect(pageInfo(0, 12, 12)).toMatchObject({ complete: true, next_offset: null, note: null });
    expect(pageInfo(0, 50, 130)).toMatchObject({ complete: false, next_offset: 50 });
    expect(pageInfo(0, 50, 130).note).toMatch(/Rows 1 to 50 of 130.*offset 50.*totals cover all 130/);
    expect(pageInfo(100, 30, 130)).toMatchObject({ complete: false, next_offset: null });
    expect(pageInfo(200, 0, 130).note).toMatch(/No rows at offset 200/);
  });
});

/**
 * Tests for the small shared helpers that replaced copy-pasted local ones:
 * time.util, number.util, json.util, html.util, timeout.util, targeting-report.util,
 * constants/subscription-status and repositories/tenant-lookup.repository.
 * Each pins the behaviour the old copies had, edge cases included.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { findById } = vi.hoisted(() => ({ findById: vi.fn() }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById } }));

import {
  addDays, dateValueToYmd, daysBetween, nowSec, shiftYmdUtc, todayYmd, ymd,
} from '../../utils/time.util.js';
import { chunk, finiteOrNull, round1, round2 } from '../../utils/number.util.js';
import { safeJson } from '../../utils/json.util.js';
import { escapeHtml } from '../../utils/html.util.js';
import { raceTimeout } from '../../utils/timeout.util.js';
import { TARGETING_REPORT } from '../../utils/targeting-report.util.js';
import { LIVE_SUBSCRIPTION_STATUSES } from '../../constants/subscription-status.js';
import { requireTenantDbName } from '../../repositories/tenant-lookup.repository.js';

afterEach(() => { vi.useRealTimers(); });

describe('time.util', () => {
  it('nowSec is whole Unix seconds', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-12T10:00:00.999Z'));
    expect(nowSec()).toBe(Date.UTC(2026, 10, 12, 10) / 1000);
  });

  it('ymd is the UTC date and throws on an invalid Date', () => {
    expect(ymd(new Date('2026-11-12T23:59:59Z'))).toBe('2026-11-12');
    expect(() => ymd(new Date('nonsense'))).toThrow(RangeError);
  });

  it('todayYmd is today in UTC', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-01T00:30:00Z'));
    expect(todayYmd()).toBe('2026-03-01');
  });

  it('addDays shifts across months and years, both ways', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-11-12', 0)).toBe('2026-11-12');
    expect(() => addDays('bad', 1)).toThrow(RangeError);
  });

  it('shiftYmdUtc matches addDays for whole days and truncates fractions', () => {
    for (const n of [-400, -31, -1, 0, 1, 29, 366]) expect(shiftYmdUtc('2024-02-29', n)).toBe(addDays('2024-02-29', n));
    expect(shiftYmdUtc('2026-11-12', 1.9)).toBe('2026-11-13');
    expect(() => shiftYmdUtc('bad', 1)).toThrow(RangeError);
  });

  it('daysBetween counts calendar days', () => {
    expect(daysBetween('2026-11-01', '2026-11-12')).toBe(11);
    expect(daysBetween('2026-11-12', '2026-11-01')).toBe(-11);
    expect(Number.isNaN(daysBetween('bad', '2026-11-01'))).toBe(true);
  });

  it('dateValueToYmd reads Date, ISO and plain strings; undefined for empty or invalid', () => {
    expect(dateValueToYmd(new Date('2026-09-15T10:30:00Z'))).toBe('2026-09-15');
    expect(dateValueToYmd('2026-09-15')).toBe('2026-09-15');
    expect(dateValueToYmd('2026-09-15T10:30:00.000Z')).toBe('2026-09-15');
    expect(dateValueToYmd(null)).toBeUndefined();
    expect(dateValueToYmd(undefined)).toBeUndefined();
    expect(dateValueToYmd('')).toBeUndefined();
    expect(dateValueToYmd(new Date('nonsense'))).toBeUndefined();
    expect(dateValueToYmd('nonsense')).toBeUndefined();
  });
});

describe('number.util', () => {
  it('round2 / round1 round half up and keep NaN', () => {
    expect(round2(1.234)).toBe(1.23);
    expect(round2(2.345)).toBe(Math.round(234.5) / 100);
    expect(round2(-1.234)).toBe(-1.23);
    expect(Number.isNaN(round2(Number.NaN))).toBe(true);
    expect(round1(1.25)).toBe(1.3);
    expect(Number.isNaN(round1(Number.NaN))).toBe(true);
  });

  it('chunk splits in order, last slice shorter', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 3)).toEqual([]);
  });

  it('finiteOrNull keeps finite numbers only', () => {
    expect(finiteOrNull('1.5')).toBe(1.5);
    expect(finiteOrNull(0)).toBe(0);
    expect(finiteOrNull(null)).toBeNull();
    expect(finiteOrNull(undefined)).toBeNull();
    expect(finiteOrNull('')).toBeNull();
    expect(finiteOrNull('abc')).toBeNull();
    expect(finiteOrNull(Number.NaN)).toBeNull();
    expect(finiteOrNull(Infinity)).toBeNull();
  });
});

describe('json.util safeJson', () => {
  it('falls back on any falsy value and on bad JSON, passes non-strings through', () => {
    for (const v of [null, undefined, '', 0, false]) expect(safeJson(v, 'fb')).toBe('fb');
    expect(safeJson('{bad', 'fb')).toBe('fb');
    expect(safeJson('[1,2]', [])).toEqual([1, 2]);
    const obj = { a: 1 };
    expect(safeJson(obj, {})).toBe(obj);
  });
});

describe('html.util escapeHtml', () => {
  it('escapes & < > and " but not single quotes', () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry\'s&lt;/a&gt;');
  });

  it('throws on a non-string, as the old copies did', () => {
    expect(() => escapeHtml(null as unknown as string)).toThrow(TypeError);
  });
});

describe('timeout.util raceTimeout', () => {
  it('resolves with the promise when it is first', async () => {
    await expect(raceTimeout(Promise.resolve(7), 1000, 'late')).resolves.toBe(7);
  });

  it('rejects with the given message when the timer is first', async () => {
    vi.useFakeTimers();
    const p = raceTimeout(new Promise<never>(() => {}), 50, 'Timed out after 50ms');
    const check = expect(p).rejects.toThrow('Timed out after 50ms');
    await vi.advanceTimersByTimeAsync(50);
    await check;
  });
});

describe('targeting-report.util', () => {
  it('names each ad type\'s table and columns', () => {
    expect(TARGETING_REPORT.SP).toEqual({ table: 'sp_targeting_report', id: 'keyword_id', sales: 'sales14d', orders: 'purchases14d' });
    expect(TARGETING_REPORT.SB).toEqual({ table: 'sb_targeting_report', id: 'keyword_id', sales: 'sales', orders: 'purchases' });
    expect(TARGETING_REPORT.SD).toEqual({ table: 'sd_targeting_report', id: 'targeting_id', sales: 'sales', orders: 'purchases' });
  });
});

describe('constants/subscription-status', () => {
  it('holds exactly the live statuses', () => {
    expect([...LIVE_SUBSCRIPTION_STATUSES].sort()).toEqual(['active', 'canceling', 'trialing']);
    expect(LIVE_SUBSCRIPTION_STATUSES.has('paused')).toBe(false);
  });
});

describe('tenant-lookup.repository requireTenantDbName', () => {
  it('returns the tenant DB name', async () => {
    findById.mockResolvedValue({ db_name: 'esf_db_x' });
    await expect(requireTenantDbName('5')).resolves.toBe('esf_db_x');
    expect(findById).toHaveBeenCalledWith('5');
  });

  it('throws the re-login error when there is no user or no DB', async () => {
    findById.mockResolvedValue(undefined);
    await expect(requireTenantDbName('5')).rejects.toThrow('User database not configured. Please re-login.');
    findById.mockResolvedValue({ db_name: null });
    await expect(requireTenantDbName('5')).rejects.toThrow('User database not configured. Please re-login.');
  });
});

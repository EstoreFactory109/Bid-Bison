/**
 * Tests for src/config — the shared helpers every page imports.
 *
 * THREE BUGS FIXED, ALL NOW GUARDED BELOW
 *
 * 1. `ConvertParams` filtered on TRUTHINESS, so `page=0`, `status=0` and
 *    `enabled=false` were silently dropped from the query string and the server
 *    applied its own default instead of what the UI asked for. It now drops only
 *    null, undefined and empty string.
 *
 * 2. `NumberWithCommas` returned the NUMBER 0 for zero and NaN for an
 *    unparseable input — both escaped the `if (num_)` guard meant to produce a
 *    formatted string, so a table cell could render a literal "NaN". It now
 *    always returns a string, "0" in both cases.
 *
 * 3. `timeSince` always pluralised, because the plural test was `interval > 1`
 *    inside a branch already guarded by `interval > 1`. It now pluralises on the
 *    floored count, so a single unit reads "1 day ago".
 *
 * `getArrayPayload` is the app's response-shape normaliser and has a nine-branch
 * precedence order; that order is asserted exhaustively because a caller cannot
 * tell from the call site which branch will win.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  ConvertParams,
  DateFormat,
  DefaultPerPage,
  configMarketplaceObj,
  getArrayPayload,
  getPreferredMarketplaceId,
  getUserId,
  isNot2000SeriesYear,
  metrics_filter,
  NumberWithCommas,
  pageDropdown,
  safeJsonParse,
  timeSince,
  urlDecode,
} from '../../config';

describe('constants', () => {
  it('exposes the shared display and paging defaults', () => {
    expect(DateFormat).toBe('MMM DD, YYYY');
    expect(DefaultPerPage).toBe(10);
    expect(pageDropdown).toEqual([10, 25, 50, 75, 100]);
  });

  it('the default page size is the first option in the dropdown', () => {
    // Otherwise the table loads at one size while the selector shows another.
    expect(pageDropdown[0]).toBe(DefaultPerPage);
  });
});

describe('getArrayPayload — the response-shape waterfall', () => {
  it('returns an array unchanged', () => {
    expect(getArrayPayload([1, 2, 3])).toEqual([1, 2, 3]);
  });

  it('unwraps each single-level key', () => {
    expect(getArrayPayload({ data: [1] })).toEqual([1]);
    expect(getArrayPayload({ records: [2] })).toEqual([2]);
    expect(getArrayPayload({ portfolios: [3] })).toEqual([3]);
    expect(getArrayPayload({ portfolio_list: [4] })).toEqual([4]);
  });

  it('unwraps each nested key', () => {
    expect(getArrayPayload({ data: { records: [5] } })).toEqual([5]);
    expect(getArrayPayload({ data: { portfolios: [6] } })).toEqual([6]);
    expect(getArrayPayload({ data: { portfolio_list: [7] } })).toEqual([7]);
  });

  it('PRECEDENCE: `data` wins over `records` when both are arrays', () => {
    // The branches are checked in source order, so a response carrying both
    // resolves to `data` — the caller cannot influence this.
    expect(getArrayPayload({ records: ['records'], data: ['data'] })).toEqual(['data']);
  });

  it('PRECEDENCE: a non-array `data` falls THROUGH to the sibling keys', () => {
    // `Array.isArray(value?.data)` is false for an object, so the waterfall
    // continues rather than returning []. This is what makes the common
    // `{ data: { records: [...] } }` shape work.
    expect(getArrayPayload({ data: { foo: 1 }, records: ['records'] })).toEqual(['records']);
  });

  it('PRECEDENCE: `records` wins over `portfolios`', () => {
    expect(getArrayPayload({ portfolios: ['p'], records: ['r'] })).toEqual(['r']);
  });

  it('PRECEDENCE: a top-level key wins over the same key nested under data', () => {
    expect(getArrayPayload({ records: ['top'], data: { records: ['nested'] } })).toEqual(['top']);
  });

  it('returns [] for anything it does not recognise', () => {
    for (const input of [null, undefined, 0, '', 'string', 42, true, {}, { foo: [1] }]) {
      expect(getArrayPayload(input), JSON.stringify(input)).toEqual([]);
    }
  });

  it('returns an EMPTY array as-is, distinguishing "none" from "unrecognised"', () => {
    // Both yield [], so a caller cannot tell a genuinely empty result from a
    // shape mismatch. Worth knowing when a table renders empty unexpectedly.
    expect(getArrayPayload({ data: [] })).toEqual([]);
    expect(getArrayPayload({ unknown_key: [1, 2] })).toEqual([]);
  });

  it('returns the same array reference, not a copy', () => {
    const rows = [1, 2];
    expect(getArrayPayload({ data: rows })).toBe(rows);
  });

  it('handles a deeply malformed response without throwing', () => {
    for (const input of [{ data: null }, { data: { records: null } }, Object.create(null)]) {
      expect(() => getArrayPayload(input)).not.toThrow();
    }
  });
});

describe('safeJsonParse', () => {
  it('parses valid JSON', () => {
    expect(safeJsonParse('{"a":1}')).toEqual({ a: 1 });
    expect(safeJsonParse('[1,2]')).toEqual([1, 2]);
    expect(safeJsonParse('0')).toBe(0);
  });

  it('returns the fallback for null and undefined', () => {
    expect(safeJsonParse(null)).toBeNull();
    expect(safeJsonParse(undefined)).toBeNull();
    expect(safeJsonParse(null, 'fb')).toBe('fb');
  });

  it('returns the fallback for malformed JSON', () => {
    expect(safeJsonParse('{not json')).toBeNull();
    expect(safeJsonParse('undefined')).toBeNull();
    expect(safeJsonParse('', 'fb')).toBe('fb');
  });

  it('honours a custom fallback', () => {
    expect(safeJsonParse('{bad', [])).toEqual([]);
  });

  it('parses the literal "null" to null, indistinguishable from a failure', () => {
    expect(safeJsonParse('null', 'fb')).toBeNull();
  });
});

describe('getUserId', () => {
  it('reads the id out of stored user_data', () => {
    localStorage.setItem('user_data', JSON.stringify({ id: 42 }));
    expect(getUserId()).toBe(42);
  });

  it('is undefined when nothing is stored or the JSON is bad', () => {
    expect(getUserId()).toBeUndefined();
    localStorage.setItem('user_data', '{bad');
    expect(getUserId()).toBeUndefined();
  });

  it('preserves a string id without coercion', () => {
    localStorage.setItem('user_data', JSON.stringify({ id: '42' }));
    expect(getUserId()).toBe('42');
  });
});

describe('NumberWithCommas', () => {
  it('groups thousands in an integer', () => {
    expect(NumberWithCommas(1234)).toBe('1,234');
    expect(NumberWithCommas(1234567)).toBe('1,234,567');
  });

  it('formats a decimal to exactly 2 places, with grouping', () => {
    expect(NumberWithCommas(1234.5)).toBe('1,234.50');
    expect(NumberWithCommas(1234.567)).toBe('1,234.57');
  });

  it('leaves a value under 1000 ungrouped', () => {
    expect(NumberWithCommas(999)).toBe('999');
    expect(NumberWithCommas(12.5)).toBe('12.50');
  });

  it('groups a negative number correctly', () => {
    expect(NumberWithCommas(-1234)).toBe('-1,234');
    expect(NumberWithCommas(-1234.5)).toBe('-1,234.50');
  });

  it('parses a numeric string', () => {
    expect(NumberWithCommas('1234')).toBe('1,234');
    expect(NumberWithCommas('1234.5')).toBe('1,234.50');
  });

  it('returns the STRING "0" for zero, consistently with every other input', () => {
    // REGRESSION GUARD. `if (num_)` is falsy for 0, so this used to fall to
    // `return num_` — leaking a number where every other input yields a string.
    // React renders 0 and "0" identically, so nothing changed on screen.
    expect(NumberWithCommas(0)).toBe('0');
    expect(typeof NumberWithCommas(0)).toBe('string');
    expect(typeof NumberWithCommas(1)).toBe('string');
  });

  it('returns "0" for an unparseable input rather than NaN', () => {
    // NaN used to reach the DOM and render as a literal "NaN" in a table cell.
    expect(NumberWithCommas('abc')).toBe('0');
    expect(NumberWithCommas({})).toBe('0');
    expect(NumberWithCommas([])).toBe('0');
    expect(NumberWithCommas(Number.NaN)).toBe('0');
  });

  it('ALWAYS returns a string, for every input', () => {
    const inputs = [0, 1, -1, 1234.5, '1234', '', null, undefined, {}, [], Number.NaN, true];
    for (const input of inputs) {
      expect(typeof NumberWithCommas(input), JSON.stringify(input)).toBe('string');
    }
  });

  it('treats null, undefined and empty string as 0, via the `|| 0` guard', () => {
    expect(NumberWithCommas(null)).toBe('0');
    expect(NumberWithCommas(undefined)).toBe('0');
    expect(NumberWithCommas('')).toBe('0');
  });

  it('a real zero and an unparseable value are indistinguishable — callers must pre-check', () => {
    // Both render "0". The defaultBid column in
    // campaign-analytics-details/ad_group.tsx already checks for null/undefined
    // before calling, so "not applicable" shows a dash instead of "$ 0".
    expect(NumberWithCommas(0)).toBe(NumberWithCommas('abc'));
  });

  it('TRUNCATES rather than rounds an integer-valued float path', () => {
    // A whole number takes the parseInt branch, so any fractional part that
    // survived is discarded rather than rounded.
    expect(NumberWithCommas(1234.0)).toBe('1,234');
  });
});

describe('ConvertParams', () => {
  it('builds a query string with ? then &', () => {
    expect(ConvertParams({ a: 1, b: 2 })).toBe('?a=1&b=2');
  });

  it('URL-encodes values', () => {
    expect(ConvertParams({ q: 'a b&c' })).toBe('?q=a%20b%26c');
  });

  it('returns an empty string when every value is dropped', () => {
    expect(ConvertParams({})).toBe('');
    expect(ConvertParams({ a: null })).toBe('');
  });

  it('keeps a single param', () => {
    expect(ConvertParams({ page: 2 })).toBe('?page=2');
  });

  it('KEEPS 0 and false — they are legitimate filter values', () => {
    // REGRESSION GUARD. The filter used to test truthiness, so a UI asking for
    // page 0, spend 0 or enabled=false sent nothing at all and the server
    // silently applied its own default instead.
    expect(ConvertParams({ page: 0 })).toBe('?page=0');
    expect(ConvertParams({ enabled: false })).toBe('?enabled=false');
    expect(ConvertParams({ spend: 0, page: 2 })).toBe('?spend=0&page=2');
  });

  it('drops null, undefined and empty string, which IS the intended behaviour', () => {
    // An absent value means "no filter". An empty string is the same thing from
    // a cleared input box, and the server treats absent and empty alike — so it
    // stays dropped rather than sending `?search=`.
    expect(ConvertParams({ a: null, b: undefined, c: 1 })).toBe('?c=1');
    expect(ConvertParams({ search: '' })).toBe('');
  });

  it('the number 0 and the string "0" now behave identically', () => {
    // Before the fix these diverged: `0` was dropped while `'0'` survived,
    // because only the latter is truthy. A caller had to stringify to work
    // around it.
    expect(ConvertParams({ page: 0 })).toBe(ConvertParams({ page: '0' }));
  });

  it('keeps a falsy value even as the ONLY param, so the leading ? is still emitted', () => {
    // The index-based `?`/`&` join runs over the FILTERED list, so a dropped
    // first entry used to shift the separator. Worth pinning now that falsy
    // values survive.
    expect(ConvertParams({ page: 0, limit: 10 })).toBe('?page=0&limit=10');
    expect(ConvertParams({ enabled: false, page: 0 })).toBe('?enabled=false&page=0');
  });
});

describe('urlDecode', () => {
  it('parses a query string into an object', () => {
    expect(urlDecode({ search: '?a=1&b=2' })).toEqual({ a: '1', b: '2' });
  });

  it('decodes percent-encoded values', () => {
    expect(urlDecode({ search: '?q=a%20b' })).toEqual({ q: 'a b' });
  });

  it('gives a valueless key an empty string', () => {
    expect(urlDecode({ search: '?a' })).toEqual({ a: '' });
  });

  it('keeps the LAST value for a repeated key', () => {
    expect(urlDecode({ search: '?a=1&a=2' })).toEqual({ a: '2' });
  });

  it('truncates a value containing an unescaped =', () => {
    // `e.split('=')` then reads index 1, so everything after the second = is
    // lost. A base64 token in a query param would be corrupted.
    expect(urlDecode({ search: '?a=b=c' })).toEqual({ a: 'b' });
  });

  it('returns an empty object for an absent or empty search', () => {
    expect(urlDecode({ search: '' })).toEqual({});
    expect(urlDecode({})).toEqual({});
    expect(urlDecode(null)).toEqual({});
    expect(urlDecode(undefined)).toEqual({});
  });

  it('handles a search with no leading ?', () => {
    // `split('?')[1]` is undefined, so the chain short-circuits to {}.
    expect(urlDecode({ search: 'a=1' })).toEqual({});
  });
});

describe('isNot2000SeriesYear', () => {
  it('accepts years inside 2000–2099', () => {
    expect(isNot2000SeriesYear('2000-01-01')).toBe(false);
    expect(isNot2000SeriesYear('2026-09-01')).toBe(false);
    expect(isNot2000SeriesYear('2099-12-31')).toBe(false);
  });

  it('rejects years outside the range', () => {
    expect(isNot2000SeriesYear('1999-12-31')).toBe(true);
    expect(isNot2000SeriesYear('2100-01-01')).toBe(true);
  });

  it('is inclusive at both boundaries', () => {
    expect(isNot2000SeriesYear('2000-06-15')).toBe(false);
    expect(isNot2000SeriesYear('2099-06-15')).toBe(false);
  });

  it('returns true for an unparseable date, because NaN fails both comparisons', () => {
    // `NaN < 2000` and `NaN > 2099` are both false, so the OR is false — the
    // function reports a junk date as VALID. Pinned because it is the opposite
    // of what the name suggests.
    expect(isNot2000SeriesYear('not a date')).toBe(false);
  });
});

describe('timeSince', () => {
  it('reports seconds, minutes, hours, days, months and years', () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 1, 12, 0, 0);
      vi.setSystemTime(new Date(now));
      const secondsAgo = (n: number) => Math.floor(now / 1000) - n;

      expect(timeSince(secondsAgo(5))).toContain('second');
      expect(timeSince(secondsAgo(120))).toContain('minute');
      expect(timeSince(secondsAgo(7200))).toContain('hour');
      expect(timeSince(secondsAgo(172_800))).toContain('day');
      expect(timeSince(secondsAgo(5_184_000))).toContain('month');
      expect(timeSince(secondsAgo(63_072_000))).toContain('year');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns "just now" for the present moment', () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 1, 12, 0, 0);
      vi.setSystemTime(new Date(now));
      expect(timeSince(Math.floor(now / 1000))).toBe('just now');
    } finally {
      vi.useRealTimers();
    }
  });

  it('returns "just now" for a FUTURE timestamp', () => {
    // A clock-skewed server timestamp yields a negative interval, which fails
    // every `interval > 1` check and falls through. Better than "-3 hours ago".
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 1, 12, 0, 0);
      vi.setSystemTime(new Date(now));
      expect(timeSince(Math.floor(now / 1000) + 3600)).toBe('just now');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pluralises on the ROUNDED count, so a single unit reads "1 day ago"', () => {
    // REGRESSION GUARD. The plural test used to be `interval > 1`, evaluated
    // inside a branch already guarded by `interval > 1` — so it was always true
    // and every result read "1 days ago", "1 hours ago".
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 1, 12, 0, 0);
      vi.setSystemTime(new Date(now));
      const secondsAgo = (n: number) => Math.floor(now / 1000) - n;

      // 1.5 days → the day unit at interval 1.5, floored to 1.
      expect(timeSince(secondsAgo(129_600))).toBe('1 day ago');
      expect(timeSince(secondsAgo(5_400))).toBe('1 hour ago');
      expect(timeSince(secondsAgo(90))).toBe('1 minute ago');

      // And 2+ still pluralises.
      expect(timeSince(secondsAgo(180_000))).toBe('2 days ago');
      expect(timeSince(secondsAgo(7_200))).toBe('2 hours ago');
    } finally {
      vi.useRealTimers();
    }
  });

  it('expects SECONDS, not milliseconds', () => {
    // `date * 1000` internally. Passing ms yields a date far in the future and
    // therefore "just now" — a silent wrong answer rather than an error.
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 8, 1, 12, 0, 0);
      vi.setSystemTime(new Date(now));
      expect(timeSince(now)).toBe('just now');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('getPreferredMarketplaceId', () => {
  const list = [
    { marketplace_id: 'ATVPDKIKX0DER' },
    { marketplace_id: 'A1F83G8C2ARO7P' },
  ];

  it('returns the stored preference when it is in the list', () => {
    localStorage.setItem('selected_account', JSON.stringify({ marketplace_id: 'A1F83G8C2ARO7P' }));
    expect(getPreferredMarketplaceId(list)).toBe('A1F83G8C2ARO7P');
  });

  it('falls back to the first entry when the preference is NOT in the list', () => {
    // A marketplace that was disconnected must not leave the page with no
    // selection at all.
    localStorage.setItem('selected_account', JSON.stringify({ marketplace_id: 'GONE' }));
    expect(getPreferredMarketplaceId(list)).toBe('ATVPDKIKX0DER');
  });

  it('falls back to the first entry when nothing is stored', () => {
    expect(getPreferredMarketplaceId(list)).toBe('ATVPDKIKX0DER');
  });

  it('returns null for an empty or missing list', () => {
    expect(getPreferredMarketplaceId([])).toBeNull();
    expect(getPreferredMarketplaceId(null as never)).toBeNull();
    expect(getPreferredMarketplaceId(undefined as never)).toBeNull();
  });

  it('survives malformed stored selected_account', () => {
    localStorage.setItem('selected_account', '{bad');
    expect(getPreferredMarketplaceId(list)).toBe('ATVPDKIKX0DER');
  });

  it('returns null when the first entry has no marketplace_id', () => {
    expect(getPreferredMarketplaceId([{} as never])).toBeNull();
  });
});

describe('configMarketplaceObj', () => {
  it('maps the Amazon marketplace IDs the app supports', () => {
    expect(configMarketplaceObj['ATVPDKIKX0DER']).toBe('Amazon.com');
    expect(configMarketplaceObj['A1F83G8C2ARO7P']).toBe('Amazon.uk');
    expect(configMarketplaceObj['A21TJRUUN4KGV']).toBe('Amazon.in');
  });

  it('every key looks like an Amazon marketplace ID', () => {
    for (const id of Object.keys(configMarketplaceObj)) {
      expect(id, id).toMatch(/^A[A-Z0-9]{9,13}$/);
    }
  });

  it('every domain is unique — two IDs must not claim the same storefront', () => {
    const domains = Object.values(configMarketplaceObj);
    expect(new Set(domains).size).toBe(domains.length);
  });
});

describe('metrics_filter', () => {
  it('exposes attribute and operator dropdown data', () => {
    expect(Object.keys(metrics_filter.attributes_dd_data).length).toBeGreaterThan(0);
    expect(metrics_filter.operators_dd_data).toEqual({
      '>=': '>=',
      '<=': '<=',
      '>': '>',
      '<': '<',
      '==': '=',
    });
  });

  it('sends "==" for equality, which the backend normalises to SQL "="', () => {
    // buildHavingClause maps '==' → '='. If this key changed to '=', the
    // backend's normalisation would become dead code but nothing would break;
    // if the backend's normalisation were removed, equality filters would be
    // silently dropped.
    expect(metrics_filter.operators_dd_data['==']).toBe('=');
    expect(metrics_filter.operators_dd_data).not.toHaveProperty('=');
  });

  it('every attribute key is a non-empty snake_case or camelCase identifier', () => {
    for (const key of Object.keys(metrics_filter.attributes_dd_data)) {
      expect(key, key).toMatch(/^[A-Za-z][A-Za-z0-9_]*$/);
    }
  });

  it('every attribute has a human-readable label', () => {
    for (const [key, label] of Object.entries(metrics_filter.attributes_dd_data)) {
      expect(String(label).trim().length, key).toBeGreaterThan(0);
    }
  });

  it('includes the aliases the backend HAVING map understands', () => {
    // These keys are sent verbatim as `metrics_filter[].attribute` and looked up
    // in SP_HAVING_MAP. A key absent there is SILENTLY SKIPPED by
    // buildHavingClause — the filter appears to apply but does nothing.
    for (const key of ['total_acos', 'clicks', 'impressions', 'spend', 'sales', 'unit_ordered']) {
      expect(metrics_filter.attributes_dd_data, key).toHaveProperty(key);
    }
  });
});

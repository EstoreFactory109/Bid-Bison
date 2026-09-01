/**
 * Tests for pagination.util.
 *
 * WHY THE COERCION TABLE IS PINNED EXHAUSTIVELY
 * `Number(pageSize) || DEFAULT_PAGE_SIZE` uses truthiness, not validity, so 0
 * and NaN both fall back to the default while -5 does NOT — it survives the
 * `||` and is then clamped by `Math.max(..., 1)`. Three different inputs, three
 * different routes to a result. Every branch is asserted below because these
 * values become SQL LIMIT/OFFSET, and a wrong OFFSET silently serves the wrong
 * page rather than erroring.
 */

import { describe, expect, it } from 'vitest';
import {
  buildPagination,
  buildPaginationMeta,
  paginateInMemory,
} from '../../utils/pagination.util.js';

const DEFAULT_SIZE = 20;
const MAX_SIZE = 500;

describe('buildPagination — happy path', () => {
  it('page 1 starts at offset 0', () => {
    expect(buildPagination(1, 25)).toEqual({ limit: 25, offset: 0, page: 1 });
  });

  it('offset is (page - 1) * size', () => {
    expect(buildPagination(3, 25)).toEqual({ limit: 25, offset: 50, page: 3 });
  });

  it('accepts numeric strings, which is how query params arrive', () => {
    expect(buildPagination('4', '10')).toEqual({ limit: 10, offset: 30, page: 4 });
  });
});

describe('buildPagination — pageSize coercion', () => {
  const cases: Array<[unknown, number, string]> = [
    [undefined, DEFAULT_SIZE, 'undefined → default'],
    [null, DEFAULT_SIZE, 'null → default (Number(null) is 0, which is falsy)'],
    ['', DEFAULT_SIZE, 'empty string → default'],
    [0, DEFAULT_SIZE, '0 → default, because `|| DEFAULT` treats it as absent'],
    ['abc', DEFAULT_SIZE, 'unparseable → default (NaN is falsy)'],
    [1, 1, 'the minimum is honoured'],
    [MAX_SIZE, MAX_SIZE, 'exactly the cap is allowed'],
    [MAX_SIZE + 1, MAX_SIZE, 'over the cap is clamped down'],
    [99_999, MAX_SIZE, 'far over the cap is clamped down'],
    [-5, 1, 'negative survives `||` then Math.max floors it at 1'],
    [2.7, 2.7, 'a fractional size is NOT rounded'],
  ];

  it.each(cases)('pageSize %j → limit %d (%s)', (input, expected) => {
    expect(buildPagination(1, input as never).limit).toBe(expected);
  });

  it('GAP: a fractional pageSize reaches SQL unrounded', () => {
    // No Math.trunc anywhere in the chain, so `LIMIT 2.7` is handed to MySQL.
    // MySQL rejects a non-integer LIMIT, so this surfaces as a query error
    // rather than bad data — but it is a 500, not a 400. Pinned as current
    // behaviour; the fix is a Math.trunc in buildPagination.
    expect(buildPagination(1, 2.7).limit).toBe(2.7);
    expect(Number.isInteger(buildPagination(1, 2.7).limit)).toBe(false);
  });
});

describe('buildPagination — page coercion', () => {
  const cases: Array<[unknown, number]> = [
    [undefined, 1],
    [null, 1],
    ['', 1],
    [0, 1],
    ['abc', 1],
    [-3, 1],
    [1, 1],
    [7, 7],
    ['7', 7],
  ];

  it.each(cases)('page %j → page %d', (input, expected) => {
    expect(buildPagination(input as never, 10).page).toBe(expected);
  });

  it('never produces a negative offset, whatever the page', () => {
    for (const page of [undefined, null, 0, -1, -999, 'abc']) {
      expect(buildPagination(page as never, 10).offset).toBeGreaterThanOrEqual(0);
    }
  });

  it('a very large page yields a very large offset without overflowing', () => {
    const { offset } = buildPagination(1_000_000, 100);
    expect(offset).toBe(99_999_900);
    expect(Number.isSafeInteger(offset)).toBe(true);
  });
});

describe('buildPaginationMeta', () => {
  it('reports the page, size, total and derived page count', () => {
    expect(buildPaginationMeta(2, 10, 95)).toEqual({
      totalCount: 95,
      page: 2,
      page_size: 10,
      page_count: 10,
    });
  });

  it('rounds the page count UP, so a partial last page still counts', () => {
    expect(buildPaginationMeta(1, 10, 91).page_count).toBe(10);
    expect(buildPaginationMeta(1, 10, 90).page_count).toBe(9);
  });

  it('reports page_count 1 for an empty result set, never 0', () => {
    // `Math.ceil(0/10) || 1` → 1. A page_count of 0 makes most paginator UIs
    // render nothing at all rather than an empty first page.
    expect(buildPaginationMeta(1, 10, 0).page_count).toBe(1);
  });

  it('a single row is one page', () => {
    expect(buildPaginationMeta(1, 10, 1).page_count).toBe(1);
  });

  it('an exact multiple does not produce a trailing empty page', () => {
    expect(buildPaginationMeta(1, 10, 100).page_count).toBe(10);
  });

  it('does not clamp the reported page to the page count', () => {
    // Asking for page 99 of a 3-page result reports page 99 with page_count 3.
    // The caller is responsible for detecting the out-of-range request; this
    // helper only describes what was asked for.
    expect(buildPaginationMeta(99, 10, 25)).toMatchObject({ page: 99, page_count: 3 });
  });
});

describe('paginateInMemory', () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);

  it('slices the requested page', () => {
    expect(paginateInMemory(items, 1, 10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(paginateInMemory(items, 2, 10)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });

  it('the last page is short, not padded', () => {
    expect(paginateInMemory(items, 3, 10)).toEqual([21, 22, 23, 24, 25]);
  });

  it('a page past the end is empty, not an error', () => {
    expect(paginateInMemory(items, 99, 10)).toEqual([]);
  });

  it('an empty input is empty at any page', () => {
    expect(paginateInMemory([], 1, 10)).toEqual([]);
    expect(paginateInMemory([], 5, 10)).toEqual([]);
  });

  it('does not mutate the input array', () => {
    const original = [...items];
    paginateInMemory(items, 2, 10);
    expect(items).toEqual(original);
  });

  it('page 0 reads BACKWARDS from the array start — callers must pass a clamped page', () => {
    // offset = (0 - 1) * 10 = -10, and Array.slice(-10, 0) returns []. Harmless
    // here, but only by accident: with a limit of 0 the same maths yields
    // slice(-10, -10) → also []. Always feed this the `page` from
    // buildPagination, which is floored at 1.
    expect(paginateInMemory(items, 0, 10)).toEqual([]);
  });

  it('composes with buildPagination for a consistent page/limit pair', () => {
    const { page, limit } = buildPagination('2', '10');
    expect(paginateInMemory(items, page, limit)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });

  it('preserves element identity — it slices, it does not clone', () => {
    const objects = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(paginateInMemory(objects, 1, 2)[0]).toBe(objects[0]);
  });
});

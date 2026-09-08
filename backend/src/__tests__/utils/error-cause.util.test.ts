/**
 * Tests for describeError.
 *
 * This runs inside catch blocks — the global error middleware calls it on every
 * unhandled error, and the marketplace controller on every failure it reports. If
 * it can throw, it converts a handled 500 into an unhandled one and takes the
 * original error's message with it. So the cases here are mostly about hostile
 * input: non-Errors, missing causes, and a cause chain that points at itself.
 *
 * What it is FOR: a Drizzle failure puts the SQL in `message` and the driver's
 * error in `cause`, and nothing logged the cause — so "Failed query: select `id`,
 * … from `users` where `users`.`id` = ? params: 192,1" read identically whether a
 * column was missing, the table was absent or the pool had run dry.
 */

import { describe, expect, it } from 'vitest';
import { describeError } from '../../utils/error-cause.util.js';

/** A mysql2-shaped driver error. */
const driverError = (over: Record<string, unknown> = {}) =>
  Object.assign(new Error("Table 'esf_db_x.users' doesn't exist"), {
    code: 'ER_NO_SUCH_TABLE',
    errno: 1146,
    sqlState: '42S02',
    sqlMessage: "Table 'esf_db_x.users' doesn't exist",
    ...over,
  });

/** A Drizzle-shaped wrapper: SQL in the message, the real error in `cause`. */
const wrapped = (cause: unknown, message = 'Failed query: select `id` from `users` where `users`.`id` = ? params: 192,1') =>
  Object.assign(new Error(message), { cause });

describe('describeError — the reason a query failed', () => {
  it('names the driver code, the server message and the errno', () => {
    const out = describeError(driverError());

    expect(out).toContain('ER_NO_SUCH_TABLE');
    expect(out).toContain("Table 'esf_db_x.users' doesn't exist");
    expect(out).toContain('errno=1146');
    expect(out).toContain('sqlState=42S02');
  });

  it('reaches the cause under a Drizzle wrapper — the whole point', () => {
    const out = describeError(wrapped(driverError()));

    expect(out).toContain('caused by');
    expect(out).toContain('ER_NO_SUCH_TABLE');
  });

  it('keeps the wrapper readable by trimming its SQL, so the cause is not buried', () => {
    const hugeSql = 'Failed query: select ' + '`col`, '.repeat(400) + 'from `users`';
    const out = describeError(wrapped(driverError(), hugeSql));

    // The wrapper is cut short; the cause still arrives.
    expect(out.length).toBeLessThan(700);
    expect(out).toContain('ER_NO_SUCH_TABLE');
  });

  it('tells a missing table from a missing column from an exhausted pool', () => {
    const noTable = describeError(wrapped(driverError()));
    const noColumn = describeError(wrapped(driverError({
      code: 'ER_BAD_FIELD_ERROR', errno: 1054, sqlMessage: "Unknown column 'asin' in 'field list'",
    })));
    const noConnection = describeError(wrapped(Object.assign(new Error('Too many connections'), {
      code: 'ER_CON_COUNT_ERROR', errno: 1040,
    })));

    expect(noTable).toContain('ER_NO_SUCH_TABLE');
    expect(noColumn).toContain('ER_BAD_FIELD_ERROR');
    expect(noConnection).toContain('ER_CON_COUNT_ERROR');
    expect(new Set([noTable, noColumn, noConnection]).size).toBe(3);
  });

  it('walks a chain several levels deep', () => {
    const out = describeError(wrapped(wrapped(driverError(), 'middle')));

    expect(out).toContain('middle');
    expect(out).toContain('ER_NO_SUCH_TABLE');
  });
});

describe('describeError — cannot make a handled error unhandled', () => {
  it('survives values that are not Errors', () => {
    for (const v of [null, undefined, '', 'a string', 0, 42, false, {}, [], Symbol('s')]) {
      expect(() => describeError(v)).not.toThrow();
    }
  });

  it('returns an empty string for nothing at all, not "undefined"', () => {
    expect(describeError(null)).toBe('');
    expect(describeError(undefined)).toBe('');
  });

  it('falls back to the error name when there is no message', () => {
    expect(describeError(new Error(''))).toBe('Error');
  });

  it('terminates on a cause that points at itself', () => {
    const self: Error & { cause?: unknown } = new Error('loop');
    self.cause = self;

    const out = describeError(self);
    expect(out).toContain('…');
    expect(out.length).toBeLessThan(200);
  });

  it('terminates on a two-error cycle', () => {
    const a: Error & { cause?: unknown } = new Error('a');
    const b: Error & { cause?: unknown } = new Error('b');
    a.cause = b;
    b.cause = a;

    expect(() => describeError(a)).not.toThrow();
  });

  it('tolerates a cause that is not an Error', () => {
    expect(describeError(wrapped('just a string'))).toContain('just a string');
    expect(describeError(wrapped(404))).toContain('404');
  });

  it('tolerates driver fields of the wrong type', () => {
    const weird = Object.assign(new Error('odd'), {
      code: { nested: true }, errno: [1, 2], sqlMessage: null, sqlState: undefined,
    });
    expect(() => describeError(weird)).not.toThrow();
  });
});

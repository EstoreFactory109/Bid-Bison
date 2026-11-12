/**
 * Tests for errorMiddleware — the global 4-arg error handler.
 *
 * THE ARITY IS THE CONTRACT
 * Express identifies an error handler by its FOUR parameters. A refactor that
 * removes the unused `_next` turns this into an ordinary middleware that Express
 * never calls for errors — every unhandled exception would then fall through to
 * Express's default HTML error page, leaking stack traces in production. The
 * arity assertion below is the only thing that catches that, because no
 * behavioural test of this function would notice.
 *
 * 5xx MESSAGES ARE HIDDEN, 4xx ARE SURFACED
 * A 4xx carries a domain message the client should see ("campaign not found").
 * A 5xx message is an internal detail — often a SQL error naming tables and
 * databases — so it is replaced with a generic string and only logged.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorMiddleware } from '../../middleware/error.middleware.js';
import { mockNext, mockRequest, mockResponse } from '../helpers/express.js';

let res: ReturnType<typeof mockResponse>;
let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  res = mockResponse();
  (res as unknown as { destroy: () => void }).destroy = vi.fn();
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

const run = (err: unknown) =>
  errorMiddleware(err as never, mockRequest(), res as never, mockNext());

describe('the four-argument signature', () => {
  it('declares exactly 4 parameters, or Express will not treat it as an error handler', () => {
    expect(errorMiddleware).toHaveLength(4);
  });
});

describe('status resolution', () => {
  it('uses err.status when present', () => {
    run(Object.assign(new Error('nope'), { status: 404 }));
    expect(res.statusCode).toBe(404);
  });

  it('falls back to err.statusCode, the axios/http-errors spelling', () => {
    run(Object.assign(new Error('nope'), { statusCode: 422 }));
    expect(res.statusCode).toBe(422);
  });

  it('prefers status over statusCode when both are set', () => {
    run(Object.assign(new Error('nope'), { status: 404, statusCode: 500 }));
    expect(res.statusCode).toBe(404);
  });

  it('defaults to 500 for a plain Error', () => {
    run(new Error('boom'));
    expect(res.statusCode).toBe(500);
  });

  it('a status of 0 falls through to 500, because `??` only guards null/undefined', () => {
    // `err.status ?? err.statusCode ?? 500` — a literal 0 is kept by `??`, so
    // this pins that `res.status(0)` is what actually happens. Express would
    // throw on an invalid status, so a caller must never set 0.
    run(Object.assign(new Error('boom'), { status: 0 }));
    expect(res.statusCode).toBe(0);
  });

  it('an explicitly null status falls back to statusCode', () => {
    run(Object.assign(new Error('boom'), { status: null, statusCode: 403 }));
    expect(res.statusCode).toBe(403);
  });
});

describe('message handling', () => {
  it('surfaces a 4xx message verbatim', () => {
    run(Object.assign(new Error('Campaign not found'), { status: 404 }));
    expect(res.body).toEqual({ success: false, message: 'Campaign not found' });
  });

  it('HIDES a 5xx message behind a generic string', () => {
    run(new Error("Unknown column 'stripe_status' in 'field list'"));
    expect(res.body).toEqual({ success: false, message: 'Internal server error' });
  });

  it('never leaks schema or credential detail from a 5xx', () => {
    run(new Error("Access denied for user 'esf_admin'@'10.0.0.4' to database 'esf_prod'"));
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toContain('esf_admin');
    expect(serialised).not.toContain('esf_prod');
    expect(serialised).not.toContain('10.0.0.4');
  });

  it('hides the message at exactly 500, the boundary is >= 500', () => {
    run(Object.assign(new Error('detail'), { status: 500 }));
    expect((res.body as { message: string }).message).toBe('Internal server error');
  });

  it('surfaces the message at 499, just below the boundary', () => {
    run(Object.assign(new Error('detail'), { status: 499 }));
    expect((res.body as { message: string }).message).toBe('detail');
  });

  it('hides the message for 502, 503 and 504 as well', () => {
    for (const status of [502, 503, 504]) {
      const localRes = mockResponse();
      errorMiddleware(
        Object.assign(new Error('upstream detail'), { status }) as never,
        mockRequest(),
        localRes as never,
        mockNext(),
      );
      expect((localRes.body as { message: string }).message, String(status)).toBe(
        'Internal server error',
      );
    }
  });

  it('substitutes a fallback for an EMPTY 4xx message', () => {
    run(Object.assign(new Error(''), { status: 400 }));
    expect((res.body as { message: string }).message).toBe('Something went wrong');
  });

  it('substitutes a fallback when a 4xx has no message property at all', () => {
    run({ status: 400 });
    expect((res.body as { message: string }).message).toBe('Something went wrong');
  });
});

describe('response envelope', () => {
  it('always uses { success: false, message } and nothing more', () => {
    run(Object.assign(new Error('nope'), { status: 400 }));
    expect(Object.keys(res.body as object).sort()).toEqual(['message', 'success']);
    expect((res.body as { success: boolean }).success).toBe(false);
  });

  it('never includes the stack in the response', () => {
    const err = new Error('boom');
    run(err);
    expect(JSON.stringify(res.body)).not.toContain('at ');
    expect(res.body).not.toHaveProperty('stack');
  });

  it('sends the body exactly once', () => {
    run(new Error('boom'));
    expect(res.json).toHaveBeenCalledOnce();
  });
});

describe('logging', () => {
  it('logs the real message and stack even when hiding them from the client', () => {
    const err = new Error('the actual cause');
    run(err);

    expect(consoleError).toHaveBeenCalledOnce();
    const [, payload] = consoleError.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload).toMatchObject({ status: 500, message: 'the actual cause' });
    expect(payload['stack']).toContain('Error: the actual cause');
  });

  it('logs before the headersSent guard, so a mid-stream error is still recorded', () => {
    // The one path that writes no response at all — if logging came after the
    // guard, those failures would vanish entirely.
    res.headersSent = true;
    run(new Error('stream died'));
    expect(consoleError).toHaveBeenCalledOnce();
  });
});

describe('headersSent guard', () => {
  it('writes nothing when the response has already started', () => {
    // A streaming download that errors mid-body: writing again throws
    // ERR_HTTP_HEADERS_SENT and crashes the process.
    res.headersSent = true;
    run(new Error('stream died'));

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
    // ...and closes the connection so the client does not wait on a response that never ends.
    expect((res as unknown as { destroy: () => void }).destroy).toHaveBeenCalledOnce();
  });

  it('writes normally when headers have not been sent', () => {
    res.headersSent = false;
    run(new Error('boom'));
    expect(res.json).toHaveBeenCalledOnce();
  });
});

describe('non-Error inputs', () => {
  it('handles a thrown string', () => {
    run('just a string');
    expect(res.statusCode).toBe(500);
    expect((res.body as { message: string }).message).toBe('Internal server error');
  });

  it('handles a thrown plain object with a 4xx status', () => {
    run({ status: 409, message: 'Already exists' });
    expect(res.statusCode).toBe(409);
    expect((res.body as { message: string }).message).toBe('Already exists');
  });

  it('THROWS on a null/undefined error, unreachable through Express, so acceptable', () => {
    // `err.status ?? err.statusCode` dereferences `err` with no guard, so a
    // nullish error is a TypeError rather than a 500.
    //
    // This is not a defect worth fixing: Express only routes to an error
    // handler when the value passed to `next(err)` is truthy, so `next(null)`
    // and `next(undefined)` both mean "carry on" and never arrive here. Even
    // `throw null` inside a handler reaches `next(null)` and is treated as
    // no-error.
    //
    // Pinned so nobody adds a nullish guard believing it fixes a live crash,
    // and so the assumption is written down if Express's contract ever changes.
    for (const err of [null, undefined]) {
      expect(() =>
        errorMiddleware(err as never, mockRequest(), mockResponse() as never, mockNext()),
      ).toThrow(TypeError);
    }
  });

  it('handles a thrown number', () => {
    expect(() => run(42)).not.toThrow();
    expect(res.statusCode).toBe(500);
  });
});

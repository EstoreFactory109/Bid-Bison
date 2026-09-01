/**
 * Tests for core/errors/normalizeError — every API failure passes through here.
 *
 * WHY IT NEVER THROWS AND NEVER RETURNS undefined
 * `httpClient.request` catches everything and hands it to this function, whose
 * result is returned to the caller as `{ status: false, message }`. Callers then
 * render `result.message` directly. So the one hard requirement is a usable
 * string for ANY input — a thrown TypeError inside the normaliser would escape
 * the catch it was meant to serve.
 *
 * THE Axios SHAPE CHECK IS STRUCTURAL, NOT INSTANCEOF
 * `"response" in error` — any object with a `response` key takes that branch.
 * Broad, but deliberate: it works for a real AxiosError, a plain object from a
 * test, and a re-thrown wrapper, without importing axios types at runtime.
 */

import { describe, expect, it } from 'vitest';
import { normalizeError } from '../../core/errors/normalizeError';

describe('Axios-shaped errors', () => {
  it('extracts the server message and the HTTP status', () => {
    expect(
      normalizeError({ response: { status: 403, data: { message: 'Forbidden: admin access required' } } }),
    ).toEqual({
      status: false,
      message: 'Forbidden: admin access required',
      httpStatus: 403,
    });
  });

  it('falls back to a generic message when the body carries none', () => {
    expect(normalizeError({ response: { status: 500, data: {} } })).toEqual({
      status: false,
      message: 'Something went wrong',
      httpStatus: 500,
    });
  });

  it('falls back when data is absent entirely', () => {
    expect(normalizeError({ response: { status: 502 } })).toEqual({
      status: false,
      message: 'Something went wrong',
      httpStatus: 502,
    });
  });

  it('reports httpStatus as undefined when the response has no status', () => {
    expect(normalizeError({ response: { data: { message: 'nope' } } })).toEqual({
      status: false,
      message: 'nope',
      httpStatus: undefined,
    });
  });

  it('handles a null response — the network-error shape axios produces', () => {
    // A request that never reached the server has `error.response === undefined`
    // but the key is still present, so this branch is taken.
    expect(normalizeError({ response: undefined })).toEqual({
      status: false,
      message: 'Something went wrong',
      httpStatus: undefined,
    });
  });

  it('preserves each status the app branches on', () => {
    for (const status of [400, 401, 403, 404, 409, 422, 500, 503]) {
      expect(normalizeError({ response: { status, data: {} } }).httpStatus).toBe(status);
    }
  });

  it('carries the AGENCY_INACTIVE 403 message through', () => {
    // The interceptor keys off `data.code`, but the lockout screen still shows
    // this message — so it must survive normalisation.
    expect(
      normalizeError({
        response: {
          status: 403,
          data: { code: 'AGENCY_INACTIVE', message: 'Please contact support to activate your agency account.' },
        },
      }),
    ).toEqual({
      status: false,
      message: 'Please contact support to activate your agency account.',
      httpStatus: 403,
    });
  });

  it('does NOT surface the machine-readable code — only the message', () => {
    // Callers that need the code read it off the raw axios error in the
    // interceptor; this shape deliberately stays minimal.
    const result = normalizeError({
      response: { status: 403, data: { code: 'SUBSCRIPTION_REQUIRED', message: 'Choose a plan.' } },
    });
    expect(result).not.toHaveProperty('code');
    expect(Object.keys(result).sort()).toEqual(['httpStatus', 'message', 'status']);
  });

  it('takes the Axios branch even when the error is also an Error instance', () => {
    // `"response" in error` is checked FIRST, so a real AxiosError (which IS an
    // Error) yields the server message rather than axios's own generic one.
    const axiosLike = Object.assign(new Error('Request failed with status code 404'), {
      response: { status: 404, data: { message: 'Campaign not found' } },
    });
    expect(normalizeError(axiosLike)).toEqual({
      status: false,
      message: 'Campaign not found',
      httpStatus: 404,
    });
  });

  it('an empty-string server message is used verbatim, not replaced', () => {
    // `?? 'Something went wrong'` guards only null/undefined. An empty message
    // therefore reaches the UI as an empty string — worth knowing, since the
    // fallback looks like it would cover it.
    expect(normalizeError({ response: { status: 400, data: { message: '' } } }).message).toBe('');
  });
});

describe('plain Errors', () => {
  it('uses the error message and omits httpStatus', () => {
    expect(normalizeError(new Error('Network Error'))).toEqual({
      status: false,
      message: 'Network Error',
    });
  });

  it('omits httpStatus rather than setting it to undefined', () => {
    // Lets a caller distinguish "no HTTP response at all" from "a response with
    // no status" via a simple `in` check.
    expect('httpStatus' in normalizeError(new Error('boom'))).toBe(false);
  });

  it('handles an Error with an empty message', () => {
    expect(normalizeError(new Error(''))).toEqual({ status: false, message: '' });
  });

  it('handles Error subclasses', () => {
    expect(normalizeError(new TypeError('bad type')).message).toBe('bad type');
    expect(normalizeError(new RangeError('out of range')).message).toBe('out of range');
  });

  it('handles an AbortError-shaped error, as fetch and axios cancellation produce', () => {
    // Deliberately a plain Error rather than a real DOMException — see the
    // environment note below for why DOMException cannot be used here.
    const aborted = Object.assign(new Error('canceled'), { name: 'AbortError' });
    expect(normalizeError(aborted).message).toBe('canceled');
  });

  it('ENVIRONMENT CAVEAT: a jsdom DOMException is not `instanceof Error`', () => {
    // jsdom's DOMException inherits from the JSDOM window's Error, not Node's
    // global Error, so the realms differ and `instanceof Error` is false — even
    // though the prototype chain does reach an Error. In a real browser there is
    // one realm and the Error branch would be taken, yielding 'aborted'.
    //
    // Pinned so the generic message here is understood as a test-environment
    // artifact and NOT mistaken for a bug in normalizeError. If a future test
    // needs real DOMException behaviour, it belongs in a browser-mode run.
    const domException = new DOMException('aborted', 'AbortError');
    expect(domException instanceof Error).toBe(false);
    expect(normalizeError(domException).message).toBe('An unexpected error occurred');
  });
});

describe('anything else', () => {
  it.each([
    ['a string', 'just a string'],
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['zero', 0],
    ['false', false],
    ['an empty object', {}],
    ['an array', [1, 2, 3]],
    ['a Symbol', Symbol('x')],
    ['a function', () => {}],
    ['NaN', Number.NaN],
  ])('returns the generic message for %s', (_label, input) => {
    expect(normalizeError(input)).toEqual({
      status: false,
      message: 'An unexpected error occurred',
    });
  });

  it('never throws, for any input', () => {
    const hostile: unknown[] = [
      null, undefined, 0, '', false, NaN, Symbol('x'), () => {},
      new Map(), new Set(), Object.create(null), [],
      { response: null }, { response: 0 }, { response: 'string' },
    ];
    for (const input of hostile) {
      expect(() => normalizeError(input)).not.toThrow();
    }
  });

  it('handles an object with a non-object response without throwing', () => {
    // Takes the Axios branch (the key exists) then optional-chains through a
    // primitive, which yields undefined rather than throwing.
    for (const response of [0, 'text', false, null]) {
      const result = normalizeError({ response });
      expect(result.status).toBe(false);
      expect(typeof result.message).toBe('string');
    }
  });

  it('handles a null-prototype object', () => {
    expect(normalizeError(Object.create(null))).toEqual({
      status: false,
      message: 'An unexpected error occurred',
    });
  });
});

describe('the returned shape', () => {
  it('status is always the literal false, never a truthy value', () => {
    // Callers branch on `if (result.status)`, so anything truthy here would be
    // read as success.
    for (const input of [
      new Error('x'),
      { response: { status: 200, data: { message: 'ok' } } },
      'string',
      null,
    ]) {
      expect(normalizeError(input).status).toBe(false);
    }
  });

  it('message is always a string, never undefined or null', () => {
    for (const input of [
      new Error('x'),
      { response: { status: 500, data: {} } },
      { response: { status: 500, data: { message: null } } },
      null,
      42,
    ]) {
      expect(typeof normalizeError(input).message).toBe('string');
    }
  });

  it('a 200 response still normalises to a failure', () => {
    // Only reachable when axios rejects on a 2xx (a transform error, say). The
    // function reports a failure regardless of the status, which is right: it is
    // only ever called from a catch block.
    expect(normalizeError({ response: { status: 200, data: { message: 'ok' } } }).status).toBe(false);
  });

  it('is JSON-serialisable', () => {
    expect(() => JSON.stringify(normalizeError(new Error('x')))).not.toThrow();
  });
});

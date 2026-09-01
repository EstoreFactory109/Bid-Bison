/**
 * Minimal Express req/res/next doubles for middleware tests.
 *
 * Deliberately structural rather than a full Express mock: each middleware under
 * test touches only a handful of properties, and a stub that answers exactly
 * those makes the surface a test depends on obvious. Anything a middleware reads
 * that is not here is a genuine signal that the middleware's contract widened.
 */

import { vi, type Mock } from 'vitest';
import type { NextFunction, Request, Response } from 'express';

/**
 * Deliberately NOT `extends Partial<Response>`: Express types `statusCode` as
 * `number`, while the double needs `number | null` to distinguish "no status was
 * set" from "status 0". Widening it would be a type error, and narrowing the
 * double would lose the distinction several middleware tests rely on.
 */
export interface MockResponse {
  status: Mock;
  json: Mock;
  send: Mock;
  redirect: Mock;
  cookie: Mock;
  clearCookie: Mock;
  set: Mock;
  headersSent: boolean;
  /** Status passed to the last `status()` call, or null if never called. */
  statusCode: number | null;
  /** Body passed to the last `json()` call, or null if never called. */
  body: unknown;
}

/** A chainable response double that records the status and body it was given. */
export function mockResponse(): MockResponse {
  const res = {
    headersSent: false,
    statusCode: null as number | null,
    body: null as unknown,
  } as MockResponse;

  res.status = vi.fn((code: number) => {
    res.statusCode = code;
    return res;
  });
  res.json = vi.fn((payload: unknown) => {
    res.body = payload;
    return res;
  });
  res.send = vi.fn(() => res);
  res.redirect = vi.fn(() => res);
  res.cookie = vi.fn(() => res);
  res.clearCookie = vi.fn(() => res);
  res.set = vi.fn(() => res);

  return res;
}

export function mockRequest(overrides: Partial<Request> = {}): Request {
  return {
    body: {},
    params: {},
    query: {},
    headers: {},
    cookies: {},
    ...overrides,
  } as Request;
}

export function mockNext(): NextFunction & Mock {
  return vi.fn() as unknown as NextFunction & Mock;
}

/** Bearer header for a token, so tests do not repeat the string concatenation. */
export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

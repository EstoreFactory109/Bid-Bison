/**
 * Global test setup — ts_pipeline.
 *
 * WHAT NEEDS MOCKING AND WHY
 * This package is a background daemon: every module that talks to a tenant DB or
 * to Amazon does so through `mysql2/promise` or `axios`. Neither is constructed
 * at import time (`getMasterPool()` is lazy, `connectUserDb` is per-call), so
 * importing a module is safe — but a test that reaches a real connection would
 * hang against a DB that is not there. Mocking at the PACKAGE level means no
 * socket is ever opened and no test file has to remember to do it.
 *
 * THE LOGGER IS DELIBERATELY *NOT* MOCKED
 * `utils/logger` writes JSON lines straight to process.stdout/stderr, and its
 * own behaviour (stream routing, the JSON envelope) is worth testing. So instead
 * of stubbing the module, the two STREAMS are captured — which silences the
 * noise for every other test while leaving the real logger observable.
 *
 * `restoreMocks: true` puts the real stream writers back before each test, so
 * the capture is re-installed in a beforeEach rather than once at load.
 */

import { beforeEach, vi } from 'vitest';

// ── mysql2: pools and per-tenant connections ──────────────────────────────────
const mysqlMock = vi.hoisted(() => {
  const makeConnection = () => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
    connect: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
    release: vi.fn(),
  });
  const createPool = vi.fn(() => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    getConnection: vi.fn().mockResolvedValue(makeConnection()),
    end: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }));
  const createConnection = vi.fn(async () => makeConnection());
  return { createPool, createConnection, makeConnection };
});

vi.mock('mysql2/promise', () => ({
  default: {
    createPool: mysqlMock.createPool,
    createConnection: mysqlMock.createConnection,
  },
  createPool: mysqlMock.createPool,
  createConnection: mysqlMock.createConnection,
}));

// ── axios: every Amazon call ──────────────────────────────────────────────────
// A default that REJECTS, so a test that accidentally reaches the network fails
// loudly instead of silently receiving an empty object.
const axiosMock = vi.hoisted(() => {
  const notStubbed = () =>
    Promise.reject(new Error('axios call not stubbed in this test — stub it explicitly'));
  const fn = vi.fn(notStubbed) as unknown as Record<string, unknown> & { (...a: unknown[]): unknown };
  fn['get'] = vi.fn(notStubbed);
  fn['post'] = vi.fn(notStubbed);
  fn['put'] = vi.fn(notStubbed);
  fn['request'] = vi.fn(notStubbed);
  return { fn, notStubbed };
});

vi.mock('axios', () => ({ default: axiosMock.fn, ...axiosMock.fn }));

// ── Stream capture ────────────────────────────────────────────────────────────

/** Everything the logger wrote this test, in order: [stream, text]. */
export const written: Array<['stdout' | 'stderr', string]> = [];

/** Parsed JSON log entries written this test. */
export function logEntries(): Array<Record<string, unknown>> {
  return written
    .map(([, text]) => text.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return { __unparsed: line };
      }
    });
}

beforeEach(() => {
  written.length = 0;

  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    written.push(['stdout', String(chunk)]);
    return true;
  }) as typeof process.stdout.write);

  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    written.push(['stderr', String(chunk)]);
    return true;
  }) as typeof process.stderr.write);

  // `mockReset: true` wipes implementations before every test, so the structural
  // return values above have to be re-installed or the second test in a file
  // sees `undefined` where it expects a pool.
  mysqlMock.createPool.mockImplementation(() => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    getConnection: vi.fn().mockResolvedValue(mysqlMock.makeConnection()),
    end: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }));
  mysqlMock.createConnection.mockImplementation(async () => mysqlMock.makeConnection());

  for (const key of ['get', 'post', 'put', 'request'] as const) {
    (axiosMock.fn[key] as ReturnType<typeof vi.fn>).mockImplementation(axiosMock.notStubbed);
  }
  (axiosMock.fn as unknown as ReturnType<typeof vi.fn>).mockImplementation(axiosMock.notStubbed);
});

export { mysqlMock, axiosMock };

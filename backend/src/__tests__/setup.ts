/**
 * Global test setup — backend.
 *
 * WHY THIS EXISTS
 * Three modules in this codebase build live resources at *import* time:
 *   - `config/db.ts`      → mysql2 connection pool
 *   - `queues/redis.ts`   → IORedis client (+ event listeners)
 *   - `lib/queue.ts`      → 13 BullMQ Queue instances
 * Anything that transitively imports a service, repository or middleware pulls
 * those in. Neither pool dials out eagerly (mysql2 is lazy, ioredis uses
 * lazyConnect), so nothing hangs on a socket — but both hold handles that keep
 * the process alive, and Vitest then reports open handles or stalls at teardown.
 *
 * Mocking at the *package* level (rather than mocking each of our own modules
 * from every test file) means no resource is ever constructed in the first
 * place, and no test file has to remember to do it.
 *
 * NOTE on `vi.mock` and hoisting: these calls are hoisted above the imports
 * below, so any shared mock function referenced *inside* a factory body must be
 * created with `vi.hoisted()`. Referencing a plain `const` from a factory body
 * is fine only because the factory is lazy — it runs on first import of the
 * mocked module, by which time the const exists.
 */

import { beforeEach, vi } from 'vitest';

// Lifecycle email flows run by default in the app (LIFECYCLE_FLOWS unset). Tests
// start with them off so code that merely calls a lifecycle hook stays inert;
// the lifecycle tests switch on what they cover with vi.stubEnv.
process.env['LIFECYCLE_FLOWS'] ??= 'off';

// ── mysql2: the main DB pool and every tenant pool ────────────────────────────
// `config/db.ts` passes the result straight to drizzle(), which only stores it,
// so a structural stub is enough. Tests that assert on pool behaviour (e.g.
// lib/tenant-db) read these spies directly via `vi.mocked`.
const mysqlMock = vi.hoisted(() => {
  const makeConnection = () => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    release: vi.fn(),
    beginTransaction: vi.fn().mockResolvedValue(undefined),
    commit: vi.fn().mockResolvedValue(undefined),
    rollback: vi.fn().mockResolvedValue(undefined),
  });
  const createPool = vi.fn(() => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    getConnection: vi.fn().mockResolvedValue(makeConnection()),
    end: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }));
  return { createPool, makeConnection };
});

vi.mock('mysql2/promise', () => ({
  default: { createPool: mysqlMock.createPool },
  createPool: mysqlMock.createPool,
}));

// ── ioredis ───────────────────────────────────────────────────────────────────
// `queues/redis.ts` constructs one client and attaches error/reconnecting/end
// listeners at import. The stub must therefore be `new`-able and expose `on`.
vi.mock('ioredis', () => {
  class RedisStub {
    status = 'ready';
    on = vi.fn().mockReturnThis();
    once = vi.fn().mockReturnThis();
    off = vi.fn().mockReturnThis();
    connect = vi.fn().mockResolvedValue(undefined);
    quit = vi.fn().mockResolvedValue('OK');
    disconnect = vi.fn();
    get = vi.fn().mockResolvedValue(null);
    set = vi.fn().mockResolvedValue('OK');
    del = vi.fn().mockResolvedValue(1);
    scan = vi.fn().mockResolvedValue(['0', []]);
    ping = vi.fn().mockResolvedValue('PONG');
    duplicate = vi.fn(() => new RedisStub());
  }
  return { default: RedisStub, Redis: RedisStub };
});

// ── BullMQ ────────────────────────────────────────────────────────────────────
vi.mock('bullmq', () => {
  class QueueStub {
    add = vi.fn().mockResolvedValue({ id: 'job-mock' });
    addBulk = vi.fn().mockResolvedValue([]);
    getJob = vi.fn().mockResolvedValue(null);
    getJobs = vi.fn().mockResolvedValue([]);
    getRepeatableJobs = vi.fn().mockResolvedValue([]);
    removeRepeatableByKey = vi.fn().mockResolvedValue(undefined);
    // Newer BullMQ "Job Scheduler" API — scheduler.service.ts purges stale
    // repeatables through these, so the stub must answer them or startup
    // scheduling throws on an undefined method.
    getJobSchedulers = vi.fn().mockResolvedValue([]);
    removeJobScheduler = vi.fn().mockResolvedValue(true);
    upsertJobScheduler = vi.fn().mockResolvedValue({ id: 'sched-mock' });
    getJobCounts = vi.fn().mockResolvedValue({});
    close = vi.fn().mockResolvedValue(undefined);
    on = vi.fn().mockReturnThis();
  }
  class WorkerStub {
    on = vi.fn().mockReturnThis();
    close = vi.fn().mockResolvedValue(undefined);
    run = vi.fn().mockResolvedValue(undefined);
  }
  return {
    Queue: QueueStub,
    Worker: WorkerStub,
    QueueEvents: WorkerStub,
    QueueScheduler: WorkerStub,
  };
});

// ── Logger ────────────────────────────────────────────────────────────────────
// `LOG_LEVEL` cannot silence this logger (there is no level above 'error'), so
// the module is stubbed instead. Tests that need to prove something *was*
// logged — circuit-breaker's breach warning, for one — assert on these spies.
vi.mock('../utils/logger.js', () => {
  const scoped = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
  return {
    logger: { ...scoped, worker: vi.fn(() => scoped) },
  };
});

// ── Outbound side effects ─────────────────────────────────────────────────────
vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: vi.fn().mockResolvedValue({ messageId: 'mock-message-id' }),
      verify: vi.fn().mockResolvedValue(true),
    })),
  },
}));

// `mockReset: true` wipes implementations before every test, so the structural
// return values above have to be re-installed or the second test in a file
// sees `undefined` where it expects a pool.
beforeEach(() => {
  mysqlMock.createPool.mockImplementation(() => ({
    query: vi.fn().mockResolvedValue([[], []]),
    execute: vi.fn().mockResolvedValue([[], []]),
    getConnection: vi.fn().mockResolvedValue(mysqlMock.makeConnection()),
    end: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }));
});

export { mysqlMock };

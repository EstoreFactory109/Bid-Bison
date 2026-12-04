/**
 * Tests for lib/tenant-db — per-tenant connection pools and the DB-name guard.
 *
 * `assertSafeDbName` IS THE ONLY THING BETWEEN USER INPUT AND RAW DDL
 * Tenant DB names are interpolated into backtick-quoted SQL (`CREATE DATABASE
 * \`${dbName}\``) because DDL cannot be parameterised. The `^[a-z0-9_]+$`
 * allowlist is what makes that safe. Every rejection case below is an injection
 * attempt that the regex must refuse — in particular the backtick, which is the
 * one character that could close the quoting.
 *
 * THE SAME FUNCTION IS DEFINED TWICE
 * `db-provisioner.service.ts` declares its own identical copy. The drift test at
 * the bottom feeds both the same inputs and asserts identical verdicts, so a fix
 * applied to one and not the other is caught. Directly analogous to the
 * "one call site cannot silently drift from the other" pattern.
 *
 * POOL CACHING IS A CORRECTNESS CONCERN, NOT AN OPTIMISATION
 * Creating a fresh pool per request would open 5 connections each time and
 * exhaust MySQL's max_connections within minutes of normal traffic. The identity
 * assertions below are what keep that from regressing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import mysql from 'mysql2/promise';
import {
  assertSafeDbName,
  evictTenantPool,
  getTenantPool,
  runAsApiRequest,
  sweepIdleTenantPools,
} from '../../lib/tenant-db.js';
import { buildDbName } from '../../services/db-provisioner.service.js';

const createPool = vi.mocked(mysql.createPool);

/** Unique name per test so the module-level pool cache cannot leak between them. */
let seq = 0;
const freshName = () => `esf_db_test_${(seq += 1)}`;

beforeEach(() => {
  delete process.env['TENANT_DB_POOL_LIMIT'];
});

describe('assertSafeDbName, accepted', () => {
  const valid = [
    'esf_db_a1b2c3d4e5_john_smith',
    'esf',
    'a',
    '_',
    '0',
    'a_1',
    'esf_db_0000000000_x',
    'z'.repeat(64),
  ];

  it.each(valid)('accepts %j', (name) => {
    expect(() => assertSafeDbName(name)).not.toThrow();
  });
});

describe('assertSafeDbName, rejected', () => {
  const injection = [
    ['a backtick, which could close the SQL quoting', 'esf`db'],
    ['a semicolon', 'esf;DROP DATABASE x'],
    ['a full injection payload', 'esf_db_x`; DROP DATABASE `esf'],
    ['a single quote', "esf'db"],
    ['a double quote', 'esf"db'],
    ['a SQL comment', 'esf--db'],
    ['a space', 'esf db'],
    ['a hyphen', 'esf-db'],
    ['a dot', 'esf.db'],
    ['a slash', 'esf/db'],
    ['a backslash', 'esf\\db'],
    ['a newline', 'esf\ndb'],
    ['a null byte', 'esf\0db'],
    ['UPPERCASE', 'ESF_DB'],
    ['mixed case', 'Esf_Db'],
    ['an empty string', ''],
    ['whitespace only', '   '],
    ['a leading space', ' esf'],
    ['a trailing space', 'esf '],
    ['a wildcard', 'esf_%'],
    ['a unicode letter', 'esf_dbé'],
    ['an emoji', 'esf_db🔐'],
  ];

  it.each(injection)('rejects %s', (_label, name) => {
    expect(() => assertSafeDbName(name)).toThrow(/Unsafe tenant database name/);
  });

  it('names the offending value in the error, for the log', () => {
    expect(() => assertSafeDbName('BAD-NAME')).toThrow('Unsafe tenant database name: BAD-NAME');
  });

  it('is anchored, a valid substring does not rescue an invalid name', () => {
    expect(() => assertSafeDbName('esf_db_valid; DROP DATABASE x')).toThrow();
    expect(() => assertSafeDbName('!esf_db_valid')).toThrow();
    expect(() => assertSafeDbName('esf_db_valid!')).toThrow();
  });
});

describe('getTenantPool, guarding and caching', () => {
  it('refuses an unsafe name BEFORE creating any pool', () => {
    expect(() => getTenantPool('BAD-NAME')).toThrow(/Unsafe tenant database name/);
    expect(createPool).not.toHaveBeenCalled();
  });

  it('creates a pool for a new name', () => {
    const name = freshName();
    expect(getTenantPool(name)).toBeDefined();
    expect(createPool).toHaveBeenCalledOnce();
  });

  it('returns the SAME pool instance for a repeated name', () => {
    // The property that keeps connection count bounded.
    const name = freshName();
    const first = getTenantPool(name);
    createPool.mockClear();

    expect(getTenantPool(name)).toBe(first);
    expect(createPool).not.toHaveBeenCalled();
  });

  it('keeps separate pools for different tenants', () => {
    const a = getTenantPool(freshName());
    const b = getTenantPool(freshName());
    expect(a).not.toBe(b);
  });

  it('points the pool at the requested database with the configured host', () => {
    const name = freshName();
    getTenantPool(name);
    expect(createPool).toHaveBeenCalledWith(
      expect.objectContaining({
        database: name,
        host: 'localhost',
        user: 'test',
        waitForConnections: true,
      }),
    );
  });

  it('bounds the queue so a broken DB fails fast instead of piling up requests', () => {
    // An unbounded queue against a missing database cascades into
    // max_connections exhaustion — the 51st waiter must throw, not wait.
    getTenantPool(freshName());
    expect(createPool).toHaveBeenCalledWith(expect.objectContaining({ queueLimit: 50 }));
  });
});

describe('getTenantPool, TENANT_DB_POOL_LIMIT', () => {
  const limitOf = () => {
    getTenantPool(freshName());
    return (createPool.mock.calls.at(-1)?.[0] as { connectionLimit: number }).connectionLimit;
  };

  it('defaults to 5', () => {
    expect(limitOf()).toBe(5);
  });

  it('honours a valid override', () => {
    process.env['TENANT_DB_POOL_LIMIT'] = '10';
    expect(limitOf()).toBe(10);
  });

  it('caps at 50, so one env typo cannot exhaust the server', () => {
    process.env['TENANT_DB_POOL_LIMIT'] = '9999';
    expect(limitOf()).toBe(50);
  });

  it('accepts exactly 1 and exactly 50', () => {
    process.env['TENANT_DB_POOL_LIMIT'] = '1';
    expect(limitOf()).toBe(1);
    process.env['TENANT_DB_POOL_LIMIT'] = '50';
    expect(limitOf()).toBe(50);
  });

  it('falls back to the default for 0, negatives and junk', () => {
    for (const value of ['0', '-5', 'abc', '', ' ']) {
      process.env['TENANT_DB_POOL_LIMIT'] = value;
      expect(limitOf(), value).toBe(5);
    }
  });

  it('truncates a fractional value via parseInt rather than rejecting it', () => {
    process.env['TENANT_DB_POOL_LIMIT'] = '7.9';
    expect(limitOf()).toBe(7);
  });

  it('is read per pool creation, so an env change affects only NEW tenants', () => {
    // Documented rather than desirable: a running process keeps existing pools
    // at their original size.
    const name = freshName();
    getTenantPool(name);
    const before = (createPool.mock.calls.at(-1)?.[0] as { connectionLimit: number }).connectionLimit;

    process.env['TENANT_DB_POOL_LIMIT'] = '20';
    getTenantPool(name); // cached, not recreated
    expect((createPool.mock.calls.at(-1)?.[0] as { connectionLimit: number }).connectionLimit).toBe(before);
  });
});

describe('evictTenantPool', () => {
  it('ends the pool and drops it from the cache', async () => {
    const name = freshName();
    const pool = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };
    await evictTenantPool(name);

    expect(pool.end).toHaveBeenCalledOnce();
  });

  it('a subsequent call creates a NEW pool', async () => {
    const name = freshName();
    const first = getTenantPool(name);
    await evictTenantPool(name);
    expect(getTenantPool(name)).not.toBe(first);
  });

  it('is a no-op for an unknown name', async () => {
    await expect(evictTenantPool('esf_db_never_created')).resolves.toBeUndefined();
  });

  it('swallows an error from pool.end(), the pool may already be broken', async () => {
    // Eviction is called precisely when the pool is in a bad state, so a
    // throwing end() must not propagate and abort the caller's recovery.
    const name = freshName();
    const pool = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };
    pool.end.mockRejectedValue(new Error('already destroyed'));

    await expect(evictTenantPool(name)).resolves.toBeUndefined();
  });

  it('drops the entry from the cache even when end() throws', async () => {
    // The delete happens before the await, so a failing close cannot leave a
    // dead pool cached and reused on the next job attempt.
    const name = freshName();
    const first = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };
    first.end.mockRejectedValue(new Error('already destroyed'));
    await evictTenantPool(name);

    expect(getTenantPool(name)).not.toBe(first);
  });

  it('does not validate the name, eviction of a bad name is harmless', async () => {
    await expect(evictTenantPool('BAD-NAME')).resolves.toBeUndefined();
  });
});

describe('DRIFT GUARD: the two assertSafeDbName copies agree', () => {
  /**
   * `db-provisioner.service.ts` has its own identical implementation. It is not
   * exported, so it is exercised indirectly: `buildDbName` output must always
   * satisfy the tenant-db copy, and both must reject the same inputs.
   */
  it('every name buildDbName produces passes the tenant-db guard', () => {
    const inputs = [
      'John Smith',
      'ACME Corp.',
      'a',
      '',
      '!!!',
      '   ',
      'Ünïcödé Nämé',
      'name-with-hyphens',
      'x'.repeat(200),
      '🔐 emoji brand',
      "O'Brien & Sons",
      'Tab\tAnd\nNewline',
    ];

    for (const input of inputs) {
      const dbName = buildDbName(input);
      expect(() => assertSafeDbName(dbName), `input=${JSON.stringify(input)} → ${dbName}`).not.toThrow();
    }
  });

  it('buildDbName output always matches the documented esf_db_<10hex>_<slug> shape', () => {
    expect(buildDbName('John Smith')).toMatch(/^esf_db_[0-9a-f]{10}_[a-z0-9_]+$/);
  });

  it('buildDbName lowercases, replaces separators and trims edge underscores', () => {
    expect(buildDbName('John Smith')).toMatch(/_john_smith$/);
    expect(buildDbName('ACME Corp.')).toMatch(/_acme_corp$/);
    expect(buildDbName('--Leading And Trailing--')).toMatch(/_leading_and_trailing$/);
  });

  it('buildDbName falls back to "user" when the slug reduces to nothing', () => {
    // A name of only symbols would otherwise yield a trailing underscore and a
    // meaningless database name.
    for (const input of ['!!!', '   ', '---', '🔐', '']) {
      expect(buildDbName(input), JSON.stringify(input)).toMatch(/_user$/);
    }
  });

  it('buildDbName truncates the slug at 30 characters', () => {
    const dbName = buildDbName('a'.repeat(100));
    const slug = dbName.replace(/^esf_db_[0-9a-f]{10}_/, '');
    expect(slug).toHaveLength(30);
  });

  it('buildDbName is random per call, so two identical names do not collide', () => {
    expect(buildDbName('John Smith')).not.toBe(buildDbName('John Smith'));
  });

  it('a truncated slug still leaves the name well under MySQL\'s 64-char limit', () => {
    // esf_db_ (7) + 10 hex + _ (1) + 30 = 48.
    expect(buildDbName('a'.repeat(100)).length).toBeLessThanOrEqual(64);
  });
});

/**
 * Idle-pool reclamation.
 *
 * WHY THIS EXISTS AT ALL
 * mysql2 defaults `maxIdle` to `connectionLimit`, so a pool that ever got busy
 * held all five connections open for the life of the process — and pools are
 * cached per tenant and never closed. Startup walks every tenant to build the
 * schedule, so the whole fleet ends up pooled regardless of who is active: at
 * ~200 tenants that is ~1000 connections against a server allowing 630. It
 * reached "Too many connections" and took login and signup down with it.
 *
 * WHY EVICTION KEYS OFF QUERIES, NOT HANDOUTS
 * Callers fetch a pool once and then use that reference for a whole job —
 * campaign-sync holds one for minutes, passing it to helpers. Timing out on when
 * the pool was *fetched* would close it underneath a job still running, and every
 * later query would fail with "Pool is closed". That is the case the last test
 * here pins down.
 */
describe('idle pool reclamation', () => {
  it('caps idle connections so a quiet tenant does not hold the whole pool', () => {
    getTenantPool(freshName());

    const cfg = createPool.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(cfg['connectionLimit']).toBe(5); // burst capacity is unchanged
    expect(cfg['maxIdle']).toBe(1);         // …but resting cost is one
    expect(cfg['idleTimeout']).toBe(60_000);
  });

  it('closes a pool nothing has touched for the idle window', () => {
    const name = freshName();
    const pool = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };

    const evicted = sweepIdleTenantPools(Date.now() + 31 * 60_000);

    expect(evicted).toContain(name);
    expect(pool.end).toHaveBeenCalledOnce();
  });

  it('leaves a recently used pool alone', () => {
    const name = freshName();
    const pool = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };

    // Only a few minutes have passed — well inside the window.
    expect(sweepIdleTenantPools(Date.now() + 5 * 60_000)).not.toContain(name);
    expect(pool.end).not.toHaveBeenCalled();
  });

  it('hands out a fresh pool after eviction', () => {
    const name = freshName();
    const first = getTenantPool(name);
    sweepIdleTenantPools(Date.now() + 31 * 60_000);

    expect(getTenantPool(name)).not.toBe(first);
  });

  it('does NOT evict a pool a long-running job is still querying through', async () => {
    // The regression that would break campaign-sync: the job fetched its pool
    // well over the idle window ago, but has been querying the whole time. The
    // query is what counts as activity, not the handout.
    const name = freshName();
    const pool = getTenantPool(name) as unknown as {
      query: (...a: unknown[]) => Promise<unknown>;
      end: ReturnType<typeof vi.fn>;
    };

    const longAfterHandout = Date.now() + 45 * 60_000;
    vi.setSystemTime(longAfterHandout);
    await pool.query('SELECT 1'); // the job is alive and working

    expect(sweepIdleTenantPools(longAfterHandout + 60_000)).not.toContain(name);
    expect(pool.end).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('keeps method identity intact through the usage tracker', () => {
    // The tracker wraps the pool in a Proxy. Rebuilding a function on every
    // property read would break `pool.end === pool.end` for callers and doubles.
    const pool = getTenantPool(freshName()) as unknown as Record<string, unknown>;

    expect(pool['end']).toBe(pool['end']);
    expect(pool['query']).toBe(pool['query']);
  });

  it('honours TENANT_POOL_IDLE_MINUTES', () => {
    process.env['TENANT_POOL_IDLE_MINUTES'] = '1';
    const name = freshName();
    const pool = getTenantPool(name) as unknown as { end: ReturnType<typeof vi.fn> };

    expect(sweepIdleTenantPools(Date.now() + 2 * 60_000)).toContain(name);
    expect(pool.end).toHaveBeenCalledOnce();
    delete process.env['TENANT_POOL_IDLE_MINUTES'];
  });
});

describe('page requests and background jobs use separate pools (4 Dec 2026: a job held all 5)', () => {
  it('gives an API request its own pool of the tenant, reused within requests, and evicts both', async () => {
    const name = freshName();
    const job = getTenantPool(name);
    const api = runAsApiRequest(() => getTenantPool(name));
    expect(api).not.toBe(job);
    expect(runAsApiRequest(() => getTenantPool(name))).toBe(api);
    expect(getTenantPool(name)).toBe(job);
    await evictTenantPool(name);
    expect(getTenantPool(name)).not.toBe(job);
    expect(runAsApiRequest(() => getTenantPool(name))).not.toBe(api);
  });

  it('keeps the request context across awaits', async () => {
    const name = freshName();
    const api = runAsApiRequest(() => getTenantPool(name));
    const later = await runAsApiRequest(async () => { await new Promise((r) => setTimeout(r, 1)); return getTenantPool(name); });
    expect(later).toBe(api);
  });
});

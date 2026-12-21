/**
 * Tests for widenRefreshWindow — the repair half of the frozen-orders fix.
 *
 * WHAT IT REPAIRS. Making the orders report refreshable only heals data forward:
 * the seeder re-downloads an already-DONE date solely inside
 * `update_daily_days`, so a tenant left on the old default of 7 re-syncs the
 * last week and leaves everything before it frozen at whatever state it was
 * first fetched in — orders that shipped or were cancelled weeks ago still
 * sitting in Total Sales at their original price. This is the one write that
 * opens the older dates up, and it runs against every existing tenant at
 * startup, so its WHERE clause is the whole safety of the operation:
 *
 *   • scoped to the named reports, never every row in user_data_scheduler
 *   • only ever WIDENS, so re-running it is a no-op and a tenant already on a
 *     longer window is left alone
 *   • parameterised, since the report names reach it from a caller's array
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eventSeederRepository, EARLY_EMPTY_SQL } from '../../repositories/event-seeder.repository.js';
import { SHARED_ADS_SETTLED_AFTER_HOURS } from '../../utils/esf-shared-ads.util.js';
import { mysqlMock } from '../setup.js';

const ORDERS = 'get_flat_file_all_orders_data_by_order_date_general';

/** Unique per test: getTenantPool caches its pools by name for the process. */
let seq = 0;
const freshDb = () => `esf_db_widen_${(seq += 1)}`;

/** The statement the repository issued, plus its bound parameters. */
const lastQuery = () => {
  const pool = mysqlMock.createPool.mock.results.at(-1)?.value as {
    query: { mock: { calls: [string, unknown[]][] } };
  };
  const call = pool.query.mock.calls.at(-1)!;
  return { sql: call[0], params: call[1] };
};

/** Collapse whitespace so assertions do not depend on SQL indentation. */
const flat = (sql: string) => sql.replace(/\s+/g, ' ').trim();

/**
 * A bare query runner, standing in for the single main-pool connection the
 * backfill borrows and switches with USE. widenRefreshWindow takes a runner
 * rather than a database name precisely so a sweep over every tenant does not
 * open a pool per database — that cost the RDS instance its connection ceiling.
 */
let lastRunner: { query: ReturnType<typeof vi.fn> };
const runner = () => {
  lastRunner = {
    query: vi.fn().mockImplementation((sql: string) =>
      /^\s*UPDATE/i.test(sql)
        ? Promise.resolve([{ affectedRows: runnerAffected }, []])
        : Promise.resolve([[], []]),
    ),
  };
  return lastRunner as never;
};
let runnerAffected = 1;

/** The statement the runner was handed, plus its bound parameters. */
const lastRunnerQuery = () => {
  const call = lastRunner.query.mock.calls.at(-1)!;
  return { sql: call[0] as string, params: call[1] as unknown[] };
};

/**
 * A pool whose `query` answers both shapes this repository issues: an UPDATE
 * wants a ResultSetHeader, a SELECT wants a row array. Returning one shape for
 * both makes the other path throw on `.map` or read `affectedRows` off an array.
 */
const poolReturning = (rows: unknown[] = [], affectedRows = 1) =>
  mysqlMock.createPool.mockImplementation(() => ({
    query: vi.fn().mockImplementation((sql: string) =>
      /^\s*UPDATE/i.test(sql)
        ? Promise.resolve([{ affectedRows }, []])
        : Promise.resolve([rows, []]),
    ),
    execute: vi.fn().mockResolvedValue([[], []]),
    getConnection: vi.fn().mockResolvedValue(mysqlMock.makeConnection()),
    end: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }));

beforeEach(() => {
  poolReturning();
  runnerAffected = 1;
});

describe('widenRefreshWindow, the statement it issues', () => {
  it('sets the window and re-activates the rolling update', async () => {
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30);

    const { sql } = lastRunnerQuery();
    expect(flat(sql)).toContain('UPDATE user_data_scheduler');
    expect(flat(sql)).toContain('update_daily_days = ?');
    expect(flat(sql)).toContain("update_daily_status = 'active'");
  });

  it('binds the day count, never interpolates it', async () => {
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30);

    const { sql, params } = lastRunnerQuery();
    expect(params).toEqual([30, expect.any(Number), ORDERS, 30]);
    expect(sql).not.toContain('30');
  });

  it('binds every report name as a placeholder', async () => {
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS, 'other_report'] }, 30);

    const { sql, params } = lastRunnerQuery();
    expect(flat(sql)).toContain('event_name IN (?,?)');
    expect(params).toEqual([30, expect.any(Number), ORDERS, 'other_report', 30]);
    expect(sql).not.toContain(ORDERS);
  });

  it('only ever widens, so a longer window already in place is left alone', async () => {
    // Without this guard the backfill would NARROW a tenant deliberately set to
    // 30+ days back down to the default every time the server restarted.
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30);

    expect(flat(lastRunnerQuery().sql)).toContain('update_daily_days < ?');
  });

  it('is scoped to the named reports and nothing else', async () => {
    // A missing event_name filter would widen the window of every report in the
    // table, turning one repair into a nightly re-download of everything.
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30);

    const { sql } = lastRunnerQuery();
    expect(flat(sql)).toMatch(/WHERE\s+event_name IN/);
  });

  it('stamps updated_at with a Unix seconds timestamp, as the schema stores it', async () => {
    const before = Math.floor(Date.now() / 1000);
    await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30);

    const stamp = lastRunnerQuery().params[1] as number;
    expect(stamp).toBeGreaterThanOrEqual(before);
    expect(stamp).toBeLessThan(before + 60);
  });
});

describe('widenRefreshWindow, what it returns', () => {
  it('reports the number of config rows changed', async () => {
    runnerAffected = 3;

    expect(await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30)).toBe(3);
  });

  it('reports 0 when every row is already wide enough', async () => {
    runnerAffected = 0;

    expect(await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [ORDERS] }, 30)).toBe(0);
  });

  it('touches no SQL at all for an empty report list', async () => {
    expect(await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [] }, 30)).toBe(0);

    // `event_name IN ()` is a syntax error, so the guard has to come first.
    expect(mysqlMock.createPool).not.toHaveBeenCalled();
  });

  it('returns 0 instead of throwing when the tenant DB rejects the update', async () => {
    // One unmigrated or unreachable tenant must not abort the startup backfill
    // for every tenant after it — and the sweep shares ONE connection, so an
    // error escaping here would take every tenant after this one with it.
    const failing = { query: vi.fn().mockRejectedValue(new Error('ER_NO_SUCH_TABLE')) };

    await expect(
      eventSeederRepository.widenRefreshWindow(failing as never, { eventNames: [ORDERS] }, 30),
    ).resolves.toBe(0);
  });
});

describe('getExistingEventDates, the three skip rules', () => {
  /**
   * This one query decides whether a date is ever fetched again, so each rule is
   * pinned as SQL rather than as intent. The two pre-existing rules are held
   * byte-for-byte because advertising runs 22 config rows per profile on every
   * tenant: a stricter filter stops the nightly attribution re-sync dead, a
   * looser one re-seeds permanently-failed dates forever.
   */
  const filterFor = async (mode?: 'strict' | 'attribution' | 'refresh') => {
    await eventSeederRepository.getExistingEventDates(
      freshDb(), 1, ['2026-09-01'], mode,
    );
    return flat(lastQuery().sql);
  };

  it('strict blocks every row except a permanently-failed one', async () => {
    // So a transient error never blocks a snapshot date for good.
    const sql = await filterFor('strict');
    expect(sql).toContain("AND NOT (event_status = 'FAILED' AND retry_count >= 3)");
  });

  it('defaults to strict when no mode is given', async () => {
    expect(await filterFor()).toBe(await filterFor('strict'));
  });

  it('attribution blocks in-flight, NO_DATA and permanently-failed, DONE alone reopens', async () => {
    const sql = await filterFor('attribution');
    expect(sql).toContain("event_status IN ('PENDING','IN_PROGRESS')");
    expect(sql).toContain(`(event_status = 'NO_DATA' AND NOT ${EARLY_EMPTY_SQL})`);
    expect(sql).toContain("event_status = 'FAILED' AND retry_count >= 3");
    expect(sql).not.toContain('AND NOT (');
  });

  it('an empty Ads day asked for before it settled is asked once more (UK 654, Dec 2026)', () => {
    // Early = requested_at before the day + 39 h (settledAt), the mark eStore Factory reads by.
    expect(SHARED_ADS_SETTLED_AFTER_HOURS * 3600).toBe(140_400);
    expect(EARLY_EMPTY_SQL).toContain("TIMESTAMPDIFF(SECOND, '1970-01-01', event_date) + 140400");
    expect(EARLY_EMPTY_SQL).toContain("JSON_EXTRACT(event_details, '$.requested_at')");
    // No readable requested_at (never requested, or not JSON) is never early: such a row keeps blocking, no loop.
    expect(EARLY_EMPTY_SQL).toMatch(/^COALESCE\(JSON_VALID\(event_details\) AND .* > 0 AND .*, 0\)$/);
  });

  it('refresh blocks ONLY in-flight, so every terminal state is re-downloaded', async () => {
    const sql = await filterFor('refresh');
    expect(sql).toContain("AND event_status IN ('PENDING','IN_PROGRESS')");
    // The two states 'attribution' would have frozen for good.
    expect(sql).not.toContain('NO_DATA');
    expect(sql).not.toContain('retry_count');
  });

  it('scopes every rule to the one config row and the given dates', async () => {
    for (const mode of ['strict', 'attribution', 'refresh'] as const) {
      const sql = await filterFor(mode);
      expect(sql).toContain('WHERE user_data_scheduler_id = ?');
      expect(sql).toContain('AND event_date IN (?)');
    }
  });

  it('binds the config id and dates, and returns them as ISO strings', async () => {
    await eventSeederRepository.getExistingEventDates(
      freshDb(), 42, ['2026-09-01', '2026-09-02'], 'refresh',
    );

    const { sql, params } = lastQuery();
    expect(params).toEqual([42, '2026-09-01', '2026-09-02']);
    expect(flat(sql)).toContain("DATE_FORMAT(event_date, '%Y-%m-%d')");
  });

  it('with a re-seed boundary, a row created since it covers its date in every mode', async () => {
    // What makes an hourly seeder re-fetch each date at most once per seeding
    // day instead of 24 times.
    for (const mode of ['strict', 'attribution', 'refresh'] as const) {
      await eventSeederRepository.getExistingEventDates(freshDb(), 7, ['2026-09-01'], mode, 1_790_000_000);
      const { sql, params } = lastQuery();
      expect(flat(sql)).toContain('OR created_at >= ?)');
      expect(params).toEqual([7, '2026-09-01', 1_790_000_000]);
    }
  });

  it('keeps each rule intact inside the boundary clause', async () => {
    await eventSeederRepository.getExistingEventDates(freshDb(), 1, ['2026-09-01'], 'strict', 1);
    expect(flat(lastQuery().sql))
      .toContain("AND (NOT (event_status = 'FAILED' AND retry_count >= 3) OR created_at >= ?)");

    await eventSeederRepository.getExistingEventDates(freshDb(), 1, ['2026-09-01'], 'attribution', 1);
    expect(flat(lastQuery().sql)).toContain(
      `AND (event_status IN ('PENDING','IN_PROGRESS') OR (event_status = 'NO_DATA' AND NOT ${EARLY_EMPTY_SQL}) OR (event_status = 'FAILED' AND retry_count >= 3) OR created_at >= ?)`,
    );

    await eventSeederRepository.getExistingEventDates(freshDb(), 1, ['2026-09-01'], 'refresh', 1);
    expect(flat(lastQuery().sql))
      .toContain("AND (event_status IN ('PENDING','IN_PROGRESS') OR created_at >= ?)");
  });

  it('touches no SQL for an empty date list, whatever the mode', async () => {
    for (const mode of ['strict', 'attribution', 'refresh'] as const) {
      // `event_date IN ()` is a syntax error.
      expect(await eventSeederRepository.getExistingEventDates(freshDb(), 1, [], mode))
        .toEqual(new Set());
    }
    expect(mysqlMock.createPool).not.toHaveBeenCalled();
  });

  it('reports nothing covered when the query fails, rather than blocking every date', async () => {
    // Returning the full set on error would silently stop all seeding.
    mysqlMock.createPool.mockImplementation(() => ({
      query: vi.fn().mockRejectedValue(new Error('ER_NO_SUCH_TABLE')),
      execute: vi.fn().mockResolvedValue([[], []]),
      getConnection: vi.fn().mockResolvedValue(mysqlMock.makeConnection()),
      end: vi.fn().mockResolvedValue(undefined),
      on: vi.fn(),
    }));

    await expect(
      eventSeederRepository.getExistingEventDates(freshDb(), 1, ['2026-09-01'], 'refresh'),
    ).resolves.toEqual(new Set());
  });
});

describe('widenRefreshWindow, selecting rows by report family', () => {
  /**
   * The advertising family is 22 config rows per profile, far too many to name
   * one by one, so it is selected by event_type instead. The two selectors must
   * combine with AND: an OR would let a bare `eventType` widen rows the caller
   * also tried to restrict by name.
   */
  it('selects the advertising family by event_type', async () => {
    await eventSeederRepository.widenRefreshWindow(
      runner(), { eventType: 'Advertising Report' }, 15,
    );

    const { sql, params } = lastRunnerQuery();
    expect(flat(sql)).toContain('WHERE event_type = ?');
    expect(params).toEqual([15, expect.any(Number), 'Advertising Report', 15]);
  });

  it('ANDs the two selectors when both are given', async () => {
    await eventSeederRepository.widenRefreshWindow(
      runner(), { eventNames: [ORDERS], eventType: 'SP API Report' }, 30,
    );

    const { sql, params } = lastRunnerQuery();
    expect(flat(sql)).toContain('WHERE event_name IN (?) AND event_type = ?');
    expect(params).toEqual([30, expect.any(Number), ORDERS, 'SP API Report', 30]);
  });

  it('still only ever widens when selecting by type', async () => {
    // Otherwise a restart would narrow a tenant deliberately set wider.
    await eventSeederRepository.widenRefreshWindow(
      runner(), { eventType: 'Advertising Report' }, 15,
    );

    expect(flat(lastRunnerQuery().sql)).toContain('update_daily_days < ?');
  });

  it('refuses an unscoped widen rather than touching every report', async () => {
    // With no selector the WHERE clause would be empty and every row in
    // user_data_scheduler would start re-requesting nightly.
    expect(await eventSeederRepository.widenRefreshWindow(runner(), {}, 15)).toBe(0);
    expect(mysqlMock.createPool).not.toHaveBeenCalled();
  });

  it('refuses when only an empty name list is given', async () => {
    expect(await eventSeederRepository.widenRefreshWindow(runner(), { eventNames: [] }, 15)).toBe(0);
    expect(mysqlMock.createPool).not.toHaveBeenCalled();
  });
});

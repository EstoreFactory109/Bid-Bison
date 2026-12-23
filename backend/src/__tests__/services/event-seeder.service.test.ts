/**
 * Tests for the seeder's refresh window.
 *
 * THE BUG THESE PIN. system_event_processes was seeded once per date and, for
 * SP-API reports, a DONE date was never re-seeded — the code said so outright:
 * "SP-API reports: strict skip (no re-download needed)". That assumption holds
 * for the inventory and listings reports, which are point-in-time snapshots. It
 * is wrong for the all-orders flat file, which is a snapshot of order STATE: an
 * order is Pending when we fetch it the morning after purchase and turns Shipped
 * — or Cancelled, its item_price dropping to 0 — over the following days.
 *
 * Measured on a live account before the fix: 67% of order lines three weeks old
 * still read Pending, which cannot happen in reality, and every order cancelled
 * after our single look stayed in the sales total at full price. Total Sales ran
 * 15% above Amazon's own Ordered Product Sales ($9,864.92 against $8,572.77 over
 * a month) while ad sales matched to the cent — because the advertising reports
 * were already being re-seeded nightly and the orders report was not. Organic
 * sales, being total minus ad sales, absorbed the entire error.
 *
 * The window is deliberately the rolling `update_daily_days` one and never
 * `previous_days`: re-requesting a 90-day historical backfill from Amazon every
 * night is a different bug from the one being fixed.
 */

import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// The whole data-access layer is stubbed: these tests are about which windows the
// service decides on, not about SQL. Re-installed in beforeEach because the
// project runs with mockReset, which wipes implementations between tests.
vi.mock('../../repositories/event-seeder.repository.js', () => ({
  eventSeederRepository: {
    insertDefaultSchedulerConfigs: vi.fn(),
    reactivateBackfillForProfile:  vi.fn(),
    widenRefreshWindow:            vi.fn(),
    getActiveConfigs:              vi.fn(),
    getActiveCampaignAdTypes:      vi.fn(),
    getExistingEventDates:         vi.fn(),
    bulkInsertEvents:              vi.fn(),
    syncPendingReportsCount:       vi.fn(),
    deactivatePreviousStatus:      vi.fn(),
    getReconnectRequiredProfiles:  vi.fn(),
    disableQueuedEvents:           vi.fn(async () => 0),
  },
}));

// The Advertising-API path enqueues an immediate campaign sync. The global
// BullMQ stub loses its implementation to mockReset, so `add()` would return
// undefined and the service's `.catch()` on it would throw.
vi.mock('../../lib/queue.js', () => ({
  campaignSyncQueue: { add: vi.fn().mockResolvedValue({ id: 'job-mock' }) },
}));

// The seeder reads the user row (fetch gate, eStore Factory link). Stubbed so tests never reach the main DB:
// undefined = no row, which the gate allows and which is not linked.
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findFetchGateRow: vi.fn() },
}));

import { buildDateRange, eventSeederService, isRestatementDay, refreshableDates, seedClock } from '../../services/event-seeder.service.js';
import { campaignSyncQueue } from '../../lib/queue.js';
import { userRepository } from '../../repositories/user.repository.js';
import {
  eventSeederRepository,
  type DefaultSchedulerConfigRow,
  type SchedulerConfig,
} from '../../repositories/event-seeder.repository.js';

beforeEach(() => {
  const r = vi.mocked(eventSeederRepository);
  r.insertDefaultSchedulerConfigs.mockResolvedValue(0);
  r.reactivateBackfillForProfile.mockResolvedValue(undefined);
  r.widenRefreshWindow.mockResolvedValue(0);
  r.getActiveConfigs.mockResolvedValue([]);
  r.getActiveCampaignAdTypes.mockResolvedValue(new Set<string>());
  r.getExistingEventDates.mockResolvedValue(new Set<string>());
  r.bulkInsertEvents.mockResolvedValue(0);
  r.syncPendingReportsCount.mockResolvedValue(undefined);
  r.deactivatePreviousStatus.mockResolvedValue(undefined);
  r.getReconnectRequiredProfiles.mockResolvedValue(new Set<string>());
  vi.mocked(campaignSyncQueue.add).mockResolvedValue({ id: 'job-mock' } as never);
  vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(undefined as never);
});

const ORDERS = 'get_flat_file_all_orders_data_by_order_date_general';

const cfg = (over: Partial<SchedulerConfig> = {}): SchedulerConfig => ({
  id: 1,
  event_process_type: null,
  event_type: 'SP API Report',
  event_name: ORDERS,
  event_label: null,
  previous_days: 30,
  previous_status: 'inactive',
  update_daily_days: 7,
  update_daily_status: 'active',
  request_delay: 0,
  daily_frequency: 1,
  frequency_status: null,
  daily_frequency_slots: null,
  sync_process: null,
  is_dependent: null,
  marketplace: 'usa',
  marketplace_id: 'ATVPDKIKX0DER',
  region: 'us-east-1',
  profile_id: null,
  status: 1,
  groupby_days: 0,
  current_day_hr_frequency: 0,
  current_day_delay_hr_frequency: 0,
  last_execution_time: null,
  ...over,
});

/** 'YYYY-MM-DD' for `n` days before today in UTC — what the seeder itself uses. */
const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

describe('refreshableDates, the orders report', () => {
  it('offers the whole rolling window for re-download', () => {
    const dates = refreshableDates(cfg({ update_daily_days: 7 }));

    expect(dates.size).toBe(7);
    for (let i = 1; i <= 7; i++) expect(dates.has(daysAgo(i))).toBe(true);
  });

  it('includes yesterday, the day whose statuses are still moving most', () => {
    expect(refreshableDates(cfg()).has(daysAgo(1))).toBe(true);
  });

  it('excludes today, which the seeder never seeds at all', () => {
    expect(refreshableDates(cfg()).has(daysAgo(0))).toBe(false);
  });

  it('stops at the edge of the window rather than one day past it', () => {
    const dates = refreshableDates(cfg({ update_daily_days: 7 }));

    expect(dates.has(daysAgo(7))).toBe(true);
    expect(dates.has(daysAgo(8))).toBe(false);
  });
});

describe('refreshableDates, what stays on strict skip', () => {
  it('does not open up previous_days, however long the backfill is', () => {
    // A 90-day backfill re-requested nightly would be 90 Amazon report requests a
    // day for one report on one marketplace, to restate history that has settled.
    const dates = refreshableDates(cfg({
      previous_days: 90,
      previous_status: 'active',
      update_daily_days: 7,
    }));

    expect(dates.size).toBe(7);
    expect(dates.has(daysAgo(30))).toBe(false);
  });

  it('leaves the inventory snapshots alone, there is nothing to restate', () => {
    for (const name of [
      'get_fba_myi_all_inventory_data',
      'get_afn_inventory_data',
      'get_merchant_listings_all_data',
    ]) {
      expect(refreshableDates(cfg({ event_name: name })).size).toBe(0);
    }
  });

  it('leaves the sales & traffic report alone until its saver can replace rows', () => {
    // It restates too, but saveSalesTrafficReport deletes on
    // system_event_process_id — the NEW event's id, which owns no rows — so
    // re-seeding would duplicate every ASIN-day instead of replacing it.
    expect(refreshableDates(cfg({ event_name: 'get_sales_and_traffic_report' })).size).toBe(0);
  });

  it('ignores advertising rows, which the caller already refreshes in full', () => {
    expect(refreshableDates(cfg({
      event_type: 'Advertising Report',
      event_name: 'SP Campaigns',
    })).size).toBe(0);
  });

  it('does not match a report name by prefix or substring', () => {
    expect(refreshableDates(cfg({ event_name: `${ORDERS}_v2` })).size).toBe(0);
    expect(refreshableDates(cfg({ event_name: 'flat_file_all_orders' })).size).toBe(0);
  });
});

describe('refreshableDates, odd configuration', () => {
  it('still refreshes yesterday when the rolling window is switched off', () => {
    // buildDateRange always seeds yesterday, so yesterday is always a date this
    // config owns; refusing to refresh it would freeze the one day that matters
    // most and leave the config in a state with no refresh at all.
    const dates = refreshableDates(cfg({ update_daily_status: 'inactive' }));

    expect(dates.size).toBe(1);
    expect(dates.has(daysAgo(1))).toBe(true);
  });

  it('still refreshes yesterday when update_daily_days is 0', () => {
    expect(refreshableDates(cfg({ update_daily_days: 0 }))).toEqual(new Set([daysAgo(1)]));
  });

  it('caps the window at 30 days, matching buildDateRange', () => {
    // Past the cap the seeder would not have seeded the date in the first place,
    // so a wider refresh window could only ever create work with no rows behind it.
    expect(refreshableDates(cfg({ update_daily_days: 365 })).size).toBe(30);
  });

  it('reads the status case-insensitively, as the DB stores it free-form', () => {
    expect(refreshableDates(cfg({ update_daily_status: 'ACTIVE' })).size).toBe(7);
  });

  it('treats a null event_name or event_type as not refreshable', () => {
    expect(refreshableDates(cfg({ event_name: null })).size).toBe(0);
    expect(refreshableDates(cfg({ event_type: null })).size).toBe(0);
  });

  it('tolerates whitespace around the stored names', () => {
    expect(refreshableDates(cfg({
      event_type: ' SP API Report ',
      event_name: ` ${ORDERS} `,
    })).size).toBe(7);
  });

  it('returns a plain Set of ISO dates, in no assumed order', () => {
    for (const d of refreshableDates(cfg())) expect(d).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('seedDefaultConfigs, the window written for a new SP-API tenant', () => {
  /**
   * The refresh only reaches as far back as the config row says, so this ternary
   * IS the fix for every tenant onboarded from now on. Getting it wrong reverts
   * the frozen-orders bug silently for new users while the code still reads as
   * though the report were refreshable.
   */
  const rowsWritten = async () => {
    await eventSeederService.seedDefaultConfigs(
      '187', 'esf_db_defaults_test', 'SP-API', 'ATVPDKIKX0DER', 'usa', 'us-east-1',
    );
    return vi.mocked(eventSeederRepository.insertDefaultSchedulerConfigs).mock.calls[0]![1];
  };

  const windowOf = (rows: DefaultSchedulerConfigRow[], eventName: string) =>
    rows.find(r => r.event_name === eventName)?.update_daily_days;

  it('gives the orders report the full 30-day window', async () => {
    expect(windowOf(await rowsWritten(), ORDERS)).toBe(30);
  });

  it('leaves the snapshot reports on the narrow 7-day window', async () => {
    const rows = await rowsWritten();

    for (const name of [
      'get_fba_myi_all_inventory_data',
      'get_merchant_listings_all_data',
      'get_afn_inventory_data',
    ]) {
      expect(windowOf(rows, name)).toBe(7);
    }
  });

  it('no longer seeds the retired Sales and Traffic report (constants/sp-reports.ts)', async () => {
    const rows = await rowsWritten();
    expect(windowOf(rows, 'get_sales_and_traffic_report')).toBeUndefined();
  });

  it('agrees with refreshableDates, so the row it writes is one that refreshes', async () => {
    // The two halves are set in different places; if they disagree the config
    // says 30 days and the seeder still refuses to re-seed them.
    const rows = await rowsWritten();
    const orders = rows.find(r => r.event_name === ORDERS)!;

    const dates = refreshableDates(cfg({
      event_name:          orders.event_name,
      update_daily_days:   orders.update_daily_days,
      update_daily_status: orders.update_daily_status,
    }));

    expect(dates.size).toBe(30);
  });

  it('keeps every report on the active rolling status', async () => {
    for (const row of await rowsWritten()) {
      expect(row.update_daily_status).toBe('active');
    }
  });
});

describe('seedForUser, how the two lookups are split', () => {
  /**
   * THE BLAST RADIUS. The old code made ONE getExistingEventDates call whose
   * status filter was `cfg.event_type === ADV_REPORT`. It now makes two, over
   * different date sets. Advertising reports are 22 config rows per profile on
   * every tenant, so if the split changed their behaviour at all the damage
   * would be account-wide: a stricter filter stops the nightly attribution
   * re-sync dead, a looser one re-seeds permanently-failed dates forever.
   *
   * These pin that the ADV path is byte-for-byte what it was — every date on the
   * loose filter — and that a non-refreshable SP report is likewise untouched:
   * every date on the strict filter.
   */
  const callsFor = () => {
    const r = vi.mocked(eventSeederRepository);
    return r.getExistingEventDates.mock.calls.map(c => ({
      dates: c[2] as string[],
      mode: c[3] as string,
    }));
  };

  /** The pair of lookups made for a single config row. */
  const lookups = async (over: Partial<SchedulerConfig>) => {
    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([cfg(over)]);
    await eventSeederService.seedForUser('187', 'esf_db_split_test');
    return {
      reopened: callsFor().find(c => c.mode !== 'strict')!,
      settled:  callsFor().find(c => c.mode === 'strict')!,
    };
  };

  it('puts EVERY advertising date on the loose filter, as before', async () => {
    // Pinned to mid-morning Pacific, when the profile-local day (seedClock) and
    // the UTC day this test's daysAgo() uses agree.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-08T15:00:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });

    const { reopened, settled } = await lookups({
      event_type: 'Advertising Report',
      event_name: 'SP Campaigns',
      previous_days: 30,
      previous_status: 'active',
      update_daily_days: 7,
    });

    expect(reopened.dates).toHaveLength(30);
    expect(reopened.dates).toContain(daysAgo(1));
    expect(reopened.dates).toContain(daysAgo(30));
    // Nothing is held back on the strict filter, so no ADV date can be blocked
    // by a DONE row the way an SP-API date is.
    expect(settled.dates).toEqual([]);
  });

  it('puts EVERY date of a non-refreshable SP report on the strict filter, as before', async () => {
    const { reopened, settled } = await lookups({
      event_name: 'get_fba_myi_all_inventory_data',
      previous_days: 30,
      previous_status: 'active',
    });

    expect(settled.dates).toHaveLength(30);
    expect(reopened.dates).toEqual([]);
  });

  it('splits the orders report at the edge of its rolling window', async () => {
    // The only config that gets two live lookups: the rolling window is opened
    // for re-download, the historical backfill behind it stays strict.
    const { reopened, settled } = await lookups({
      previous_days: 60,
      previous_status: 'active',
      update_daily_days: 30,
    });

    expect(reopened.dates).toHaveLength(30);
    expect(reopened.dates).toContain(daysAgo(1));
    expect(reopened.dates).toContain(daysAgo(30));

    expect(settled.dates).toHaveLength(30);
    expect(settled.dates).toContain(daysAgo(31));
    expect(settled.dates).toContain(daysAgo(60));
  });

  it('covers every date exactly once across the two lookups', async () => {
    // A date in both would be looked up twice and could be seeded twice; a date
    // in neither would never be seeded at all.
    const { reopened, settled } = await lookups({
      previous_days: 60,
      previous_status: 'active',
      update_daily_days: 30,
    });

    const all = [...reopened.dates, ...settled.dates];
    expect(new Set(all).size).toBe(all.length);
    expect(all).toHaveLength(60);
  });
});

describe('seedForUser, which skip mode each report gets', () => {
  /**
   * The mode is the difference between repairing a day and abandoning it.
   *
   * 'attribution' — the advertising rule — blocks NO_DATA and permanently-failed
   * dates forever, which is right for ads (both mean "this profile does not run
   * this ad type") and wrong for orders: a day whose fetch failed three times,
   * or came back empty on a transient error, would keep its wrong total for good
   * with no path back. Reusing it for the orders report would have reintroduced
   * exactly the class of bug this change exists to remove.
   */
  const modeFor = async (over: Partial<SchedulerConfig>) => {
    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([cfg(over)]);
    await eventSeederService.seedForUser('187', 'esf_db_mode_test');
    return vi.mocked(eventSeederRepository).getExistingEventDates.mock.calls
      .filter(c => (c[2] as string[]).length)
      .map(c => c[3] as string);
  };

  it('gives the orders report the refresh rule, not the advertising one', async () => {
    expect(await modeFor({ update_daily_days: 30 })).toEqual(['refresh']);
  });

  it('gives advertising reports the attribution rule, exactly as before', async () => {
    expect(await modeFor({
      event_type: 'Advertising Report',
      event_name: 'SP Campaigns',
    })).toEqual(['attribution']);
  });

  it('gives the snapshot SP reports the strict rule, exactly as before', async () => {
    expect(await modeFor({ event_name: 'get_afn_inventory_data' })).toEqual(['strict']);
  });

  it('uses both rules for an orders config with history behind its window', async () => {
    const modes = await modeFor({
      previous_days: 60,
      previous_status: 'active',
      update_daily_days: 30,
    });

    expect(new Set(modes)).toEqual(new Set(['refresh', 'strict']));
  });
});

describe('seedDefaultConfigs, the advertising window', () => {
  /**
   * Amazon attributes a conversion to a click for 14 days. At the old default of
   * 7 every ad date stopped being refreshed a week early, so each date's
   * sales14d froze at whatever had been attributed by day 7 — which is why
   * sales7d equalled sales14d on every single date of a live account, and why ad
   * sales read 3.5% under Amazon's own figure.
   */
  const advRows = async () => {
    await eventSeederService.seedDefaultConfigs(
      '187', 'esf_db_adv_window_test', 'Advertising-API', 'ATVPDKIKX0DER', 'usa', 'us-east-1', '123',
    );
    return vi.mocked(eventSeederRepository.insertDefaultSchedulerConfigs).mock.calls[0]![1];
  };

  it('re-syncs advertising reports for 30 days (attribution and late spend restatements)', async () => {
    const rows = await advRows();

    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.update_daily_days).toBe(30);
  });

  it('gives every advertising report the same window, none left at 7', async () => {
    // A single report left short would silently under-report just that surface.
    const rows = await advRows();
    expect(rows.some(r => r.update_daily_days === 7)).toBe(false);
  });

  it('keeps them on the active rolling status', async () => {
    for (const row of await advRows()) expect(row.update_daily_status).toBe('active');
  });
});

describe('refreshWindowBackfillService, one shared connection, not a pool per tenant', () => {
  /**
   * THE OUTAGE THIS PINS. The first version reached each tenant through
   * getTenantPool(dbName), which CACHES a connection pool per database. Sweeping
   * 196 tenants therefore left 196 pools alive at once and pushed the RDS
   * instance past its 630-connection ceiling — Max_used_connections peaked at
   * 633 — after which every query in the process failed with ECONNRESET: this
   * backfill, token-refresh, the workers, even Redis-adjacent work. The server's
   * own comment already warned about "a burst of simultaneous tenant-DB
   * connections at startup"; this is what ignoring it costs.
   *
   * Every other cross-tenant backfill borrows ONE main-pool connection and
   * switches schema with USE. A source-level check because the failure is
   * architectural — the code runs perfectly against a handful of tenants and
   * only falls over at production scale, which no unit test reproduces.
   */
  const source = readFileSync(
    join(process.cwd(), 'src/services/event-seeder.service.ts'),
    'utf8',
  );
  /**
   * Comments stripped first: the code deliberately NAMES getTenantPool when
   * explaining why it does not use it, and a bare substring check would read
   * that explanation as the mistake it warns against.
   */
  const backfill = source
    .slice(source.indexOf('export const refreshWindowBackfillService'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

  it('borrows a connection from the shared main pool', () => {
    expect(backfill).toContain('pool.getConnection()');
  });

  it('switches schema with USE rather than opening a per-tenant pool', () => {
    expect(backfill).toContain('USE ${quoteIdentifier(tenant.db_name)}');
    expect(backfill).not.toContain('getTenantPool');
  });

  it('returns the connection to the main database in a finally', () => {
    // Without the restore a connection still pointing at a tenant schema goes
    // back into the pool, and the next caller queries `users` in a database that
    // does not have it.
    expect(backfill).toContain('releaseOnMainDb(connection, mainDb');
    expect(backfill).toMatch(/finally\s*\{[\s\S]*releaseOnMainDb/);
  });

  it('keeps a failed tenant from aborting the sweep', () => {
    expect(backfill).toMatch(/catch\s*\([\s\S]*tenantsFailed \+= 1/);
  });
});

describe('seedClock, which day is "yesterday", per marketplace', () => {
  /**
   * THE BUG THIS PINS. The seeder ran once at 01:00 UTC and called the UTC date
   * before that "yesterday". Amazon Ads buckets report dates in the PROFILE's
   * timezone, and 01:00 UTC is 18:00 Pacific on that very day — so a US
   * profile's latest day was fetched six hours before it ended. Measured on a
   * live account: Oct 1–6 matched Amazon exactly, Oct 7 read 54 clicks against
   * Amazon's 68, and stayed short until the next night.
   */
  const at = (iso: string) => Date.parse(iso);
  const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
  const adv = (marketplace_id: string) => ({ event_type: 'Advertising Report', marketplace_id });
  const sp  = { event_type: 'SP API Report', marketplace_id: 'ATVPDKIKX0DER' };

  it('does not offer a US profile its current day at 01:00 UTC (18:00 Pacific)', () => {
    // Oct 7 has not ended in Los Angeles: it must not be seedable yet.
    expect(seedClock(adv('ATVPDKIKX0DER'), at('2026-10-08T01:00:00Z')).today).toBe('2026-10-07');
  });

  it('offers it once the day has ended locally and settled', () => {
    expect(seedClock(adv('ATVPDKIKX0DER'), at('2026-10-08T09:30:00Z')).today).toBe('2026-10-07'); // 02:30 PDT
    const c = seedClock(adv('ATVPDKIKX0DER'), at('2026-10-08T10:30:00Z'));                          // 03:30 PDT
    expect(c.today).toBe('2026-10-08');
    expect(c.boundary).toBe(sec('2026-10-08T10:00:00Z')); // local midnight + 3h
  });

  it('follows the profile clock east of UTC too', () => {
    const jp = seedClock(adv('A1VC38T7YXB528'), at('2026-10-07T18:30:00Z')); // 03:30 JST Oct 8
    expect(jp.today).toBe('2026-10-08');
    expect(jp.boundary).toBe(sec('2026-10-07T18:00:00Z'));

    const uk = seedClock(adv('A1F83G8C2ARO7P'), at('2026-10-08T02:30:00Z')); // 03:30 BST
    expect(uk.today).toBe('2026-10-08');
    expect(uk.boundary).toBe(sec('2026-10-08T02:00:00Z'));
  });

  it('handles the standard-time offset after DST ends', () => {
    const c = seedClock(adv('ATVPDKIKX0DER'), at('2026-11-02T12:00:00Z')); // 04:00 PST
    expect(c.today).toBe('2026-11-02');
    expect(c.boundary).toBe(sec('2026-11-02T11:00:00Z'));
  });

  it('keeps SP-API reports on UTC days with no settle delay', () => {
    const c = seedClock(sp, at('2026-10-08T00:30:00Z'));
    expect(c.today).toBe('2026-10-08');
    expect(c.boundary).toBe(sec('2026-10-08T00:00:00Z'));
  });

  it('falls back to UTC for a marketplace it does not know', () => {
    expect(seedClock(adv('UNKNOWN'), at('2026-10-08T04:00:00Z')).today).toBe('2026-10-08');
  });
});

describe('seedForUser, profile-local dates and the once-per-day re-fetch', () => {
  const advCfg = (): SchedulerConfig => cfg({
    event_type: 'Advertising Report',
    event_name: 'SP Campaigns',
    update_daily_days: 30,
  });

  it('seeds the ADV window from the profile-local yesterday, not the UTC one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-08T01:00:00Z')); // 18:00 PDT Oct 7
    onTestFinished(() => { vi.useRealTimers(); });

    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([advCfg()]);
    await eventSeederService.seedForUser('187', 'esf_db_clock_test');

    const call = vi.mocked(eventSeederRepository).getExistingEventDates.mock.calls
      .find(c => c[3] === 'attribution')!;
    const dates = call[2] as string[];
    expect(dates).not.toContain('2026-10-07');
    expect(dates).toContain('2026-10-06');
    expect(dates).toHaveLength(30);
  });

  it('passes the seeding-day boundary to BOTH lookups, so an hourly run re-fetches nothing twice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-08T15:00:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });

    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([advCfg(), cfg()]);
    await eventSeederService.seedForUser('187', 'esf_db_clock_test');

    const calls = vi.mocked(eventSeederRepository).getExistingEventDates.mock.calls;
    expect(calls.length).toBe(4);
    for (const c of calls) expect(typeof c[4]).toBe('number');

    const advBoundary = calls.filter(c => c[3] === 'attribution').map(c => c[4]);
    expect(advBoundary).toEqual([Math.floor(Date.parse('2026-10-08T10:00:00Z') / 1000)]);
    const spBoundary = calls.filter(c => c[3] === 'refresh').map(c => c[4]);
    expect(spBoundary).toEqual([Math.floor(Date.parse('2026-10-08T00:00:00Z') / 1000)]);
  });
});

describe('weekly restatement window (advertising reports)', () => {
  const adv = (): SchedulerConfig => cfg({ event_type: 'Advertising Report', event_name: 'SP Campaigns', update_daily_days: 30 });
  // The week starting 2026-11-01 (a Sunday): exactly one of the seven days is the account's.
  const week = Array.from({ length: 7 }, (_, i) => `2026-11-0${i + 1}`);

  it('falls on exactly one day a week per account', () => {
    expect(week.filter((d) => isRestatementDay(d, '187:ATVPDKIKX0DER'))).toHaveLength(1);
  });

  it('re-downloads 59 days on that day and the usual 30 on the others', () => {
    const day = week.find((d) => isRestatementDay(d, '187:ATVPDKIKX0DER'))!;
    expect(buildDateRange(adv(), day, '187:ATVPDKIKX0DER')).toHaveLength(59);
    const other = week.find((d) => d !== day)!;
    expect(buildDateRange(adv(), other, '187:ATVPDKIKX0DER')).toHaveLength(30);
  });

  it('never applies to SP-API reports, or without an account key', () => {
    const day = week.find((d) => isRestatementDay(d, '187:ATVPDKIKX0DER'))!;
    const sp = cfg({ event_type: 'SP API Report', event_name: 'get_merchant_listings_all_data', update_daily_days: 7 });
    expect(buildDateRange(sp, day, '187:ATVPDKIKX0DER')).toHaveLength(7);
    expect(buildDateRange(adv(), day)).toHaveLength(30);
  });
});

describe('seedForUser, profiles Amazon no longer serves', () => {
  const advCfg = (profile_id: string): SchedulerConfig => cfg({
    event_type: 'Advertising Report', event_name: 'SP Campaigns', update_daily_days: 30, profile_id,
  });
  const seededDates = () => vi.mocked(eventSeederRepository).getExistingEventDates.mock.calls
    .filter((c) => c[3] === 'attribution').flatMap((c) => c[2] as string[]);

  it('seeds only one probe day for a profile that lost access', async () => {
    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([advCfg('111')]);
    vi.mocked(eventSeederRepository).getReconnectRequiredProfiles.mockResolvedValue(new Set(['111']));
    await eventSeederService.seedForUser('187', 'esf_db_access_lost');
    expect(seededDates()).toHaveLength(1);
  });

  it('seeds the full window for a profile that still has access', async () => {
    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([advCfg('222')]);
    vi.mocked(eventSeederRepository).getReconnectRequiredProfiles.mockResolvedValue(new Set(['111']));
    await eventSeederService.seedForUser('187', 'esf_db_access_ok');
    expect(seededDates().length).toBeGreaterThanOrEqual(30);
  });
});

describe('seedForUser, Sponsored Brands for accounts without SB campaigns', () => {
  const sbCfg = cfg({ event_type: 'Advertising Report', event_name: 'SB Campaigns', update_daily_days: 30, profile_id: '333' });
  const sbSeeded = () => vi.mocked(eventSeederRepository).getExistingEventDates.mock.calls.length;
  const row = (sf_user_id: string | null) => ({
    id: 187, user_type: 3, parent: 0, stripe_status: 'active', created_at: 1, db_name: 'esf_db_sb',
    data_fetch_paused_at: null, agency_managed: 0, billing_owner: sf_user_id ? 'esf' : null, deleted_at: null, sf_user_id,
  });

  beforeEach(() => {
    vi.mocked(eventSeederRepository).getActiveConfigs.mockResolvedValue([sbCfg]);
    vi.mocked(eventSeederRepository).getActiveCampaignAdTypes.mockResolvedValue(new Set(['sponsoredproducts']));
  });

  it('skips SB for a Bid Bison-only account with campaigns but none of them SB', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(row(null) as never);
    await eventSeederService.seedForUser('187', 'esf_db_sb');
    expect(sbSeeded()).toBe(0);
  });

  it('seeds SB for an account linked to eStore Factory, which reads every Ads day from here', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(row('665f0c0ffee') as never);
    await eventSeederService.seedForUser('187', 'esf_db_sb');
    expect(sbSeeded()).toBeGreaterThan(0);
  });

  it('keeps the gate when the user row cannot be read', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockRejectedValue(new Error('db down'));
    await eventSeederService.seedForUser('187', 'esf_db_sb');
    expect(sbSeeded()).toBe(0);
  });
});

describe('snapshot SP reports (BIDBISON_SNAPSHOT_LATEST_ONLY)', () => {
  const sp = (event_name: string): SchedulerConfig =>
    cfg({ event_type: 'SP API Report', event_name, previous_days: 30, previous_status: 'active', update_daily_days: 7, update_daily_status: 'active' });
  const withSetting = (value: string | undefined) => {
    const before = process.env.BIDBISON_SNAPSHOT_LATEST_ONLY;
    if (value === undefined) delete process.env.BIDBISON_SNAPSHOT_LATEST_ONLY;
    else process.env.BIDBISON_SNAPSHOT_LATEST_ONLY = value;
    onTestFinished(() => {
      if (before === undefined) delete process.env.BIDBISON_SNAPSHOT_LATEST_ONLY;
      else process.env.BIDBISON_SNAPSHOT_LATEST_ONLY = before;
    });
  };

  it('seeds yesterday only for listings and FBA inventory when on', () => {
    withSetting('true');
    for (const name of ['get_merchant_listings_all_data', 'get_afn_inventory_data', 'get_fba_myi_all_inventory_data']) {
      expect(buildDateRange(sp(name), '2026-12-18')).toEqual(['2026-12-17']);
    }
  });

  it('leaves the orders report and the advertising reports alone', () => {
    withSetting('true');
    expect(buildDateRange(sp('get_flat_file_all_orders_data_by_order_date_general'), '2026-12-18')).toHaveLength(30);
    expect(buildDateRange(cfg({ event_type: 'Advertising Report', event_name: 'get_merchant_listings_all_data', update_daily_days: 30 }), '2026-12-18')).toHaveLength(30);
  });

  it('keeps the 30-day backfill when off', () => {
    withSetting(undefined);
    expect(buildDateRange(sp('get_merchant_listings_all_data'), '2026-12-18')).toHaveLength(30);
  });
});

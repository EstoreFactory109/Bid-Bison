/**
 * One queue-loop visit (crons/queueLoop.ts visitUser) with the DB and Amazon mocked: Ads
 * reports fill each profile's window and go out together, a throttled profile waits, due
 * reports are checked together and only the ready ones are downloaded.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRow } from '../../types';

vi.mock('../../db/masterDb', () => ({ getMasterPool: vi.fn(() => ({})) }));
vi.mock('../../db/userDb', () => ({ connectUserDb: vi.fn() }));
vi.mock('../../db/queries', () => ({
  getUsersWithPendingReports: vi.fn(), updateMasterPendingReports: vi.fn(), resetStuckEvents: vi.fn(),
  getPhase1Events: vi.fn(), getDistinctPendingProfiles: vi.fn(), countInFlightByProfile: vi.fn(), getNewestAdvDays: vi.fn(async () => new Map()),
  getDueInFlightEvents: vi.fn(), getPendingCount: vi.fn(), getWorkableCount: vi.fn(), getAdvCredentials: vi.fn(), setEventPending: vi.fn(),
  CHECK_MIN_SECONDS: 60,
}));
vi.mock('../../api/advApi', () => ({ getAdvReportStatus: vi.fn() }));
vi.mock('../../crons/reportRequester', () => ({
  requestEvent: vi.fn(),
  spAccessStore: vi.fn(() => ({ loadAccess: vi.fn(), storeAccess: vi.fn() })),
}));
vi.mock('../../crons/reportDownloader', async (orig) => ({
  downloadEvent: vi.fn(), runAfterEvents: vi.fn(),
  newDownloadTally: () => ({ saved: 0, no_data: 0, not_ready: 0, failed: 0 }),
  onePerReport: (await orig<typeof import('../../crons/reportDownloader')>()).onePerReport,
}));
vi.mock('../../utils/retry', async (orig) => ({ ...(await orig<typeof import('../../utils/retry')>()), sleep: vi.fn(async () => {}) }));

import * as q from '../../db/queries';
import { connectUserDb } from '../../db/userDb';
import { getAdvReportStatus } from '../../api/advApi';
import { requestEvent } from '../../crons/reportRequester';
import { downloadEvent } from '../../crons/reportDownloader';
import { loopConfig, visitUser } from '../../crons/queueLoop';
import { Semaphore } from '../../utils/semaphore';
import { ProfileBackoff } from '../../utils/userQueue';
import { ADVERTISING_REPORT, SP_REPORT } from '../../types';

const m = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;

const ev = (id: number, profile: string, reportId?: string): EventRow => ({
  id, event_date: new Date('2026-11-20'), event_name: 'SP Campaigns', event_type: ADVERTISING_REPORT,
  event_details: JSON.stringify({ campaign_type: 'SP', record_type: 'campaigns', ...(reportId ? { report_id: reportId } : {}) }),
  retry_count: 0, marketplace: 'US', marketplace_id: 'ATVPDKIKX0DER', profile_id: profile, status: 1,
});

function shared(over: Partial<ReturnType<typeof loopConfig>> = {}) {
  return {
    cfg: { ...loopConfig({}), advWindow: 5, ...over },
    amazon: new Semaphore(50), backoff: new ProfileBackoff(), lastWatchdog: new Map<number, number>(), lastPending: new Map<number, number>(),
    stats: { visits: 0, requested: 0, checked: 0, downloaded: 0, saved: 0, noData: 0, notReady: 0, downloadFailed: 0, throttled: 0, failedVisits: 0 },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  m(connectUserDb).mockResolvedValue({ end: vi.fn().mockResolvedValue(undefined) });
  m(q.resetStuckEvents).mockResolvedValue(0);
  m(q.getDueInFlightEvents).mockResolvedValue([]);
  m(q.getPendingCount).mockResolvedValue(3);
  m(q.getWorkableCount).mockResolvedValue(3);
  m(q.getDistinctPendingProfiles).mockResolvedValue([]);
  m(q.countInFlightByProfile).mockResolvedValue(new Map());
  m(q.getPhase1Events).mockResolvedValue([]);
  m(q.getAdvCredentials).mockResolvedValue({ profile_id: 'p1' });
  m(q.setEventPending).mockResolvedValue(undefined);
  m(q.updateMasterPendingReports).mockResolvedValue(undefined);
});

describe('requests fill each profile window, together', () => {
  it('asks only for the room left in the window and sends them all', async () => {
    m(q.getDistinctPendingProfiles).mockResolvedValue(['p1', 'p2']);
    m(q.countInFlightByProfile).mockResolvedValue(new Map([['p1', 3], ['p2', 5]]));
    m(q.getPhase1Events).mockImplementation(async (_c: unknown, type: string, limit: number, profile?: string) =>
      type === ADVERTISING_REPORT && profile ? Array.from({ length: limit }, (_, i) => ev(i + 1, profile)) : []);
    m(requestEvent).mockImplementation(async (ctx: { requested: number }) => { ctx.requested++; return 'requested'; });

    const s = shared();
    const { pending } = await visitUser({ id: 1, db_name: 'db' }, s);

    // p1 had 3 of 5 in flight: 2 more; p2 was full: none asked for.
    const advCalls = m(q.getPhase1Events).mock.calls.filter((c) => c[1] === ADVERTISING_REPORT);
    expect(advCalls).toEqual([[expect.anything(), ADVERTISING_REPORT, 2, 'p1']]);
    expect(m(requestEvent).mock.calls.filter((c) => c[1] === ADVERTISING_REPORT)).toHaveLength(2);
    expect(s.stats.requested).toBe(2);
    expect(pending).toBe(3);
    expect(q.updateMasterPendingReports).toHaveBeenCalledWith(expect.anything(), 1, 3);
  });

  it('a throttled profile waits before its next requests', async () => {
    m(q.getDistinctPendingProfiles).mockResolvedValue(['p1']);
    m(q.getPhase1Events).mockImplementation(async (_c: unknown, type: string, limit: number, profile?: string) =>
      type === ADVERTISING_REPORT ? Array.from({ length: limit }, (_, i) => ev(i + 1, profile!)) : []);
    m(requestEvent).mockImplementation(async (ctx: { throttledProfiles: Set<string> }) => { ctx.throttledProfiles.add('p1'); return 'next'; });

    const s = shared();
    await visitUser({ id: 1, db_name: 'db' }, s);
    expect(s.stats.throttled).toBe(1);
    expect(s.backoff.waiting('p1', Date.now())).toBe(true);

    m(requestEvent).mockClear();
    await visitUser({ id: 1, db_name: 'db' }, s);
    expect(requestEvent).not.toHaveBeenCalled();
  });

  it('SP reports go one at a time and stop when the seller\'s quota is spent', async () => {
    const spEv = (id: number): EventRow => ({ ...ev(id, ''), event_type: SP_REPORT, profile_id: null });
    m(q.getPhase1Events).mockImplementation(async (_c: unknown, type: string) => (type === SP_REPORT ? [spEv(1), spEv(2), spEv(3)] : []));
    m(requestEvent).mockResolvedValueOnce('requested').mockResolvedValueOnce('stop');
    await visitUser({ id: 1, db_name: 'db' }, shared());
    expect(m(requestEvent).mock.calls.filter((c) => c[1] === SP_REPORT)).toHaveLength(2);
  });
});

describe('due reports are checked together, only ready ones downloaded', () => {
  it('puts building reports off and downloads the rest through the handler', async () => {
    m(q.getDueInFlightEvents).mockImplementation(async (_c: unknown, type: string) =>
      (type === ADVERTISING_REPORT ? [ev(1, 'p1', 'r1'), ev(2, 'p1', 'r2'), ev(3, 'p1', 'r3')] : []));
    m(getAdvReportStatus).mockImplementation(async (_c: unknown, id: string) =>
      ({ status: id === 'r2' ? 'PROCESSING' : id === 'r3' ? 'COMPLETED' : 'FAILED' }));
    m(downloadEvent).mockResolvedValue('next');

    const s = shared();
    await visitUser({ id: 1, db_name: 'db' }, s);
    expect(q.setEventPending).toHaveBeenCalledTimes(1);
    expect(m(q.setEventPending).mock.calls[0]![1]).toBe(2);
    expect(m(downloadEvent).mock.calls.map((c) => (c[3] as EventRow).id)).toEqual([1, 3]);
    expect(s.stats.checked).toBe(3);
  });

  it('saves at most DOWNLOADS_PER_VISIT ready reports and asks to come back soon', async () => {
    m(q.getDueInFlightEvents).mockImplementation(async (_c: unknown, type: string) =>
      (type === ADVERTISING_REPORT ? [1, 2, 3, 4].map((i) => ev(i, 'p1', `r${i}`)) : []));
    m(getAdvReportStatus).mockResolvedValue({ status: 'COMPLETED' });
    m(downloadEvent).mockResolvedValue('next');
    const r = await visitUser({ id: 1, db_name: 'db' }, shared({ downloadsPerVisit: 2 }));
    expect(downloadEvent).toHaveBeenCalledTimes(2);
    expect(r.moreReady).toBe(true);
  });

  it('counts only finished reports as downloaded, not ones still being built or failed (Nov 2026)', async () => {
    m(q.getDueInFlightEvents).mockImplementation(async (_c: unknown, type: string) =>
      (type === ADVERTISING_REPORT ? [1, 2, 3, 4].map((i) => ev(i, 'p1', `r${i}`)) : []));
    m(getAdvReportStatus).mockResolvedValue({ status: 'COMPLETED' });
    const results = ['saved', 'no_data', 'not_ready', 'failed'] as const;
    let n = 0;
    m(downloadEvent).mockImplementation(async (...a: unknown[]) => {
      const tally = a[5] as Record<string, number>;
      tally[results[n++]!]!++;
      return 'next';
    });
    const s = shared();
    await visitUser({ id: 1, db_name: 'db' }, s);
    expect(s.stats).toMatchObject({ downloaded: 2, saved: 1, noData: 1, notReady: 1, downloadFailed: 1 });
  });

  it('a failed status check keeps the report pending for a later visit, never failed (review, Nov 2026)', async () => {
    m(q.getDueInFlightEvents).mockImplementation(async (_c: unknown, type: string) =>
      (type === ADVERTISING_REPORT ? [ev(1, 'p1', 'r1')] : []));
    m(getAdvReportStatus).mockRejectedValue(new Error('429 Too Many Requests'));
    m(downloadEvent).mockResolvedValue('next');
    await visitUser({ id: 1, db_name: 'db' }, shared());
    expect(downloadEvent).not.toHaveBeenCalled();
    expect(q.setEventPending).toHaveBeenCalledWith(expect.anything(), 1);
  });

  it('a 404 on the status check goes to the handler, not kept as building (26 Nov 2026)', async () => {
    m(q.getDueInFlightEvents).mockImplementation(async (_c: unknown, type: string) =>
      (type === ADVERTISING_REPORT ? [ev(1, 'p1', 'r1')] : []));
    m(getAdvReportStatus).mockRejectedValue(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }));
    m(downloadEvent).mockResolvedValue('next');
    await visitUser({ id: 1, db_name: 'db' }, shared());
    expect(m(downloadEvent).mock.calls.map((c) => (c[3] as EventRow).id)).toEqual([1]);
    expect(q.setEventPending).not.toHaveBeenCalled();
  });

  it('writes the master pending count only when it moves, and reports workable events', async () => {
    const s = shared();
    m(q.getWorkableCount).mockResolvedValue(0);
    const r1 = await visitUser({ id: 1, db_name: 'db' }, s);
    const r2 = await visitUser({ id: 1, db_name: 'db' }, s);
    expect(q.updateMasterPendingReports).toHaveBeenCalledTimes(1);
    expect(r1).toMatchObject({ pending: 3, workable: 0 });
    expect(r2.workable).toBe(0);
  });
});

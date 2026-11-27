/**
 * Multi-day Ads reports, wiring: one request for a chunk of day events, and one download whose
 * outcome is written to every day it covers (crons/reportRequester.ts requestEvent with a chunk,
 * crons/reportDownloader.ts handleAdvRangeReport). DB, Amazon and the saver are mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRow } from '../../types';

vi.mock('../../db/masterDb', () => ({ getMasterPool: vi.fn() }));
vi.mock('../../db/userDb', () => ({ connectUserDb: vi.fn() }));
vi.mock('../../db/queries', () => ({
  getUsersWithPendingReports: vi.fn(), resetStuckEvents: vi.fn(), getPhase1Events: vi.fn(), getPhase2Events: vi.fn(),
  getDistinctPendingProfiles: vi.fn(), saveReportId: vi.fn(), saveChunkReportId: vi.fn(), requeueAsSingleDays: vi.fn(),
  setEventFailed: vi.fn(), setEventNoData: vi.fn(), setEventDone: vi.fn(), setEventPending: vi.fn(), setEventInProgress: vi.fn(),
  bumpRetryKeepPending: vi.fn(), failPendingReportType: vi.fn(), deferThrottledEvent: vi.fn(),
  getSpReportAccess: vi.fn(), saveSpReportAccess: vi.fn(), updateMasterPendingReports: vi.fn(), getPendingCount: vi.fn(),
  getSpCredentials: vi.fn(), getAdvCredentials: vi.fn(), logError: vi.fn(), requeueLostReport: vi.fn(),
  getEventsByReportId: vi.fn(), flagAdvProfileAccessLost: vi.fn(), clearAdvProfileAccessFlag: vi.fn(),
  bumpRetryOrFail: vi.fn(), markReportRetry: vi.fn(),
}));
vi.mock('../../api/spApi', () => ({ createSpReport: vi.fn(), getSpReportStatus: vi.fn(), downloadSpReport: vi.fn() }));
vi.mock('../../api/advApi', () => ({
  createAdvReport: vi.fn(), buildAdvReportBody: vi.fn((_c: string, _r: string, start: string, end: string) => ({ start, end })),
  getAdvReportStatus: vi.fn(), downloadAdvReport: vi.fn(), streamAdvReportRows: vi.fn(() => (async function* () { /* rows come from the saver mock */ })()),
}));
vi.mock('../../savers/advSaver', () => ({ saveAdvData: vi.fn(), saveAdvRowStream: vi.fn() }));
vi.mock('../../savers/spApiSaver', () => ({ saveSpApiReport: vi.fn(), syncProductImagesAfterReport: vi.fn() }));
vi.mock('../../api/lwaAuth', () => ({ evictLwaToken: vi.fn() }));

import * as q from '../../db/queries';
import * as adv from '../../api/advApi';
import * as saver from '../../savers/advSaver';
import { requestEvent, spAccessStore, type RequestCtx } from '../../crons/reportRequester';
import { downloadEvent, onePerReport } from '../../crons/reportDownloader';
import { ADVERTISING_REPORT } from '../../types';

const m = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;
const CREDS = { id: 3, client_id: 'c', client_secret: 's', refresh_token: 'r', profile_id: 'p1', region: 'NA' };
const conn = {} as never;
const today = new Date().toISOString().slice(0, 10);
const dayAgo = (n: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

function ev(id: number, day: string, extra: Record<string, unknown> = {}, type = 'SPONSORED_PRODUCTS'): EventRow {
  return {
    id, event_date: new Date(day), event_name: 'SP Targets', event_type: ADVERTISING_REPORT,
    event_details: JSON.stringify({ campaign_type: type, record_type: 'targets', data_start_time: day, data_end_time: day, ...extra }),
    retry_count: 0, marketplace: 'usa', marketplace_id: 'ATVPDKIKX0DER', profile_id: 'p1', status: 1,
  };
}
function ctx(): RequestCtx {
  return { conn, userId: 192, ...spAccessStore(conn, 192), throttledProfiles: new Set(), refusedSpReports: new Set(), throttledSpReportTypes: new Set(), requested: 0 };
}
const amazonError = (status: number, data: unknown) => Object.assign(new Error(`status ${status}`), { response: { status, data } });

beforeEach(() => {
  vi.clearAllMocks();
  m(q.getAdvCredentials).mockResolvedValue(CREDS);
  for (const f of [q.saveChunkReportId, q.saveReportId, q.setEventFailed, q.setEventNoData, q.setEventDone, q.setEventPending,
    q.setEventInProgress, q.requeueAsSingleDays, q.requeueLostReport, q.bumpRetryKeepPending, q.logError, q.clearAdvProfileAccessFlag,
    q.bumpRetryOrFail, q.markReportRetry]) m(f).mockResolvedValue(undefined);
});

describe('requesting a chunk of days', () => {
  const chunk = [ev(11, dayAgo(2)), ev(12, dayAgo(3)), ev(13, dayAgo(30))];

  it('asks Amazon once for the whole range and stamps the report on every day', async () => {
    m(adv.createAdvReport).mockResolvedValue('rep-1');
    const c = ctx();
    await expect(requestEvent(c, ADVERTISING_REPORT, chunk[0]!, chunk)).resolves.toBe('requested');
    expect(adv.createAdvReport).toHaveBeenCalledTimes(1);
    expect(m(adv.createAdvReport).mock.calls[0]![1]).toEqual({ start: dayAgo(30), end: dayAgo(2) });
    expect(q.saveChunkReportId).toHaveBeenCalledWith(conn, [11, 12, 13], 'rep-1', dayAgo(30), dayAgo(2));
    expect(q.saveReportId).not.toHaveBeenCalled();
    expect(c.requested).toBe(1);
  });

  it('leaves out Sponsored Brands days Amazon no longer keeps, and asks for the rest', async () => {
    m(adv.createAdvReport).mockResolvedValue('rep-2');
    const sb = [ev(21, dayAgo(40), {}, 'SPONSORED_BRANDS'), ev(22, dayAgo(61), {}, 'SPONSORED_BRANDS')];
    await requestEvent(ctx(), ADVERTISING_REPORT, sb[0]!, sb);
    expect(q.setEventFailed).toHaveBeenCalledWith(conn, [22], expect.stringContaining('Older than Amazon keeps'));
    expect(q.saveChunkReportId).toHaveBeenCalledWith(conn, [21], 'rep-2', dayAgo(40), dayAgo(40));
  });

  it('a duplicate (425) adopts Amazon\'s report for every day of the chunk', async () => {
    m(adv.createAdvReport).mockRejectedValue(amazonError(425, { detail: 'The Report is a duplicate of : 11111111-2222-3333-4444-555555555555' }));
    await requestEvent(ctx(), ADVERTISING_REPORT, chunk[0]!, chunk);
    const call = m(q.saveChunkReportId).mock.calls[0];
    expect(call?.[1]).toEqual([11, 12, 13]);
    expect(call?.[3]).toBe(dayAgo(30));
  });

  it('a refused multi-day request is asked for again day by day, not failed', async () => {
    m(adv.createAdvReport).mockRejectedValue(amazonError(400, { detail: 'something about one day' }));
    await requestEvent(ctx(), ADVERTISING_REPORT, chunk[0]!, chunk);
    expect(q.requeueAsSingleDays).toHaveBeenCalledWith(conn, [11, 12, 13], expect.any(String));
    expect(q.setEventFailed).not.toHaveBeenCalled();
  });

  it('a transient error (5xx) spends a retry on every day, the cap decided per day', async () => {
    m(adv.createAdvReport).mockRejectedValue(amazonError(503, 'down'));
    await requestEvent(ctx(), ADVERTISING_REPORT, { ...chunk[0]!, retry_count: 2 }, chunk);
    // Not the first event's retry count for all: per row in SQL.
    expect(q.bumpRetryOrFail).toHaveBeenCalledWith(conn, [11, 12, 13], expect.any(String), 3);
    expect(q.setEventFailed).not.toHaveBeenCalled();
    expect(q.bumpRetryKeepPending).not.toHaveBeenCalled();
  });

  it('without a chunk it is the one-day request it always was', async () => {
    m(adv.createAdvReport).mockResolvedValue('rep-3');
    await requestEvent(ctx(), ADVERTISING_REPORT, chunk[0]!);
    expect(q.saveReportId).toHaveBeenCalledTimes(1);
    expect(q.saveChunkReportId).not.toHaveBeenCalled();
  });
});

describe('downloading a multi-day report', () => {
  const range = { report_id: 'rep-9', range_start: dayAgo(4), range_end: dayAgo(2) };
  const leader = ev(31, dayAgo(2), range);
  const members = [{ id: 31, day: dayAgo(2), retry: 0 }, { id: 32, day: dayAgo(3), retry: 0 }, { id: 33, day: dayAgo(4), retry: 0 }];
  beforeEach(() => m(q.getEventsByReportId).mockResolvedValue(members.map((x) => ({ ...x }))));

  it('still building: every day goes back to PENDING', async () => {
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'PROCESSING' });
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.setEventPending).toHaveBeenCalledWith(conn, [31, 32, 33]);
  });

  it('finished: saved by day; a day with rows is DONE, a day without is NO_DATA', async () => {
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'COMPLETED', url: 'https://x' });
    m(saver.saveAdvRowStream).mockResolvedValue({ rows: 10, days: new Set([dayAgo(2), dayAgo(4)]), skippedNoDate: 0 });
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(saver.saveAdvRowStream).toHaveBeenCalledTimes(1);
    const opts = m(saver.saveAdvRowStream).mock.calls[0]![4] as { eventIdForDay: (d: string) => number };
    expect(opts.eventIdForDay(dayAgo(3))).toBe(32);
    expect(q.setEventDone).toHaveBeenCalledWith(conn, [31, 33]);
    expect(q.setEventNoData).toHaveBeenCalledWith(conn, [32]);
  });

  it('Amazon lost it (404): every day is asked for again', async () => {
    m(adv.getAdvReportStatus).mockRejectedValue(amazonError(404, { code: '404' }));
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.requeueLostReport).toHaveBeenCalledWith(conn, [31, 32, 33], expect.stringContaining('404'));
  });

  it('Amazon failed it, or the save broke: each day is asked for again on its own', async () => {
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'FAILED' });
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.requeueAsSingleDays).toHaveBeenCalledWith(conn, [31, 32, 33], expect.stringContaining('FAILED'));

    vi.clearAllMocks();
    m(q.getAdvCredentials).mockResolvedValue(CREDS);
    m(q.getEventsByReportId).mockResolvedValue(members.map((x) => ({ ...x })));
    m(q.setEventInProgress).mockResolvedValue(undefined);
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'COMPLETED', url: 'https://x' });
    m(saver.saveAdvRowStream).mockRejectedValue(new Error('Connection lost: The server closed the connection.'));
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    // First time: the same report is tried again (still on Amazon), nothing split, no retry spent.
    expect(q.markReportRetry).toHaveBeenCalledWith(conn, [31, 32, 33], expect.stringContaining('trying the report again'));
    expect(q.requeueAsSingleDays).not.toHaveBeenCalled();
    expect(q.setEventDone).not.toHaveBeenCalled();

    // Already tried again once (save_retry): each day is asked for on its own.
    await downloadEvent(conn, 192, ADVERTISING_REPORT, ev(31, dayAgo(2), { ...range, save_retry: true }), []);
    expect(q.requeueAsSingleDays).toHaveBeenCalledWith(conn, [31, 32, 33], expect.stringContaining('Connection lost'));
  });

  it('a status check that breaks (not 404) goes to every day: the same report is tried again', async () => {
    m(adv.getAdvReportStatus).mockRejectedValue(amazonError(500, 'oops'));
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.markReportRetry).toHaveBeenCalledWith(conn, [31, 32, 33], expect.stringContaining('status check'));
    expect(q.setEventFailed).not.toHaveBeenCalled();
  });

  it('no Ads credentials: every day of the report is failed, not just one', async () => {
    m(q.getAdvCredentials).mockResolvedValue(null);
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.setEventFailed).toHaveBeenCalledWith(conn, [31, 32, 33], 'ADV credentials not found');
  });

  it('looks the days up by type, profile and the report range', async () => {
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'PROCESSING' });
    await downloadEvent(conn, 192, ADVERTISING_REPORT, leader, []);
    expect(q.getEventsByReportId).toHaveBeenCalledWith(conn, { reportId: 'rep-9', eventName: 'SP Targets', profileId: 'p1', rangeStart: dayAgo(4), rangeEnd: dayAgo(2) });
  });

  it('a one-day report without a range takes the old path', async () => {
    m(adv.getAdvReportStatus).mockResolvedValue({ status: 'COMPLETED', url: 'https://x' });
    m(adv.downloadAdvReport).mockResolvedValue([]);
    await downloadEvent(conn, 192, ADVERTISING_REPORT, ev(41, dayAgo(2), { report_id: 'rep-1day' }), []);
    expect(saver.saveAdvRowStream).not.toHaveBeenCalled();
    expect(q.setEventNoData).toHaveBeenCalledWith(conn, 41);
  });
});

describe('onePerReport', () => {
  it('keeps one event per multi-day report and every one-day event', () => {
    const a = ev(1, dayAgo(2), { report_id: 'r1', range_start: 'x' });
    const b = ev(2, dayAgo(3), { report_id: 'r1', range_start: 'x' });
    const c = ev(3, dayAgo(2), { report_id: 'r2' });
    const d = ev(4, dayAgo(3), { report_id: 'r2' });
    expect(onePerReport([a, b, c, d]).map((e) => e.id)).toEqual([1, 3, 4]);
  });
});

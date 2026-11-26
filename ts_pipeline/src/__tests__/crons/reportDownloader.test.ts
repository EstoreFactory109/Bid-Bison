/**
 * Wiring tests for the downloader's SP-API throttle handling
 * (crons/reportDownloader.ts). Before, ANY error in the download handler marked
 * the event FAILED, so a getReportDocument 429 (quota 1/min, burst 15) lost a
 * finished report for the day. A throttle must put the event back to PENDING
 * with its report_id, spend no retry, and stop this seller's SP downloads for
 * the tick.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRow, SpCredentials } from '../../types';

vi.mock('../../db/masterDb', () => ({ getMasterPool: vi.fn() }));
vi.mock('../../db/userDb', () => ({ connectUserDb: vi.fn() }));
vi.mock('../../db/queries', () => ({
  getUsersWithPendingReports: vi.fn(), getPhase2Events: vi.fn(), getDistinctPendingProfiles: vi.fn(),
  setEventInProgress: vi.fn(), setEventDone: vi.fn(), setEventFailed: vi.fn(), setEventPending: vi.fn(),
  setEventNoData: vi.fn(), updateMasterPendingReports: vi.fn(), getPendingCount: vi.fn(),
  deferThrottledEvent: vi.fn(), getSpCredentials: vi.fn(), getAdvCredentials: vi.fn(), logError: vi.fn(),
  requeueLostReport: vi.fn(),
}));
vi.mock('../../api/spApi', () => ({ getSpReportStatus: vi.fn(), downloadSpReport: vi.fn() }));
vi.mock('../../api/advApi', () => ({ getAdvReportStatus: vi.fn(), downloadAdvReport: vi.fn() }));
vi.mock('../../savers/advSaver', () => ({ saveAdvData: vi.fn() }));
vi.mock('../../savers/spApiSaver', () => ({ saveSpApiReport: vi.fn(), syncProductImagesAfterReport: vi.fn() }));
vi.mock('../../utils/retry', async (orig) => ({
  ...(await orig<typeof import('../../utils/retry')>()),
  sleep: vi.fn(async () => {}),
}));

import * as q from '../../db/queries';
import * as sp from '../../api/spApi';
import * as adv from '../../api/advApi';
import * as saver from '../../savers/spApiSaver';
import { connectUserDb } from '../../db/userDb';
import { getMasterPool } from '../../db/masterDb';
import { runReportDownloader } from '../../crons/reportDownloader';
import { SpRateLimitedError } from '../../utils/spRateLimiter';
import { SP_REPORT, ADVERTISING_REPORT } from '../../types';

const m = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;

const CREDS: SpCredentials = {
  id: 7, refresh_token: 'Atzr|A', client_id: 'cid', client_secret: 's',
  access_key: 'k', secret_key: 's', role_arn: '',
};

function event(id: number): EventRow {
  return {
    id, event_date: new Date('2026-10-20'), event_name: 'get_flat_file_all_orders_data_by_order_date_general',
    event_type: SP_REPORT,
    event_details: JSON.stringify({ report_name: 'get_flat_file_all_orders_data_by_order_date_general', report_id: `rep${id}` }),
    retry_count: 0, marketplace: 'UK', marketplace_id: 'A1F83G8C2ARO7P', profile_id: null, status: 1,
  };
}

function setup(events: EventRow[]) {
  m(getMasterPool).mockReturnValue({});
  m(connectUserDb).mockResolvedValue({ end: vi.fn().mockResolvedValue(undefined) });
  m(q.getUsersWithPendingReports).mockResolvedValue([{ id: 192, db_name: 'esf_db_test', pending_reports: 1 }]);
  m(q.getDistinctPendingProfiles).mockResolvedValue([]);
  m(q.getPhase2Events).mockImplementation(async (_c: unknown, type: string) => (type === SP_REPORT ? events : []));
  m(q.getSpCredentials).mockResolvedValue(CREDS);
  m(q.getPendingCount).mockResolvedValue(0);
  for (const f of [q.setEventInProgress, q.setEventFailed, q.setEventPending, q.deferThrottledEvent,
    q.updateMasterPendingReports, q.logError]) m(f).mockResolvedValue(undefined);
  m(sp.getSpReportStatus).mockResolvedValue({ processingStatus: 'DONE', reportDocumentId: 'doc' });
}

beforeEach(() => vi.clearAllMocks());

describe('downloader: a throttle is not a failure', () => {
  it('Amazon 429 on getReportDocument: deferred with report_id kept, no FAILED, next events untouched', async () => {
    setup([event(1), event(2)]);
    m(sp.downloadSpReport).mockRejectedValue(new SpRateLimitedError('getReportDocument', 'seller', 60_000, true));

    await runReportDownloader();

    expect(q.deferThrottledEvent).toHaveBeenCalledTimes(1);
    const [, id, details] = m(q.deferThrottledEvent).mock.calls[0]!;
    expect(id).toBe(1);
    expect(details).toMatchObject({ report_id: 'rep1', throttled: 1 });
    expect(q.setEventFailed).not.toHaveBeenCalled();
    expect(q.logError).not.toHaveBeenCalled();
    expect(q.setEventInProgress).toHaveBeenCalledTimes(1); // event 2 never picked up this tick
  });

  it('our own limiter: the event just goes back to PENDING', async () => {
    setup([event(1)]);
    m(sp.downloadSpReport).mockRejectedValue(new SpRateLimitedError('getReportDocument', 'seller', 40_000, false));

    await runReportDownloader();

    expect(q.setEventPending).toHaveBeenCalledWith(expect.anything(), 1);
    expect(q.deferThrottledEvent).not.toHaveBeenCalled();
    expect(q.setEventFailed).not.toHaveBeenCalled();
  });

  it('other errors still fail the event as before', async () => {
    setup([event(1)]);
    m(sp.downloadSpReport).mockRejectedValue(new Error('boom'));

    await runReportDownloader();

    expect(q.setEventFailed).toHaveBeenCalledTimes(1);
  });
});

describe('downloader: an Ads report Amazon does not have', () => {
  function advEvent(id: number): EventRow {
    return { ...event(id), event_type: ADVERTISING_REPORT, event_name: 'SP Campaigns', profile_id: 'p1',
      event_details: JSON.stringify({ campaign_type: 'SPONSORED_PRODUCTS', record_type: 'campaigns', report_id: `rep${id}` }) };
  }
  function setupAdv(events: EventRow[]) {
    setup([]);
    m(q.getPhase2Events).mockImplementation(async (_c: unknown, type: string) => (type === ADVERTISING_REPORT ? events : []));
    m(q.getAdvCredentials).mockResolvedValue({ id: 2, client_id: 'c', client_secret: 's', refresh_token: 'r', profile_id: 'p1', region: 'na' });
    m(q.requeueLostReport).mockResolvedValue(undefined);
    m(q.getDistinctPendingProfiles).mockResolvedValue(['p1']);
  }

  it('404 on the status: the report is requested again, not failed (26 Nov 2026)', async () => {
    setupAdv([advEvent(1)]);
    m(adv.getAdvReportStatus).mockRejectedValue(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }));
    await runReportDownloader();
    expect(q.requeueLostReport).toHaveBeenCalledWith(expect.anything(), 1, expect.stringContaining('404'));
    expect(q.setEventFailed).not.toHaveBeenCalled();
  });

  it('other status errors still fail the event as before', async () => {
    setupAdv([advEvent(1)]);
    m(adv.getAdvReportStatus).mockRejectedValue(Object.assign(new Error('boom'), { response: { status: 400 } }));
    await runReportDownloader();
    expect(q.requeueLostReport).not.toHaveBeenCalled();
    expect(q.setEventFailed).toHaveBeenCalledTimes(1);
  });
});

describe('downloader: catalog image sync after merchant listings', () => {
  it('runs after the event loop and before the connection is closed (not fire-and-forget)', async () => {
    const listings = {
      ...event(1),
      event_name: 'get_merchant_listings_all_data',
      event_details: JSON.stringify({ report_name: 'get_merchant_listings_all_data', report_id: 'rep1' }),
    };
    setup([listings, event(2)]);
    const order: string[] = [];
    const end = vi.fn(async () => { order.push('end'); });
    m(connectUserDb).mockResolvedValue({ end });
    m(sp.downloadSpReport).mockResolvedValue(Buffer.from('x'));
    m(saver.saveSpApiReport).mockImplementation(async (_c: unknown, _n: string, _r: unknown, id: number) => {
      order.push(`save${id}`);
      return true;
    });
    m(saver.syncProductImagesAfterReport).mockImplementation(async () => { order.push('images'); });
    m(q.setEventDone).mockResolvedValue(undefined);

    await runReportDownloader();

    expect(order).toEqual(['save1', 'save2', 'images', 'end']);
  });

  it('a failing image sync does not stop the pending count being reported', async () => {
    const listings = {
      ...event(1),
      event_name: 'get_merchant_listings_all_data',
      event_details: JSON.stringify({ report_name: 'get_merchant_listings_all_data', report_id: 'rep1' }),
    };
    setup([listings]);
    m(sp.downloadSpReport).mockResolvedValue(Buffer.from('x'));
    m(saver.saveSpApiReport).mockResolvedValue(true);
    m(saver.syncProductImagesAfterReport).mockRejectedValue(new Error('catalog down'));
    m(q.setEventDone).mockResolvedValue(undefined);

    await runReportDownloader();

    expect(q.updateMasterPendingReports).toHaveBeenCalledWith(expect.anything(), 192, 0);
  });
});

describe('downloader: one event failing to be claimed does not stop the others', () => {
  it('skips the event whose IN_PROGRESS write fails and carries on', async () => {
    setup([event(1), event(2)]);
    m(q.setEventInProgress).mockRejectedValueOnce(new Error('lock wait timeout')).mockResolvedValue(undefined);
    m(sp.downloadSpReport).mockResolvedValue(Buffer.from('x'));
    m(saver.saveSpApiReport).mockResolvedValue(true);
    m(q.setEventDone).mockResolvedValue(undefined);

    await runReportDownloader();

    expect(q.setEventDone).toHaveBeenCalledTimes(1);
    expect(q.setEventDone).toHaveBeenCalledWith(expect.anything(), 2);
    expect(q.updateMasterPendingReports).toHaveBeenCalled();
  });
});

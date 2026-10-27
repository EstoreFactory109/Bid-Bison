/**
 * Wiring tests for the requester's SP-API throttle and refusal handling
 * (crons/reportRequester.ts). The DB and Amazon layers are mocked; what is
 * pinned is what the requester does with their answers:
 *
 *  - a throttle (Amazon's 429 or our own limiter) never fails the event;
 *  - a 403 records the refusal on user_credentials.report_access_denied and
 *    fails the report's events with the [SP_ACCESS_DENIED] marker;
 *  - a refusal already recorded for the same connection is not re-sent;
 *  - a reconnect (new refresh token) re-asks Amazon, and success clears it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventRow, SpCredentials } from '../../types';

vi.mock('../../db/masterDb', () => ({ getMasterPool: vi.fn() }));
vi.mock('../../db/userDb', () => ({ connectUserDb: vi.fn() }));
vi.mock('../../db/queries', () => ({
  getUsersWithPendingReports: vi.fn(), resetStuckEvents: vi.fn(),
  getPhase1Events: vi.fn(), getDistinctPendingProfiles: vi.fn(), saveReportId: vi.fn(),
  setEventFailed: vi.fn(), setEventNoData: vi.fn(), bumpRetryKeepPending: vi.fn(),
  failPendingReportType: vi.fn(), deferThrottledEvent: vi.fn(),
  getSpReportAccess: vi.fn(), saveSpReportAccess: vi.fn(),
  updateMasterPendingReports: vi.fn(), getPendingCount: vi.fn(),
  getSpCredentials: vi.fn(), getAdvCredentials: vi.fn(), logError: vi.fn(),
}));
vi.mock('../../api/spApi', () => ({ createSpReport: vi.fn() }));
vi.mock('../../api/advApi', () => ({ createAdvReport: vi.fn(), buildAdvReportBody: vi.fn() }));
vi.mock('../../api/lwaAuth', () => ({ evictLwaToken: vi.fn() }));
vi.mock('../../utils/retry', async (orig) => ({
  ...(await orig<typeof import('../../utils/retry')>()),
  sleep: vi.fn(async () => {}),
}));

import * as q from '../../db/queries';
import * as sp from '../../api/spApi';
import { connectUserDb } from '../../db/userDb';
import { getMasterPool } from '../../db/masterDb';
import { runReportRequester } from '../../crons/reportRequester';
import { SpRateLimitedError } from '../../utils/spRateLimiter';
import { ACCESS_DENIED_NOTE_PREFIX, recordDenial, tokenFingerprint } from '../../utils/spReportAccess';
import { SP_REPORT } from '../../types';

const m = <T extends (...a: never[]) => unknown>(f: T) => f as unknown as ReturnType<typeof vi.fn>;

const UK = 'A1F83G8C2ARO7P';
const CREDS: SpCredentials = {
  id: 7, refresh_token: 'Atzr|A', client_id: 'cid', client_secret: 's',
  access_key: 'k', secret_key: 's', role_arn: '',
};

function event(id: number, name: string, date: string): EventRow {
  return {
    id, event_date: new Date(date), event_name: name, event_type: SP_REPORT,
    event_details: JSON.stringify({
      report_name: name, data_start_time: `${date}T00:00:00Z`, data_end_time: `${date}T23:59:59Z`,
    }),
    retry_count: 0, marketplace: 'UK', marketplace_id: UK, profile_id: null, status: 1,
  };
}

function setup(events: EventRow[], access: string | null = null) {
  m(getMasterPool).mockReturnValue({});
  m(connectUserDb).mockResolvedValue({ end: vi.fn().mockResolvedValue(undefined) });
  m(q.getUsersWithPendingReports).mockResolvedValue([{ id: 192, db_name: 'esf_db_test', pending_reports: 1 }]);
  m(q.resetStuckEvents).mockResolvedValue(0);
  m(q.getDistinctPendingProfiles).mockResolvedValue([]);
  m(q.getPhase1Events).mockImplementation(async (_c: unknown, type: string) => (type === SP_REPORT ? events : []));
  m(q.getSpCredentials).mockResolvedValue(CREDS);
  m(q.getSpReportAccess).mockResolvedValue(access);
  m(q.saveSpReportAccess).mockResolvedValue(true);
  m(q.failPendingReportType).mockResolvedValue(events.length);
  m(q.getPendingCount).mockResolvedValue(0);
  for (const f of [q.saveReportId, q.setEventFailed, q.bumpRetryKeepPending, q.deferThrottledEvent,
    q.updateMasterPendingReports, q.logError]) m(f).mockResolvedValue(undefined);
}

beforeEach(() => vi.clearAllMocks());

describe('SP-API throttling never fails an event', () => {
  it('Amazon 429: the event is deferred (throttled count), not failed, and the seller stops for this tick', async () => {
    setup([event(1, 'get_flat_file_all_orders_data_by_order_date_general', '2026-10-20'),
           event(2, 'get_flat_file_all_orders_data_by_order_date_general', '2026-10-19')]);
    m(sp.createSpReport).mockRejectedValue(new SpRateLimitedError('createReport', 'seller', 60_000, true));

    await runReportRequester();

    expect(sp.createSpReport).toHaveBeenCalledTimes(1);
    expect(q.deferThrottledEvent).toHaveBeenCalledTimes(1);
    const [, id, details] = m(q.deferThrottledEvent).mock.calls[0]!;
    expect(id).toBe(1);
    expect((details as { throttled: number }).throttled).toBe(1);
    expect(q.setEventFailed).not.toHaveBeenCalled();
    expect(q.bumpRetryKeepPending).not.toHaveBeenCalled();
    expect(q.logError).not.toHaveBeenCalled();
  });

  it('our own limiter: nothing is written to the event at all', async () => {
    setup([event(1, 'get_flat_file_all_orders_data_by_order_date_general', '2026-10-20')]);
    m(sp.createSpReport).mockRejectedValue(new SpRateLimitedError('createReport', 'seller', 30_000, false));

    await runReportRequester();

    expect(q.deferThrottledEvent).not.toHaveBeenCalled();
    expect(q.setEventFailed).not.toHaveBeenCalled();
    expect(q.bumpRetryKeepPending).not.toHaveBeenCalled();
  });

  it('a report type at its own limit skips only that type; other reports still go', async () => {
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20'),
           event(2, 'get_sales_and_traffic_report', '2026-10-19'),
           event(3, 'get_flat_file_all_orders_data_by_order_date_general', '2026-10-20')]);
    m(sp.createSpReport).mockImplementation(async (_c: unknown, _m: string, rt: string) => {
      if (rt === 'GET_SALES_AND_TRAFFIC_REPORT') throw new SpRateLimitedError('createReport', 'reportType', 100_000, false);
      return 'rep-orders';
    });

    await runReportRequester();

    expect(sp.createSpReport).toHaveBeenCalledTimes(2); // S&T once, then orders
    expect(q.saveReportId).toHaveBeenCalledTimes(1);
    expect(q.setEventFailed).not.toHaveBeenCalled();
  });
});

describe('SP-API 403 on a report type', () => {
  it('records the refusal on the credential and fails the events with the marker', async () => {
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20')]);
    m(sp.createSpReport).mockRejectedValue({
      response: { status: 403, data: { errors: [{ code: 'Unauthorized', message: 'Access to requested resource is denied.' }] } },
      message: 'Request failed with status code 403',
    });

    await runReportRequester();

    expect(q.saveSpReportAccess).toHaveBeenCalledTimes(1);
    const [, credId, value] = m(q.saveSpReportAccess).mock.calls[0]!;
    expect(credId).toBe(7);
    const stored = JSON.parse(value as string);
    expect(stored.GET_SALES_AND_TRAFFIC_REPORT.role).toBe('Brand Analytics');
    expect(stored.GET_SALES_AND_TRAFFIC_REPORT.status).toBe(403);
    expect(stored.GET_SALES_AND_TRAFFIC_REPORT.token_fp).toBe(tokenFingerprint(CREDS.refresh_token));

    const note = m(q.failPendingReportType).mock.calls[0]![4] as string;
    expect(note.startsWith(ACCESS_DENIED_NOTE_PREFIX)).toBe(true);
  });

  it('a refusal recorded for this connection is not re-sent before its recheck time', async () => {
    const now = Math.floor(Date.now() / 1000);
    const access = recordDenial({}, 'GET_SALES_AND_TRAFFIC_REPORT', {
      status: 403, tokenFp: tokenFingerprint(CREDS.refresh_token), nowSec: now - 3600, amazon: '{}',
    });
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20')], JSON.stringify(access));

    await runReportRequester();

    expect(sp.createSpReport).not.toHaveBeenCalled();
    const note = m(q.failPendingReportType).mock.calls[0]![4] as string;
    expect(note.startsWith(ACCESS_DENIED_NOTE_PREFIX)).toBe(true);
    expect(note).toContain('not re-sent');
    expect(q.logError).not.toHaveBeenCalled();
  });

  it('after a reconnect (new refresh token) Amazon is asked again, and success clears the flag', async () => {
    const now = Math.floor(Date.now() / 1000);
    const access = recordDenial({}, 'GET_SALES_AND_TRAFFIC_REPORT', {
      status: 403, tokenFp: tokenFingerprint('Atzr|OLD'), nowSec: now - 3600, amazon: '{}',
    });
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20')], JSON.stringify(access));
    m(sp.createSpReport).mockResolvedValue('rep-st');

    await runReportRequester();

    expect(sp.createSpReport).toHaveBeenCalledTimes(1);
    expect(q.saveReportId).toHaveBeenCalledTimes(1);
    expect(q.saveSpReportAccess).toHaveBeenCalledWith(expect.anything(), 7, null);
  });

  it('works unchanged when the column is not on the tenant yet', async () => {
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20')]);
    m(q.getSpReportAccess).mockResolvedValue(undefined); // getSpReportAccess: column missing
    m(sp.createSpReport).mockRejectedValue({ response: { status: 403, data: {} }, message: '403' });

    await runReportRequester();

    expect(q.saveSpReportAccess).not.toHaveBeenCalled();
    expect(q.failPendingReportType).toHaveBeenCalledTimes(1);
  });

  it('a 401 from the LWA token endpoint is not taken for a refused report type', async () => {
    setup([event(1, 'get_sales_and_traffic_report', '2026-10-20')]);
    m(sp.createSpReport).mockRejectedValue({
      response: { status: 401, data: { error: 'invalid_client' } },
      config: { url: 'https://api.amazon.com/auth/o2/token' },
      message: 'Request failed with status code 401',
    });

    await runReportRequester();

    expect(q.saveSpReportAccess).not.toHaveBeenCalled();
    expect(q.failPendingReportType).not.toHaveBeenCalled();
    expect(q.setEventFailed).toHaveBeenCalledTimes(1);
  });
});

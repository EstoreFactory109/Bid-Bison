/**
 * Tests for the SP-API Reports calls' throttling behaviour (api/spApi.ts +
 * utils/spRateLimiter.ts): a 429 from Amazon becomes SpRateLimitedError, and the
 * seller is then held back WITHOUT another request being sent.
 *
 * axios is mocked globally (setup.ts): `axios.post` answers the LWA token call,
 * `axios(...)` is the signed SP-API call. Each test uses its own refresh token,
 * so the module-level limiter gives it a fresh bucket.
 */

import { describe, expect, it } from 'vitest';
import { axiosMock } from '../setup';
import { createSpReport, getSpReportStatus } from '../../api/spApi';
import { SpRateLimitedError } from '../../utils/spRateLimiter';
import type { SpCredentials } from '../../types';

const UK = 'A1F83G8C2ARO7P';

function creds(tag: string): SpCredentials {
  return {
    id: 1, refresh_token: `Atzr|${tag}`, client_id: 'amzn1.application-oa2-client.test',
    client_secret: 's', access_key: 'AKIATEST', secret_key: 'secret', role_arn: '',
  };
}

function stubLwa() {
  (axiosMock.fn['post'] as unknown as { mockResolvedValue: (v: unknown) => void })
    .mockResolvedValue({ data: { access_token: 'Atza|x', expires_in: 3600 } });
}

const call = axiosMock.fn as unknown as {
  mockRejectedValueOnce: (v: unknown) => unknown;
  mockResolvedValueOnce: (v: unknown) => unknown;
  mock: { calls: unknown[][] };
};

describe('createSpReport under throttling', () => {
  it('turns Amazon\'s 429 into SpRateLimitedError (fromAmazon) and does not retry a one-minute hold', async () => {
    stubLwa();
    call.mockRejectedValueOnce({ response: { status: 429, data: { errors: [{ code: 'QuotaExceeded' }] }, headers: {} } });

    const err = await createSpReport(creds('t1'), UK, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL',
      '2026-10-20T00:00:00Z', '2026-10-20T23:59:59Z').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(SpRateLimitedError);
    expect((err as SpRateLimitedError).fromAmazon).toBe(true);
    expect((err as SpRateLimitedError).response.status).toBe(429);
    expect(call.mock.calls.length).toBe(1);
  });

  it('after a 429 the next request for that seller is held back locally, nothing sent', async () => {
    stubLwa();
    call.mockRejectedValueOnce({ response: { status: 429, data: {}, headers: {} } });
    const c = creds('t2');
    await createSpReport(c, UK, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', '2026-10-20', '2026-10-20').catch(() => {});
    const sent = call.mock.calls.length;

    const err = await createSpReport(c, UK, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', '2026-10-21', '2026-10-21')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpRateLimitedError);
    expect((err as SpRateLimitedError).fromAmazon).toBe(false);
    expect((err as SpRateLimitedError).scope).toBe('seller');
    expect(call.mock.calls.length).toBe(sent);
  });

  it('Sales and Traffic stops after 3 requests in 5 minutes, scoped to that report type only', async () => {
    stubLwa();
    const c = creds('t3');
    for (let i = 0; i < 3; i++) {
      call.mockResolvedValueOnce({ data: { reportId: `r${i}` }, headers: {} });
      await expect(createSpReport(c, UK, 'GET_SALES_AND_TRAFFIC_REPORT', '2026-10-20', '2026-10-20')).resolves.toBe(`r${i}`);
    }
    const err = await createSpReport(c, UK, 'GET_SALES_AND_TRAFFIC_REPORT', '2026-10-21', '2026-10-21').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SpRateLimitedError);
    expect((err as SpRateLimitedError).scope).toBe('reportType');

    // Another report type still goes through for the same seller.
    call.mockResolvedValueOnce({ data: { reportId: 'orders' }, headers: {} });
    await expect(createSpReport(c, UK, 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL', '2026-10-21', '2026-10-21'))
      .resolves.toBe('orders');
  });
});

describe('getSpReportStatus under throttling', () => {
  it('waits out a short 429 hold (2 req/s plan) and succeeds on the second attempt', async () => {
    stubLwa();
    call.mockRejectedValueOnce({ response: { status: 429, data: {}, headers: {} } });
    call.mockResolvedValueOnce({ data: { processingStatus: 'DONE', reportDocumentId: 'doc1' }, headers: {} });

    const res = await getSpReportStatus(creds('t4'), UK, 'rep1');
    expect(res.reportDocumentId).toBe('doc1');
    expect(call.mock.calls.length).toBe(2);
  });
});

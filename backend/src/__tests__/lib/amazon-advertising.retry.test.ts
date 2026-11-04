/**
 * Retries in the Amazon Ads client's one request path (send): 429 for every call, 5xx and
 * network errors for reads only, Retry-After, the attempt and time budgets, the 403 token
 * refresh, and that a change is NEVER sent twice when its outcome is unknown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/max-bid.repository.js', () => ({ capBidsForAmazon: vi.fn(async (_d: unknown, _m: unknown, _t: unknown, x: unknown) => x) }));

const { AmazonAdvertisingClient } = await import('../../lib/amazon-advertising.client.js');
const { amazonRetryClock, retryDecision, parseRetryAfter, isReadCall, AmazonAdsError, AMAZON_MAX_ATTEMPTS } =
  await import('../../utils/amazon-retry.util.js');

const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

let fetchMock: ReturnType<typeof vi.fn>;
let slept: number[];
let client: InstanceType<typeof AmazonAdvertisingClient>;
let refreshes: number;

beforeEach(() => {
  slept = [];
  refreshes = 0;
  amazonRetryClock.sleep = async (ms: number) => { slept.push(ms); };
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER');
  const c = client as unknown as Record<string, unknown>;
  c['getCredential'] = async () => ({ region: 'na', client_id: 'cid', profile_id: '1' });
  c['headers'] = async () => ({ Authorization: 'Bearer old', 'Content-Type': 'application/json', Accept: 'application/json' });
  c['resolveToken'] = async (_c: unknown, force?: boolean) => { if (force) refreshes++; return 'new'; };
});

afterEach(() => vi.unstubAllGlobals());

describe('retryDecision (pure)', () => {
  it('retries a 429 for a read and for a change', () => {
    expect(retryDecision({ method: 'GET', path: '/sp/x', status: 429, attempt: 1, waitedMs: 0, random: () => 0 }).retry).toBe(true);
    expect(retryDecision({ method: 'PUT', path: '/sp/keywords', status: 429, attempt: 1, waitedMs: 0, random: () => 0 }).retry).toBe(true);
  });
  it('retries a 5xx only for reads; a change gets "ambiguous"', () => {
    expect(retryDecision({ method: 'POST', path: '/sp/keywords/list', status: 503, attempt: 1, waitedMs: 0 }).retry).toBe(true);
    expect(retryDecision({ method: 'PUT', path: '/sp/keywords', status: 503, attempt: 1, waitedMs: 0 })).toEqual({ retry: false, waitMs: 0, reason: 'ambiguous' });
    expect(retryDecision({ method: 'POST', path: '/sp/campaigns', status: null, attempt: 1, waitedMs: 0 }).reason).toBe('ambiguous');
  });
  it('never retries a permanent 4xx', () => {
    for (const s of [400, 401, 404, 422]) expect(retryDecision({ method: 'GET', path: '/x', status: s, attempt: 1, waitedMs: 0 }).reason).toBe('permanent');
  });
  it('stops at the attempt limit and the time budget', () => {
    expect(retryDecision({ method: 'GET', path: '/x', status: 429, attempt: AMAZON_MAX_ATTEMPTS, waitedMs: 0 }).reason).toBe('exhausted');
    expect(retryDecision({ method: 'GET', path: '/x', status: 429, attempt: 1, retryAfter: '25', waitedMs: 15_000, random: () => 0 }).reason).toBe('budget');
  });
  it('honours Retry-After (seconds or a date), capped', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(new Date(Date.now() + 5000).toUTCString())).toBeGreaterThan(3000);
    expect(parseRetryAfter('soon')).toBeNull();
    expect(retryDecision({ method: 'GET', path: '/x', status: 429, attempt: 1, retryAfter: '3', waitedMs: 0, random: () => 0 }).waitMs).toBe(3000);
  });
  it('tells reads from changes', () => {
    expect(isReadCall('POST', '/sp/targets/list')).toBe(true);
    expect(isReadCall('POST', '/sp/targets/keywords/recommendations')).toBe(true);
    expect(isReadCall('POST', '/sp/campaigns')).toBe(false);
    // Amazon's change history is only read (outside-change detection).
    expect(isReadCall('POST', '/history')).toBe(true);
    expect(isReadCall('DELETE', '/v2/x')).toBe(false);
  });
});

describe('the client request path', () => {
  it('a throttled change is sent again after Retry-After and succeeds', async () => {
    fetchMock.mockResolvedValueOnce(res(429, {}, { 'retry-after': '2' })).mockResolvedValueOnce(res(207, { ok: 1 }));
    await expect(client.put('/sp/keywords', { keywords: [] })).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(slept[0]).toBeGreaterThanOrEqual(2000);
  });

  it('a read retries a 503, then gives up after the attempt limit', async () => {
    fetchMock.mockImplementation(async () => res(503, { e: 1 }));
    await expect(client.get('/sp/x')).rejects.toThrow(/Amazon Ads API 503/);
    expect(fetchMock).toHaveBeenCalledTimes(AMAZON_MAX_ATTEMPTS);
  });

  it('a change that gets a 5xx is NOT sent again and is marked ambiguous', async () => {
    fetchMock.mockResolvedValue(res(500, { e: 'boom' }));
    const err = (await client.put('/sp/campaigns', { campaigns: [] }).then(() => null, (e: unknown) => e)) as InstanceType<typeof AmazonAdsError>;
    expect(err).toBeInstanceOf(AmazonAdsError);
    expect(err.ambiguous).toBe(true);
    expect(err.message).toMatch(/^Amazon Ads API 500: /);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a change with no answer at all is NOT sent again and is marked ambiguous', async () => {
    fetchMock.mockRejectedValue(new TypeError('socket hang up'));
    const err = (await client.post('/sp/campaigns', {}).then(() => null, (e: unknown) => e)) as InstanceType<typeof AmazonAdsError>;
    expect(err.ambiguous).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a permanent 400 is thrown at once with the existing message', async () => {
    fetchMock.mockResolvedValue(res(400, { code: 'INVALID_ARGUMENT' }));
    await expect(client.post('/sp/campaigns', {})).rejects.toThrow('Amazon Ads API 400: {"code":"INVALID_ARGUMENT"}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(slept).toEqual([]);
  });

  it('a 403 refreshes the token once, for a change too (PUT had no refresh before)', async () => {
    fetchMock.mockResolvedValueOnce(res(403)).mockResolvedValueOnce(res(200, { ok: 1 }));
    await expect(client.put('/sp/keywords', {})).resolves.toEqual({ ok: 1 });
    expect(refreshes).toBe(1);
    expect((fetchMock.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer new' });
  });

  it('a second 403 after the refresh is final', async () => {
    fetchMock.mockResolvedValue(res(403, { m: 'no' }));
    await expect(client.get('/x')).rejects.toThrow(/Amazon Ads API 403/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(refreshes).toBe(1);
  });
});

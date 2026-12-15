/**
 * Common login (eStore Factory): a session that came from the eStore Factory cookie is renewed by exchanging it again,
 * never by signing the person out of Bid Bison; when eStore Factory has signed them out, they go to its sign-in page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { safeCookie, safeLocal } from '../../core/storage/safeStorage';
import { STORAGE_KEYS } from '../../core/storage/storageKeys';

vi.stubEnv('VITE_ESF_URL', 'https://app.esf.example');
// The API address too: a real VITE_ESF_API_URL in client/.env must not leak into these tests.
vi.stubEnv('VITE_ESF_API_URL', '');
vi.stubEnv('VITE_API_URL', 'https://api.bb.esf.example/api/v1/');

let sent: Array<Record<string, unknown>> = [];
let respondWith: (config: Record<string, unknown>) => Promise<unknown>;
axios.defaults.adapter = async (config) => {
  sent.push(config as unknown as Record<string, unknown>);
  return (await respondWith(config as unknown as Record<string, unknown>)) as never;
};

const { httpClient } = await import('../../core/api/httpClient');
const esf = await import('../../core/auth/esfSession');

const ok = (config: Record<string, unknown>) => ({ data: { data: 'payload' }, status: 200, statusText: 'OK', headers: {}, config });
const unauthorized = (config: Record<string, unknown>) => {
  throw Object.assign(new Error('Request failed with status code 401'), {
    isAxiosError: true,
    config,
    response: { status: 401, data: { message: 'Invalid or expired token' }, headers: {}, config, statusText: '' },
  });
};
const authOf = (config?: Record<string, unknown>) => {
  const headers = config?.['headers'] as { get?: (k: string) => unknown; Authorization?: unknown } | undefined;
  return typeof headers?.get === 'function' ? headers.get('Authorization') : headers?.Authorization;
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const exchanged = (token: string) => json(200, { success: true, auth_token: token, user_data: { id: 77, user_type: 3, login_source: 'esf' } });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sent = [];
  respondWith = async (config) => ok(config);
  vi.stubGlobal('location', { ...window.location, protocol: 'http:', assign: vi.fn(), replace: vi.fn() });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  safeCookie.set(STORAGE_KEYS.TOKEN, 'OLD');
  safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');
  localStorage.setItem(esf.ESF_SESSION_FLAG, '1');
});

describe('exchangeEsfSession', () => {
  it('posts to the Bid Bison exchange with credentials', async () => {
    fetchMock.mockResolvedValueOnce(exchanged('NEW'));
    const result = await esf.exchangeEsfSession();
    expect(result).toMatchObject({ ok: true, auth_token: 'NEW' });
    expect(fetchMock).toHaveBeenCalledWith('https://api.bb.esf.example/api/v1/esf/session', expect.objectContaining({ method: 'POST', credentials: 'include' }));
  });

  it('renews the eStore Factory cookie once when it has expired, then exchanges again', async () => {
    fetchMock
      .mockResolvedValueOnce(json(401, { code: 'ESF_NO_SESSION' }))
      .mockResolvedValueOnce(json(200, {}))
      .mockResolvedValueOnce(exchanged('NEW'));
    expect(await esf.exchangeEsfSession()).toMatchObject({ ok: true, auth_token: 'NEW' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://app.esf.example/auth/refresh');
  });

  it('shares one exchange between calls made together', async () => {
    fetchMock.mockResolvedValue(exchanged('NEW'));
    await Promise.all([esf.exchangeEsfSession(), esf.exchangeEsfSession(), esf.exchangeEsfSession()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('a 401 during a common-login session', () => {
  it('exchanges again, stores the new token and repeats the request once', async () => {
    fetchMock.mockResolvedValueOnce(exchanged('NEW'));
    let calls = 0;
    respondWith = async (config) => (calls++ === 0 ? unauthorized(config) : ok(config));

    const result = await httpClient.get('campaigns');

    expect(result).toEqual({ status: true, data: { data: 'payload' } });
    expect(sent).toHaveLength(2);
    expect(authOf(sent[1])).toBe('Bearer NEW');
    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('NEW');
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('goes to eStore Factory sign-in when eStore Factory has signed the person out', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { code: 'ESF_NO_SESSION' })).mockResolvedValueOnce(json(401, {}));
    respondWith = async (config) => unauthorized(config);

    await httpClient.get('campaigns');

    expect(sent).toHaveLength(1);
    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
    expect(location.assign).toHaveBeenCalledWith('https://app.esf.example/sign-in/?service=bidbison');
  });

  it('does not loop when the repeated request is refused too', async () => {
    fetchMock.mockResolvedValue(exchanged('NEW'));
    respondWith = async (config) => unauthorized(config);

    await httpClient.get('campaigns');

    expect(sent).toHaveLength(2);
    expect(location.assign).toHaveBeenCalledWith('https://app.esf.example/sign-in/?service=bidbison');
  });

  it('a Bid Bison staff session (no flag) still signs out to /sign-in', async () => {
    localStorage.removeItem(esf.ESF_SESSION_FLAG);
    respondWith = async (config) => unauthorized(config);
    await httpClient.get('campaigns');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(location.assign).toHaveBeenCalledWith('/sign-in');
  });
});

describe('signOutEverywhere', () => {
  it('signs out of eStore Factory, clears this session and goes to its sign-in page', async () => {
    fetchMock.mockResolvedValueOnce(json(200, {}));
    expect(await esf.signOutEverywhere()).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith('https://app.esf.example/auth/logout', expect.objectContaining({ method: 'POST', credentials: 'include' }));
    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
    expect(location.assign).toHaveBeenCalledWith('https://app.esf.example/sign-in/?service=bidbison');
  });

  it('is a plain local sign-out for a staff session', async () => {
    localStorage.removeItem(esf.ESF_SESSION_FLAG);
    expect(await esf.signOutEverywhere()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
  });
});

describe('old Bid Bison pages replaced by eStore Factory', () => {
  it('sends each one to its eStore Factory page', () => {
    expect(esf.esfReplacementUrl('sign-up')).toBe('https://app.esf.example/sign-up/?service=bidbison');
    expect(esf.esfReplacementUrl('forgot-password')).toBe('https://app.esf.example/forgot-password/?service=bidbison');
    expect(esf.esfReplacementUrl('reset-password')).toBe('https://app.esf.example/forgot-password/?service=bidbison');
    expect(esf.esfReplacementUrl('pricing')).toBe('https://app.esf.example/plans/bidbison/?service=bidbison');
  });

  it('redirects everyone except staff on the password pages', () => {
    for (const page of ['sign-up', 'forgot-password', 'reset-password', 'pricing'] as const) {
      expect(esf.redirectsToEsf(page, '')).toBe(true);
    }
    expect(esf.redirectsToEsf('forgot-password', '?staff=1')).toBe(false);
    expect(esf.redirectsToEsf('reset-password', '?email=a%40b.com&staff=1')).toBe(false);
    expect(esf.redirectsToEsf('sign-up', '?staff=1')).toBe(true);
    expect(esf.redirectsToEsf('pricing', '?staff=1')).toBe(true);
  });
});

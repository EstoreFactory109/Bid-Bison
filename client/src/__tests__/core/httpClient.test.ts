/**
 * Tests for core/api/httpClient — the single axios instance every request uses.
 *
 * THE FINDING THIS FILE DOCUMENTS
 * `withBearer: false` is supposed to send a request WITHOUT the auth token. It
 * sets `Authorization: undefined` in the per-request headers — but the request
 * INTERCEPTOR runs afterwards and unconditionally calls
 * `config.headers.set("Authorization", ...)` whenever a token exists. So the
 * token is put back, and `withBearer: false` does not actually strip it. Since
 * `httpClient.request` defaults `withBearer` to false, that affects the default
 * path, and `MakeApiCall` passes `false` by default too.
 *
 * Impact is low today — the token only leaks to the app's own API — but the flag
 * is dead, and any future call to a third-party origin through this instance
 * would carry the user's JWT. Pinned as current behaviour with the fix noted.
 *
 * THE TWO INTERCEPTOR SIDE EFFECTS ARE CROSS-BOUNDARY CONTRACTS
 * A 401 clears the session and hard-navigates to /sign-in; a 403 carrying
 * `code: 'AGENCY_INACTIVE'` patches localStorage and dispatches a DOM event the
 * app shell listens for. Both strings are matched exactly on the server side.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { safeCookie, safeLocal } from '../../core/storage/safeStorage';
import { STORAGE_KEYS } from '../../core/storage/storageKeys';

/**
 * HOW THIS DRIVES THE REAL INTERCEPTOR CHAIN
 * The module creates its axios instance at import time, and `axios.create()`
 * MERGES `axios.defaults` into the new instance right then — so a custom adapter
 * installed afterwards would never be used. It is therefore installed here
 * BEFORE the dynamic import below.
 *
 * Mocking the whole `axios` module instead would replace the interceptors, which
 * are the subject of most of this file. Swapping only the transport keeps the
 * request and response interceptors running exactly as in production.
 */

/** Every config the transport was asked to send, in order. */
let sent: Array<Record<string, unknown>> = [];

/** Swapped per test to control what the transport answers. */
let respondWith: (config: Record<string, unknown>) => Promise<unknown> = async (config) => ({
  data: { data: 'payload' },
  status: 200,
  statusText: 'OK',
  headers: {},
  config,
});

axios.defaults.adapter = async (config) => {
  sent.push(config as unknown as Record<string, unknown>);
  return (await respondWith(config as unknown as Record<string, unknown>)) as never;
};

const { httpClient } = await import('../../core/api/httpClient');

beforeEach(() => {
  sent = [];
  respondWith = async (config) => ({
    data: { data: 'payload' },
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
  });

  // jsdom's location is not assignable; replace it with a spy-able stand-in.
  vi.stubGlobal('location', { ...window.location, protocol: 'http:', assign: vi.fn() });
});

/** Make the adapter reject the way axios does for an HTTP error status. */
const rejectWith = (status: number, data: unknown) => {
  respondWith = async (config) => {
    const error = Object.assign(new Error(`Request failed with status code ${status}`), {
      isAxiosError: true,
      config,
      response: { status, data, headers: {}, config, statusText: '' },
    });
    throw error;
  };
};

const lastAuthHeader = () => {
  const headers = sent.at(-1)?.['headers'] as { Authorization?: unknown; get?: (k: string) => unknown };
  return typeof headers?.get === 'function' ? headers.get('Authorization') : headers?.Authorization;
};

describe('success path', () => {
  it('returns { status: true, data } with the raw response body', () => {
    return expect(httpClient.get('campaigns')).resolves.toEqual({
      status: true,
      data: { data: 'payload' },
    });
  });

  it('sends the requested method and url', async () => {
    await httpClient.post('rule-management/create', { name: 'x' });
    expect(sent.at(-1)).toMatchObject({ method: 'post', url: 'rule-management/create' });
  });

  it('threads query params through on a GET', async () => {
    await httpClient.get('campaigns', { marketplace_id: 'ATVPDKIKX0DER', page: 2 });
    expect(sent.at(-1)?.['params']).toEqual({ marketplace_id: 'ATVPDKIKX0DER', page: 2 });
  });

  it('threads the body through on post, put and delete', async () => {
    // axios runs transformRequest before the adapter, so the body arrives as a
    // JSON string — asserting the parsed form keeps the test about routing
    // rather than about axios's serialiser.
    await httpClient.post('a', { k: 1 });
    expect(JSON.parse(String(sent.at(-1)?.['data']))).toEqual({ k: 1 });

    await httpClient.put('b', { k: 2 });
    expect(sent.at(-1)).toMatchObject({ method: 'put' });
    expect(JSON.parse(String(sent.at(-1)?.['data']))).toEqual({ k: 2 });

    await httpClient.delete('c');
    expect(sent.at(-1)).toMatchObject({ method: 'delete' });
  });

  it('uses the configured base URL', async () => {
    await httpClient.get('campaigns');
    expect(sent.at(-1)?.['baseURL']).toBe('http://localhost:3000/api/v1/');
  });
});

describe('the auth interceptor', () => {
  it('attaches the bearer token when one is present', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    await httpClient.get('campaigns');
    expect(lastAuthHeader()).toBe('Bearer TKN');
  });

  it('attaches nothing when there is no token', async () => {
    await httpClient.get('campaigns');
    expect(lastAuthHeader()).toBeUndefined();
  });

  it('uses the SUB-user token for an agency acting as a client', async () => {
    // Confirms the interceptor really goes through getAuthToken rather than
    // reading the main cookie directly.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'MAIN');
    safeCookie.set(STORAGE_KEYS.SUB_USER_TOKEN, 'SUB');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '2');

    await httpClient.get('campaigns');
    expect(lastAuthHeader()).toBe('Bearer SUB');
  });

  it('re-reads the token on EVERY request, so a switch takes effect immediately', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'FIRST');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');
    await httpClient.get('a');
    expect(lastAuthHeader()).toBe('Bearer FIRST');

    safeCookie.set(STORAGE_KEYS.TOKEN, 'SECOND');
    await httpClient.get('b');
    expect(lastAuthHeader()).toBe('Bearer SECOND');
  });

  it('withBearer:false STRIPS the token, even when one exists', async () => {
    // REGRESSION GUARD. `request()` used to express this by setting
    // `Authorization: undefined` in the per-request headers — but the
    // interceptor runs AFTER that and called `headers.set(...)` unconditionally,
    // putting the token straight back. The flag was dead, so every request
    // carried the JWT including the public pre-auth ones.
    //
    // The intent is now carried on the config as `skipAuth`, which the
    // interceptor reads before deciding.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    await httpClient.request('subscription/plans', { method: 'get', withBearer: false });
    expect(lastAuthHeader()).toBeUndefined();
  });

  it('request() DEFAULTS to no bearer, which is what the legacy shim relies on', async () => {
    // `withBearer = false` is the default. The nine MakeApiCall sites that omit
    // the argument are all public endpoints — sign-up, login, send-otp,
    // reset-password, countries, subscription/plans, user-token,
    // check-migration-status — so none of them needs a token.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    await httpClient.request('sign-up', { method: 'post', data: {} });
    expect(lastAuthHeader()).toBeUndefined();
  });

  it('a logged-in user no longer leaks their JWT to a public endpoint', async () => {
    // The concrete case: someone browsing /pricing while signed in used to send
    // their bearer token to the public plans endpoint.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    await httpClient.request('subscription/plans', { method: 'get', withBearer: false });
    expect(JSON.stringify(sent.at(-1))).not.toContain('TKN');
  });

  it('withBearer:false is harmless when no token exists', async () => {
    await httpClient.request('subscription/plans', { method: 'get', withBearer: false });
    expect(lastAuthHeader()).toBeUndefined();
  });

  it('withBearer:true still attaches the token — the 219 call sites that pass it', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    await httpClient.request('campaigns', { method: 'get', withBearer: true });
    expect(lastAuthHeader()).toBe('Bearer TKN');
  });

  it('the skipAuth marker does not leak into the outgoing HTTP request', async () => {
    // It is a config-only flag for the interceptor, not something Amazon or our
    // own API should ever see as a header or body field.
    await httpClient.request('subscription/plans', { method: 'get', withBearer: false });
    expect(JSON.stringify(sent.at(-1)?.['headers'] ?? {})).not.toContain('skipAuth');
  });
});

describe('failure path', () => {
  it('resolves (never rejects) with the normalised failure', async () => {
    // The contract every caller depends on: no try/catch at the call site.
    rejectWith(404, { message: 'Campaign not found' });

    await expect(httpClient.get('campaigns/9')).resolves.toEqual({
      status: false,
      message: 'Campaign not found',
      httpStatus: 404,
    });
  });

  it('normalises a body with no message', async () => {
    rejectWith(500, {});
    await expect(httpClient.get('a')).resolves.toEqual({
      status: false,
      message: 'Something went wrong',
      httpStatus: 500,
    });
  });

  it('does not reject even on a transport error', async () => {
    respondWith = async () => {
      throw new Error('Network Error');
    };
    await expect(httpClient.get('a')).resolves.toMatchObject({
      status: false,
      message: 'Network Error',
    });
  });
});

describe('401 — automatic logout', () => {
  it('clears the session and navigates to /sign-in', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');
    rejectWith(401, { message: 'Invalid or expired token' });

    await httpClient.get('campaigns');

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBeNull();
    expect(safeLocal.get(STORAGE_KEYS.USER_TYPE)).toBeNull();
    expect(location.assign).toHaveBeenCalledWith('/sign-in');
  });

  it('does NOT log out on a 401 from a login endpoint', async () => {
    // Otherwise a wrong password would trigger a redirect loop instead of
    // showing an error on the sign-in form.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    rejectWith(401, { message: 'Invalid credentials' });

    await httpClient.post('login', { email: 'a@b.co', password: 'wrong' });

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('TKN');
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('the login exemption is a SUBSTRING match on the url', async () => {
    // `url?.includes("login")`. Any path containing "login" is exempt, which
    // covers /login and /auth/login — and also anything else that happens to
    // contain the word.
    rejectWith(401, {});
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');

    for (const url of ['login', 'auth/login', 'v1/user-login']) {
      await httpClient.post(url, {});
      expect(location.assign, url).not.toHaveBeenCalled();
    }
    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('TKN');
  });

  it('does not log out on other statuses', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');

    for (const status of [400, 403, 404, 500]) {
      rejectWith(status, {});
      await httpClient.get('a');
    }

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('TKN');
    expect(location.assign).not.toHaveBeenCalled();
  });
});

describe('403 AGENCY_INACTIVE — mid-session lockout', () => {
  const dispatched = () => {
    const listener = vi.fn();
    window.addEventListener('agency-inactive', listener);
    return { listener, off: () => window.removeEventListener('agency-inactive', listener) };
  };

  it('patches the stored user_data and dispatches the shell event', async () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42, name: 'Alice' });
    rejectWith(403, { code: 'AGENCY_INACTIVE', message: 'Please contact support.' });

    const { listener, off } = dispatched();
    try {
      await httpClient.get('campaigns');

      expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA)).toEqual({
        id: 42,
        name: 'Alice',
        agency_state: 'inactive',
      });
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('matches the code EXACTLY — the server sends this literal string', async () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    const { listener, off } = dispatched();

    try {
      // 'SUBSCRIPTION_REQUIRED' is excluded deliberately: it has its own
      // interceptor branch, covered in the section below.
      for (const code of ['agency_inactive', 'AGENCY-INACTIVE', 'AGENCY_INACTIVE ', undefined]) {
        rejectWith(403, { code });
        await httpClient.get('a');
      }
      expect(listener).not.toHaveBeenCalled();
      expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA)).toEqual({ id: 42 });
    } finally {
      off();
    }
  });

  it('does NOT clear the session — the user stays logged in, just locked out', async () => {
    // Deliberately different from the 401 path: the lockout screen needs the
    // session to render "contact support" for the right account.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    rejectWith(403, { code: 'AGENCY_INACTIVE' });

    await httpClient.get('a');

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('TKN');
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('survives malformed stored user_data without throwing', async () => {
    safeLocal.set(STORAGE_KEYS.USER_DATA, '{not json');
    rejectWith(403, { code: 'AGENCY_INACTIVE' });

    const { listener, off } = dispatched();
    try {
      await expect(httpClient.get('a')).resolves.toMatchObject({ status: false });
      // The parse failure is swallowed, and the event still fires so the shell
      // can still lock the UI.
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('fires the event even when no user_data is stored', async () => {
    rejectWith(403, { code: 'AGENCY_INACTIVE' });
    const { listener, off } = dispatched();
    try {
      await httpClient.get('a');
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('still returns a normalised failure to the caller', async () => {
    rejectWith(403, { code: 'AGENCY_INACTIVE', message: 'Please contact support.' });
    await expect(httpClient.get('a')).resolves.toEqual({
      status: false,
      message: 'Please contact support.',
      httpStatus: 403,
    });
  });

  it('does not react to AGENCY_INACTIVE on a non-403 status', async () => {
    rejectWith(500, { code: 'AGENCY_INACTIVE' });
    const { listener, off } = dispatched();
    try {
      await httpClient.get('a');
      expect(listener).not.toHaveBeenCalled();
    } finally {
      off();
    }
  });
});

describe('method helpers default to sending the bearer', () => {
  it('get, post, put and delete all default withBearer to true', async () => {
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.set(STORAGE_KEYS.USER_TYPE, '3');

    for (const call of [
      () => httpClient.get('a'),
      () => httpClient.post('a', {}),
      () => httpClient.put('a', {}),
      () => httpClient.delete('a'),
    ]) {
      await call();
      expect(lastAuthHeader()).toBe('Bearer TKN');
    }
  });
});

describe('403 SUBSCRIPTION_REQUIRED — trial lapsed mid-session', () => {
  const listenFor = (event: string) => {
    const listener = vi.fn();
    window.addEventListener(event, listener);
    return { listener, off: () => window.removeEventListener(event, listener) };
  };

  it('records the reported stripe_status and fires the shell event', async () => {
    // Without this, a tab left open past the trial end keeps working until the
    // next full reload.
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42, name: 'Alice' });
    rejectWith(403, {
      code: 'SUBSCRIPTION_REQUIRED',
      message: 'Your free trial has ended.',
      data: { stripe_status: 'paused' },
    });

    const { listener, off } = listenFor('subscription-required');
    try {
      await httpClient.get('campaigns');

      expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA)).toEqual({
        id: 42,
        name: 'Alice',
        stripe_status: 'paused',
      });
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('falls back to "inactive" when the server sends no status', async () => {
    // The stored value drives the client-side gate, so it must never be left
    // undefined — that would read as active on the next render.
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED' });

    await httpClient.get('a');
    expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA)).toEqual({ id: 42, stripe_status: 'inactive' });
  });

  it('records each real status verbatim', async () => {
    for (const stripe_status of ['paused', 'past_due', 'canceled']) {
      safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
      rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED', data: { stripe_status } });
      await httpClient.get('a');

      expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA), stripe_status).toEqual({
        id: 42,
        stripe_status,
      });
    }
  });

  it('does NOT clear the session — the user must reach the billing page', async () => {
    // The unlocked-path allowlist depends on the session surviving; clearing it
    // would bounce them to /sign-in with no way to pay.
    safeCookie.set(STORAGE_KEYS.TOKEN, 'TKN');
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED', data: { stripe_status: 'paused' } });

    await httpClient.get('a');

    expect(safeCookie.get(STORAGE_KEYS.TOKEN)).toBe('TKN');
    expect(location.assign).not.toHaveBeenCalled();
  });

  it('is a DIFFERENT event from the agency lockout', async () => {
    // Two distinct screens, so the shell must be able to tell them apart.
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    const agency = listenFor('agency-inactive');
    const subscription = listenFor('subscription-required');

    try {
      rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED', data: { stripe_status: 'paused' } });
      await httpClient.get('a');

      expect(subscription.listener).toHaveBeenCalledOnce();
      expect(agency.listener).not.toHaveBeenCalled();
    } finally {
      agency.off();
      subscription.off();
    }
  });

  it('matches the code exactly', async () => {
    safeLocal.setJson(STORAGE_KEYS.USER_DATA, { id: 42 });
    const { listener, off } = listenFor('subscription-required');

    try {
      for (const code of ['subscription_required', 'SUBSCRIPTION-REQUIRED', 'PAYMENT_REQUIRED']) {
        rejectWith(403, { code });
        await httpClient.get('a');
      }
      expect(listener).not.toHaveBeenCalled();
      expect(safeLocal.getJson(STORAGE_KEYS.USER_DATA)).toEqual({ id: 42 });
    } finally {
      off();
    }
  });

  it('survives malformed stored user_data and still fires the event', async () => {
    safeLocal.set(STORAGE_KEYS.USER_DATA, '{not json');
    rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED' });

    const { listener, off } = listenFor('subscription-required');
    try {
      await expect(httpClient.get('a')).resolves.toMatchObject({ status: false });
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      off();
    }
  });

  it('still returns a normalised failure carrying the server message', async () => {
    rejectWith(403, { code: 'SUBSCRIPTION_REQUIRED', message: 'Your free trial has ended.' });
    await expect(httpClient.get('a')).resolves.toEqual({
      status: false,
      message: 'Your free trial has ended.',
      httpStatus: 403,
    });
  });
});

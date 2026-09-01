/**
 * Tests for apis/make-api-call — the legacy compatibility shim.
 *
 * IT PINS THE DOUBLE-WRAP CONTRACT
 * The backend sends `res.json({ data })`. Axios exposes that whole body as
 * `response.data`, and `MakeApiCall` returns it as its own `data` — so a
 * call site reads `response.data.data` to reach the actual array. That
 * double-`data` is confusing enough that CLAUDE.md warns about it explicitly,
 * and it is exactly the sort of thing a well-meaning refactor "fixes" by
 * unwrapping one level, silently breaking every one of the hundreds of legacy
 * call sites at once. Hence the assertions below spell it out.
 *
 * MESSAGE LIFTING IS SHALLOW
 * On success the shim lifts `data.message` to the top level — from the OUTER
 * body only. A message nested under `data.data.message` is not lifted.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
vi.mock('../../core/api/httpClient', () => ({
  httpClient: { request: (...args: unknown[]) => request(...args) },
}));

const { MakeApiCall } = await import('../../apis/make-api-call');

beforeEach(() => {
  request.mockResolvedValue({ status: true, data: { data: [1, 2, 3] } });
});

describe('success', () => {
  it('returns status true with the FULL response body as `data`', async () => {
    // The double-wrap contract: `result.data` is the whole `{ data: [...] }`
    // body, so callers reach the array at `result.data.data`.
    const result = await MakeApiCall('campaigns');

    expect(result.status).toBe(true);
    expect(result.data).toEqual({ data: [1, 2, 3] });
    expect((result.data as { data: number[] }).data).toEqual([1, 2, 3]);
  });

  it('lifts a top-level message to the result', async () => {
    request.mockResolvedValue({ status: true, data: { data: [], message: 'Fetched' } });
    const result = await MakeApiCall('campaigns');

    expect(result.message).toBe('Fetched');
    // ...and leaves it in place on the body too, so both readings work.
    expect((result.data as { message: string }).message).toBe('Fetched');
  });

  it('does NOT lift a message nested one level deeper', async () => {
    request.mockResolvedValue({ status: true, data: { data: { message: 'inner' } } });
    expect((await MakeApiCall('a')).message).toBeUndefined();
  });

  it('leaves message undefined when the body carries none', async () => {
    const result = await MakeApiCall('campaigns');
    expect(result.message).toBeUndefined();
  });

  it('survives a null response body', async () => {
    // `(result.data as ...)?.['message']` — the optional chain is what stops a
    // 204-style empty body throwing.
    request.mockResolvedValue({ status: true, data: null });
    await expect(MakeApiCall('a')).resolves.toEqual({
      status: true,
      data: null,
      message: undefined,
    });
  });

  it('passes an array body through unchanged', async () => {
    request.mockResolvedValue({ status: true, data: [1, 2] });
    const result = await MakeApiCall('a');
    expect(result.data).toEqual([1, 2]);
    expect(result.message).toBeUndefined();
  });
});

describe('failure', () => {
  it('returns status false with the message and NO data key', async () => {
    request.mockResolvedValue({ status: false, message: 'Campaign not found' });
    const result = await MakeApiCall('campaigns/9');

    expect(result).toEqual({ status: false, message: 'Campaign not found' });
    expect('data' in result).toBe(false);
  });

  it('never rejects — callers rely on there being no try/catch needed', async () => {
    request.mockResolvedValue({ status: false, message: 'Network Error' });
    await expect(MakeApiCall('a')).resolves.toMatchObject({ status: false });
  });

  it('does not surface httpStatus, only the message', async () => {
    // A narrower shape than httpClient's. Legacy call sites branch on `status`
    // and render `message`; anything needing the code must use httpClient.
    request.mockResolvedValue({ status: false, message: 'Forbidden', httpStatus: 403 });
    const result = await MakeApiCall('a');
    expect(result).toEqual({ status: false, message: 'Forbidden' });
  });
});

describe('argument forwarding', () => {
  it('defaults to GET with a JSON content type and withBearer false', async () => {
    await MakeApiCall('campaigns');

    expect(request).toHaveBeenCalledWith('campaigns', {
      method: 'get',
      data: undefined,
      withBearer: false,
      headers: { 'Content-Type': 'application/json' },
    });
  });

  it('forwards the method verbatim', async () => {
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      await MakeApiCall('a', method);
      expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ method });
    }
  });

  it('forwards the body', async () => {
    await MakeApiCall('a', 'post', { name: 'x' });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ data: { name: 'x' } });
  });

  it('converts a null body to undefined, so axios omits it entirely', async () => {
    // `data ?? undefined`. Sending an explicit null body would make axios set a
    // Content-Length and a literal "null" payload.
    await MakeApiCall('a', 'post', null);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ data: undefined });
  });

  it('preserves a falsy-but-meaningful body', async () => {
    // `??` not `||`, so 0 and '' survive as real payloads.
    await MakeApiCall('a', 'post', 0);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ data: 0 });

    await MakeApiCall('a', 'post', '');
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ data: '' });
  });

  it('forwards withBearer', async () => {
    await MakeApiCall('a', 'get', null, true);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ withBearer: true });
  });

  it('sets a multipart content type for a form-data upload', async () => {
    await MakeApiCall('upload', 'post', new FormData(), true, true);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  });

  it('sets a JSON content type when isFormData is false', async () => {
    await MakeApiCall('a', 'post', {}, true, false);
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      headers: { 'Content-Type': 'application/json' },
    });
  });

  it('forwards the url unchanged, without adding or trimming slashes', async () => {
    for (const url of ['campaigns', '/campaigns', 'campaigns/', 'a/b/c?x=1']) {
      await MakeApiCall(url);
      expect(request.mock.calls.at(-1)?.[0]).toBe(url);
    }
  });

  it('defaults withBearer to FALSE, and that default is now load-bearing', async () => {
    // 219 of the 228 call sites pass `true` explicitly. The nine that do not are
    // all public endpoints — sign-up, login, send-otp, reset-password, countries,
    // subscription/plans, user-token, check-migration-status — so the default is
    // correct for every one of them.
    //
    // This used to be inert, because the httpClient interceptor re-added the
    // token regardless. It now genuinely suppresses the bearer, which is why the
    // nine sites were each checked before that fix landed.
    await MakeApiCall('campaigns');
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ withBearer: false });
  });
});

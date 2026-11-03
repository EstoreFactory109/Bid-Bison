import crypto from 'crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMetaPayload, sendMetaEvent } from '../../lib/meta-capi.js';

const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');

const user = {
  id: 42,
  email: ' Jane@Example.com ',
  first_name: 'Jane',
  last_name: 'Doe',
  contact_no: '+44 7700 900123',
  country: 'GB',
  fbp: 'fb.1.1.1',
  fbc: null,
  ip: '1.2.3.4',
  user_agent: 'UA',
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('buildMetaPayload', () => {
  it('hashes identifiers normalised, and passes browser ids through unhashed', () => {
    const p = buildMetaPayload({ name: 'CompleteRegistration', eventId: 'signup_42', user }, 1000) as any;
    const e = p.data[0];
    expect(e).toMatchObject({ event_name: 'CompleteRegistration', event_time: 1000, event_id: 'signup_42', action_source: 'website' });
    expect(e.user_data.em).toEqual([sha('jane@example.com')]);
    expect(e.user_data.ph).toEqual([sha('447700900123')]);
    expect(e.user_data.country).toEqual([sha('gb')]);
    expect(e.user_data.external_id).toEqual([sha('42')]);
    expect(e.user_data.fbp).toBe('fb.1.1.1');
    expect(e.user_data.fbc).toBeUndefined();
    expect(p).not.toHaveProperty('test_event_code');
  });

  it('does not send a country that is not ISO alpha-2', () => {
    const p = buildMetaPayload({ name: 'StartTrial', eventId: 'x', user: { ...user, country: '+44' } }) as any;
    expect(p.data[0].user_data.country).toBeUndefined();
  });

  it('adds the test event code only while one is configured', () => {
    vi.stubEnv('META_TEST_EVENT_CODE', 'TEST123');
    expect(buildMetaPayload({ name: 'StartTrial', eventId: 'x', user })).toHaveProperty('test_event_code', 'TEST123');
  });
});

describe('sendMetaEvent', () => {
  it('is a no-op without a token', async () => {
    vi.stubEnv('META_CAPI_TOKEN', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendMetaEvent({ name: 'StartTrial', eventId: 'x', user })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws, even when the request fails', async () => {
    vi.stubEnv('META_CAPI_TOKEN', 'tok');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    expect(await sendMetaEvent({ name: 'StartTrial', eventId: 'x', user })).toBe(false);
  });

  it('posts to the pixel events endpoint', async () => {
    vi.stubEnv('META_CAPI_TOKEN', 'tok');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendMetaEvent({ name: 'StartTrial', eventId: 'x', user })).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toContain('/1512950013707209/events?access_token=tok');
  });
});

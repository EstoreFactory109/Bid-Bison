/**
 * The Google Keyword Planner client with fetch faked: OAuth token once, the Google Ads
 * headers, one request at a time with a gap, retries only for throttling and server errors.
 */
import { describe, expect, it } from 'vitest';
import { GoogleAdsError, GoogleKeywordPlannerClient } from '../../lib/google-keyword-planner.client.js';

const cfg = { developerToken: 'dev', clientId: 'cid', clientSecret: 'sec', refreshToken: 'ref', customerId: '1234567890', loginCustomerId: '1112223333', apiVersion: 'v26' };

function fake(answers: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const http = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    const a = answers.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  const client = new GoogleKeywordPlannerClient(cfg, http, async (ms) => { sleeps.push(ms); });
  return { client, calls, sleeps };
}

describe('GoogleKeywordPlannerClient', () => {
  it('off without credentials', async () => {
    const c = new GoogleKeywordPlannerClient(null);
    expect(c.isConfigured()).toBe(false);
    await expect(c.historicalMetrics(['a'], 2840, 1000)).rejects.toThrow(/not connected/);
  });

  it('signs in once and sends the Google Ads headers and body', async () => {
    const { client, calls } = fake([{ status: 200, body: { results: [] } }, { status: 200, body: { results: [] } }]);
    await client.historicalMetrics(['soft top'], 2840, 1000);
    await client.keywordIdeas(['soft top'], 2840, 1000, 100);
    expect(calls.filter((c) => c.url.includes('oauth2'))).toHaveLength(1);
    const call = calls.find((c) => c.url.endsWith(':generateKeywordHistoricalMetrics'))!;
    expect(call.url).toBe('https://googleads.googleapis.com/v26/customers/1234567890:generateKeywordHistoricalMetrics');
    expect(call.init.headers).toMatchObject({ Authorization: 'Bearer tok', 'developer-token': 'dev', 'login-customer-id': '1112223333' });
    expect(JSON.parse(String(call.init.body))).toEqual({ keywords: ['soft top'], geoTargetConstants: ['geoTargetConstants/2840'], language: 'languageConstants/1000', keywordPlanNetwork: 'GOOGLE_SEARCH' });
    const ideas = calls.find((c) => c.url.endsWith(':generateKeywordIdeas'))!;
    expect(JSON.parse(String(ideas.init.body))).toMatchObject({ keywordSeed: { keywords: ['soft top'] }, includeAdultKeywords: false, pageSize: 100 });
  });

  it('retries throttling, then answers', async () => {
    const { client, sleeps } = fake([{ status: 429, body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'slow down' } } }, { status: 200, body: { results: [{ text: 'a' }] } }]);
    await expect(client.historicalMetrics(['a'], 2840, 1000)).resolves.toEqual({ results: [{ text: 'a' }] });
    expect(sleeps.some((ms) => ms >= 2000)).toBe(true);
  });

  it('a refused request is not retried and carries Google\'s message', async () => {
    const { client, calls } = fake([{ status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'The developer token is only approved for test accounts.' } } }]);
    const err = await client.historicalMetrics(['a'], 2840, 1000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleAdsError);
    expect((err as Error).message).toContain('PERMISSION_DENIED: The developer token is only approved for test accounts.');
    expect(calls.filter((c) => c.url.includes('googleads'))).toHaveLength(1);
  });

  it('requests wait for each other, a gap apart', async () => {
    const { client, sleeps } = fake([]);
    await Promise.all([client.historicalMetrics(['a'], 2840, 1000), client.historicalMetrics(['b'], 2840, 1000)]);
    expect(sleeps.filter((ms) => ms > 500)).toHaveLength(1);
  });
});

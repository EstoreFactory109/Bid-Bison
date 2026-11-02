/**
 * Google volumes behind the shared cache: cached keywords are not asked again, missing ones are
 * asked once and stored (a keyword Google has no figure for too), and a Google failure keeps
 * what the cache had and says unavailable.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let cached: Array<Record<string, unknown>> = [];
const writes: unknown[][] = [];
vi.mock('../../config/db.js', () => ({
  pool: {
    query: vi.fn(async (sql: string, params: unknown[]) => {
      if (/^\s*SELECT/.test(sql)) return [cached.filter((r) => (params as unknown[]).includes(r['keyword']))];
      writes.push(params); return [{ affectedRows: 1 }];
    }),
  },
}));
vi.mock('../../lib/google-keyword-planner.client.js', () => ({ googleKeywordPlanner: {} }));
const { createGoogleKeywordService } = await import('../../services/google-keyword.service.js');

const client = (over: Record<string, unknown> = {}) => ({
  isConfigured: () => true,
  historicalMetrics: vi.fn(async (kws: string[]) => ({ results: kws.filter((k) => k !== 'unknown kw').map((k) => ({ text: k, keywordMetrics: { avgMonthlySearches: '100' } })) })),
  keywordIdeas: vi.fn(async () => ({ results: [{ text: 'new idea', keywordIdeaMetrics: { avgMonthlySearches: '50' } }] })),
  ...over,
});

beforeEach(() => { cached = []; writes.length = 0; });

describe('googleKeywordService', () => {
  it('off: says not connected and asks nothing', async () => {
    const c = client({ isConfigured: () => false });
    const s = createGoogleKeywordService(c as never);
    expect(await s.volumes('ATVPDKIKX0DER', ['a'])).toEqual({ status: 'not_connected', metrics: new Map() });
    expect(c.historicalMetrics).not.toHaveBeenCalled();
    expect(s.status('NOPE')).toBe('not_connected');
  });

  it('only missing keywords are asked; all are stored, a keyword with no figure as null', async () => {
    cached = [{ keyword: 'soft top', volume: 2400, trend_pct: '12.5', competition: 'HIGH' }];
    const c = client();
    const r = await createGoogleKeywordService(c as never).volumes('ATVPDKIKX0DER', ['Soft Top', 'bimini top', 'unknown kw']);
    expect(c.historicalMetrics).toHaveBeenCalledWith(['bimini top', 'unknown kw'], 2840, 1000);
    expect(r.status).toBe('ok');
    expect(r.metrics.get('soft top')).toEqual({ volume: 2400, trend_pct: 12.5, competition: 'HIGH' });
    expect(r.metrics.get('bimini top')?.volume).toBe(100);
    expect(r.metrics.get('unknown kw')).toEqual({ volume: null, trend_pct: null, competition: null });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toEqual(expect.arrayContaining(['bimini top', 'unknown kw']));
  });

  it('a marketplace Google is not set up for is skipped', async () => {
    expect((await createGoogleKeywordService(client() as never).volumes('NOPE', ['a'])).status).toBe('not_available_here');
  });

  it('Google failing: unavailable, cached figures kept', async () => {
    cached = [{ keyword: 'soft top', volume: 2400, trend_pct: null, competition: null }];
    const c = client({ historicalMetrics: vi.fn(async () => { throw new Error('Google Ads refused (403)'); }) });
    const r = await createGoogleKeywordService(c as never).volumes('ATVPDKIKX0DER', ['soft top', 'bimini top']);
    expect(r.status).toBe('unavailable');
    expect([...r.metrics.keys()]).toEqual(['soft top']);
  });

  it('ideas are cached for a day and their volumes stored', async () => {
    const c = client();
    const s = createGoogleKeywordService(c as never);
    const a = await s.ideas('A1F83G8C2ARO7P', ['jeep top', 'Jeep Top'], 10);
    const b = await s.ideas('A1F83G8C2ARO7P', ['jeep top'], 10);
    expect(a).toEqual({ status: 'ok', ideas: [{ keyword: 'new idea', volume: 50, trend_pct: null, competition: null }] });
    expect(b.ideas).toHaveLength(1);
    expect(c.keywordIdeas).toHaveBeenCalledTimes(1);
    expect(c.keywordIdeas).toHaveBeenCalledWith(['jeep top'], 2826, 1000, 50);
    expect(writes.flat()).toContain('new idea');
  });
});

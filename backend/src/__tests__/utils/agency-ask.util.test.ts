import { describe, expect, it } from 'vitest';
import { askContext, agencyAskSystemPrompt, ASK_MAX_CLIENTS, RANK_MIN_SPEND_USD } from '../../utils/agency-ask.util.js';

const kpi = (spend: number, sales: number, orders = 1) => ({ spend, sales, orders, acos: sales > 0 ? Math.round((spend / sales) * 10000) / 100 : null });
const market = (name: string, currency: string, now: ReturnType<typeof kpi>, prior: ReturnType<typeof kpi>, attention: string[] = [], error?: string) => ({
  marketplace_id: name, marketplace: name, currency, now, prior, newest_report_day: '2026-12-15',
  attention: attention.map((text) => ({ kind: 'x', severity: 'high' as const, text })), ...(error ? { error } : {}),
});
const client = (id: number, name: string, markets: ReturnType<typeof market>[], attention = 0, error?: string) =>
  ({ client_id: id, name, email: `${name}@x.com`, autopilot_status: null, markets, attention_count: attention, ...(error ? { error } : {}) });

const overview = (clients: any[]): any => ({
  period: { from: '2026-11-15', to: '2026-12-14' }, prior_period: { from: '2026-10-15', to: '2026-11-14' },
  totals_usd: { now: kpi(1, 1), prior: kpi(1, 1) }, clients_total: clients.length, clients_needing_attention: 1, clients, generated_at: 'now',
});

describe('askContext', () => {
  const o = overview([
    client(1, 'Alpha', [market('US', 'USD', kpi(1000, 2000), kpi(800, 2000))], 0),
    client(2, 'Beta', [market('UK', 'GBP', kpi(400, 500), kpi(900, 1000), ['UK: spend down'])], 1),
    client(3, 'Tiny', [market('US', 'USD', kpi(5, 1), kpi(1, 1))], 0),
    client(4, 'Broken', [], 0, 'db down'),
  ]);
  const ctx = askContext(o, { GBP: 0.8 });

  it('works the changes out in code and converts to USD', () => {
    const beta = ctx.clients.find((c) => c.client === 'Beta')!.markets[0]!;
    expect(beta.spend_change_pct).toBeCloseTo(-55.56, 1);
    expect(beta.spend_usd).toBe(500);
    expect(beta.acos_change_points).toBeCloseTo(80 - 90, 1);
  });

  it('puts clients needing attention first and never sends an email', () => {
    expect(ctx.clients[0]!.client).toBe('Beta');
    expect(JSON.stringify(ctx)).not.toContain('@x.com');
  });

  it('ranks only marketplaces with real spend', () => {
    expect(ctx.rankings.highest_acos.map((r) => r.client)).toEqual(['Beta', 'Alpha']);
    expect(ctx.rankings.highest_acos.every((r) => r.spend_usd >= RANK_MIN_SPEND_USD)).toBe(true);
    expect(ctx.rankings.biggest_spend_drop[0]).toMatchObject({ client: 'Beta' });
    expect(ctx.rankings.biggest_spend_rise[0]).toMatchObject({ client: 'Alpha' });
    expect(ctx.rankings.top_spend[0]).toMatchObject({ client: 'Alpha', spend_usd: 1000 });
  });

  it('marks an unreadable client instead of treating it as zero', () => {
    expect(ctx.clients.find((c) => c.client === 'Broken')).toMatchObject({ read_error: true, markets: [] });
  });

  it('lists at most ASK_MAX_CLIENTS and says how many were left out', () => {
    const many = overview(Array.from({ length: ASK_MAX_CLIENTS + 5 }, (_, i) => client(i, `C${i}`, [market('US', 'USD', kpi(100 + i, 300), kpi(100, 300))])));
    const c = askContext(many, {});
    expect(c.clients_listed).toBe(ASK_MAX_CLIENTS);
    expect(c.clients_not_listed).toBe(5);
  });
});

describe('agencyAskSystemPrompt', () => {
  it('keeps the model to the data and plain text', () => {
    const p = agencyAskSystemPrompt();
    expect(p).toMatch(/only figures in the data/i);
    expect(p).toMatch(/No em dashes/);
  });
});

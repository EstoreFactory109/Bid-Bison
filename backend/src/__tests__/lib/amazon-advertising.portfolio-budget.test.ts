/**
 * Portfolio budget updates: Amazon refuses policy "dateRange" and YYYYMMDD dates (probed live,
 * Dec 2026). The client sends MONTHLY_RECURRING / DATE_RANGE / NO_CAP and YYYY-MM-DD, and reads
 * what the caller leaves out from the portfolio on Amazon.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AmazonAdvertisingClient } from '../../lib/amazon-advertising.client.js';

let client: AmazonAdvertisingClient;
let sent: any;
let live: Array<Record<string, unknown>>;

beforeEach(() => {
  client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
  sent = null;
  live = [];
  (client as any).post = vi.fn(async () => ({ portfolios: live }));
  (client as any).put = vi.fn(async (_p: string, body: any) => {
    sent = body.portfolios[0];
    return { portfolios: { success: [{ portfolioId: sent.portfolioId }], error: [] } };
  });
});

describe('updatePortfolioBudget', () => {
  it('sends a date range with the valid policy and YYYY-MM-DD dates', async () => {
    const r = await client.updatePortfolioBudget('7', { amount: 250, currencyCode: 'USD', policy: 'DATE_RANGE', startDate: '20261201', endDate: '2026-12-31' });
    expect(r.ok).toBe(true);
    expect(sent).toEqual({ portfolioId: '7', budget: { policy: 'DATE_RANGE', amount: 250, currencyCode: 'USD', startDate: '2026-12-01', endDate: '2026-12-31' } });
  });

  it('takes the policy, dates and currency Amazon holds when only the amount is given', async () => {
    live = [{ portfolioId: '7', budget: { policy: 'DATE_RANGE', amount: 100, currencyCode: 'GBP', startDate: '2026-12-01', endDate: '2026-12-31' } }];
    await client.updatePortfolioBudget('7', { amount: 150 });
    expect(sent.budget).toEqual({ policy: 'DATE_RANGE', amount: 150, currencyCode: 'GBP', startDate: '2026-12-01', endDate: '2026-12-31' });
  });

  it('treats a stored legacy "dateRange" with no dates like a date range read from Amazon', async () => {
    live = [{ portfolioId: '7', budget: { policy: 'DATE_RANGE', amount: 100, currencyCode: 'USD', startDate: '2026-12-01' } }];
    await client.updatePortfolioBudget('7', { amount: 120, currencyCode: 'USD', policy: 'dateRange' });
    expect(sent.budget).toMatchObject({ policy: 'DATE_RANGE', amount: 120, startDate: '2026-12-01' });
  });

  it('removes the cap with NO_CAP and reads nothing first', async () => {
    await client.updatePortfolioBudget('7', { policy: 'NO_CAP' });
    expect(sent).toEqual({ portfolioId: '7', budget: { policy: 'NO_CAP', amount: null, currencyCode: null, startDate: null, endDate: null } });
    expect((client as any).post).not.toHaveBeenCalled();
  });

  it('refuses in plain words, without calling Amazon, when the budget cannot be built', async () => {
    const r = await client.updatePortfolioBudget('7', { amount: 0, currencyCode: 'USD', policy: 'MONTHLY_RECURRING' });
    expect(r.ok).toBe(false);
    expect(sent).toBeNull();
  });
});

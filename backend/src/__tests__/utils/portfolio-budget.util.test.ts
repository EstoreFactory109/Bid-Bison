import { describe, expect, it } from 'vitest';
import { normalizePortfolioPolicy, portfolioBudgetBody, portfolioYmd } from '../../utils/portfolio-budget.util.js';

describe('normalizePortfolioPolicy', () => {
  it('reads the stored and legacy spellings', () => {
    expect(normalizePortfolioPolicy('dateRange')).toBe('DATE_RANGE');
    expect(normalizePortfolioPolicy('date_range')).toBe('DATE_RANGE');
    expect(normalizePortfolioPolicy('MONTHLY_RECURRING')).toBe('MONTHLY_RECURRING');
    expect(normalizePortfolioPolicy('monthly')).toBe('MONTHLY_RECURRING');
    expect(normalizePortfolioPolicy('NO_CAP')).toBe('NO_CAP');
    expect(normalizePortfolioPolicy('nonsense')).toBeUndefined();
    expect(normalizePortfolioPolicy(null)).toBeUndefined();
  });
});

describe('portfolioYmd', () => {
  it('gives YYYY-MM-DD from the forms Amazon and the database use', () => {
    expect(portfolioYmd('20261216')).toBe('2026-12-16');
    expect(portfolioYmd('2026-12-16')).toBe('2026-12-16');
    expect(portfolioYmd(new Date('2026-12-16T00:00:00Z'))).toBe('2026-12-16');
    expect(portfolioYmd('')).toBeUndefined();
    expect(portfolioYmd('soon')).toBeUndefined();
  });
});

describe('portfolioBudgetBody', () => {
  it('monthly: policy, amount, currency, no dates', () => {
    expect(portfolioBudgetBody({ amount: 500, currencyCode: 'GBP', policy: 'MONTHLY_RECURRING', startDate: '2026-12-01' }))
      .toEqual({ ok: true, budget: { policy: 'MONTHLY_RECURRING', amount: 500, currencyCode: 'GBP', startDate: null, endDate: null } });
  });

  it('date range: YYYY-MM-DD dates, never the old dateRange / YYYYMMDD', () => {
    const r = portfolioBudgetBody({ amount: 300, policy: 'dateRange', startDate: '20261201', endDate: '2026-12-31' });
    expect(r).toEqual({ ok: true, budget: { policy: 'DATE_RANGE', amount: 300, currencyCode: 'USD', startDate: '2026-12-01', endDate: '2026-12-31' } });
  });

  it('no policy given: a start date means date range, otherwise monthly', () => {
    expect((portfolioBudgetBody({ amount: 10, startDate: '2026-12-01' }) as any).budget.policy).toBe('DATE_RANGE');
    expect((portfolioBudgetBody({ amount: 10 }) as any).budget.policy).toBe('MONTHLY_RECURRING');
  });

  it('NO_CAP removes the cap and carries nothing else', () => {
    expect(portfolioBudgetBody({ policy: 'NO_CAP', amount: 99, startDate: '2026-12-01' })).toEqual({ ok: true, budget: { policy: 'NO_CAP', amount: null, currencyCode: null, startDate: null, endDate: null } });
  });

  it('says what is wrong in plain words', () => {
    expect(portfolioBudgetBody({ amount: 0, policy: 'MONTHLY_RECURRING' })).toMatchObject({ ok: false });
    expect(portfolioBudgetBody({ amount: 5, policy: 'DATE_RANGE' })).toMatchObject({ ok: false, reason: expect.stringContaining('start date') });
    expect(portfolioBudgetBody({ amount: 5, policy: 'DATE_RANGE', startDate: '2026-12-10', endDate: '2026-12-01' })).toMatchObject({ ok: false });
    expect(portfolioBudgetBody({ amount: 5, policy: 'weekly' })).toMatchObject({ ok: false, reason: expect.stringContaining('Unknown') });
  });
});

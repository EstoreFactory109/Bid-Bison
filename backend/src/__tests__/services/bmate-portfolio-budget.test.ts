import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { portfolioBudgetChange } = await import('../../services/bmate-tools.service.js');
const ctx = { userId: '1', dbName: 'd', marketplaceId: 'ATVPDKIKX0DER' };

describe('portfolioBudgetChange (change_portfolio)', () => {
  it('returns null when no budget change was asked', () => {
    expect(portfolioBudgetChange({ portfolio_id: '1', new_name: 'x' }, undefined, 'USD')).toBeNull();
  });

  it('monthly cap', () => {
    const c = portfolioBudgetChange({ monthly_budget: 500 }, undefined, 'USD')!;
    expect(c.args).toEqual({ amount: 500, policy: 'MONTHLY_RECURRING', currency_code: 'USD' });
    expect(c.line(ctx)).toContain('monthly budget');
  });

  it('date range cap needs both dates in order', () => {
    const c = portfolioBudgetChange({ date_range_budget: 300, budget_start_date: '2026-12-20', budget_end_date: '2026-12-31' }, undefined, 'USD')!;
    expect(c.args).toMatchObject({ policy: 'DATE_RANGE', amount: 300, start_date: '2026-12-20', end_date: '2026-12-31' });
    expect(() => portfolioBudgetChange({ date_range_budget: 300, budget_start_date: '2026-12-20' }, undefined, 'USD')).toThrow(/start date and an end date/);
    expect(() => portfolioBudgetChange({ date_range_budget: 300, budget_start_date: '2026-12-31', budget_end_date: '2026-12-20' }, undefined, 'USD')).toThrow(/before/);
  });

  it('removing the cap sends NO_CAP and says what it was; refuses when there is none', () => {
    const c = portfolioBudgetChange({ remove_budget: true }, { policy: 'MONTHLY_RECURRING', amount: 500 }, 'USD')!;
    expect(c.args).toEqual({ policy: 'NO_CAP' });
    expect(c.line(ctx)).toMatch(/was monthly 500/);
    expect(() => portfolioBudgetChange({ remove_budget: true }, undefined, 'USD')).toThrow(/no budget cap/);
    expect(() => portfolioBudgetChange({ remove_budget: true }, { policy: 'NO_CAP' }, 'USD')).toThrow(/no budget cap/);
  });

  it('one budget change at a time', () => {
    expect(() => portfolioBudgetChange({ monthly_budget: 5, remove_budget: true }, undefined, 'USD')).toThrow(/one budget change/);
  });
});

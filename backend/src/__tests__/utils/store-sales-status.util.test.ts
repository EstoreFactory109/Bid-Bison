import { describe, it, expect } from 'vitest';
import { storeSalesStatus } from '../../utils/store-sales-status.util.js';

const base = { rowsInPeriod: 0, accessDenied: false, failedRecent: 0, doneRecent: 0 };

describe('storeSalesStatus', () => {
  it('is available when the report holds orders for the period', () => {
    expect(storeSalesStatus({ ...base, rowsInPeriod: 3, accessDenied: true })).toEqual({ available: true });
  });

  it('is not available when Amazon refuses the orders report', () => {
    const s = storeSalesStatus({ ...base, accessDenied: true });
    expect(s.available).toBe(false);
    expect(s.reason).toMatch(/Reconnect/);
  });

  it('is not available when every recent run failed', () => {
    expect(storeSalesStatus({ ...base, failedRecent: 4 }).available).toBe(false);
  });

  it('stays a real zero when some runs finished', () => {
    expect(storeSalesStatus({ ...base, failedRecent: 1, doneRecent: 5 })).toEqual({ available: true });
  });

  it('stays a real zero with no failures and no refusal', () => {
    expect(storeSalesStatus(base)).toEqual({ available: true });
  });
});

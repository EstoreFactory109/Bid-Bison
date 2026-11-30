/** PPC audit findings (utils/ppc-audit.util.ts). */
import { describe, it, expect } from 'vitest';
import { auditFindings, acosPct, type AuditInput } from '../../utils/ppc-audit.util.js';

const base = (over: Partial<AuditInput> = {}): AuditInput => ({
  money: (n) => `$${n.toFixed(2)}`,
  now: { spend: 100, sales: 500, orders: 20 }, prior: { spend: 100, sales: 500, orders: 20 },
  storeSales: 2000, waste: null, branded: null, matchTypes: [], budgets: null, organic: null, ...over,
});

describe('auditFindings', () => {
  it('says nothing urgent for a clean account', () => {
    const f = auditFindings(base());
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: 'info', title: 'Nothing urgent found' });
  });

  it('flags a worse ACoS, high when spend also grew', () => {
    const f = auditFindings(base({ now: { spend: 200, sales: 500, orders: 20 } }));
    expect(f[0]).toMatchObject({ severity: 'high', section: 'performance' });
    expect(f[0]!.title).toContain('20%');
    const g = auditFindings(base({ now: { spend: 80, sales: 200, orders: 8 } }));
    expect(g[0]).toMatchObject({ severity: 'medium' });
  });

  it('flags heavy TACoS', () => {
    const f = auditFindings(base({ storeSales: 300 }));
    expect(f.some((x) => x.title.includes('TACoS'))).toBe(true);
  });

  it('grades wasted search-term spend by its share', () => {
    const w = (spend: number) => auditFindings(base({ waste: { spend, terms: 7, minClicks: 12, totalSearchSpend: 100 } }));
    expect(w(20)[0]).toMatchObject({ severity: 'high', section: 'waste' });
    expect(w(8)[0]).toMatchObject({ severity: 'medium', section: 'waste' });
    expect(w(2)[0]!.title).toBe('Nothing urgent found');
  });

  it('counts out-of-budget and will-run-out campaigns together', () => {
    const f = auditFindings(base({ budgets: { out: 1, will_run_out: 2, near: 1, campaigns: 20 } }));
    expect(f[0]).toMatchObject({ section: 'budgets' });
    expect(f[0]!.title).toContain('3 campaigns are');
  });

  it('flags broad or auto far worse than exact, only with real spend', () => {
    const rows = (share: number) => [
      { group: 'exact', label: 'Exact match', spend: 50, acos: 20, spend_share: 30 },
      { group: 'broad', label: 'Broad match', spend: 50, acos: 35, spend_share: share },
    ];
    expect(auditFindings(base({ matchTypes: rows(40) }))[0]).toMatchObject({ section: 'match_types' });
    expect(auditFindings(base({ matchTypes: rows(10) }))[0]!.title).toBe('Nothing urgent found');
  });

  it('reports a heavy branded share and a high paid share as information', () => {
    const f = auditFindings(base({
      branded: { brandedSpend: 60, nonBrandedSpend: 40, brandedAcos: 5, nonBrandedAcos: 30 },
      organic: { paid_share: 70, organic_sales: 150 },
    }));
    expect(f.map((x) => x.section).sort()).toEqual(['branded', 'organic']);
    expect(f.every((x) => x.severity === 'info')).toBe(true);
  });

  it('sorts the most serious first', () => {
    const f = auditFindings(base({
      organic: { paid_share: 80, organic_sales: 100 },
      waste: { spend: 30, terms: 3, minClicks: 10, totalSearchSpend: 100 },
    }));
    expect(f.map((x) => x.severity)).toEqual(['high', 'info']);
  });
});

describe('acosPct', () => {
  it('is null without sales', () => {
    expect(acosPct({ spend: 5, sales: 0, orders: 0 })).toBeNull();
    expect(acosPct({ spend: 25, sales: 100, orders: 1 })).toBe(25);
  });
});

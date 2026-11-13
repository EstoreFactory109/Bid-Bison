/**
 * The CVR metric filter is typed as a percent ("CVR > 10" means 10%), like CTR and ACoS.
 * Its HAVING expression used to be a fraction (0.12 for 12%), so "CVR > 10" never matched.
 *
 * The expressions are evaluated here against one row's sums with a tiny SQL-to-JS shim
 * (SUM, ROUND, IFNULL, NULLIF), so the test checks what MySQL would compute.
 */
import { describe, expect, it } from 'vitest';
import { buildHavingClause, havingExpression } from '../../utils/advertising-filter.util.js';

function evalHaving(expr: string, sums: Record<string, number>): number {
  const js = expr.replace(/SUM\((\w+)\)/g, (_, col: string) => {
    if (!(col in sums)) throw new Error(`no sum for ${col}`);
    return String(sums[col]);
  });
  const ROUND = (v: number | null, d: number) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);
  const IFNULL = (v: number | null, alt: number) => (v === null || !Number.isFinite(v) ? alt : v);
  const NULLIF = (v: number, other: number) => (v === other ? null : v);
  // Division by NULL is NULL in SQL; JS turns it into Infinity/NaN, which IFNULL treats as NULL.
  // eslint-disable-next-line no-new-func
  return new Function('ROUND', 'IFNULL', 'NULLIF', `return ${js};`)(ROUND, IFNULL, NULLIF) as number;
}

// 100 clicks, 12 orders: a 12% conversion rate.
const SP_ROW = { clicks: 100, purchases7d: 12, purchases14d: 12, impressions: 5000 };
const SB_SD_ROW = { clicks: 100, purchases: 12, impressions: 5000 };

describe('CVR metric filter is a percent', () => {
  it.each(['7d', '14d'] as const)('SP (%s window): a 12%% row reads 12', (w) => {
    const expr = havingExpression('CVR', 'sp', w)!;
    expect(evalHaving(expr, SP_ROW)).toBe(12);
  });

  it('SB/SD: a 12% row reads 12', () => {
    expect(evalHaving(havingExpression('CVR', 'sb_sd')!, SB_SD_ROW)).toBe(12);
  });

  it('"CVR > 10" matches a 12% row and "CVR > 15" does not', () => {
    for (const [tableType, row] of [['sp', SP_ROW], ['sb_sd', SB_SD_ROW]] as const) {
      const value = evalHaving(havingExpression('CVR', tableType)!, row);
      expect(value > 10, tableType).toBe(true);
      expect(value > 15, tableType).toBe(false);
    }
  });

  it('a row with no clicks reads 0, not an error', () => {
    expect(evalHaving(havingExpression('CVR', 'sp')!, { ...SP_ROW, clicks: 0 })).toBe(0);
    expect(evalHaving(havingExpression('CVR', 'sb_sd')!, { ...SB_SD_ROW, clicks: 0 })).toBe(0);
  });

  it('is on the same scale as CTR (both percents)', () => {
    // 5000 impressions, 100 clicks = 2% CTR.
    expect(evalHaving(havingExpression('CTR', 'sp')!, SP_ROW)).toBe(2);
  });

  it('builds a HAVING clause with the typed value as a bound parameter', () => {
    const { clause, params } = buildHavingClause([{ attribute: 'CVR', operator: '>', value: 10 }] as never, 'sp');
    expect(clause).toContain('*100');
    expect(params).toEqual([10]);
  });
});

import { describe, expect, it } from 'vitest';
import { AS_FRACTION, BARE, kpiSql, ratioSql, SB_SD_KPI } from '../../utils/kpi-sql.util.js';

describe('ratioSql', () => {
  it('defaults to a zero-safe ratio, 0 when undefined, rounded to 2', () => {
    expect(ratioSql('SUM(cost)', 'SUM(clicks)')).toBe('ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)');
  });

  it('wraps a scaled ratio in parentheses before multiplying', () => {
    expect(ratioSql('a', 'b', { scale: 100 })).toBe('ROUND(IFNULL((a/NULLIF(b,0))*100,0),2)');
  });

  it('can leave the result NULL, round differently, or not round', () => {
    expect(ratioSql('a', 'b', { ifNull: null, round: 4 })).toBe('ROUND(a/NULLIF(b,0),4)');
    expect(ratioSql('a', 'b', { scale: 100, ...BARE })).toBe('(a/NULLIF(b,0))*100');
  });
});

describe('kpiSql', () => {
  const sp = kpiSql({ sales: 'sales7d', orders: 'purchases7d' });

  it('builds each metric from summed columns', () => {
    expect(sp.acos()).toBe('ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2)');
    expect(sp.roas()).toBe('ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2)');
    expect(sp.roasPercent()).toBe('ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(cost),0))*100,0),2)');
    expect(sp.cpc()).toBe('ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)');
    expect(sp.ctr()).toBe('ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2)');
    expect(sp.cvr()).toBe('ROUND(IFNULL((SUM(purchases7d)/NULLIF(SUM(clicks),0))*100,0),2)');
    expect(sp.cpm()).toBe('ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2)');
    expect(sp.spm()).toBe('ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(impressions),0))*1000,0),2)');
    expect(sp.spc()).toBe('ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(clicks),0),0),2)');
    expect(sp.cpo()).toBe('ROUND(IFNULL(SUM(cost)/NULLIF(SUM(purchases7d),0),0),2)');
  });

  it('AS_FRACTION drops the percent scale', () => {
    expect(SB_SD_KPI.ctr(AS_FRACTION)).toBe('ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2)');
  });

  it('qualifies columns with an alias, and skips SUM for pre-aggregated rows', () => {
    expect(kpiSql({ alias: 'sp', sales: 'sales7d' }).acos()).toBe('ROUND(IFNULL((SUM(sp.cost)/NULLIF(SUM(sp.sales7d),0))*100,0),2)');
    expect(kpiSql({ alias: 'x', cost: 'spend', sales: 'sales', sum: false }).roas())
      .toBe('ROUND(IFNULL(x.sales/NULLIF(x.spend,0),0),2)');
  });

  it('refuses CVR and CPO without an orders column', () => {
    const noOrders = kpiSql({ sales: 'sales' });
    expect(() => noOrders.cvr()).toThrow(/orders/);
    expect(() => noOrders.cpo()).toThrow(/orders/);
  });
});

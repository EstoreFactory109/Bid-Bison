import { describe, expect, it } from 'vitest';
import { loadDailyUnitsByAsin } from '../../repositories/inventory.repository.js';

/** A pool that answers by the table the SQL reads. */
function pool(latestSalesTraffic: string, salesTrafficRows: unknown[], orderRows: unknown[]) {
  const queries: string[] = [];
  return {
    queries,
    query: async (sql: string) => {
      queries.push(sql);
      if (/MAX\(date\) AS latest FROM fba_sales_and_traffic_report/.test(sql)) return [[{ latest: latestSalesTraffic }], null];
      if (/FROM fba_sales_and_traffic_report/.test(sql)) return [salesTrafficRows, null];
      if (/MAX\(purchase_date_n\)/.test(sql)) return [[{ latest: '2026-10-26' }], null];
      if (/FROM order_report_data/.test(sql)) return [orderRows, null];
      return [[], null];
    },
  };
}

describe('loadDailyUnitsByAsin with a stale sales & traffic report', () => {
  const st = [{ child_asin: 'B0A', parent_asin: '', d: '2026-10-01', units: 9 }];
  const orders = [{ asin: 'B0A', d: '2026-10-25', units: 4 }];

  it('uses the orders report when sales & traffic stopped arriving', async () => {
    const p = pool('2026-10-01', st, orders);
    const r = await loadDailyUnitsByAsin(p as never, 'A1F83G8C2ARO7P', ['B0A'], '2026-09-27', '2026-10-26');
    expect(r.sources.get('B0A')).toBe('orders report');
    expect(r.units.get('B0A')).toEqual([{ date: '2026-10-25', units: 4 }]);
    expect(r.diagnostics.latestDate).toBe('2026-10-01');
  });

  it('keeps sales & traffic when it is current', async () => {
    const p = pool('2026-10-25', [{ ...st[0], d: '2026-10-25' }], orders);
    const r = await loadDailyUnitsByAsin(p as never, 'A1F83G8C2ARO7P', ['B0A'], '2026-09-27', '2026-10-26');
    expect(r.sources.get('B0A')).toBe('sales & traffic report');
  });
});

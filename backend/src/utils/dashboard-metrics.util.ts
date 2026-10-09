import { computeChangePercentage } from './time-series.util.js';
import type { KpiValue, PerformanceMetricsData } from '../types/advertising.types.js';

export { computeChangePercentage };

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function kpiDelta(current: number, prev: number): KpiValue {
  return { current, prev, change_percentage: computeChangePercentage(current, prev) };
}

function sumCol(rows: Record<string, unknown>[], key: string): number {
  return rows.reduce((acc, r) => acc + Number(r[key] ?? 0), 0);
}

// Build performance metrics KPI delta pairs from aggregated current/prev rows.
// currentRows and prevRows are pre-grouped-by-date arrays (one row per date per ad-type),
// each row already having spend, sales, unit_ordered, clicks, impressions. Rows also
// carry per-row CVR/CPC/SPC/CTR, but those are ignored here: ratios are recomputed
// from the period totals.
export function buildPerformanceMetrics(
  currentRows: Record<string, unknown>[],
  prevRows: Record<string, unknown>[],
  currentOrderSales: number,
  prevOrderSales: number,
): PerformanceMetricsData {
  const spends = r2(sumCol(currentRows, 'spend'));
  const sales  = r2(sumCol(currentRows, 'sales'));

  // Total sales IS order sales. It used to be `sales + orderSales`, which counted
  // every ad-driven sale twice: order_report_data is the all-orders flat file, so
  // it already contains the orders the ads produced. The relationship the rest of
  // the codebase encodes is
  //
  //     order sales = ad sales + organic sales
  //
  // (see advertising.repository.ts, which derives organic_sales as
  // total_ordered_sales - SUM(sales14d) and computes TACoS over
  // total_ordered_sales alone). Adding the two inflated the denominator and made
  // TACoS read far lower than it is — the more ad-driven an account, the bigger
  // the understatement.
  const totalSales = r2(currentOrderSales);
  const clicks     = sumCol(currentRows, 'clicks');
  const orders     = sumCol(currentRows, 'unit_ordered');

  const prevSpends     = r2(sumCol(prevRows, 'spend'));
  const prevSales      = r2(sumCol(prevRows, 'sales'));
  const prevTotalSales = r2(prevOrderSales);
  const prevClicks     = sumCol(prevRows, 'clicks');
  const prevOrders     = sumCol(prevRows, 'unit_ordered');

  const acos      = sales > 0      ? r2((spends / sales) * 100)        : 0;
  const prevAcos  = prevSales > 0  ? r2((prevSpends / prevSales) * 100) : 0;
  const roas      = spends > 0     ? r2(sales / spends)                 : 0;
  const prevRoas  = prevSpends > 0 ? r2(prevSales / prevSpends)         : 0;
  const tacos     = totalSales > 0     ? r2((spends / totalSales) * 100)         : 0;
  const prevTacos = prevTotalSales > 0 ? r2((prevSpends / prevTotalSales) * 100) : 0;

  // Ratios are computed from period totals (sum numerator / sum denominator).
  // The legacy PHP port summed the per-date-row CVR/CPC/SPC/CTR columns, which
  // grows with the number of days × ad types in the range (e.g. a 30-day CPC of
  // $27 when the real CPC is $0.43). Never sum or average per-row ratios.
  const impressions     = sumCol(currentRows, 'impressions');
  const prevImpressions = sumCol(prevRows, 'impressions');
  const rawSpend        = sumCol(currentRows, 'spend');
  const rawSales        = sumCol(currentRows, 'sales');
  const prevRawSpend    = sumCol(prevRows, 'spend');
  const prevRawSales    = sumCol(prevRows, 'sales');

  const cvr     = clicks > 0          ? r2((orders / clicks) * 100)              : 0;
  const cpc     = clicks > 0          ? r2(rawSpend / clicks)                    : 0;
  const spc     = clicks > 0          ? r2(rawSales / clicks)                    : 0;
  const ctr     = impressions > 0     ? r2((clicks / impressions) * 100)         : 0;
  const prevCvr = prevClicks > 0      ? r2((prevOrders / prevClicks) * 100)      : 0;
  const prevCpc = prevClicks > 0      ? r2(prevRawSpend / prevClicks)            : 0;
  const prevSpc = prevClicks > 0      ? r2(prevRawSales / prevClicks)            : 0;
  const prevCtr = prevImpressions > 0 ? r2((prevClicks / prevImpressions) * 100) : 0;

  return {
    spend:       kpiDelta(spends,     prevSpends),
    sales:       kpiDelta(sales,      prevSales),
    total_sales: kpiDelta(totalSales, prevTotalSales),
    acos:        kpiDelta(acos,       prevAcos),
    roas:        kpiDelta(roas,       prevRoas),
    tacos:       kpiDelta(tacos,      prevTacos),
    clicks:      kpiDelta(clicks,     prevClicks),
    orders:      kpiDelta(orders,     prevOrders),
    cvr:         kpiDelta(cvr,        prevCvr),
    cpc:         kpiDelta(cpc,        prevCpc),
    spc:         kpiDelta(spc,        prevSpc),
    ctr:         kpiDelta(ctr,        prevCtr),
  };
}

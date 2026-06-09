import type { MatchTypePerformance } from '../types/advertising.types.js';

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function normalizeMatchTypeLabel(raw: string): string {
  const upper = (raw ?? '').toUpperCase();
  if (upper === 'TARGETING_EXPRESSION') return 'PAT';
  if (upper === 'TARGETING_EXPRESSION_PREDEFINED') return 'Auto';
  const s = raw ?? '';
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export function aggregateRowsByKey(
  rows: Record<string, unknown>[],
  groupKey: string,
  sumKeys: string[],
): Map<string, Record<string, number>> {
  const result = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const key = String(row[groupKey] ?? '');
    if (!result.has(key)) {
      result.set(key, Object.fromEntries(sumKeys.map(k => [k, 0])));
    }
    const agg = result.get(key)!;
    for (const k of sumKeys) {
      agg[k] = r2((agg[k] ?? 0) + Number(row[k] ?? 0));
    }
  }
  return result;
}

export function buildMatchTypeBlock(rows: Record<string, unknown>[]): MatchTypePerformance {
  const byMatchType = aggregateRowsByKey(
    rows, 'match_type', ['spend', 'sales', 'ACoS_percentage', 'ROAS'],
  );

  const total_ad_spends: Record<string, number> = {};
  const total_ad_sales: Record<string, number> = {};
  const total_acos: Record<string, number> = {};
  const total_roas: Record<string, number> = {};
  const total_sales: Record<string, number> = {};

  for (const [rawType, agg] of byMatchType) {
    const label = normalizeMatchTypeLabel(rawType);
    total_ad_spends[label] = r2(agg['spend'] ?? 0);
    total_ad_sales[label]  = r2(agg['sales'] ?? 0);
    total_acos[label]      = r2(agg['ACoS_percentage'] ?? 0);
    total_roas[label]      = r2(agg['ROAS'] ?? 0);
    total_sales[label]     = r2(agg['sales'] ?? 0);
  }

  const allSpends = Object.values(total_ad_spends).reduce((a, b) => a + b, 0);
  const allSales  = Object.values(total_ad_sales).reduce((a, b) => a + b, 0);
  const allAcos   = allSales > 0  ? r2((allSpends / allSales) * 100) : 0;
  const allRoas   = allSpends > 0 ? r2(allSales / allSpends) : 0;
  const allTotSales = Object.values(total_sales).reduce((a, b) => a + b, 0);

  return {
    total_ad_spends,
    total_ad_sales,
    total_acos,
    total_roas,
    total_sales,
    all_performance_total: {
      all_ad_spends_total: r2(allSpends),
      all_ad_sales_total:  r2(allSales),
      all_ad_acos_total:   allAcos,
      all_ad_roas_total:   allRoas,
      all_sales_total:     r2(allTotSales),
    },
  };
}

// Merge SP/SB/SD/ST rows that share the same report_date into one row per date.
export function mergeGraphDataByDate(
  rows: Record<string, unknown>[],
): Record<string, unknown>[] {
  // Only sum raw metrics; CPO/CPC/ROAS/ACoS are recalculated after merging to avoid
  // incorrect results when averaging ratios across ad types (e.g. SUM(ROAS) is meaningless).
  const sumKeys = ['impressions', 'clicks', 'unit_ordered', 'sales', 'spend'];
  const byDate = new Map<string, Record<string, unknown>>();

  for (const row of rows) {
    const d = String(row['report_date'] ?? '');
    if (!byDate.has(d)) {
      byDate.set(d, { report_date: d, ...Object.fromEntries(sumKeys.map(k => [k, 0])) });
    }
    const entry = byDate.get(d)!;
    for (const k of sumKeys) {
      (entry[k] as number) = r2(((entry[k] as number) ?? 0) + Number(row[k] ?? 0));
    }
  }

  return Array.from(byDate.values())
    .sort((a, b) => String(a['report_date']).localeCompare(String(b['report_date'])))
    .map(entry => {
      const spend       = Number(entry['spend'] ?? 0);
      const sales       = Number(entry['sales'] ?? 0);
      const clicks      = Number(entry['clicks'] ?? 0);
      const unitOrdered = Number(entry['unit_ordered'] ?? 0);
      return {
        ...entry,
        CPO:             unitOrdered > 0 ? r2(spend / unitOrdered) : 0,
        CPC:             clicks > 0      ? r2(spend / clicks)      : 0,
        ROAS:            spend > 0       ? r2(sales / spend)       : 0,
        ACoS:            sales > 0       ? r2(spend / sales)       : 0,
        ACoS_percentage: sales > 0       ? r2((spend / sales) * 100) : 0,
      };
    });
}

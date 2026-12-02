import type { MatchTypePerformance } from '../types/advertising.types.js';
import { round2 as r2 } from './number.util.js';

// Ad types that come in as one row each (SB/SD from their campaign reports): shown as the
// ad type's own short name, upper case.
const AD_TYPE_LABELS = new Set(['SB', 'SD', 'ST']);

export function normalizeMatchTypeLabel(raw: string): string {
  const upper = (raw ?? '').toUpperCase();
  if (upper === 'TARGETING_EXPRESSION') return 'PAT';
  if (upper === 'TARGETING_EXPRESSION_PREDEFINED') return 'Auto';
  if (AD_TYPE_LABELS.has(upper)) return upper;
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

/** ACoS (%) and RoAS from summed spend and sales; 0 when the divisor is 0. */
function ratiosOf(spend: number, sales: number): { acos: number; roas: number } {
  return {
    acos: sales > 0 ? r2((spend / sales) * 100) : 0,
    roas: spend > 0 ? r2(sales / spend) : 0,
  };
}

/**
 * The Dashboard targeting cards: spend, sales, ACoS and RoAS per row (SP match types, SB, SD,
 * ST) and the totals. Every row's ACoS / RoAS is worked out from its own summed spend and sales
 * (two raw values with one label, e.g. ST's and SP's product targets, used to ADD their ratios),
 * and the rows add up to the totals.
 */
export function buildMatchTypeBlock(rows: Record<string, unknown>[]): MatchTypePerformance {
  const byLabel = new Map<string, { spend: number; sales: number }>();
  for (const [rawType, agg] of aggregateRowsByKey(rows, 'match_type', ['spend', 'sales'])) {
    const label = normalizeMatchTypeLabel(rawType);
    const cur = byLabel.get(label) ?? { spend: 0, sales: 0 };
    byLabel.set(label, { spend: r2(cur.spend + (agg['spend'] ?? 0)), sales: r2(cur.sales + (agg['sales'] ?? 0)) });
  }

  const total_ad_spends: Record<string, number> = {};
  const total_ad_sales: Record<string, number> = {};
  const total_acos: Record<string, number> = {};
  const total_roas: Record<string, number> = {};
  const total_sales: Record<string, number> = {};

  for (const [label, { spend, sales }] of byLabel) {
    const { acos, roas } = ratiosOf(spend, sales);
    total_ad_spends[label] = spend;
    total_ad_sales[label]  = sales;
    total_acos[label]      = acos;
    total_roas[label]      = roas;
    total_sales[label]     = sales;
  }

  const allSpends = Object.values(total_ad_spends).reduce((a, b) => a + b, 0);
  const allSales  = Object.values(total_ad_sales).reduce((a, b) => a + b, 0);
  const all = ratiosOf(allSpends, allSales);

  return {
    total_ad_spends,
    total_ad_sales,
    total_acos,
    total_roas,
    total_sales,
    all_performance_total: {
      all_ad_spends_total: r2(allSpends),
      all_ad_sales_total:  r2(allSales),
      all_ad_acos_total:   all.acos,
      all_ad_roas_total:   all.roas,
      all_sales_total:     r2(allSales),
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

import type { MetricFilter } from '../types/advertising.types.js';

const VALID_OPERATORS = new Set(['=', '!=', '<', '>', '<=', '>=']);

// SP uses sales7d / purchases7d in derived metrics
const SP_HAVING_MAP: Record<string, string> = {
  impressions: 'SUM(impressions)',
  clicks: 'SUM(clicks)',
  spend: 'ROUND(SUM(cost),2)',
  spends: 'ROUND(SUM(cost),2)',
  sales7d: 'ROUND(SUM(sales7d),2)',
  // Aliases emitted by the Keyword Harvesting filter drawer (metrics_filter attribute keys):
  // "Total Sales" = sales, "Orders" = unit_ordered, "Total ACOS" = total_acos.
  sales: 'ROUND(SUM(sales7d),2)',
  orders: 'SUM(purchases7d)',
  unit_ordered: 'SUM(purchases7d)',
  total_acos: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2)',
  sales14d: 'ROUND(SUM(sales14d),2)',
  ACoS: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2)',
  RoAS: 'ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2)',
  RoAS_per: 'ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(cost),0))*100,0),2)',
  CPC: 'ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)',
  CPM: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2)',
  SPM: 'ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(impressions),0))*1000,0),2)',
  CTR: 'ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2)',
  SPC: 'ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(clicks),0),0),2)',
  CVR: 'ROUND(IFNULL(SUM(purchases7d)/NULLIF(SUM(clicks),0),0),2)',
};

// SB / SD use sales / purchases columns (no period suffix)
const SB_SD_HAVING_MAP: Record<string, string> = {
  ...SP_HAVING_MAP,
  ACoS: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2)',
  RoAS: 'ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2)',
  RoAS_per: 'ROUND(IFNULL((SUM(sales)/NULLIF(SUM(cost),0))*100,0),2)',
  SPM: 'ROUND(IFNULL((SUM(sales)/NULLIF(SUM(impressions),0))*1000,0),2)',
  SPC: 'ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2)',
  CVR: 'ROUND(IFNULL(SUM(purchases)/NULLIF(SUM(clicks),0),0),2)',
};

export function buildHavingClause(
  filters: MetricFilter[],
  tableType: 'sp' | 'sb_sd' = 'sp',
): { clause: string; params: number[] } {
  if (!filters.length) return { clause: '', params: [] };

  const map = tableType === 'sp' ? SP_HAVING_MAP : SB_SD_HAVING_MAP;
  const conditions: string[] = [];
  const params: number[] = [];

  for (const f of filters) {
    const expr = map[f.attribute];
    if (!expr) continue;
    // The UI filter drawer sends '==' for equality; normalize to SQL '='.
    const op = String(f.operator) === '==' ? '=' : String(f.operator);
    if (!VALID_OPERATORS.has(op)) continue;
    conditions.push(`${expr} ${op} ?`);
    params.push(Number(f.value));
  }

  if (!conditions.length) return { clause: '', params: [] };
  return { clause: 'HAVING ' + conditions.join(' AND '), params };
}

export function parseMetricFilters(raw: MetricFilter[] | string | undefined): MetricFilter[] {
  if (!raw) return [];
  if (typeof raw === 'string') {
    try { return JSON.parse(raw) as MetricFilter[]; } catch { return []; }
  }
  return raw;
}

export function applyMetricFiltersInMemory<T extends Record<string, unknown>>(
  rows: T[],
  filters: MetricFilter[],
): T[] {
  if (!filters.length) return rows;
  return rows.filter(row =>
    filters.every(f => {
      const val = Number(row[f.attribute] ?? 0);
      const threshold = Number(f.value);
      switch (f.operator) {
        case '=':  return val === threshold;
        case '!=': return val !== threshold;
        case '<':  return val < threshold;
        case '>':  return val > threshold;
        case '<=': return val <= threshold;
        case '>=': return val >= threshold;
        default:   return true;
      }
    }),
  );
}

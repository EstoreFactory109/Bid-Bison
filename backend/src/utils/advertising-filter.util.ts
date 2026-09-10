import type { MetricFilter } from '../types/advertising.types.js';

const VALID_OPERATORS = new Set(['=', '!=', '<', '>', '<=', '>=']);

/**
 * ATTRIBUTION — why Sponsored Products metrics read sales14d, not sales7d.
 *
 * Amazon attributes a conversion to a click for 14 days, and the 14-day columns
 * are what its own console shows by default. The 7-day columns are a strictly
 * smaller subset: on a live account with the reports fully re-synced, sales14d
 * came to $1,581.90 against sales7d's $1,536.92 over one month, and Amazon's own
 * figure sat with the 14-day number. Reading the 7-day column understated ad
 * sales, overstated ACoS, and understated ROAS everywhere in the product.
 *
 * (For a long time the two columns were IDENTICAL in our data, which hid this
 * completely — the seeder stopped refreshing each report date 7 days after the
 * fact, so Amazon had never had more than 7 days of attribution to report into
 * either column. See ATTRIBUTION_WINDOW_DAYS in event-seeder.service.ts.)
 *
 * The `7d` names that remain are SELECT aliases and filter keys, not sources:
 * the client sends `sales7d` as a filter/sort key and renders `dataIndex:
 * "sales7d"`, so the wire contract keeps its name while the value behind it is
 * the complete one. Renaming those is a client change, not a data change.
 *
 * The one place 7d columns are still WRITTEN as themselves is the
 * all_targeting_list / all_search_term_list upserts in targeting-sync, which
 * copy each Amazon column into its own column and must keep doing so.
 */
const SP_HAVING_MAP: Record<string, string> = {
  impressions: 'SUM(impressions)',
  clicks: 'SUM(clicks)',
  spend: 'ROUND(SUM(cost),2)',
  spends: 'ROUND(SUM(cost),2)',
  sales7d: 'ROUND(SUM(sales14d),2)',
  // Aliases emitted by the Keyword Harvesting filter drawer (metrics_filter attribute keys):
  // "Total Sales" = sales, "Orders" = unit_ordered, "Total ACOS" = total_acos.
  sales: 'ROUND(SUM(sales14d),2)',
  orders: 'SUM(purchases14d)',
  unit_ordered: 'SUM(purchases14d)',
  total_acos: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales14d),0))*100,0),2)',
  sales14d: 'ROUND(SUM(sales14d),2)',
  ACoS: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales14d),0))*100,0),2)',
  RoAS: 'ROUND(IFNULL(SUM(sales14d)/NULLIF(SUM(cost),0),0),2)',
  RoAS_per: 'ROUND(IFNULL((SUM(sales14d)/NULLIF(SUM(cost),0))*100,0),2)',
  CPC: 'ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)',
  CPM: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2)',
  SPM: 'ROUND(IFNULL((SUM(sales14d)/NULLIF(SUM(impressions),0))*1000,0),2)',
  CTR: 'ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2)',
  SPC: 'ROUND(IFNULL(SUM(sales14d)/NULLIF(SUM(clicks),0),0),2)',
  CVR: 'ROUND(IFNULL(SUM(purchases14d)/NULLIF(SUM(clicks),0),0),2)',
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

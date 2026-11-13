import type { MetricFilter } from '../types/advertising.types.js';
import {
  DEFAULT_ATTRIBUTION_WINDOW,
  parseAttributionWindow,
  spCols,
  type AttributionWindow,
  type SpAttributionColumns,
} from './attribution-window.util.js';

const VALID_OPERATORS = new Set(['=', '!=', '<', '>', '<=', '>=']);

/**
 * ATTRIBUTION — why Sponsored Products metrics default to sales7d / purchases7d.
 *
 * The Amazon Ads console reports Sponsored Products sales and orders for sellers
 * on a 7-day click-attribution window (sales7d / purchases7d); only Sponsored
 * Brands and Sponsored Display use 14 days, and their reports carry a single
 * `sales` / `purchases` figure that is already on the console's window.
 *
 * Measured on a live seller account (Sep 2026, QA against the console): with SP
 * on the 14-day columns, SP spend matched Amazon to the cent ($710.45) while SP
 * sales read $4,969.42 against Amazon's $4,494.06 (+10.6%), and one campaign
 * read +13%; SB and SD matched exactly. The 14-day columns add every conversion
 * Amazon attributed on days 8-14, which the console does not count for SP.
 * (A previous change had moved SP to 14 days on the strength of one account's
 * comparison; Amazon reports VENDOR accounts on 14 days, which would explain it.
 * Vendor accounts are not detected; instead the seller can switch every report to
 * 14-day with the "Attribution" toggle — see utils/attribution-window.util.)
 *
 * The report-refresh window (ATTRIBUTION_WINDOW_DAYS in event-seeder.service.ts)
 * stays at 15 days: it keeps both columns settling and costs nothing here.
 *
 * Output keys named `sales14d` / `purchases14d` that remain in the
 * repositories are wire names the client renders (`dataIndex: "sales14d"`),
 * not sources: SP, SB and SD rows share that one key. The raw 7d and 14d columns
 * are still stored separately everywhere, so this decision can be re-checked.
 */
function buildSpHavingMap({ sales, orders }: SpAttributionColumns): Record<string, string> {
  return {
    impressions: 'SUM(impressions)',
    clicks: 'SUM(clicks)',
    spend: 'ROUND(SUM(cost),2)',
    spends: 'ROUND(SUM(cost),2)',
    sales7d: `ROUND(SUM(${sales}),2)`,
    // Aliases emitted by the Keyword Harvesting filter drawer (metrics_filter attribute keys):
    // "Total Sales" = sales, "Orders" = unit_ordered, "Total ACOS" = total_acos.
    sales: `ROUND(SUM(${sales}),2)`,
    orders: `SUM(${orders})`,
    unit_ordered: `SUM(${orders})`,
    total_acos: `ROUND(IFNULL((SUM(cost)/NULLIF(SUM(${sales}),0))*100,0),2)`,
    sales14d: `ROUND(SUM(${sales}),2)`,
    ACoS: `ROUND(IFNULL((SUM(cost)/NULLIF(SUM(${sales}),0))*100,0),2)`,
    RoAS: `ROUND(IFNULL(SUM(${sales})/NULLIF(SUM(cost),0),0),2)`,
    RoAS_per: `ROUND(IFNULL((SUM(${sales})/NULLIF(SUM(cost),0))*100,0),2)`,
    CPC: 'ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2)',
    CPM: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2)',
    SPM: `ROUND(IFNULL((SUM(${sales})/NULLIF(SUM(impressions),0))*1000,0),2)`,
    CTR: 'ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2)',
    SPC: `ROUND(IFNULL(SUM(${sales})/NULLIF(SUM(clicks),0),0),2)`,
    // Percent, like CTR and ACoS: the filter UIs label CVR as a percent and users type
    // "CVR > 10" for 10%. A fraction here (0.12) never matched any typed value.
    CVR: `ROUND(IFNULL((SUM(${orders})/NULLIF(SUM(clicks),0))*100,0),2)`,
  };
}

/**
 * Sponsored Products HAVING expressions per attribution window. Both filter keys
 * (`sales7d` and `sales14d`) are wire names and map onto the SELECTED window's column;
 * column names come only from spCols()'s whitelist.
 */
const SP_HAVING_MAPS: Readonly<Record<AttributionWindow, Record<string, string>>> = {
  '7d': buildSpHavingMap(spCols('7d')),
  '14d': buildSpHavingMap(spCols('14d')),
};

// SB / SD use sales / purchases columns (no period suffix). Every key the SP map
// points at a 7d/14d column is overridden here — SB/SD tables have neither, and the
// attribution window does not apply to them.
const SB_SD_HAVING_MAP: Record<string, string> = {
  ...SP_HAVING_MAPS['7d'],
  sales7d: 'ROUND(SUM(sales),2)',
  sales: 'ROUND(SUM(sales),2)',
  orders: 'SUM(purchases)',
  unit_ordered: 'SUM(purchases)',
  total_acos: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2)',
  sales14d: 'ROUND(SUM(sales),2)',
  ACoS: 'ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2)',
  RoAS: 'ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2)',
  RoAS_per: 'ROUND(IFNULL((SUM(sales)/NULLIF(SUM(cost),0))*100,0),2)',
  SPM: 'ROUND(IFNULL((SUM(sales)/NULLIF(SUM(impressions),0))*1000,0),2)',
  SPC: 'ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2)',
  CVR: 'ROUND(IFNULL((SUM(purchases)/NULLIF(SUM(clicks),0))*100,0),2)',
};

/** The HAVING expression a metric-filter key resolves to, or undefined for an unknown key. */
export function havingExpression(
  attribute: string,
  tableType: 'sp' | 'sb_sd' = 'sp',
  window: AttributionWindow = DEFAULT_ATTRIBUTION_WINDOW,
): string | undefined {
  const map = tableType === 'sp' ? SP_HAVING_MAPS[parseAttributionWindow(window)] : SB_SD_HAVING_MAP;
  return Object.prototype.hasOwnProperty.call(map, attribute) ? map[attribute] : undefined;
}

/**
 * `window` picks the Sponsored Products attribution columns. It defaults to 7-day rather
 * than the request's window on purpose: a caller whose FROM clause exposes only one
 * window (the Keyword Harvesting search-term source aliases everything to `sales7d`) must
 * not have a 14-day column name pushed into its HAVING. Report queries over the raw SP
 * tables pass `currentAttributionWindow()` explicitly.
 */
export function buildHavingClause(
  filters: MetricFilter[],
  tableType: 'sp' | 'sb_sd' = 'sp',
  window: AttributionWindow = DEFAULT_ATTRIBUTION_WINDOW,
): { clause: string; params: number[] } {
  if (!filters.length) return { clause: '', params: [] };

  const conditions: string[] = [];
  const params: number[] = [];

  for (const f of filters) {
    const expr = havingExpression(f.attribute, tableType, window);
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

/**
 * targeting-report.util.ts — where each ad type's keyword/target daily figures live.
 * Leaf module: imports nothing.
 */

export interface TargetingReportCols {
  /** Daily targeting report table. */
  readonly table: string;
  /** The keyword / target id column. */
  readonly id: string;
  /** Attributed sales column (SP uses the 14-day window). */
  readonly sales: string;
  /** Attributed orders column. */
  readonly orders: string;
}

export const TARGETING_REPORT: Readonly<Record<'SP' | 'SB' | 'SD', TargetingReportCols>> = {
  SP: { table: 'sp_targeting_report', id: 'keyword_id',   sales: 'sales14d', orders: 'purchases14d' },
  SB: { table: 'sb_targeting_report', id: 'keyword_id',   sales: 'sales',    orders: 'purchases' },
  SD: { table: 'sd_targeting_report', id: 'targeting_id', sales: 'sales',    orders: 'purchases' },
};

/**
 * Where each ad type keeps its search terms (Sponsored Display has none). SP sales / orders are
 * the 7-day columns; callers asking for another window swap them through spCols.
 */
export const SEARCH_TERM_REPORT: Readonly<Record<'SP' | 'SB', { readonly table: string; readonly sales: string; readonly orders: string }>> = {
  SP: { table: 'sp_search_term_report', sales: 'sales7d', orders: 'purchases7d' },
  SB: { table: 'sb_search_term_report', sales: 'sales',   orders: 'purchases' },
};

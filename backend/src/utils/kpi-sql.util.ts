/**
 * SQL for the advertising KPIs (ACoS, RoAS, CPC, CTR, CVR, CPM, SPM, SPC, CPO).
 *
 * Every report query used to spell these out by hand, which is how the same metric came to
 * mean different things on different pages (CTR as a percent here and a fraction there). The
 * builder makes each definition explicit: a metric's default is the shape most report
 * columns use, and a site that differs says so with an option at the call.
 *
 * Default shape: `ROUND(IFNULL(num/NULLIF(den,0),0),2)`, with a scaled metric written
 * `ROUND(IFNULL((num/NULLIF(den,0))*100,0),2)`. So a zero or missing denominator reads 0,
 * not NULL, and the value is rounded to 2 decimals. The text is emitted exactly as the
 * hand-written sites had it, so a converted query sends the same SQL.
 *
 * Column names are interpolated, never user input: callers pass fixed column names or
 * expressions built from whitelists (spCols(), snapshotSalesExpr()).
 */

export interface RatioSqlOptions {
  /** Multiply the ratio: 100 for a percent, 1000 for "per thousand impressions". Default 1. */
  scale?: number;
  /** Value when the denominator is 0 or NULL (IFNULL). `null` leaves the result NULL. Default 0. */
  ifNull?: number | null;
  /** ROUND to this many decimals. `null` = no ROUND. Default 2. */
  round?: number | null;
}

/** `num / den` with a zero-safe denominator, optionally scaled, defaulted and rounded. */
export function ratioSql(num: string, den: string, opts: RatioSqlOptions = {}): string {
  const { scale = 1, ifNull = 0, round = 2 } = opts;
  let expr = `${num}/NULLIF(${den},0)`;
  if (scale !== 1) expr = `(${expr})*${scale}`;
  if (ifNull !== null) expr = `IFNULL(${expr},${ifNull})`;
  if (round !== null) expr = `ROUND(${expr},${round})`;
  return expr;
}

/** The report columns the KPIs are computed from. */
export interface KpiColumns {
  /** Attributed sales column or expression (e.g. spCols().sales, 'sales', snapshotSalesExpr()). */
  sales: string;
  /** Attributed orders column. Required only for CVR and CPO. */
  orders?: string;
  /** Default 'cost'. */
  cost?: string;
  /** Default 'clicks'. */
  clicks?: string;
  /** Default 'impressions'. */
  impressions?: string;
  /** Table alias put in front of each column: 'sp' gives SUM(sp.cost). */
  alias?: string;
  /**
   * Wrap each column in SUM() (default true): the query aggregates report rows. False when
   * the row already holds the totals (a snapshot table, or an aggregated subquery).
   */
  sum?: boolean;
}

/** Per-metric SQL. Each takes RatioSqlOptions to state where a site departs from the default. */
export interface KpiSql {
  /** Cost / sales, as a percent. */
  acos(opts?: RatioSqlOptions): string;
  /** Sales / cost. */
  roas(opts?: RatioSqlOptions): string;
  /** Sales / cost, as a percent (the "RoAS_per" column). */
  roasPercent(opts?: RatioSqlOptions): string;
  /** Cost / clicks. */
  cpc(opts?: RatioSqlOptions): string;
  /** Clicks / impressions, as a percent. */
  ctr(opts?: RatioSqlOptions): string;
  /** Orders / clicks, as a percent. */
  cvr(opts?: RatioSqlOptions): string;
  /** Cost per thousand impressions. */
  cpm(opts?: RatioSqlOptions): string;
  /** Sales per thousand impressions. */
  spm(opts?: RatioSqlOptions): string;
  /** Sales / clicks. */
  spc(opts?: RatioSqlOptions): string;
  /** Cost / orders. */
  cpo(opts?: RatioSqlOptions): string;
}

/** KPI expressions over one set of report columns. */
export function kpiSql(cols: KpiColumns): KpiSql {
  const sum = cols.sum ?? true;
  const col = (name: string): string => {
    const qualified = cols.alias ? `${cols.alias}.${name}` : name;
    return sum ? `SUM(${qualified})` : qualified;
  };
  const cost = col(cols.cost ?? 'cost');
  const sales = col(cols.sales);
  const clicks = col(cols.clicks ?? 'clicks');
  const impressions = col(cols.impressions ?? 'impressions');
  const orders = (): string => {
    if (!cols.orders) throw new Error('kpiSql: CVR and CPO need an orders column');
    return col(cols.orders);
  };
  const scaled = (scale: number, opts?: RatioSqlOptions): RatioSqlOptions => ({ scale, ...opts });

  return {
    acos: (o) => ratioSql(cost, sales, scaled(100, o)),
    roas: (o) => ratioSql(sales, cost, o),
    roasPercent: (o) => ratioSql(sales, cost, scaled(100, o)),
    cpc: (o) => ratioSql(cost, clicks, o),
    ctr: (o) => ratioSql(clicks, impressions, scaled(100, o)),
    cvr: (o) => ratioSql(orders(), clicks, scaled(100, o)),
    cpm: (o) => ratioSql(cost, impressions, scaled(1000, o)),
    spm: (o) => ratioSql(sales, impressions, scaled(1000, o)),
    spc: (o) => ratioSql(sales, clicks, o),
    cpo: (o) => ratioSql(cost, orders(), o),
  };
}

/** Sponsored Brands / Sponsored Display report tables: one `sales` / `purchases` figure. */
export const SB_SD_KPI: KpiSql = kpiSql({ sales: 'sales', orders: 'purchases' });

/**
 * Options for the columns that are a FRACTION where the same metric is a percent elsewhere.
 * Kept as they were (their readers expect the fraction); named so every such site is findable.
 */
export const AS_FRACTION: RatioSqlOptions = Object.freeze({ scale: 1 });

/** Options for an expression that is wrapped later (sort keys, HAVING maps): no IFNULL, no ROUND. */
export const BARE: RatioSqlOptions = Object.freeze({ ifNull: null, round: null });

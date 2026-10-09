/**
 * Guards the attribution window the product REPORTS Sponsored Products on.
 *
 * WHAT THIS PROTECTS. The Amazon Ads console shows Sponsored Products sales and
 * orders for sellers on a 7-day click-attribution window (sales7d / purchases7d),
 * and vendors on 14 days. A QA pass against the console (Sep 2026) found SP spend
 * matching to the cent while SP sales read 10.6% high — the product was summing
 * sales14d for a seller. So every report defaults to 7-day, and the seller can switch
 * to 14-day with the "Attribution" toggle (`?attribution=14d`). Sponsored Brands /
 * Display carry a single `sales` / `purchases` figure and are never switched.
 * See utils/attribution-window.util and the ATTRIBUTION note in advertising-filter.util.
 *
 * WHY A SOURCE-LEVEL TEST. The window is chosen in ~120 separate SQL fragments, and
 * SQL is not typechecked: one hard-coded `SUM(sales14d)` (or a `SUM(sales7d)` that
 * ignores the toggle) is a column that exists, a query that runs, and a number that is
 * quietly ~10% wrong. A unit test cannot see into every template literal, but a scan
 * can. The behaviour of the helper itself (default, 14d, invalid → 7d, SB/SD untouched)
 * is tested in attribution-window.util.test.ts and repositories/advertising.attribution.test.ts.
 *
 * SCOPE. Only the files that build figures a user READS. The automation workers —
 * rule-evaluation, keyword-harvesting, report-sync — evaluate on their own queries and
 * are not user-toggled, so they are deliberately not listed here.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/** Every file that builds user-facing SQL over the Sponsored Products report tables. */
const DISPLAY_SQL_FILES = [
  'src/repositories/advertising.repository.ts',
  'src/repositories/targeting-report.repository.ts',
  'src/utils/advertising-filter.util.ts',
  'src/services/weekly-report-pdf.service.ts',
  'src/workers/email-sequence.worker.ts',
] as const;

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/** SUM(sales14d), SUM(t.sales14d), SUM(IFNULL(sales14d,0)) — an alias never appears inside an aggregate. */
const SUM_14D = /SUM\(\s*(?:IFNULL\(\s*)?(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:sales|purchases)14d\b/g;
/** A hard-coded 7-day aggregate — fine only where the window deliberately does not apply. */
const SUM_7D = /SUM\(\s*(?:IFNULL\(\s*)?(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:sales|purchases)7d\b/g;

/** The body of `async name(` inside the repository object, up to the next method. */
function methodBody(src: string, name: string): string {
  const start = src.indexOf(`  async ${name}(`);
  if (start === -1) throw new Error(`method ${name} not found`);
  const next = src.indexOf('\n  async ', start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

describe('attribution window — no displayed SP figure is hard-wired to 14 days', () => {
  for (const file of DISPLAY_SQL_FILES) {
    it(`${file} sums no literal 14-day column`, () => {
      expect(read(file).match(SUM_14D) ?? []).toEqual([]);
    });
  }
});

describe('attribution window — report queries follow the toggle', () => {
  const repo = read('src/repositories/advertising.repository.ts');

  /** Every repository method behind a report page or the dashboard. */
  const REPORT_METHODS = [
    'getPortfolioCampaignMetrics', 'listAdGroups', 'getRawMetrics', 'getMatchTypeMetrics',
    'getTopSearchTerms', 'getActiveKeywords', 'getCampaignAnalyticsRows', 'getCampaignListMetrics',
    'listKeywords', 'listProductTargeting', 'listProductSearchTerms', 'listProductList',
    'listProductAds', 'listPlacementReport', 'listPortfolioCampaigns',
  ];

  for (const name of REPORT_METHODS) {
    it(`${name} takes its SP columns from spCols(), not a literal window`, () => {
      const body = methodBody(repo, name);
      expect(body).toContain('spCols()');
      expect(body.match(SUM_7D) ?? []).toEqual([]);
    });
  }

  for (const name of ['listAllTargetingKeywords', 'listAllSearchTerms', 'listProductSearchTermsFromAllSearchTerms']) {
    it(`${name} reads the snapshot tables through snapshotSalesExpr()`, () => {
      const body = methodBody(repo, name);
      expect(body).toContain('snapshotSalesExpr()');
      expect(body).not.toMatch(/THEN sales7d ELSE sales14d/);
    });
  }

  it('the aggregates that exist are window-driven, so nothing was simply deleted', () => {
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?\$\{spc\.sales\}\s*\)/g)?.length ?? 0).toBeGreaterThan(20);
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?\$\{spc\.orders\}\s*\)/g)?.length ?? 0).toBeGreaterThan(5);
  });

  it('listAdGroups passes the request window to the metric-filter HAVING', () => {
    expect(methodBody(repo, 'listAdGroups')).toMatch(/buildHavingClause\(metricFilters, 'sp', currentAttributionWindow\(\)\)/);
  });

  it('the product & audience targeting report takes its columns from spCols()', () => {
    const src = read('src/repositories/targeting-report.repository.ts');
    expect(src).toMatch(/const \{ sales: SP_SALES_COL, orders: SP_ORDERS_COL \} = spCols\(\);/);
    expect(src).not.toMatch(/SP_SALES_COL = 'sales7d'/);
  });
});

describe('attribution window — internal consumers stay on 7 days', () => {
  const repo = read('src/repositories/advertising.repository.ts');

  // Autopilot, AI, recommendations and lifecycle emails read these; they are not user-toggled.
  for (const name of ['getCampaignMetricsSnapshot', 'getKpiHistory', 'getTopCampaignsBySpend']) {
    it(`${name} is not window-aware`, () => {
      const body = methodBody(repo, name);
      expect(body).not.toContain('spCols(');
      expect((body.match(SUM_7D) ?? []).length).toBeGreaterThan(0);
    });
  }
});

describe('attribution window — the wire contract keeps its names', () => {
  /**
   * The client renders `dataIndex: "sales14d"` on most report tables and sends
   * `sales7d` / `sales14d` as filter and sort keys. Those are keys, not sources:
   * the value behind each is the selected-window figure for its ad type.
   */
  it('still exposes sales14d as a SELECT alias', () => {
    expect(read('src/repositories/advertising.repository.ts')).toMatch(/as\s+sales14d/i);
  });

  it('builds the SP filter map from the window columns and the SB/SD map from `sales`', () => {
    const util = read('src/utils/advertising-filter.util.ts');
    expect(util).toMatch(/sales14d:\s*`ROUND\(SUM\(\$\{sales\}\),2\)`/);
    expect(util).toMatch(/sales14d:\s*'ROUND\(SUM\(sales\),2\)'/);
  });
});

describe('attribution window — the raw 7d and 14d columns are stored as themselves', () => {
  /**
   * all_targeting_list and all_search_term_list copy each Amazon column into its
   * own column. Filling both from one window (as targeting-sync once did, writing
   * the 14-day sums into the 7-day columns) would make the 7-day and 14-day toggle
   * read the same numbers.
   */
  const sync = read('src/workers/targeting-sync.worker.ts');

  it('fills sales7d / purchases7d from the 7-day report columns', () => {
    expect(sync).toMatch(/SUM\(purchases7d\), SUM\(purchases14d\)/);
    expect(sync).toMatch(/ROUND\(SUM\(sales7d\), 2\), ROUND\(SUM\(sales14d\), 2\)/);
    expect(sync).not.toMatch(/SUM\(purchases14d\), SUM\(purchases14d\)/);
    expect(sync).not.toMatch(/ROUND\(SUM\(sales14d\), 2\), ROUND\(SUM\(sales14d\), 2\)/);
  });

  it('keeps writing each window to its own column on update', () => {
    expect(sync).toMatch(/sales7d\s*=\s*VALUES\(sales7d\)/);
    expect(sync).toMatch(/sales14d\s*=\s*VALUES\(sales14d\)/);
    expect(sync).toMatch(/purchases7d\s*=\s*VALUES\(purchases7d\)/);
    expect(sync).toMatch(/purchases14d\s*=\s*VALUES\(purchases14d\)/);
  });
});

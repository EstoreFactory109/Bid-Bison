/**
 * Guards the attribution window the product REPORTS Sponsored Products on.
 *
 * WHAT THIS PROTECTS. The Amazon Ads console shows Sponsored Products sales and
 * orders for sellers on a 7-day click-attribution window (sales7d / purchases7d).
 * A QA pass against the console (Sep 2026) found SP spend matching to the cent
 * while SP sales read 10.6% high — the product was summing sales14d, which adds
 * every conversion Amazon attributed on days 8-14. Sponsored Brands / Display
 * carry a single `sales` / `purchases` figure that already matches the console.
 * See the ATTRIBUTION note on SP_HAVING_MAP in advertising-filter.util.
 *
 * WHY A SOURCE-LEVEL TEST. The window is chosen in ~120 separate SQL fragments,
 * and SQL is not typechecked: one `SUM(sales14d)` left behind is a column that
 * exists, a query that runs, and a number that is quietly ~10% wrong. A unit test
 * cannot see into a template literal, but a scan can — the same reasoning as the
 * assertSafeDbName drift test in lib/tenant-db.
 *
 * SCOPE. Only the files that build figures a user READS (the dashboard, every
 * report table, filters, the weekly report and email). The automation workers —
 * rule-evaluation, keyword-harvesting, report-sync — still evaluate on 14-day
 * columns with their own queries; moving those changes which entities rules act
 * on and is a separate decision, so they are deliberately not listed here.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/** Every file that builds user-facing SQL over the Sponsored Products report tables. */
const DISPLAY_SQL_FILES = [
  'src/repositories/advertising.repository.ts',
  'src/utils/advertising-filter.util.ts',
  'src/services/weekly-report-pdf.service.ts',
  'src/workers/email-sequence.worker.ts',
] as const;

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/** SUM(sales14d), SUM(t.sales14d), SUM(IFNULL(sales14d,0)) — an alias never appears inside an aggregate. */
const SUM_14D = /SUM\(\s*(?:IFNULL\(\s*)?(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:sales|purchases)14d\b/g;

describe('attribution window — displayed SP figures never aggregate a 14-day column', () => {
  for (const file of DISPLAY_SQL_FILES) {
    it(`${file} sums no 14-day column`, () => {
      const hits = read(file).match(SUM_14D) ?? [];
      expect(hits).toEqual([]);
    });
  }

  it('the aggregates that exist are 7-day ones, so nothing was simply deleted', () => {
    // Guards against a "fix" that removes the sums instead of repointing them.
    const repo = read('src/repositories/advertising.repository.ts');
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?sales7d\s*\)/g)?.length ?? 0)
      .toBeGreaterThan(20);
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?purchases7d\s*\)/g)?.length ?? 0)
      .toBeGreaterThan(5);
  });
});

describe('attribution window — the wire contract keeps its names', () => {
  /**
   * The client renders `dataIndex: "sales14d"` on most report tables and sends
   * `sales7d` / `sales14d` as filter and sort keys. Those are keys, not sources:
   * the value behind each is the console-window figure for its ad type.
   */
  it('still exposes sales14d as a SELECT alias', () => {
    expect(read('src/repositories/advertising.repository.ts')).toMatch(/as\s+sales14d/i);
  });

  it('maps both filter keys onto the 7-day column for Sponsored Products', () => {
    const util = read('src/utils/advertising-filter.util.ts');
    expect(util).toMatch(/sales7d:\s*'ROUND\(SUM\(sales7d\),2\)'/);
    expect(util).toMatch(/sales14d:\s*'ROUND\(SUM\(sales7d\),2\)'/);
  });

  it('maps them onto the single sales column for Sponsored Brands / Display', () => {
    const util = read('src/utils/advertising-filter.util.ts');
    expect(util).toMatch(/sales7d:\s*'ROUND\(SUM\(sales\),2\)'/);
    expect(util).toMatch(/sales14d:\s*'ROUND\(SUM\(sales\),2\)'/);
  });
});

describe('attribution window — mixed-ad-type snapshot tables pick the window per row', () => {
  it('all_targeting_list / all_search_term_list reads go through SNAPSHOT_SALES', () => {
    const repo = read('src/repositories/advertising.repository.ts');
    expect(repo).toMatch(
      /SNAPSHOT_SALES = `\(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN sales7d ELSE sales14d END\)`/,
    );
    expect(repo.match(/\$\{SNAPSHOT_SALES\}/g)?.length ?? 0).toBeGreaterThan(10);
  });
});

describe('attribution window — the raw 7d and 14d columns are stored as themselves', () => {
  /**
   * all_targeting_list and all_search_term_list copy each Amazon column into its
   * own column. Filling both from one window (as targeting-sync once did, writing
   * the 14-day sums into the 7-day columns) would make SNAPSHOT_SALES read the
   * wrong window and destroy any way to check this decision again later.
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

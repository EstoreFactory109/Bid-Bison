/**
 * Guards the attribution window the product reports on.
 *
 * WHAT THIS PROTECTS. Amazon attributes a conversion to a click for 14 days, and
 * the 14-day columns are what its own console shows by default. The 7-day
 * columns are a strictly smaller subset, so reading them understated ad sales,
 * overstated ACoS and understated ROAS across the dashboard, every report table,
 * the filter/HAVING clauses and the rule engine's KPI aggregates.
 *
 * WHY A SOURCE-LEVEL TEST. The switch is ~117 separate SQL fragments spread over
 * seven files, and SQL is not typechecked: one `SUM(sales7d)` left behind is a
 * column that exists, a query that runs, and a number that is quietly wrong. A
 * unit test cannot see into a template literal, but a scan can — the same
 * reasoning as the assertSafeDbName drift test in lib/tenant-db.
 *
 * It also hid itself for a long time: while the seeder stopped refreshing each
 * report date 7 days after the fact, sales7d and sales14d were IDENTICAL in our
 * data, because Amazon had never had more than 7 days of attribution to report
 * into either column. Both halves have to hold for the figures to be right — see
 * ATTRIBUTION_WINDOW_DAYS in event-seeder.service.ts.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

/** Every file that builds SQL over the Sponsored Products report tables. */
const SQL_FILES = [
  'src/repositories/advertising.repository.ts',
  'src/workers/rule-evaluation.worker.ts',
  'src/utils/advertising-filter.util.ts',
  'src/workers/targeting-sync.worker.ts',
  'src/workers/keyword-harvesting.worker.ts',
  'src/services/weekly-report-pdf.service.ts',
  'src/workers/report-sync.worker.ts',
] as const;

const read = (rel: string) => readFileSync(join(process.cwd(), rel), 'utf8');

/** SUM(sales7d), SUM(t.sales7d) — an alias never appears inside an aggregate. */
const SUM_7D = /SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:sales|purchases)7d\s*\)/g;

describe('attribution window — no 7-day column is ever aggregated', () => {
  for (const file of SQL_FILES) {
    it(`${file} sums only 14-day columns`, () => {
      const hits = read(file).match(SUM_7D) ?? [];
      expect(hits).toEqual([]);
    });
  }

  it('the aggregates that exist are 14-day ones, so nothing was simply deleted', () => {
    // Guards against a "fix" that removes the sums instead of repointing them.
    const repo = read('src/repositories/advertising.repository.ts');
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?sales14d\s*\)/g)?.length ?? 0)
      .toBeGreaterThan(20);
    expect(repo.match(/SUM\(\s*(?:[A-Za-z_][A-Za-z0-9_]*\.)?purchases14d\s*\)/g)?.length ?? 0)
      .toBeGreaterThan(5);
  });
});

describe('attribution window — the wire contract keeps its 7d names', () => {
  /**
   * The client sends `sales7d` as a filter and sort key and renders
   * `dataIndex: "sales7d"` on the keywords page. Renaming the alias is a client
   * change, not a data change, so the alias stays while the value behind it
   * becomes the complete one.
   */
  it('still exposes sales7d and purchases7d as SELECT aliases', () => {
    const repo = read('src/repositories/advertising.repository.ts');
    expect(repo).toMatch(/as\s+sales7d/i);
    expect(repo).toMatch(/as\s+purchases7d/i);
  });

  it('still accepts sales7d as a filter key', () => {
    expect(read('src/utils/advertising-filter.util.ts')).toMatch(/\bsales7d:/);
  });

  it('maps that filter key onto the 14-day column', () => {
    expect(read('src/utils/advertising-filter.util.ts'))
      .toMatch(/sales7d:\s*'ROUND\(SUM\(sales14d\),2\)'/);
  });
});

describe('attribution window — the raw 7d columns are still stored', () => {
  /**
   * all_targeting_list and all_search_term_list copy each Amazon column into its
   * own column. Repointing those upserts would write the 14-day value into the
   * 7-day column and destroy the distinction the tables exist to preserve —
   * and with it any way to check this decision again later.
   */
  const sync = read('src/workers/targeting-sync.worker.ts');

  it('keeps writing sales7d and sales14d as separate columns', () => {
    expect(sync).toMatch(/sales7d\s*=\s*VALUES\(sales7d\)/);
    expect(sync).toMatch(/sales14d\s*=\s*VALUES\(sales14d\)/);
  });

  it('keeps writing purchases7d and purchases14d as separate columns', () => {
    expect(sync).toMatch(/purchases7d\s*=\s*VALUES\(purchases7d\)/);
    expect(sync).toMatch(/purchases14d\s*=\s*VALUES\(purchases14d\)/);
  });
});

/**
 * The B Mate report reads with a fake tenant pool (SQL routed by shape, no MySQL):
 *  - paging: offset reaches the query, totals cover every matching row, a page says it is a page;
 *  - attribution: SP reads the requested window's columns, SB keeps its 14-day figure;
 *  - a missing sales figure stays null (unknown), a real 0 stays 0;
 *  - search terms are grouped once, with where they ran, and converting terms say whether a
 *    keyword with that text already exists, from one bulk lookup;
 *  - coverage and freshness come from the table itself; an unreadable table is "unknown".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RowDataPacket } from 'mysql2/promise';

type Rows = RowDataPacket[];
const calls: Array<{ sql: string; params: unknown[] }> = [];
let route: (sql: string, params: unknown[]) => Rows | Error | undefined = () => undefined;

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  calls.push({ sql, params });
  const r = route(sql, params);
  if (r instanceof Error) throw r;
  if (r) return [r];
  // Coverage of a table: data from Jan 1, fresh to yesterday, every day present.
  if (isBounds(sql)) return [[{ f: '2026-01-01', l: yesterday }]];
  if (sql.startsWith('SELECT COUNT(DISTINCT DATE(')) return [[{ d: 30 }]];
  return [[]];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query: (s: string, p?: unknown[]) => query(s, p) })) }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const { bmateReadTools } = await import('../../services/bmate-tools.service.js');

let n = 0;
// Each test uses its own tenant name, so the coverage cache never leaks between tests.
const ctx = () => ({ userId: '192', dbName: `esf_db_test_${++n}`, marketplaceId: 'A1F83G8C2ARO7P' });
const isGrouped = (s: string) => /^SELECT .* AS term, SUM\(cost\)/s.test(s) || /^SELECT keyword_id AS keyword_id/s.test(s);
const isTotals = (s: string) => s.startsWith('SELECT COUNT(*) AS n');
const isBounds = (s: string) => /MIN\(\w+\)/.test(s) && s.includes(' AS f');

beforeEach(() => { calls.length = 0; query.mockClear(); route = () => undefined; });

describe('list_keywords', () => {
  it('pages with offset, keeps totals account-wide, and says it is a page', async () => {
    route = (s) => {
      if (isTotals(s)) return [{ n: 130, spend: 900, sales: 2000, orders: 40, clicks: 3000, no_sales: 0 }] as Rows;
      if (isGrouped(s)) return Array.from({ length: 50 }, (_, i) => ({ keyword_id: `k${i + 50}`, label: null, spend: 10, sales: 5, orders: 1, clicks: 9 })) as Rows;
      return undefined;
    };
    const r = await bmateReadTools['list_keywords']!(ctx(), { days: 30, limit: 50, offset: 50 }) as Record<string, any>;
    const main = calls.find((c) => isGrouped(c.sql))!;
    expect(main.sql).toMatch(/ORDER BY spend DESC, keyword_id ASC LIMIT \? OFFSET \?/);
    expect(main.params.slice(-2)).toEqual([50, 50]);
    expect(r.result).toMatchObject({ offset: 50, returned: 50, total_matching: 130, complete: false, next_offset: 100 });
    expect(r.totals_all_matching).toMatchObject({ rows: 130, spend: 900, sales: 2000 });
    expect(r.coverage).toMatchObject({ complete: true, stale: false, data_through: yesterday });
  });

  it('reads the 14-day SP columns when asked; SB always uses its own 14-day figure', async () => {
    await bmateReadTools['list_keywords']!(ctx(), { days: 30, attribution: '14d' });
    expect(calls.find((c) => isGrouped(c.sql))!.sql).toMatch(/SUM\(sales14d\) AS sales, SUM\(purchases14d\) AS orders/);
    calls.length = 0;
    const sb = await bmateReadTools['list_keywords']!(ctx(), { days: 30, ad_type: 'SB', attribution: '7d' }) as Record<string, any>;
    expect(calls.find((c) => c.sql.includes('FROM sb_targeting_report') && c.sql.includes('GROUP BY'))!.sql).toMatch(/SUM\(sales\) AS sales/);
    expect(sb.attribution).toMatchObject({ window: '14d', applies: false });
  });

  it('a row with no sales figure is null and flagged; a real zero stays zero', async () => {
    route = (s) => (isGrouped(s) ? [{ keyword_id: 'k1', spend: 5, sales: null, orders: null, clicks: 4 }, { keyword_id: 'k2', spend: 5, sales: 0, orders: 0, clicks: 4 }] as Rows : undefined);
    const r = await bmateReadTools['list_keywords']!(ctx(), { days: 30 }) as Record<string, any>;
    expect(r.keywords[0]).toMatchObject({ keyword_id: 'k1', sales: null, acos: null, sales_note: expect.stringMatching(/unknown, not zero/) });
    expect(r.keywords[1]).toMatchObject({ keyword_id: 'k2', sales: 0, orders: 0 });
    expect(r.keywords[1]).not.toHaveProperty('sales_note');
  });

  // Found on real data: mysql2 returns a DATE as local midnight, so a Date read back with
  // toISOString() on a non-UTC server is a day early. The bounds are formatted in SQL instead.
  it('first and newest report days are formatted by MySQL, not converted from a Date', async () => {
    await bmateReadTools['list_keywords']!(ctx(), { days: 30 });
    const bounds = calls.find((c) => c.sql.includes('MIN(report_date)'))!;
    expect(bounds.sql).toMatch(/DATE_FORMAT\(MIN\(report_date\), '%Y-%m-%d'\) AS f, DATE_FORMAT\(MAX\(report_date\), '%Y-%m-%d'\) AS l/);
  });

  it('stale data and an unreadable table are said, not hidden', async () => {
    route = (s) => (isBounds(s) ? [{ f: '2026-01-01', l: '2026-01-20' }] as Rows : undefined);
    const stale = await bmateReadTools['list_keywords']!(ctx(), { days: 30 }) as Record<string, any>;
    expect(stale.coverage).toMatchObject({ stale: true, complete: false });
    route = (s) => (isBounds(s) ? new Error('Table does not exist') : undefined);
    const broken = await bmateReadTools['list_keywords']!(ctx(), { days: 30 }) as Record<string, any>;
    expect(broken.coverage).toMatchObject({ available: null, stale: null });
    expect(broken.coverage.note).toMatch(/could not be read.*unknown/);
  });
});

describe('list_search_terms', () => {
  it('groups by normalised term, sorts by sales, says where each ran, and checks targeting in bulk', async () => {
    const now = Math.floor(Date.now() / 1000);
    route = (s) => {
      if (isTotals(s)) return [{ n: 2, spend: 30, sales: 500, orders: 9, clicks: 80, no_sales: 0 }] as Rows;
      if (/AS term, campaign_id, ad_group_id/.test(s)) return [
        { term: 'red shoes', campaign_id: 'c2', ad_group_id: 'g2', sales: 50, spend: 5 },
        { term: 'red shoes', campaign_id: 'c1', ad_group_id: 'g1', sales: 250, spend: 15 },
        { term: 'blue shoes', campaign_id: 'c1', ad_group_id: 'g1', sales: 200, spend: 10 },
      ] as Rows;
      if (isGrouped(s)) return [{ term: 'red shoes', spend: 20, sales: 300, orders: 6, clicks: 50 }, { term: 'blue shoes', spend: 10, sales: 200, orders: 3, clicks: 30 }] as Rows;
      if (s.startsWith('SELECT MAX(updated_at) AS at, COUNT(*) AS n FROM advertising_keyword_targeting')) return [{ at: now - 3600, n: 400 }] as Rows;
      if (s.includes('FROM advertising_keyword_targeting') && s.includes(' IN (')) return [{ text: 'Blue  Shoes', match_type: 'EXACT', campaign_id: 'c9', ad_group_id: 'g9', state: 'ENABLED' }] as Rows;
      return undefined;
    };
    const out = await bmateReadTools['list_search_terms']!(ctx(), { days: 30, only_converting: true, sort_by: 'sales' }) as Record<string, any>;
    const main = calls.find((c) => isGrouped(c.sql))!;
    expect(main.sql).toMatch(/GROUP BY LOWER\(TRIM\(REGEXP_REPLACE\(search_term/);
    expect(main.sql).toMatch(/HAVING orders > 0/);
    expect(main.sql).toMatch(/ORDER BY sales DESC, term ASC/);
    expect(out.result).toMatchObject({ complete: true, total_matching: 2 });
    const red = out.search_terms.find((t: any) => t.term === 'red shoes');
    const blue = out.search_terms.find((t: any) => t.term === 'blue shoes');
    // Best-selling source first, and how many campaigns it ran in.
    expect(red).toMatchObject({ campaign_id: 'c1', ad_group_id: 'g1', campaigns: 2 });
    expect(red.targeting).toMatchObject({ status: 'not_found' });
    expect(blue.targeting).toMatchObject({ status: 'already_targeted', targeted_in_source_campaign: false, targeted_in: [{ campaign_id: 'c9' }] });
    // One source lookup and one keyword lookup for the whole page, not one per term.
    expect(calls.filter((c) => /AS term, campaign_id, ad_group_id/.test(c.sql))).toHaveLength(1);
    expect(calls.filter((c) => c.sql.includes('FROM advertising_keyword_targeting') && c.sql.includes('REGEXP_REPLACE(keyword_text'))).toHaveLength(1);
    // Plus one bounded phrase/broad scan; nothing more, whatever the number of terms.
    expect(calls.filter((c) => c.sql.includes('FROM advertising_keyword_targeting')).length).toBe(3);
  });

  it('without a synced keyword list, converting terms are unknown, never "not found"', async () => {
    route = (s) => {
      if (/AS term, campaign_id, ad_group_id/.test(s)) return [{ term: 'red shoes', campaign_id: 'c1', ad_group_id: 'g1', sales: 50, spend: 5 }] as Rows;
      if (isGrouped(s)) return [{ term: 'red shoes', spend: 5, sales: 50, orders: 2, clicks: 9 }] as Rows;
      if (s.startsWith('SELECT MAX(updated_at) AS at, COUNT(*) AS n FROM advertising_keyword_targeting')) return [{ at: null, n: 0 }] as Rows;
      return undefined;
    };
    const out = await bmateReadTools['list_search_terms']!(ctx(), { days: 30, only_converting: true }) as Record<string, any>;
    expect(out.search_terms[0].targeting).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/No keyword list has been synced/) });
  });

  it('plain reads skip the targeting check (no extra queries)', async () => {
    await bmateReadTools['list_search_terms']!(ctx(), { days: 30, only_no_sales: true });
    expect(calls.some((c) => c.sql.includes('advertising_keyword_targeting'))).toBe(false);
  });
});

describe('list_campaigns', () => {
  it('reports coverage of the tables its numbers come from, and mixed attribution', async () => {
    const out = await bmateReadTools['list_campaigns']!(ctx(), { days: 30 }) as Record<string, any>;
    const tables = calls.filter((c) => isBounds(c.sql)).map((c) => /FROM `(\w+)`/.exec(c.sql)![1]);
    expect(tables).toEqual(expect.arrayContaining(['sp_targeting_report', 'sb_campaigns_report', 'sd_campaigns_report']));
    expect(tables).not.toContain('sp_campaigns_report');
    expect(out.attribution).toMatchObject({ window: 'mixed' });
    expect(out.result).toMatchObject({ complete: true });
    expect(out.totals_all_matching).toBeDefined();
  });
});

// mysql2 returns dates as local midnight; read back with toISOString() on a server not on UTC
// they land a day early. Order dates are formatted by MySQL; the sort stays on the timestamp.
describe('list_orders dates', () => {
  it('formats the order day and the newest day in SQL, and sorts on the full timestamp', async () => {
    await bmateReadTools['list_orders']!(ctx(), { days: 7 });
    const list = calls.find((c) => c.sql.includes('FROM order_report_data') && c.sql.includes('GROUP BY amazon_order_id'))!;
    expect(list.sql).toMatch(/DATE_FORMAT\(MAX\(purchase_date_n\), '%Y-%m-%d'\) AS day/);
    expect(list.sql).toMatch(/ORDER BY ts DESC/);
    const fresh = calls.find((c) => c.sql.includes('AS d FROM order_report_data'))!;
    expect(fresh.sql).toMatch(/DATE_FORMAT\(MAX\(purchase_date_n\), '%Y-%m-%d'\) AS d/);
  });
});

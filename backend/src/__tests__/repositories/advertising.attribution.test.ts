/**
 * The SQL the report repositories send, per attribution window.
 *
 * Sponsored Products queries must read the 7-day columns by default and the 14-day ones
 * when the request asked for 14d; Sponsored Brands / Display queries must be identical in
 * both. Response aliases (sales14d, sales7d, sales, orders) never change.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { targetingReportRepository } = await import('../../repositories/targeting-report.repository.js');
const { runWithAttributionWindow } = await import('../../utils/attribution-window.util.js');

const DB = 'esf_db_test';
const MP = 'ATVPDKIKX0DER';

const sqls = (): string[] => query.mock.calls.map((c) => String(c[0]).replace(/\s+/g, ' '));
const sqlFrom = (table: string): string => {
  const hit = sqls().find((s) => s.includes(`FROM ${table}`));
  if (!hit) throw new Error(`no query against ${table}`);
  return hit;
};

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue([[], []]);
});

describe('listAdGroups', () => {
  const q = { marketplace_id: MP, start_date: '2026-09-01', end_date: '2026-09-30',
    metric_filter: [{ attribute: 'ACoS', operator: '<', value: 30 }] } as never;

  it('defaults to the 7-day SP columns', async () => {
    await advertisingRepository.listAdGroups(DB, q);
    const sp = sqlFrom('sp_targeting_report');
    expect(sp).toContain('SUM(sales7d),0),2) as sales14d');
    expect(sp).toContain('SUM(purchases7d)');
    expect(sp).not.toMatch(/SUM\((sales|purchases)14d\)/);
    expect(sp).toMatch(/HAVING .*SUM\(sales7d\)/);
  });

  it('reads the 14-day SP columns under 14d, keeping the same output keys', async () => {
    await runWithAttributionWindow('14d', () => advertisingRepository.listAdGroups(DB, q));
    const sp = sqlFrom('sp_targeting_report');
    expect(sp).toContain('SUM(sales14d),0),2) as sales14d');
    expect(sp).toContain('SUM(sales14d),0),2) as sales7d');
    expect(sp).toContain('SUM(purchases14d),0),2) as purchases14d');
    expect(sp).not.toMatch(/SUM\((sales|purchases)7d\)/);
    expect(sp).toMatch(/HAVING .*SUM\(sales14d\)/);
  });

  it('leaves SB and SD identical in both windows', async () => {
    await advertisingRepository.listAdGroups(DB, q);
    const sb7 = sqlFrom('sb_ad_group_report');
    const sd7 = sqlFrom('sd_ad_group_report');
    query.mockClear();
    await runWithAttributionWindow('14d', () => advertisingRepository.listAdGroups(DB, q));
    expect(sqlFrom('sb_ad_group_report')).toBe(sb7);
    expect(sqlFrom('sd_ad_group_report')).toBe(sd7);
    expect(sb7).toContain('SUM(sales)');
    expect(sb7).not.toMatch(/sales(7|14)d\)/);
  });
});

describe('getRawMetrics (dashboard KPIs and trend)', () => {
  it('follows the window for SP and only SP', async () => {
    await advertisingRepository.getRawMetrics(DB, MP, '2026-09-01', '2026-09-30');
    const sp7 = sqlFrom('sp_targeting_report');
    const others7 = sqls().filter((s) => !s.includes('FROM sp_targeting_report'));
    expect(sp7).toContain('SUM(sales7d)');
    query.mockClear();

    await runWithAttributionWindow('14d', () => advertisingRepository.getRawMetrics(DB, MP, '2026-09-01', '2026-09-30'));
    const sp14 = sqlFrom('sp_targeting_report');
    expect(sp14).toContain('SUM(sales14d),0),2) AS sales');
    expect(sp14).toContain('SUM(purchases14d),0) AS unit_ordered');
    expect(sp14).not.toMatch(/(sales|purchases)7d/);
    expect(sqls().filter((s) => !s.includes('FROM sp_targeting_report'))).toEqual(others7);
  });
});

describe('listAllTargetingKeywords (keyword report, mixed-ad-type snapshot)', () => {
  const q = { marketplace_id: MP };

  it('7d picks the window per row: SP 7-day, SB/SD their only figure', async () => {
    await advertisingRepository.listAllTargetingKeywords(DB, q, 10, 0);
    const sql = sqls().join('\n');
    expect(sql).toContain(`(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN sales7d ELSE sales14d END) AS sales14d`);
    expect(sql).toContain(`THEN purchases7d ELSE purchases14d END)) AS total_orders`);
  });

  it('14d reads the 14-day column for every row', async () => {
    await runWithAttributionWindow('14d', () => advertisingRepository.listAllTargetingKeywords(DB, q, 10, 0));
    const sql = sqls().join('\n');
    expect(sql).toContain('cost, sales14d AS sales14d');
    expect(sql).toContain('SUM(purchases14d) AS total_orders');
    expect(sql).not.toMatch(/sales7d|purchases7d/);
  });
});

describe('listProductAudienceTargets (product & audience targeting)', () => {
  const q = { marketplace_id: MP, start_date: '2026-09-01', end_date: '2026-09-30' };

  it('defaults to 7-day for SP and reads 14-day under 14d; SD unchanged', async () => {
    await targetingReportRepository.listProductAudienceTargets(DB, q, 10, 0);
    const first = sqls()[0];
    expect(first).toContain('IFNULL(SUM(sales7d),0) AS sales');
    const sdPart7 = first.slice(first.indexOf('FROM sd_targeting_report') - 400);
    query.mockClear();

    await runWithAttributionWindow('14d', () => targetingReportRepository.listProductAudienceTargets(DB, q, 10, 0));
    const second = sqls()[0];
    expect(second).toContain('IFNULL(SUM(sales14d),0) AS sales');
    expect(second).toContain('IFNULL(SUM(purchases14d),0) AS orders');
    expect(second).not.toMatch(/(sales|purchases)7d/);
    expect(second.slice(second.indexOf('FROM sd_targeting_report') - 400)).toBe(sdPart7);
  });
});

describe('internal consumers', () => {
  it('getCampaignMetricsSnapshot (autopilot / AI / recommendations) stays 7-day even inside a 14d request', async () => {
    await runWithAttributionWindow('14d', () =>
      advertisingRepository.getCampaignMetricsSnapshot(DB, MP, '2026-09-01', '2026-09-30'));
    const sp = sqls().find((s) => s.includes('sp_')) ?? '';
    expect(sp).toContain('sales7d');
    expect(sp).not.toContain('sales14d');
  });
});

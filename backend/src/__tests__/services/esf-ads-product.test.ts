import { describe, it, expect, vi, beforeEach } from 'vitest';
import { pickProductDays, combineProductDays, parseGroupSpec, productGroupsSql } from '../../utils/esf-ads-product.util.js';

const findBySfUserId = vi.fn();
vi.mock('../../repositories/esf-account.repository.js', () => ({ esfAccountRepository: { findBySfUserId: (...a: unknown[]) => findBySfUserId(...a) } }));
const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }) }));
import { esfAdsProductService } from '../../services/esf-ads-product.service.js';

const SETTLED = Date.parse('2026-12-12T00:00:00Z') / 1000;
const ev = (id: number, day: string, status = 'DONE', o: Record<string, unknown> = {}) => ({ id, event_date: day, event_status: status,
  event_details: JSON.stringify({ campaign_type: 'SPONSORED_PRODUCTS', record_type: 'asins', requested_at: SETTLED, ...o }) });
const sd = (id: number, day: string, status = 'DONE', o: Record<string, unknown> = {}) => ev(id, day, status, { campaign_type: 'SPONSORED_DISPLAY', ...o });
const SP_KEY = 'SPONSORED_PRODUCTS/spAdvertisedProduct';
const D1 = '2026-12-09'; const D2 = '2026-12-10';

describe('per-product days', () => {
  it('reads the rows of the report saved last, whichever SP record type it was', () => {
    const p = pickProductDays([ev(1, D1), ev(2, D1, 'DONE', { record_type: 'product_ads', requested_at: SETTLED + 60 })], [{ day: D1, eventId: 1 }], SP_KEY, [D1]);
    expect(p.done).toEqual({ [D1]: 1 });
  });
  it('a day held by an unsettled or unknown report is missing; nothing stored and a settled report = no data', () => {
    const early = Date.parse(`${D1}T05:00:00Z`) / 1000;
    expect(pickProductDays([ev(1, D1, 'DONE', { requested_at: early })], [{ day: D1, eventId: 1 }], SP_KEY, [D1]).missing).toEqual([D1]);
    expect(pickProductDays([], [{ day: D1, eventId: 9 }], SP_KEY, [D1]).missing).toEqual([D1]);
    expect(pickProductDays([ev(1, D1)], [], SP_KEY, [D1]).noData).toEqual([D1]);
    expect(pickProductDays([], [], SP_KEY, [D1]).missing).toEqual([D1]);
  });
  it('a newer empty report means no data, though the old rows are still stored', () => {
    const p = pickProductDays([ev(1, D1), ev(2, D1, 'NO_DATA', { requested_at: SETTLED + 99 })], [{ day: D1, eventId: 1 }], SP_KEY, [D1]);
    expect(p.noData).toEqual([D1]);
  });
  it('a day counts only when SP and SD both have it', () => {
    const sp = pickProductDays([ev(1, D1), ev(2, D2)], [{ day: D1, eventId: 1 }, { day: D2, eventId: 2 }], SP_KEY, [D1, D2]);
    const sdp = pickProductDays([sd(3, D1, 'NO_DATA')], [], 'SPONSORED_DISPLAY/sdAdvertisedProduct', [D1, D2]);
    expect(combineProductDays(sp, sdp, [D1, D2])).toMatchObject({ done: [D1], missing: [D2], ids: { SP: [1], SD: [] } });
  });
});

describe('grouping', () => {
  it('refuses unknown keys and bad filters', () => {
    expect(() => parseGroupSpec({ groupBy: ['asin', 'nope'] })).toThrow();
    expect(() => parseGroupSpec({ groupBy: ['asin', 'asin'] })).toThrow();
    expect(() => parseGroupSpec({ groupBy: [], asins: ["B0'1"] })).toThrow();
    expect(parseGroupSpec({ groupBy: ['date', 'asin'], adTypes: ['SP'], withAdGroup: true })).toMatchObject({ groupBy: ['date', 'asin'], adTypes: ['SP'], withAdGroup: true });
  });
  it('sums in cents, groups text byte for byte, keeps SellerQI\'s mapping', () => {
    const { sql, params } = productGroupsSql({ groupBy: ['asin', 'campaignId'], asins: ['B01'] },
      [{ adType: 'SP', days: [D1], ids: [1] }, { adType: 'SD', days: [D1], ids: [2] }], '123', 10);
    expect(sql).toContain('FROM `sp_advertised_product_report`');
    expect(sql).toContain('FROM `sd_asins_report`');
    expect(sql).toContain('ROUND(COALESCE(`sales7d`, 0) * 100) AS salesC');
    expect(sql).toContain("COALESCE(NULLIF(campaign_name, ''), 'Unknown')");
    expect(sql).toContain('GROUP BY BINARY `asin`, BINARY `campaignId`');
    expect(sql).toContain('MIN(campaignName) AS campaignName');
    expect(sql).toContain('BINARY asin IN (?)');
    expect(params).toEqual(['123', [D1], [1], '123', [D1], [2], ['B01'], 11]);
  });
  it('grouped by campaign name too: the name is a key, never picked by MIN', () => {
    const { sql } = productGroupsSql({ groupBy: ['campaignId', 'campaignName'] },
      [{ adType: 'SP', days: [D1], ids: [1] }], '123', 10);
    expect(sql).toContain('GROUP BY BINARY `campaignId`, BINARY `campaignName`');
    expect(sql).not.toContain('MIN(campaignName)');
  });
});

describe('POST /internal/v1/data/ads-product-groups', () => {
  beforeEach(() => { findBySfUserId.mockReset(); query.mockReset(); });
  const body = { sfUserId: '0f3c2b9e-1a2b-4c3d-8e9f-0123456789ab', profileId: '123', from: D1, to: D2, groupBy: ['asin'] };

  it('answers groups over the measured days, money back in units', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    query
      .mockResolvedValueOnce([[ev(1, D1), ev(2, D2), sd(3, D1, 'NO_DATA'), sd(4, D2, 'NO_DATA')]])
      .mockResolvedValueOnce([[{ day: D1, eventId: 1 }, { day: D2, eventId: 2 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ asin: 'B01', firstAdType: 'SP', spendC: 1234, salesC: 500, purchases: 1, unitsSoldClicks: 1, clicks: 3, impressions: 9, rowCount: 2 }]]);
    const a = await esfAdsProductService.productGroups(body);
    expect(a.days).toEqual({ done: [D1, D2], noData: [], missing: [] });
    expect(a.groups).toEqual([{ asin: 'B01', adType: 'SP', spend: 12.34, sales: 5, purchases: 1, unitsSoldClicks: 1, clicks: 3, impressions: 9, rows: 2 }]);
  });

  it('SD rows without numbers, or an SD table not migrated yet, make the day missing', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    query
      .mockResolvedValueOnce([[ev(1, D1), sd(3, D1)]])
      .mockResolvedValueOnce([[{ day: D1, eventId: 1 }]])
      .mockResolvedValueOnce([[{ day: D1, eventId: 3 }]])
      .mockResolvedValueOnce([[{ day: D1 }]]);
    expect((await esfAdsProductService.productGroups({ ...body, to: D1 })).days.missing).toEqual([D1]);
    query.mockReset();
    query
      .mockResolvedValueOnce([[ev(1, D1), sd(3, D1)]])
      .mockResolvedValueOnce([[{ day: D1, eventId: 1 }]])
      .mockRejectedValueOnce(Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
    const a = await esfAdsProductService.productGroups({ ...body, to: D1 });
    expect(a).toMatchObject({ days: { missing: [D1] }, groups: [] });
  });

  it('too many groups answers nothing (never a part)', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    query
      .mockResolvedValueOnce([[ev(1, D1), sd(3, D1, 'NO_DATA')]])
      .mockResolvedValueOnce([[{ day: D1, eventId: 1 }]])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ asin: 'A', spendC: 0, salesC: 0 }, { asin: 'B', spendC: 0, salesC: 0 }]]);
    const a = await esfAdsProductService.productGroups({ ...body, to: D1, limit: 1 });
    expect(a).toMatchObject({ tooMany: true, groups: [], days: { done: [], missing: [D1] } });
  });

  it('refuses bad requests and an unknown person', async () => {
    await expect(esfAdsProductService.productGroups({ ...body, groupBy: ['x'] })).rejects.toMatchObject({ status: 400 });
    await expect(esfAdsProductService.productGroups({ ...body, from: D2, to: D1 })).rejects.toMatchObject({ status: 400 });
    findBySfUserId.mockResolvedValue(undefined);
    await expect(esfAdsProductService.productGroups(body)).rejects.toMatchObject({ status: 404 });
  });
});

import { describe, it, expect } from 'vitest';
import { ADS_ROW_REPORTS, columnOf, pickAdsDays, selectList } from '../../utils/esf-ads-rows.util.js';

const ev = (id: number, day: string, status: string, details: Record<string, unknown>) =>
  ({ id, event_date: day, event_status: status, event_details: JSON.stringify(details) });
const SP = { campaign_type: 'sponsoredProducts', record_type: 'spCampaigns' };
// A day settles 39 h after it starts (UTC): 2026-12-10 settles 2026-12-11 15:00 UTC.
const SETTLED = Date.parse('2026-12-12T00:00:00Z') / 1000;
const EARLY = Date.parse('2026-12-11T10:00:00Z') / 1000;

describe('Ads rows for eStore Factory', () => {
  it('maps Amazon columns to Bid Bison columns the way the saver does', () => {
    expect(columnOf('date')).toBe('report_date');
    expect(columnOf('unitsSoldClicks7d')).toBe('units_sold_clicks7d');
    expect(columnOf('attributedSalesSameSku14d')).toBe('attributed_sales_same_sku14d');
    expect(columnOf('campaignId')).toBe('campaign_id');
  });

  it('reads numbers as DOUBLE rounded to 2 places, under Amazon names, ids as text', () => {
    const sql = selectList(['date', 'campaignId', 'cost', 'impressions']);
    expect(sql).toBe("DATE_FORMAT(`report_date`, '%Y-%m-%d') AS `date`, `campaign_id` AS `campaignId`, ROUND(`cost` + 0e0, 2) AS `cost`, ROUND(`impressions` + 0e0, 2) AS `impressions`");
  });

  it('asks the same columns SellerQI asks Amazon for', () => {
    expect(ADS_ROW_REPORTS['SPONSORED_BRANDS/sbCampaigns']?.columns).toContain('brandedSearches');
    expect(ADS_ROW_REPORTS['SPONSORED_DISPLAY/sdCampaigns']?.columns).toContain('unitsSoldClicks');
    expect(ADS_ROW_REPORTS['SPONSORED_PRODUCTS/spCampaigns']?.columns).toContain('unitsSoldClicks7d');
    expect(ADS_ROW_REPORTS['SPONSORED_BRANDS/sbCampaigns']?.table).toBe('sb_campaigns_report');
  });

  it('takes the newest settled report per day, empty days as no data, the rest missing', () => {
    const days = pickAdsDays([
      ev(1, '2026-12-10', 'DONE', { ...SP, requested_at: SETTLED - 100 }),
      ev(2, '2026-12-10', 'DONE', { ...SP, requested_at: SETTLED }),
      ev(3, '2026-12-09', 'NO_DATA', { ...SP, requested_at: SETTLED }),
      ev(4, '2026-12-08', 'DONE', { campaign_type: 'sponsoredBrands', record_type: 'sbCampaigns', requested_at: SETTLED }),
    ], 'SPONSORED_PRODUCTS/spCampaigns', '2026-12-08', '2026-12-10');
    expect(days.done).toEqual({ '2026-12-10': 2 });
    expect(days.noData).toEqual(['2026-12-09']);
    expect(days.missing).toEqual(['2026-12-08']);
    expect(days.fetchedAt).toBe(SETTLED);
  });

  it('treats a day whose newest report came before it settled as missing (it may be partial)', () => {
    const days = pickAdsDays([
      ev(1, '2026-12-10', 'DONE', { ...SP, requested_at: EARLY - 86400 * 2 }),
      ev(2, '2026-12-10', 'DONE', { ...SP, requested_at: EARLY }),
    ], 'SPONSORED_PRODUCTS/spCampaigns', '2026-12-10', '2026-12-10');
    expect(days.done).toEqual({});
    expect(days.missing).toEqual(['2026-12-10']);
  });
});

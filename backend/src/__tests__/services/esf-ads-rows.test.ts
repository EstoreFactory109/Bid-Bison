import { describe, it, expect, vi, beforeEach } from 'vitest';

const findBySfUserId = vi.fn();
vi.mock('../../repositories/esf-account.repository.js', () => ({ esfAccountRepository: { findBySfUserId: (...a: unknown[]) => findBySfUserId(...a) } }));
const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (...a: unknown[]) => query(...a) }) }));

import { esfAdsRowsService } from '../../services/esf-ads-rows.service.js';

const SF = '0f3c2b9e-1a2b-4c3d-8e9f-0123456789ab';
const body = (over: Record<string, unknown> = {}) => ({ sfUserId: SF, profileId: '123', adProduct: 'SPONSORED_PRODUCTS', reportTypeId: 'spCampaigns', from: '2026-12-09', to: '2026-12-10', ...over });
const SETTLED = Date.parse('2026-12-12T00:00:00Z') / 1000;
const event = (id: number, day: string, status = 'DONE') =>
  ({ id, event_date: day, event_status: status, event_details: JSON.stringify({ campaign_type: 'sponsoredProducts', record_type: 'spCampaigns', requested_at: SETTLED }) });

describe('Ads rows for eStore Factory', () => {
  beforeEach(() => { findBySfUserId.mockReset(); query.mockReset(); });

  it('answers only the rows of the newest report of each done day, paged by id', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    query
      .mockResolvedValueOnce([[event(7, '2026-12-10'), event(8, '2026-12-09', 'NO_DATA')]])
      .mockResolvedValueOnce([[{ _id: 11, date: '2026-12-10', cost: 1.5 }, { _id: 12, date: '2026-12-10', cost: 2 }, { _id: 13, date: '2026-12-10', cost: 3 }]]);
    const answer = await esfAdsRowsService.adsRows(body({ limit: 2 }));
    expect(answer.days).toEqual({ done: ['2026-12-10'], noData: ['2026-12-09'], missing: [] });
    expect(answer.rows).toEqual([{ date: '2026-12-10', cost: 1.5 }, { date: '2026-12-10', cost: 2 }]);
    expect(answer.next).toBe(12);
    expect(answer.fetchedAt).toBe(SETTLED);
    const [sql, params] = query.mock.calls[1] as [string, unknown[]];
    expect(sql).toContain('FROM `sp_campaigns_report`');
    expect(sql).toContain('system_event_process_id IN (?)');
    expect(params).toEqual(['123', '2026-12-09', '2026-12-10', [7], 0, 3]);
  });

  it('asks no rows when no day is done', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    query.mockResolvedValueOnce([[]]);
    const answer = await esfAdsRowsService.adsRows(body());
    expect(answer).toMatchObject({ rows: [], next: null, days: { missing: ['2026-12-09', '2026-12-10'] } });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('refuses a report it does not share, bad days, and an unknown person', async () => {
    await expect(esfAdsRowsService.adsRows(body({ reportTypeId: 'spPurchasedProduct' }))).rejects.toMatchObject({ status: 400 });
    await expect(esfAdsRowsService.adsRows(body({ from: '2026-12-10', to: '2026-12-01' }))).rejects.toMatchObject({ status: 400 });
    findBySfUserId.mockResolvedValue(undefined);
    await expect(esfAdsRowsService.adsRows(body())).rejects.toMatchObject({ status: 404 });
  });

  it('keywords: a day saved without campaign / ad group names is missing, never partial', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    const kw = (id: number, day: string) => ({ id, event_date: day, event_status: 'DONE',
      event_details: JSON.stringify({ campaign_type: 'sponsoredProducts', record_type: 'keywords', requested_at: SETTLED }) });
    query
      .mockResolvedValueOnce([[kw(7, '2026-12-10'), kw(8, '2026-12-09')]])
      .mockResolvedValueOnce([[{ day: '2026-12-09' }]])
      .mockResolvedValueOnce([[{ _id: 1, date: '2026-12-10', keywordId: '55', campaignName: 'C' }]]);
    const answer = await esfAdsRowsService.adsRows(body({ reportTypeId: 'spKeywords' }));
    expect(answer.days).toEqual({ done: ['2026-12-10'], noData: [], missing: ['2026-12-09'] });
    const [badSql, badParams] = query.mock.calls[1] as [string, unknown[]];
    expect(badSql).toContain('FROM `sp_keywords_report`');
    expect(badSql).toContain('`campaign_id` IS NULL');
    expect([...(badParams[3] as number[])].sort()).toEqual([7, 8]);
    const [, rowParams] = query.mock.calls[2] as [string, unknown[]];
    expect(rowParams[3]).toEqual([7]);
    expect(answer.rows).toEqual([{ date: '2026-12-10', keywordId: '55', campaignName: 'C' }]);
  });

  it('search terms: read from the search-term table for the days of search-term events', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    const st = { id: 9, event_date: '2026-12-10', event_status: 'DONE',
      event_details: JSON.stringify({ campaign_type: 'sponsoredProducts', record_type: 'spSearchTerm', is_search_term: true, requested_at: SETTLED }) };
    query.mockResolvedValueOnce([[st]]).mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([[{ _id: 1, date: '2026-12-10', searchTerm: 'red hat', cost: 1.25 }]]);
    const answer = await esfAdsRowsService.adsRows(body({ reportTypeId: 'spSearchTerm', from: '2026-12-10', to: '2026-12-10' }));
    expect(answer.days.done).toEqual(['2026-12-10']);
    expect((query.mock.calls[1] as [string])[0]).toContain('`ad_group_name` IS NULL');
    const [sql] = query.mock.calls[2] as [string, unknown[]];
    expect(sql).toContain('FROM `sp_search_term_report`');
    expect(sql).toContain('`search_term` AS `searchTerm`');
    expect(answer.rows).toEqual([{ date: '2026-12-10', searchTerm: 'red hat', cost: 1.25 }]);
  });

  it('SP targeting: targets events only (not search terms), days saved without keywordType are missing', async () => {
    findBySfUserId.mockResolvedValue({ id: 1, db_name: 'esf_db_x' });
    const ev = (id: number, day: string, extra: Record<string, unknown> = {}) => ({ id, event_date: day, event_status: 'DONE',
      event_details: JSON.stringify({ campaign_type: 'SPONSORED_PRODUCTS', record_type: 'targets', requested_at: SETTLED, ...extra }) });
    query
      .mockResolvedValueOnce([[ev(7, '2026-12-10'), ev(8, '2026-12-09'), ev(9, '2026-12-10', { is_search_term: true })]])
      .mockResolvedValueOnce([[{ day: '2026-12-09' }]])
      .mockResolvedValueOnce([[{ _id: 1, date: '2026-12-10', keywordId: '55', keywordType: 'TARGETING_EXPRESSION', targeting: 'asin="B0X"', cost: 2 }]]);
    const answer = await esfAdsRowsService.adsRows(body({ reportTypeId: 'spTargeting' }));
    expect(answer.days).toEqual({ done: ['2026-12-10'], noData: [], missing: ['2026-12-09'] });
    expect((query.mock.calls[1] as [string])[0]).toContain('`keyword_type` IS NULL');
    const [sql, params] = query.mock.calls[2] as [string, unknown[]];
    expect(sql).toContain('FROM `sp_targeting_report`');
    expect(sql).toContain('`keyword_type` AS `keywordType`');
    expect(params[3]).toEqual([7]);
    expect(answer.rows).toEqual([{ date: '2026-12-10', keywordId: '55', keywordType: 'TARGETING_EXPRESSION', targeting: 'asin="B0X"', cost: 2 }]);
  });
});

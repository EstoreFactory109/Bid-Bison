/**
 * Pins the November 2026 pipeline audit fixes:
 *  - SB keywords / search-term saves replace only their own profile's rows,
 *    and a legacy row with a NULL profile/marketplace is replaced too;
 *  - a failed ROLLBACK never hides the error that caused it;
 *  - credential lookups take only the live (not soft-deleted) row, newest
 *    first, and match an ADV profile the way the backend does;
 *  - one region map for the client and the saved rows;
 *  - the shared throttle deferral and error-path write guard.
 */

import { describe, expect, it, vi } from 'vitest';
import type mysql from 'mysql2/promise';
import { deleteWhere, getTableConfig, saveAdvData } from '../savers/advSaver';
import { getAdvCredentials, getSpCredentials } from '../db/queries';
import { regionLabel } from '../utils/marketplaceRegion';
import { TIMEZONE_BY_MARKETPLACE } from '../utils/marketplaceTimezone';
import { closeQuietly, safeRollback } from '../utils/sql';
import { advRecordType, deferSpThrottle, guardedWrite } from '../crons/shared';
import { SpRateLimitedError } from '../utils/spRateLimiter';

type Call = { sql: string; params: unknown[] };

function fakeConn(opts: { columns?: string[]; failOn?: RegExp; rollbackFails?: boolean; rows?: unknown[] } = {}) {
  const calls: Call[] = [];
  const conn = {
    beginTransaction: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
    rollback: vi.fn(async () => { if (opts.rollbackFails) throw new Error('rollback failed'); }),
    end: vi.fn(async () => {}),
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      if (sql.includes('information_schema')) {
        return [(opts.columns ?? []).map(COLUMN_NAME => ({ COLUMN_NAME })), []];
      }
      if (opts.failOn && opts.failOn.test(sql)) throw new Error('insert failed');
      return [opts.rows ?? [], []];
    }),
  };
  return { conn: conn as unknown as mysql.Connection, calls, raw: conn };
}

describe('SB keywords and search terms are replaced per profile, not per day', () => {
  it.each([
    ['SPONSORED_BRANDS', 'keywords'],
    ['SPONSORED_BRANDS', 'sbSearchTerm'],
    ['SPONSORED_BRANDS', 'search_term'],
  ])('%s/%s deletes on report_date + marketplace_id + profile_id', (c, r) => {
    expect(getTableConfig(c, r)!.deleteKeys).toEqual(['report_date', 'marketplace_id', 'profile_id']);
  });

  it('the DELETE is scoped to the profile and also replaces legacy NULL-profile rows', async () => {
    const { conn, calls } = fakeConn({
      columns: ['report_date', 'marketplace_id', 'profile_id', 'keyword', 'system_event_process_id'],
    });

    await saveAdvData(conn, 'SPONSORED_BRANDS', 'keywords',
      [{ date: '2026-11-01', keywordText: 'shoes' }], 1, 'US', 'ATVPDKIKX0DER', 'P1');

    const del = calls.filter(c => /^\s*DELETE/i.test(c.sql));
    expect(del).toHaveLength(1);
    expect(del[0]!.sql).toContain('`report_date` = ?');
    expect(del[0]!.sql).toContain('(`marketplace_id` = ? OR `marketplace_id` IS NULL)');
    expect(del[0]!.sql).toContain('(`profile_id` = ? OR `profile_id` IS NULL)');
    expect(del[0]!.params).toEqual(['2026-11-01', 'ATVPDKIKX0DER', 'P1']);
  });
});

describe('deleteWhere', () => {
  it('leaves non-scope keys as a plain equality, NULL included (unchanged behaviour)', () => {
    expect(deleteWhere(['report_date', 'campaign_id'], ['2026-11-01', null])).toEqual({
      where: '`report_date` = ? AND `campaign_id` = ?',
      params: ['2026-11-01', null],
    });
  });

  it('without replaceNullScope every key stays a plain equality (old behaviour for SP/SD/ST)', () => {
    expect(deleteWhere(['report_date', 'marketplace_id', 'profile_id'], ['2026-11-01', 'M', 'P1'])).toEqual({
      where: '`report_date` = ? AND `marketplace_id` = ? AND `profile_id` = ?',
      params: ['2026-11-01', 'M', 'P1'],
    });
  });

  it('with replaceNullScope a NULL scope value matches NULL rows only', () => {
    expect(deleteWhere(['report_date', 'profile_id'], ['2026-11-01', null], true)).toEqual({
      where: '`report_date` = ? AND `profile_id` IS NULL',
      params: ['2026-11-01'],
    });
  });

  it('only the three SB tables replace NULL-scope rows', () => {
    expect(getTableConfig('SPONSORED_PRODUCTS', 'spTargeting')!.replaceNullScope).toBeUndefined();
    expect(getTableConfig('SPONSORED_BRANDS', 'keywords')!.replaceNullScope).toBe(true);
  });
});

describe('a failed ROLLBACK never replaces the original error', () => {
  it('saveAdvData rethrows the insert error, not the rollback error', async () => {
    const { conn, raw } = fakeConn({
      columns: ['report_date', 'marketplace_id', 'profile_id', 'campaign_id'],
      failOn: /^\s*INSERT/i,
      rollbackFails: true,
    });

    await expect(saveAdvData(conn, 'SPONSORED_PRODUCTS', 'campaigns',
      [{ date: '2026-11-01', campaignId: '1' }], 1, 'US', 'ATVPDKIKX0DER', 'P1'))
      .rejects.toThrow('insert failed');
    expect(raw.rollback).toHaveBeenCalledOnce();
  });

  it('safeRollback and closeQuietly swallow their own failure', async () => {
    const { conn, raw } = fakeConn({ rollbackFails: true });
    await expect(safeRollback(conn)).resolves.toBeUndefined();
    raw.end.mockRejectedValueOnce(new Error('already closed'));
    await expect(closeQuietly(conn)).resolves.toBeUndefined();
    await expect(closeQuietly(null)).resolves.toBeUndefined();
  });
});

describe('credential lookups take the live row', () => {
  const details = JSON.stringify({ refresh_token: 'r', client_id: 'c', profile_id: 'P1' });

  it('SP: active only, newest first', async () => {
    const { conn, calls } = fakeConn({ rows: [{ id: 9, credential_details: details }] });
    const creds = await getSpCredentials(conn, 'ATVPDKIKX0DER');
    expect(creds).toMatchObject({ id: 9, refresh_token: 'r' });
    expect(calls[0]!.sql).toContain('status = 1 AND deleted_at IS NULL');
    expect(calls[0]!.sql).toMatch(/ORDER BY id DESC\s+LIMIT 1/);
  });

  it('ADV with a profile: matches the column or the id inside credential_details', async () => {
    const { conn, calls } = fakeConn({ rows: [{ id: 3, credential_details: details }] });
    await getAdvCredentials(conn, 'ATVPDKIKX0DER', 'P1');
    const sql = calls[0]!.sql;
    expect(sql).toContain('status = 1 AND deleted_at IS NULL');
    expect(sql).toContain("COALESCE(profile_id, IF(JSON_VALID(credential_details)");
    expect(sql).toMatch(/ORDER BY id DESC\s+LIMIT 1/);
    expect(calls[0]!.params).toEqual(['Advertising-API', 'ATVPDKIKX0DER', 'P1']);
  });

  it('ADV without a profile: no profile condition', async () => {
    const { conn, calls } = fakeConn({ rows: [] });
    expect(await getAdvCredentials(conn, 'ATVPDKIKX0DER')).toBeNull();
    expect(calls[0]!.sql).not.toContain('COALESCE');
    expect(calls[0]!.params).toEqual(['Advertising-API', 'ATVPDKIKX0DER']);
  });
});

describe('marketplace region and timezone', () => {
  it('regionLabel follows the SP-API client map, unknown = NA', () => {
    expect(regionLabel('ATVPDKIKX0DER')).toBe('NA');
    expect(regionLabel('A1F83G8C2ARO7P')).toBe('EU');
    expect(regionLabel('A28R8C7NBKEWEA')).toBe('EU'); // Ireland
    expect(regionLabel('A21TJRUUN4KGV')).toBe('EU');  // India is on the EU endpoint
    expect(regionLabel('A1VC38T7YXB528')).toBe('FE');
    expect(regionLabel('UNKNOWN')).toBe('NA');
  });

  it('Ireland has a timezone', () => {
    expect(TIMEZONE_BY_MARKETPLACE['A28R8C7NBKEWEA']).toBe('Europe/Dublin');
  });
});

describe('cron shared helpers', () => {
  it('advRecordType coerces every is_search_term spelling', () => {
    for (const v of [true, 1, 'true', '1']) {
      expect(advRecordType({ is_search_term: v, record_type: 'keywords' })).toBe('search_term');
    }
    expect(advRecordType({ is_search_term: 0, record_type: 'keywords' })).toBe('keywords');
  });

  it('guardedWrite logs instead of throwing', async () => {
    await expect(guardedWrite('x', async () => { throw new Error('db down'); }, { userId: 1, eventId: 2 }))
      .resolves.toBeUndefined();
  });

  it('deferSpThrottle: not a throttle -> null', async () => {
    const { conn } = fakeConn();
    expect(await deferSpThrottle(conn, new Error('boom'), 1, {}, { userId: 1, noteContext: '', resetToPending: false }))
      .toBeNull();
  });

  it('deferSpThrottle: a failing deferral write is contained', async () => {
    const { conn, raw } = fakeConn();
    raw.execute.mockRejectedValueOnce(new Error('db down'));
    const details: Record<string, unknown> = {};
    const out = await deferSpThrottle(conn, new SpRateLimitedError('createReport', 'seller', 60_000, true), 1,
      details, { userId: 1, noteContext: '', resetToPending: false });
    expect(out).toMatchObject({ fromAmazon: true, throttled: 1, deferred: true });
    expect(details['throttled']).toBe(1);
  });
});

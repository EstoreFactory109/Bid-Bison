import type { RowDataPacket } from 'mysql2';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { InternalRequestError } from './internal-provisioning.service.js';
import { daysBetween } from '../utils/esf-shared-ads.util.js';
import { ADS_ROW_REPORTS, ADS_ROWS_MAX_LIMIT, lacksRequiredSql, pickAdsDays, selectList, type AdsDayEvent } from '../utils/esf-ads-rows.util.js';

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;
const PROFILE_RE = /^\d{1,20}$/;

export type AdsRowsAnswer = {
  days: { done: string[]; noData: string[]; missing: string[] };
  fetchedAt: number;
  rows: Record<string, unknown>[];
  next: number | null;
};

/**
 * The Ads rows Bid Bison stored for a profile and days, under Amazon's column names (POST /internal/v1/data/ads-rows,
 * scope data:read; utils/esf-ads-rows.util.ts). Paged by row id: pass `next` back as `after`. Read only.
 */
async function adsRows(body: unknown): Promise<AdsRowsAnswer> {
  const b = (body ?? {}) as Record<string, unknown>;
  const sfUserId = typeof b['sfUserId'] === 'string' ? b['sfUserId'].trim() : '';
  const profileId = String(b['profileId'] ?? '').trim();
  const key = `${String(b['adProduct'] ?? '')}/${String(b['reportTypeId'] ?? '')}`;
  const from = String(b['from'] ?? '');
  const to = String(b['to'] ?? '');
  const after = Math.max(0, Math.floor(Number(b['after']) || 0));
  const limit = Math.min(ADS_ROWS_MAX_LIMIT, Math.max(1, Math.floor(Number(b['limit']) || 5000)));
  if (!UUIDISH.test(sfUserId)) throw new InternalRequestError(400, 'sfUserId is required');
  if (!PROFILE_RE.test(profileId)) throw new InternalRequestError(400, 'profileId is required');
  const report = ADS_ROW_REPORTS[key];
  if (!report) throw new InternalRequestError(400, 'That Ads report is not shared');
  const allDays = daysBetween(from, to);
  if (!allDays.length) throw new InternalRequestError(400, 'from and to must be days (YYYY-MM-DD), at most 62 apart');

  const user = await esfAccountRepository.findBySfUserId(sfUserId);
  if (!user) throw new InternalRequestError(404, 'No account for this person');
  const empty: AdsRowsAnswer = { days: { done: [], noData: [], missing: allDays }, fetchedAt: 0, rows: [], next: null };
  if (!user.db_name) return empty;

  const pool = getTenantPool(user.db_name);
  const [events] = await pool.query<RowDataPacket[]>(
    `SELECT id, DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date, event_status, event_details FROM system_event_processes
      WHERE profile_id = ? AND event_date BETWEEN ? AND ? AND event_status IN ('DONE', 'NO_DATA')`,
    [profileId, from, to],
  );
  const days = pickAdsDays(events as AdsDayEvent[], key, from, to);
  // A day whose rows lack a column SellerQI needs (saved before Bid Bison asked Amazon for it) is missing, never partial.
  const lacks = lacksRequiredSql(report.required);
  if (lacks && Object.keys(days.done).length) {
    const [bad] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT DATE_FORMAT(report_date, '%Y-%m-%d') AS day FROM \`${report.table}\`
        WHERE profile_id = ? AND report_date BETWEEN ? AND ? AND system_event_process_id IN (?) AND (${lacks})`,
      [profileId, from, to, Object.values(days.done)],
    );
    for (const { day } of bad as { day: string }[]) {
      if (days.done[day] === undefined) continue;
      delete days.done[day];
      days.missing.push(day);
    }
    days.missing.sort();
  }
  const eventIds = Object.values(days.done);
  let rows: Record<string, unknown>[] = [];
  if (eventIds.length) {
    const [found] = await pool.query<RowDataPacket[]>(
      `SELECT id AS \`_id\`, ${selectList(report.columns)} FROM \`${report.table}\`
        WHERE profile_id = ? AND report_date BETWEEN ? AND ? AND system_event_process_id IN (?) AND id > ?
        ORDER BY id LIMIT ?`,
      [profileId, from, to, eventIds, after, limit + 1],
    );
    rows = found as Record<string, unknown>[];
  }
  const more = rows.length > limit;
  if (more) rows = rows.slice(0, limit);
  const next = more ? Number(rows[rows.length - 1]?.['_id']) : null;
  for (const r of rows) delete r['_id'];
  return {
    days: { done: Object.keys(days.done).sort(), noData: days.noData, missing: days.missing },
    fetchedAt: days.fetchedAt,
    rows,
    next,
  };
}

export const esfAdsRowsService = { adsRows };

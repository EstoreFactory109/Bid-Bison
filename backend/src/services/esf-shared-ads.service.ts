import type { RowDataPacket } from 'mysql2';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { InternalRequestError } from './internal-provisioning.service.js';
import { SHAREABLE_ADS_REPORTS, daysBetween, pickSharedAdsReports, type AdsEventRow, type SharedAdsAnswer } from '../utils/esf-shared-ads.util.js';

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;
const PROFILE_RE = /^\d{1,20}$/;

/**
 * "Which Ads campaign reports does Bid Bison already have for this profile and these days?" (POST /internal/v1/data/ads-reports,
 * scope data:read). Answers Amazon report ids; eStore Factory downloads them from Amazon with its own token. Read only.
 */
async function adsReports(body: unknown): Promise<SharedAdsAnswer> {
  const b = (body ?? {}) as Record<string, unknown>;
  const sfUserId = typeof b['sfUserId'] === 'string' ? b['sfUserId'].trim() : '';
  const profileId = String(b['profileId'] ?? '').trim();
  const key = `${String(b['adProduct'] ?? '')}/${String(b['reportTypeId'] ?? '')}`;
  const from = String(b['from'] ?? '');
  const to = String(b['to'] ?? '');
  if (!UUIDISH.test(sfUserId)) throw new InternalRequestError(400, 'sfUserId is required');
  if (!PROFILE_RE.test(profileId)) throw new InternalRequestError(400, 'profileId is required');
  if (!SHAREABLE_ADS_REPORTS[key]) throw new InternalRequestError(400, 'That Ads report is not shared');
  const days = daysBetween(from, to);
  if (!days.length) throw new InternalRequestError(400, 'from and to must be days (YYYY-MM-DD), at most 62 apart');

  const user = await esfAccountRepository.findBySfUserId(sfUserId);
  if (!user) throw new InternalRequestError(404, 'No account for this person');
  if (!user.db_name) return { reports: [], noData: [], missing: days };
  const [rows] = await getTenantPool(user.db_name).query<RowDataPacket[]>(
    `SELECT event_date, event_status, event_details FROM system_event_processes
      WHERE profile_id = ? AND event_date BETWEEN ? AND ? AND event_status IN ('DONE', 'NO_DATA')`,
    [profileId, from, to],
  );
  return pickSharedAdsReports(rows as AdsEventRow[], key, from, to, Math.floor(Date.now() / 1000));
}

export const esfSharedAdsService = { adsReports };

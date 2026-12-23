import type { RowDataPacket } from 'mysql2';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { InternalRequestError } from './internal-provisioning.service.js';
import {
  PRODUCT_GROUPS_MAX, PRODUCT_SOURCES, combineProductDays, daysOfRequest, parseGroupSpec, pickProductDays, productGroupsSql,
  type ProductEvent, type PresentRow,
} from '../utils/esf-ads-product.util.js';

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;
const PROFILE_RE = /^\d{1,20}$/;

export type ProductGroup = Record<string, unknown> & {
  spend: number; sales: number; purchases: number; unitsSoldClicks: number; clicks: number; impressions: number; rows: number;
};
export type ProductGroupsAnswer = {
  days: { done: string[]; noData: string[]; missing: string[] };
  fetchedAt: number;
  groups: ProductGroup[];
  /** More groups than the limit: nothing is answered, SellerQI keeps its own (never a part). */
  tooMany: boolean;
};

type Pool = ReturnType<typeof getTenantPool>;
/** One table's days (pickProductDays), with SD days whose rows carry no numbers moved to missing. */
async function pickSource(pool: Pool, s: (typeof PRODUCT_SOURCES)[number], events: ProductEvent[], profileId: string, days: string[]) {
  const [present] = await pool.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(report_date, '%Y-%m-%d') AS day, system_event_process_id AS eventId FROM \`${s.table}\`
      WHERE profile_id = ? AND report_date IN (?) GROUP BY report_date, system_event_process_id`,
    [profileId, days],
  );
  const pick = pickProductDays(events, present as PresentRow[], s.key, days);
  // SD rows saved before Bid Bison asked Amazon for their numbers (central fetch step 2) have none: those days are missing.
  if (s.adType === 'SD' && Object.keys(pick.done).length) {
    const [bad] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT DATE_FORMAT(report_date, '%Y-%m-%d') AS day FROM \`${s.table}\`
        WHERE profile_id = ? AND report_date IN (?) AND system_event_process_id IN (?) AND cost IS NULL`,
      [profileId, Object.keys(pick.done), Object.values(pick.done)],
    );
    for (const { day } of bad as { day: string }[]) {
      if (pick.done[day] === undefined) continue;
      delete pick.done[day];
      pick.missing.push(day);
    }
    pick.missing.sort();
  }
  return pick;
}

/**
 * Per-product Ads numbers summed by the keys asked (POST /internal/v1/data/ads-product-groups, scope data:read;
 * utils/esf-ads-product.util.ts). Groups only over the days both SP and SD have; the rest are `missing` (or `noData`). Read only.
 */
async function productGroups(body: unknown): Promise<ProductGroupsAnswer> {
  const b = (body ?? {}) as Record<string, unknown>;
  const sfUserId = typeof b['sfUserId'] === 'string' ? b['sfUserId'].trim() : '';
  const profileId = String(b['profileId'] ?? '').trim();
  const from = String(b['from'] ?? '');
  const to = String(b['to'] ?? '');
  const limit = Math.min(PRODUCT_GROUPS_MAX, Math.max(1, Math.floor(Number(b['limit']) || PRODUCT_GROUPS_MAX)));
  if (!UUIDISH.test(sfUserId)) throw new InternalRequestError(400, 'sfUserId is required');
  if (!PROFILE_RE.test(profileId)) throw new InternalRequestError(400, 'profileId is required');
  let spec;
  try { spec = parseGroupSpec(b); } catch (e) { throw new InternalRequestError(400, (e as Error).message); }
  const days = daysOfRequest(from, to, b['onlyDays']);
  if (!days.length) throw new InternalRequestError(400, 'from and to must be days (YYYY-MM-DD), at most 62 apart');

  const user = await esfAccountRepository.findBySfUserId(sfUserId);
  if (!user) throw new InternalRequestError(404, 'No account for this person');
  const empty: ProductGroupsAnswer = { days: { done: [], noData: [], missing: days }, fetchedAt: 0, groups: [], tooMany: false };
  if (!user.db_name) return empty;

  const pool = getTenantPool(user.db_name);
  const [events] = await pool.query<RowDataPacket[]>(
    `SELECT id, DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date, event_status, event_details FROM system_event_processes
      WHERE profile_id = ? AND event_date IN (?) AND event_status IN ('DONE', 'NO_DATA')`,
    [profileId, days],
  );
  const picks: Record<string, ReturnType<typeof pickProductDays>> = {};
  for (const s of PRODUCT_SOURCES) {
    try {
      picks[s.adType] = await pickSource(pool, s, events as ProductEvent[], profileId, days);
    } catch (err) {
      // A tenant not migrated yet (sd_asins_report without its numbers): those days are missing, never zero.
      if ((err as { code?: string }).code !== 'ER_BAD_FIELD_ERROR') throw err;
      picks[s.adType] = { done: {}, noData: [], missing: days, fetchedAt: 0 };
    }
  }
  const measured = combineProductDays(picks['SP']!, picks['SD']!, days);
  const answer: ProductGroupsAnswer = {
    days: { done: measured.done, noData: measured.noData, missing: measured.missing },
    fetchedAt: measured.fetchedAt,
    groups: [],
    tooMany: false,
  };
  const parts = (['SP', 'SD'] as const)
    .filter((t) => measured.ids[t].length)
    .map((t) => ({ adType: t, days: measured.done, ids: measured.ids[t] }));
  if (!parts.length) return answer;
  const { sql, params } = productGroupsSql(spec, parts, profileId, limit);
  const [found] = await pool.query<RowDataPacket[]>(sql, params);
  const rows = found as Record<string, unknown>[];
  if (rows.length > limit) return { ...answer, days: { done: [], noData: [], missing: days }, tooMany: true };
  answer.groups = rows.map((r) => {
    const { spendC, salesC, rowCount, firstAdType, ...rest } = r;
    const g: ProductGroup = {
      ...rest,
      spend: Number(spendC) / 100,
      sales: Number(salesC) / 100,
      purchases: Number(r['purchases']) || 0,
      unitsSoldClicks: Number(r['unitsSoldClicks']) || 0,
      clicks: Number(r['clicks']) || 0,
      impressions: Number(r['impressions']) || 0,
      rows: Number(rowCount) || 0,
    };
    if (firstAdType !== undefined) g['adType'] = firstAdType;
    return g;
  });
  return answer;
}

export const esfAdsProductService = { productGroups };

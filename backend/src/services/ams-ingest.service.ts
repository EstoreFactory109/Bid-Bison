/**
 * ams-ingest.service.ts — writes Amazon Marketing Stream records into tenant DBs.
 *
 * ROUTING. Queues are shared by every tenant, and a record identifies its owner only by
 * Amazon's numeric `advertiser_id` + `marketplace_id` — an id nothing else in the system stores.
 * So ownership is LEARNED: the first time an unknown advertiser appears, each live subscription
 * on that marketplace whose advertiser is still unknown is checked for one of the record's
 * campaign ids in its tenant's all_campaign_list (campaign ids are globally unique). Matches are
 * persisted to ams_subscriptions.advertiser_id, so the lookup happens once per advertiser.
 * One advertiser may map to several tenants (an agency and its seller can both connect it).
 *
 * WRITES. Upserts keyed on Amazon's idempotency_id: a revised record (invalidated clicks, late
 * conversions) replaces the earlier version.
 */
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { AmsIngestJobData } from '../lib/queue.js';
import {
  BUDGET_COLUMNS, CONVERSION_COLUMNS, TRAFFIC_COLUMNS,
  mapBudgetRow, mapConversionRow, mapTrafficRow, recordCampaignId, recordDataset,
  type AmsRecord,
} from '../utils/ams-message.util.js';
import { amsSubscriptionRepository, type AmsSubscriptionRow } from '../repositories/ams-subscription.repository.js';
import { amsSchemaBackfillService } from './user-db-migration.service.js';
import { dataFetchGate } from './data-fetch-gate.service.js';
import { logger } from '../utils/logger.js';

interface Tenant { userId: number; dbName: string; profileId: string }

const ROUTE_TTL_MS = 5 * 60_000;
const routeCache = new Map<string, { tenants: Tenant[]; expires: number }>();
const schemaEnsured = new Set<string>();
const lastTouch = new Map<string, number>();

function dedupeTenants(rows: AmsSubscriptionRow[]): Tenant[] {
  const seen = new Map<string, Tenant>();
  for (const r of rows) {
    seen.set(`${r.user_id}|${r.profile_id}`, { userId: r.user_id, dbName: r.db_name, profileId: r.profile_id });
  }
  return [...seen.values()];
}

async function tenantOwnsCampaign(t: Tenant, campaignIds: string[]): Promise<boolean> {
  const [rows] = await getTenantPool(t.dbName).query<RowDataPacket[]>(
    `SELECT 1 FROM all_campaign_list
     WHERE campaign_id IN (${campaignIds.map(() => '?').join(',')})
       AND (profile_id = ? OR profile_id IS NULL)
     LIMIT 1`,
    [...campaignIds, t.profileId],
  ).catch(() => [[] as RowDataPacket[], null]);
  return (rows as RowDataPacket[]).length > 0;
}

async function resolveTenants(advertiserId: string, marketplaceId: string, records: AmsRecord[]): Promise<Tenant[]> {
  const key = `${advertiserId}|${marketplaceId}`;
  const hit = routeCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.tenants;

  const subs = await amsSubscriptionRepository.findRoutable(marketplaceId);
  let tenants = dedupeTenants(subs.filter((s) => s.advertiser_id === advertiserId));

  if (!tenants.length) {
    const campaignIds = [...new Set(records.map(recordCampaignId).filter((c): c is string => !!c))].slice(0, 20);
    if (campaignIds.length) {
      const unknown = dedupeTenants(subs.filter((s) => !s.advertiser_id));
      for (const t of unknown) {
        if (await tenantOwnsCampaign(t, campaignIds)) {
          await amsSubscriptionRepository.setAdvertiserId(t.userId, t.profileId, advertiserId);
          tenants.push(t);
          logger.info(`ams-ingest: learned advertiser ${advertiserId}/${marketplaceId} → userId=${t.userId} profile=${t.profileId}`);
        }
      }
    }
  }

  routeCache.set(key, { tenants, expires: Date.now() + ROUTE_TTL_MS });
  return tenants;
}

async function upsertRows(pool: Pool, table: string, columns: readonly string[], rows: unknown[][], updateSql: string): Promise<void> {
  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const batch = rows.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO ${table} (${columns.join(', ')})
       VALUES ${batch.map(() => `(${columns.map(() => '?').join(',')})`).join(',')}
       ON DUPLICATE KEY UPDATE ${updateSql}`,
      batch.flat(),
    );
  }
}

const updateAllExcept = (columns: readonly string[], keys: string[]) =>
  columns.filter((c) => !keys.includes(c)).map((c) => `${c} = VALUES(${c})`).join(', ');

// Budget readings arrive out of order; keep the newest. usage_updated_at is assigned LAST
// because MySQL evaluates the SET list left to right against the already-updated row.
const BUDGET_UPDATE = [
  'marketplace_id', 'advertising_product_type', 'budget', 'budget_usage_percentage', 'received_at',
].map((c) => `${c} = IF(VALUES(usage_updated_at) >= usage_updated_at, VALUES(${c}), ${c})`)
  .concat('usage_updated_at = GREATEST(usage_updated_at, VALUES(usage_updated_at))')
  .join(', ');

// The data-fetch gate is one main-DB read per call; batches arrive continuously, so its
// answer is held per user for a few minutes.
const GATE_TTL_MS = 5 * 60_000;
const gateCache = new Map<number, { allowed: boolean; expires: number }>();
async function fetchAllowed(userId: number): Promise<boolean> {
  const hit = gateCache.get(userId);
  if (hit && hit.expires > Date.now()) return hit.allowed;
  const allowed = await dataFetchGate.isReportFetchAllowed(userId);
  gateCache.set(userId, { allowed, expires: Date.now() + GATE_TTL_MS });
  return allowed;
}

async function writeForTenant(t: Tenant, dataset: string, records: AmsRecord[]): Promise<number> {
  // A no-card seller past the cut-off gets no background data, streamed or polled.
  if (!(await fetchAllowed(t.userId))) return 0;
  if (!schemaEnsured.has(t.dbName)) {
    await amsSchemaBackfillService.ensureForTenant(t.dbName);
    schemaEnsured.add(t.dbName);
  }
  const pool = getTenantPool(t.dbName);
  const receivedAt = Math.floor(Date.now() / 1000);

  if (dataset === 'sp-traffic') {
    const rows = records.map((r) => mapTrafficRow(r, receivedAt)).filter((r): r is unknown[] => !!r);
    if (rows.length) await upsertRows(pool, 'ams_sp_traffic_hourly', TRAFFIC_COLUMNS, rows, updateAllExcept(TRAFFIC_COLUMNS, ['idempotency_id']));
    return rows.length;
  }
  if (dataset === 'sp-conversion') {
    const rows = records.map((r) => mapConversionRow(r, receivedAt)).filter((r): r is unknown[] => !!r);
    if (rows.length) await upsertRows(pool, 'ams_sp_conversion_hourly', CONVERSION_COLUMNS, rows, updateAllExcept(CONVERSION_COLUMNS, ['idempotency_id']));
    return rows.length;
  }
  if (dataset === 'budget-usage') {
    const rows = records.map((r) => mapBudgetRow(r, receivedAt)).filter((r): r is unknown[] => !!r);
    if (rows.length) await upsertRows(pool, 'ams_budget_usage', BUDGET_COLUMNS, rows, BUDGET_UPDATE);
    return rows.length;
  }
  return 0;
}

async function touch(t: Tenant, dataset: string): Promise<void> {
  const key = `${t.userId}|${t.profileId}|${dataset}`;
  if (Date.now() - (lastTouch.get(key) ?? 0) < 60_000) return;
  lastTouch.set(key, Date.now());
  await amsSubscriptionRepository.touchLastMessage(t.userId, t.profileId, dataset).catch(() => {});
}

export async function processAmsBatch(data: AmsIngestJobData): Promise<{ written: number; dropped: number }> {
  // Group by (dataset, advertiser, marketplace) — the unit of routing.
  const groups = new Map<string, { dataset: string; advertiserId: string; marketplaceId: string; records: AmsRecord[] }>();
  let dropped = 0;
  for (const r of data.records) {
    const dataset = recordDataset(r, data.queueDataset);
    const advertiserId = String(r['advertiser_id'] ?? '');
    const marketplaceId = String(r['marketplace_id'] ?? '');
    if (!advertiserId || !marketplaceId) { dropped += 1; continue; }
    const key = `${dataset}|${advertiserId}|${marketplaceId}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { dataset, advertiserId, marketplaceId, records: [] });
    g.records.push(r);
  }

  let written = 0;
  for (const g of groups.values()) {
    const tenants = await resolveTenants(g.advertiserId, g.marketplaceId, g.records);
    if (!tenants.length) { dropped += g.records.length; continue; }
    for (const t of tenants) {
      written += await writeForTenant(t, g.dataset, g.records);
      await touch(t, g.dataset);
    }
  }
  return { written, dropped };
}


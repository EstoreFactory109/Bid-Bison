import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { CampaignSyncJobData } from '../types/advertising.types.js';

interface AmazonCampaign {
  campaignId: string;
  name?: string;
  state?: string;
  budget?: number;
  budgetType?: string;
  portfolioId?: string;
  startDate?: string;
  endDate?: string;
  targetingType?: string;
}

interface RawListResponse {
  campaigns?: unknown[];
  nextToken?: string;
}

// Amazon dates arrive as "20241201" (YYYYMMDD). MySQL DATE columns need "2024-12-01".
function parseAmazonDate(d: unknown): string | undefined {
  if (!d || typeof d !== 'string') return undefined;
  if (/^\d{8}$/.test(d)) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  return d; // already has dashes or other recognisable format
}

function parseListResponse(raw: unknown): { items: unknown[]; nextToken?: string } {
  if (Array.isArray(raw)) return { items: raw };
  if (raw && typeof raw === 'object') {
    const r = raw as RawListResponse;
    return {
      items: Array.isArray(r.campaigns) ? r.campaigns : [],
      nextToken: r.nextToken ?? undefined,
    };
  }
  return { items: [] };
}

/** Normalize campaign list item — budget may be a nested object (v3). */
function normalizeListItem(row: Record<string, unknown>): AmazonCampaign | null {
  const campaignId = String(row['campaignId'] ?? row['campaign_id'] ?? '');
  if (!campaignId) return null;
  let budget: number | undefined;
  let budgetType: string | undefined;
  const b = row['budget'];
  if (b !== null && b !== undefined && typeof b === 'object') {
    const o = b as { budget?: number; budgetType?: string };
    budget = o.budget !== undefined ? Number(o.budget) : undefined;
    budgetType = o.budgetType;
  } else if (typeof b === 'number') {
    budget = b;
  }
  return {
    campaignId,
    name:          row['name'] as string | undefined,
    state:         (row['state'] as string | undefined)?.toUpperCase(),
    budget,
    budgetType:    budgetType ?? (row['budgetType'] as string | undefined),
    portfolioId:   row['portfolioId'] as string | undefined,
    startDate:     parseAmazonDate(row['startDate']),
    endDate:       parseAmazonDate(row['endDate']),
    targetingType: row['targetingType'] as string | undefined,
  };
}

// method: 'POST' means use POST /path with JSON body (SB v4 uses this instead of GET with query params)
// stateFilter overrides the default per-ad-type: SP/SD use lowercase; SB POST uses an array body
type AdTypeEntry = { adType: string; path: string; acceptType: string; method?: 'POST'; stateFilter?: string };

const AD_TYPE_ENTRIES: AdTypeEntry[] = [
  // SP: use the v2 path — /sp/campaigns (v3, no prefix) requires SigV4 auth; /v2/sp/campaigns uses LWA Bearer.
  // v2 returns a plain array which parseListResponse handles via the Array.isArray branch.
  { adType: 'SPONSORED_PRODUCTS', path: '/v2/sp/campaigns',      acceptType: 'application/json', stateFilter: 'enabled,paused,archived' },
  { adType: 'SPONSORED_BRANDS',   path: '/sb/v4/campaigns/list', acceptType: 'application/json', method: 'POST' },
  // SD v2 API requires lowercase state values; uppercase triggers a 400.
  { adType: 'SPONSORED_DISPLAY',  path: '/sd/campaigns',         acceptType: 'application/json', stateFilter: 'enabled,paused,archived' },
];

const PAGE_SIZE = 100;
const MAX_PAGES = 100; // safety cap — 100 pages × 100 = 10,000 campaigns max

async function fetchAllCampaigns(
  client: AmazonAdvertisingClient,
  entry: AdTypeEntry,
  userId: string,
): Promise<unknown[]> {
  const all: unknown[] = [];
  let nextToken: string | undefined;
  let startIndex = 0; // fallback offset for APIs that return arrays (SD, SP v2)
  let page = 0;

  do {
    let raw: unknown;

    if (entry.method === 'POST') {
      // SB v4: POST with nextToken pagination
      const body: Record<string, unknown> = {
        stateFilter: ['ENABLED', 'PAUSED', 'ARCHIVED'],
        maxResults: PAGE_SIZE,
      };
      if (nextToken) body['nextToken'] = nextToken;
      raw = await client.post<unknown>(entry.path, body, entry.acceptType)
        .catch((err: Error) => {
          // 404 on SB almost always means the account is not Brand-Registered on Amazon.
          if (err.message.includes('404')) {
            logger.info(`campaign-sync: ${entry.adType} skipped userId=${userId} — account may not be Brand-Registered (SB requires brand registry)`);
          } else {
            logger.warn(`campaign-sync: ${entry.adType} page ${page} fetch failed userId=${userId}: ${err.message}`);
          }
          return null;
        });
    } else {
      // SP / SD: GET with count + startIndex.
      // Also pass nextToken when present (SP v3 returns one; SD does not).
      const params: Record<string, string> = {
        stateFilter: entry.stateFilter ?? 'enabled,paused,archived',
        count: String(PAGE_SIZE),
        startIndex: String(startIndex),
      };
      if (nextToken) params['nextToken'] = nextToken;
      raw = await client.get<unknown>(entry.path, params, entry.acceptType)
        .catch((err: Error) => {
          logger.warn(`campaign-sync: ${entry.adType} page ${page} fetch failed userId=${userId}: ${err.message}`);
          return null;
        });
    }

    if (!raw) break;

    const { items, nextToken: next } = parseListResponse(raw);
    all.push(...items);
    page++;

    logger.info(`campaign-sync: ${entry.adType} page ${page} fetched ${items.length} campaigns (total so far: ${all.length}) userId=${userId}`);

    if (items.length < PAGE_SIZE) break; // last page

    // Advance: use server-issued nextToken when available, otherwise increment startIndex offset.
    // SD returns plain arrays (no nextToken); SP v3 returns nextToken; this handles both.
    if (next) {
      nextToken = next;
    } else {
      nextToken = undefined;
      startIndex += items.length;
    }

  } while (page < MAX_PAGES);

  return all;
}

async function syncCampaigns(data: CampaignSyncJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);
  const nowSec = Math.floor(Date.now() / 1000);

  await pool.query(
    `INSERT INTO system_event_processes
       (event_name, event_type, event_status, priority, marketplace_id, created_at, updated_at)
     VALUES ('Campaign List Sync', 'GET_ALL_CAMPAIGN_LIST', 'IN_PROGRESS', 'MEDIUM', ?, NOW(), NOW())`,
    [data.marketplaceId],
  ).catch(() => null);

  // Fetch all Advertising-API profiles for this marketplace.
  // COALESCE handles legacy rows where profile_id column is NULL but the value
  // is stored inside credential_details JSON (saved before the column was populated).
  const [credRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
     FROM user_credentials
     WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`,
    [data.marketplaceId],
  );

  const profiles = credRows
    .map(r => String(r['profile_id'] ?? ''))
    .filter(Boolean);

  if (!profiles.length) {
    logger.info(`campaign-sync: no Advertising-API credentials for marketplace=${data.marketplaceId} userId=${data.userId}`);
    return;
  }

  let totalUpserted = 0;

  for (const profileId of profiles) {
    const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId, profileId);
    logger.info(`campaign-sync: syncing profileId=${profileId} marketplace=${data.marketplaceId} userId=${data.userId}`);

    for (const entry of AD_TYPE_ENTRIES) {
      const rows = await fetchAllCampaigns(client, entry, data.userId);
      let upserted = 0;

      for (const item of rows) {
        const c = normalizeListItem(item as Record<string, unknown>);
        if (!c) continue;
        try {
          // UPDATE first — filter by profile_id so two accounts on the same marketplace
          // never overwrite each other's campaigns.
          const [upd] = await pool.query(
            `UPDATE all_campaign_list
             SET campaign_name=?, state=?, budget_amount=?, budget_type=?,
                 portfolio_id=?, start_date=?, end_date=?, targeting_settings=?,
                 ad_type=?, updated_at=?
             WHERE campaign_id=? AND marketplace_id=? AND profile_id=?`,
            [
              c.name ?? null, c.state ?? null, c.budget ?? null, c.budgetType ?? null,
              c.portfolioId ?? null, c.startDate ?? null, c.endDate ?? null,
              c.targetingType ?? null, entry.adType, nowSec,
              c.campaignId, data.marketplaceId, profileId,
            ],
          );
          if ((upd as { affectedRows: number }).affectedRows === 0) {
            await pool.query(
              `INSERT INTO all_campaign_list
                 (campaign_id, campaign_name, state, budget_amount, budget_type, portfolio_id,
                  start_date, end_date, targeting_settings, marketplace_id, profile_id, ad_type,
                  created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                c.campaignId, c.name ?? null, c.state ?? null, c.budget ?? null,
                c.budgetType ?? null, c.portfolioId ?? null,
                c.startDate ?? null, c.endDate ?? null, c.targetingType ?? null,
                data.marketplaceId, profileId, entry.adType, nowSec, nowSec,
              ],
            );
          }
          upserted++;
        } catch (e) {
          logger.warn(`campaign-sync: upsert error userId=${data.userId} profileId=${profileId} ${entry.adType} campaignId=${c.campaignId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      logger.info(`campaign-sync: upserted ${upserted}/${rows.length} ${entry.adType} profileId=${profileId} userId=${data.userId}`);
      totalUpserted += upserted;
    }
  }

  logger.info(`campaign-sync: total ${totalUpserted} campaigns upserted userId=${data.userId} marketplace=${data.marketplaceId} profiles=${profiles.length}`);
}

let lastError = '';

function isInfraFailure(message: string): boolean {
  return message.includes('ENOTFOUND') || message.includes('ECONNREFUSED');
}

const campaignSyncWorker = new Worker<CampaignSyncJobData>(
  QUEUE_NAMES.CAMPAIGN_SYNC,
  async (job) => {
    await syncCampaigns(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 2,
    autorun: false,
  },
);

campaignSyncWorker.on('completed', (job) => {
  logger.info(`campaign-sync completed jobId=${job.id} userId=${job.data.userId}`);
});

campaignSyncWorker.on('failed', (job, err) => {
  if (isInfraFailure(err.message)) {
    logger.warn(`campaign-sync skipped (DB unreachable) jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
    return;
  }
  logger.error(`campaign-sync failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

campaignSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`campaign-sync worker error: ${text}`);
});

void campaignSyncWorker.run().catch((err) => {
  logger.error(`campaign-sync worker failed to start: ${String(err)}`);
});

export { campaignSyncWorker };

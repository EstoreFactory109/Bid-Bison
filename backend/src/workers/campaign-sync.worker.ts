import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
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
  // SP v3 list endpoint — POST like SB; returns { campaigns: [...], nextToken }
  { adType: 'SPONSORED_PRODUCTS', path: '/sp/campaigns/list',    acceptType: 'application/vnd.spCampaign.v3+json', method: 'POST' },
  { adType: 'SPONSORED_BRANDS',   path: '/sb/v4/campaigns/list',  acceptType: 'application/vnd.sbCampaign.v4+json', method: 'POST' },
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
      // SP v3 POST list: stateFilter is { include: [...] }
      const body: Record<string, unknown> = {
        stateFilter: { include: ['ENABLED', 'PAUSED', 'ARCHIVED'] },
        maxResults: PAGE_SIZE,
      };
      if (nextToken) body['nextToken'] = nextToken;
      raw = await client.post<unknown>(entry.path, body, entry.acceptType)
        .catch((err: Error) => {
          logger.warn(`campaign-sync: ${entry.adType} page ${page} fetch failed userId=${userId}: ${err.message}`);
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
      if (entry.adType === 'SPONSORED_BRANDS' && page === 0) {
        logger.info(`campaign-sync: SB GET ${entry.path} params=${JSON.stringify(params)} acceptType=${entry.acceptType}`);
      }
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

// Tenant DBs for which the all_campaign_list identity index has been ensured
// this process — so the one-time cleanup + DDL runs at most once per tenant here.
const identityIndexEnsured = new Set<string>();

/**
 * Ensure `all_campaign_list` holds exactly one row per campaign identity
 * (campaign_id, marketplace_id, ad_type) — the key the sync upsert matches on.
 *
 * Historically the UPDATE-then-INSERT was not atomic (worker concurrency + legacy
 * rows with a different profile_id), so duplicates accumulated and inflated the
 * campaign count shown to users. This:
 *   1. collapses any existing duplicates to the newest row (MAX(id)) per identity,
 *   2. adds a UNIQUE index so future writes dedupe atomically via the
 *      INSERT ... ON DUPLICATE KEY UPDATE above.
 *
 * Idempotent and fully guarded — a failure is logged and never aborts a sync, and
 * is left un-memoized so it is retried on the next run.
 */
async function ensureCampaignIdentityIndex(
  pool: ReturnType<typeof getTenantPool>,
  dbName: string,
): Promise<void> {
  if (identityIndexEnsured.has(dbName)) return;
  try {
    await pool.query(
      `DELETE t FROM all_campaign_list t
       JOIN (
         SELECT MAX(id) AS keep_id, campaign_id, marketplace_id, ad_type
         FROM all_campaign_list
         GROUP BY campaign_id, marketplace_id, ad_type
       ) k
         ON t.campaign_id    <=> k.campaign_id
        AND t.marketplace_id <=> k.marketplace_id
        AND t.ad_type        <=> k.ad_type
       WHERE t.id <> k.keep_id`,
    );
    const [idxRows] = await pool.query<RowDataPacket[]>(
      `SHOW INDEX FROM all_campaign_list WHERE Key_name = 'uq_all_campaign_identity'`,
    );
    if ((idxRows as RowDataPacket[]).length === 0) {
      await pool.query(
        `ALTER TABLE all_campaign_list
         ADD UNIQUE INDEX uq_all_campaign_identity (campaign_id, marketplace_id, ad_type)`,
      );
    }
    identityIndexEnsured.add(dbName);
    logger.info(`campaign-sync: ensured all_campaign_list identity index for ${dbName}`);
  } catch (err) {
    logger.warn(
      `campaign-sync: ensureCampaignIdentityIndex failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`,
    );
    // Intentionally not memoized on failure — retried on the next sync.
  }
}

/**
 * Persists this profile's Amazon portfolios into `campaign_portfolios` so campaign rows can
 * resolve a portfolio NAME from the portfolio_id they already store.
 *
 * Best-effort by design: portfolios are supplementary display data, so a failure here (no
 * portfolios configured, a permissions error, an Amazon hiccup) logs and returns rather than
 * failing the campaign sync that follows it.
 */
async function syncPortfolios(
  client: AmazonAdvertisingClient,
  dbName: string,
  marketplaceId: string,
  userId: string,
): Promise<void> {
  try {
    const resp = await client.post<{ portfolios?: Array<Record<string, unknown>> }>(
      '/portfolios/list',
      {},
      'application/vnd.portfolios.v3+json',
    );
    const portfolios = resp?.portfolios ?? [];
    if (!portfolios.length) return;

    let saved = 0;
    for (const p of portfolios) {
      const portfolioId = String(p['portfolioId'] ?? '');
      const name = p['name'] as string | undefined;
      if (!portfolioId || !name) continue;
      // Amazon nests the cap as { budget: { amount, currencyCode, policy } }.
      const budget = (p['budget'] ?? {}) as Record<string, unknown>;
      try {
        await advertisingRepository.upsertPortfolio(dbName, {
          portfolio_id:  portfolioId,
          name,
          state:         (p['state'] as string | undefined) ?? undefined,
          in_budget:     p['inBudget'] === false ? 0 : 1,
          amount:        budget['amount'] !== undefined ? Number(budget['amount']) : undefined,
          currency_code: budget['currencyCode'] as string | undefined,
          policy:        budget['policy'] as string | undefined,
          marketplace_id: marketplaceId,
        });
        saved++;
      } catch (e) {
        logger.warn(`campaign-sync: portfolio upsert failed userId=${userId} portfolioId=${portfolioId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    logger.info(`campaign-sync: synced ${saved}/${portfolios.length} portfolios userId=${userId} marketplace=${marketplaceId}`);
  } catch (err) {
    logger.warn(`campaign-sync: portfolio sync skipped userId=${userId} marketplace=${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function syncCampaigns(data: CampaignSyncJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  // Marker row for this sync cycle. Capture its id so we can close it out to a
  // terminal status once the run finishes. An unresolved IN_PROGRESS marker is
  // flipped to PENDING by the Python reset_stuck_events watchdog and then inflates
  // users.pending_reports forever (nothing else consumes GET_ALL_CAMPAIGN_LIST rows).
  const markerRes = await pool.query<ResultSetHeader>(
    `INSERT INTO system_event_processes
       (event_name, event_type, event_status, priority, marketplace_id, created_at, updated_at)
     VALUES ('Campaign List Sync', 'GET_ALL_CAMPAIGN_LIST', 'IN_PROGRESS', 0, ?, NOW(), NOW())`,
    [data.marketplaceId],
  ).then(([res]) => res).catch(() => null);
  const markerId: number | null = markerRes?.insertId ?? null;

  const closeMarker = (status: 'DONE' | 'FAILED'): Promise<void> => {
    if (!markerId) return Promise.resolve();
    return pool
      .query(`UPDATE system_event_processes SET event_status = ?, updated_at = NOW() WHERE id = ?`, [status, markerId])
      .then(() => undefined)
      .catch((err: Error) =>
        logger.warn(`campaign-sync: failed to close marker ${status} id=${markerId} userId=${data.userId}: ${err.message}`),
      );
  };

  // finally (not catch) so the marker is also closed on the early `no profiles` return.
  let threw = false;
  try {
    await runCampaignSync(data, pool);
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    await closeMarker(threw ? 'FAILED' : 'DONE');
  }
}

async function runCampaignSync(
  data: CampaignSyncJobData,
  pool: ReturnType<typeof getTenantPool>,
): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);

  // Fetch all Advertising-API profiles for this marketplace.
  // COALESCE handles legacy rows where profile_id column is NULL but the value
  // is stored inside credential_details JSON (saved before the column was populated).
  const [credRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
     FROM user_credentials
     WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`,
    [data.marketplaceId],
  );

  const profiles = [...new Set(
    credRows.map(r => String(r['profile_id'] ?? '')).filter(Boolean),
  )];

  if (!profiles.length) {
    logger.info(`campaign-sync: no Advertising-API credentials for marketplace=${data.marketplaceId} userId=${data.userId}`);
    return;
  }

  // One-time-per-process cleanup: collapse duplicate campaign rows and enforce the
  // identity unique index so the upserts below can dedupe atomically. Guarded.
  await ensureCampaignIdentityIndex(pool, data.dbName);

  // Captured before syncing so we can tell "first campaigns ever synced for this
  // marketplace" apart from a routine daily refresh — see the auto-heal hook below.
  const [preCountRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS c FROM all_campaign_list WHERE marketplace_id = ?`,
    [data.marketplaceId],
  ).catch(() => [[{ c: 0 }] as unknown as RowDataPacket[]]);
  const hadCampaignsBefore = Number((preCountRows as RowDataPacket[])[0]?.['c'] ?? 0) > 0;

  let totalUpserted = 0;

  for (const profileId of profiles) {
    const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId, profileId);
    logger.info(`campaign-sync: syncing profileId=${profileId} marketplace=${data.marketplaceId} userId=${data.userId}`);

    // Campaigns carry only a portfolio_id; the human-readable name lives in
    // campaign_portfolios, which until now was written ONLY by the create/update-portfolio
    // actions. So unless a user happened to create a portfolio through our own UI, the table
    // stayed empty and every "Portfolio" cell rendered blank even though portfolio_id was set.
    // Refresh it here so the name is available wherever campaigns are listed.
    await syncPortfolios(client, data.dbName, data.marketplaceId, data.userId);

    for (const entry of AD_TYPE_ENTRIES) {
      const rows = await fetchAllCampaigns(client, entry, data.userId);
      let upserted = 0;

      for (const item of rows) {
        const c = normalizeListItem(item as Record<string, unknown>);
        if (!c) continue;
        try {
          // UPDATE first — match on (campaign_id, marketplace_id) only so that
          // legacy rows with profile_id=NULL get updated in place rather than
          // leaving an orphan row that doubles the campaign count.
          const [upd] = await pool.query(
            `UPDATE all_campaign_list
             SET campaign_name=?, state=?, budget_amount=?, budget_type=?,
                 portfolio_id=?, start_date=?, end_date=?, targeting_settings=?,
                 profile_id=?, updated_at=?
             WHERE campaign_id=? AND marketplace_id=? AND ad_type=?
             LIMIT 1`,
            [
              c.name ?? null, c.state ?? null, c.budget ?? null, c.budgetType ?? null,
              c.portfolioId ?? null, c.startDate ?? null, c.endDate ?? null,
              c.targetingType ?? null, profileId, nowSec,
              c.campaignId, data.marketplaceId, entry.adType,
            ],
          );
          if ((upd as { affectedRows: number }).affectedRows === 0) {
            // ON DUPLICATE KEY UPDATE guards the race where a concurrent job
            // inserted the same (campaign_id, marketplace_id, ad_type) after our
            // UPDATE found 0 rows. It only triggers once the uq_all_campaign_identity
            // unique index exists (added by ensureCampaignIdentityIndex); without
            // the index it is inert and behaves like a plain INSERT.
            await pool.query(
              `INSERT INTO all_campaign_list
                 (campaign_id, campaign_name, state, budget_amount, budget_type, portfolio_id,
                  start_date, end_date, targeting_settings, marketplace_id, profile_id, ad_type,
                  created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE
                 campaign_name=VALUES(campaign_name), state=VALUES(state),
                 budget_amount=VALUES(budget_amount), budget_type=VALUES(budget_type),
                 portfolio_id=VALUES(portfolio_id), start_date=VALUES(start_date),
                 end_date=VALUES(end_date), targeting_settings=VALUES(targeting_settings),
                 profile_id=VALUES(profile_id), updated_at=VALUES(updated_at)`,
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

  // This client had zero synced campaigns before this run and now has some — if they belong
  // to an agency, replay that agency's existing broadcast rules/strategies/day-parting configs
  // now that there's something for them to apply to (the migration-time attempt almost always
  // no-ops with no_campaigns since a brand-new client has nothing connected yet).
  if (!hadCampaignsBefore && totalUpserted > 0) {
    void autoHealAgencyRulesOnFirstSync(data.userId);
  }
}

async function autoHealAgencyRulesOnFirstSync(userId: string): Promise<void> {
  try {
    const { userManagementRepository } = await import('../repositories/user-management.repository.js');
    const { agencyBroadcastService } = await import('../services/agency-broadcast.service.js');
    const agencyIds = await userManagementRepository.getAgencyIdsForSeller(userId);
    for (const agencyId of agencyIds) {
      const summary = await agencyBroadcastService.applyAgencyRulesToClient(String(agencyId), Number(userId));
      logger.info(`campaign-sync: auto-healed agency ${agencyId} rules for client ${userId} on first sync`, summary);
    }
  } catch (err) {
    logger.warn(`campaign-sync: autoHealAgencyRulesOnFirstSync failed for userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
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

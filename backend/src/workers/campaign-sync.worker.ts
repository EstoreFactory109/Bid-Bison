import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import { isInfraFailure } from '../utils/error-cause.util.js';
import { outsideChangeService, type CampaignSnapshotRow } from '../services/outside-change.service.js';
import { placementsOf } from '../utils/outside-change.util.js';
import { userSettingRepository } from '../repositories/user-setting.repository.js';

/** Off-Amazon settings shapes already logged by this process (one line per new shape). */
const offAmazonShapesSeen = new Set<string>();
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import { checkSdBidControl } from '../services/sd-bid-control.service.js';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { mapAmazonSbAd, summarizeSbAds } from '../utils/sb-creative.util.js';
import type { CampaignSyncJobData, SbAdRecord } from '../types/advertising.types.js';
import { portfolioYmd } from '../utils/portfolio-budget.util.js';
import type { SbCampaignUpsertRow } from '../repositories/advertising.repository.js';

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
const costTypeEnsured = new Set<string>();
async function ensureCostTypeColumn(dbName: string): Promise<void> {
  if (costTypeEnsured.has(dbName)) return;
  try {
    const { maxBidSchemaService } = await import('../services/user-db-migration.service.js');
    await maxBidSchemaService.ensureForTenant(dbName);
    costTypeEnsured.add(dbName);
  } catch (e) {
    logger.warn(`campaign-sync: cost_type column not ensured db=${dbName}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

type AdTypeEntry = { adType: string; path: string; acceptType: string; method?: 'POST'; stateFilter?: string };

const AD_TYPE_ENTRIES: AdTypeEntry[] = [
  // SP v3 list endpoint — POST like SB; returns { campaigns: [...], nextToken }
  { adType: 'SPONSORED_PRODUCTS', path: '/sp/campaigns/list',    acceptType: 'application/vnd.spCampaign.v3+json', method: 'POST' },
  { adType: 'SPONSORED_BRANDS',   path: '/sb/v4/campaigns/list',  acceptType: 'application/vnd.sbCampaign.v4+json', method: 'POST' },
  // SD v2 API requires lowercase state values; uppercase triggers a 400.
  { adType: 'SPONSORED_DISPLAY',  path: '/sd/campaigns',         acceptType: 'application/json', stateFilter: 'enabled,paused,archived' },
];

const PAGE_SIZE = 100;
const MAX_PAGES = 100; // safety cap, 100 pages × 100 = 10,000 campaigns max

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

// ─── Ad group sync ───────────────────────────────────────────────────────────

const adGroupIndexEnsured = new Set<string>();

/**
 * Ensure `advertising_campaign_ad_groups` holds exactly one row per
 * (ad_group_id, marketplace_id) and carries a UNIQUE index on that pair.
 *
 * The index is what makes the batched INSERT ... ON DUPLICATE KEY UPDATE below idempotent.
 * Without it that statement degrades to a plain INSERT and the table would grow by a full
 * copy of every ad group on each sync — the same trap `ensureCampaignIdentityIndex` exists to
 * avoid for all_campaign_list. So the caller treats a failure here as "skip the sync", rather
 * than risking unbounded duplicate rows.
 *
 * Returns true when the table is safe to upsert into. Memoized per DB per process.
 */
async function ensureAdGroupIdentityIndex(
  pool: ReturnType<typeof getTenantPool>,
  dbName: string,
): Promise<boolean> {
  if (adGroupIndexEnsured.has(dbName)) return true;
  try {
    // Collapse any pre-existing duplicates to the newest row before the unique index is added,
    // otherwise ALTER TABLE would fail on the existing data.
    await pool.query(
      `DELETE t FROM advertising_campaign_ad_groups t
       JOIN (
         SELECT MAX(id) AS keep_id, ad_group_id, marketplace_id
         FROM advertising_campaign_ad_groups
         GROUP BY ad_group_id, marketplace_id
       ) k
         ON t.ad_group_id    <=> k.ad_group_id
        AND t.marketplace_id <=> k.marketplace_id
       WHERE t.id <> k.keep_id`,
    );
    const [idx] = await pool.query<RowDataPacket[]>(
      `SHOW INDEX FROM advertising_campaign_ad_groups WHERE Key_name = 'uq_ad_group_identity'`,
    );
    if ((idx as RowDataPacket[]).length === 0) {
      await pool.query(
        `ALTER TABLE advertising_campaign_ad_groups
         ADD UNIQUE INDEX uq_ad_group_identity (ad_group_id, marketplace_id)`,
      );
    }
    adGroupIndexEnsured.add(dbName);
    return true;
  } catch (err) {
    logger.warn(`campaign-sync: ensureAdGroupIdentityIndex failed for ${dbName}, skipping ad-group sync: ${err instanceof Error ? err.message : String(err)}`);
    return false; // intentionally not memoized, retried next run
  }
}

type AdGroupSource = { adType: string; path: string; acceptType?: string; method: 'POST' | 'GET' };

// Verified against the live API: SP and SB expose POST /list (SP also returns defaultBid; SB
// has no ad-group bid at all — its bids live on keywords). SD still only has the older v2 GET
// collection endpoint and returns 405 for POST /list.
const AD_GROUP_SOURCES: AdGroupSource[] = [
  { adType: 'SPONSORED_PRODUCTS', path: '/sp/adGroups/list',    acceptType: 'application/vnd.spAdGroup.v3+json',          method: 'POST' },
  { adType: 'SPONSORED_BRANDS',   path: '/sb/v4/adGroups/list', acceptType: 'application/vnd.sbadgroupresource.v4+json',  method: 'POST' },
  { adType: 'SPONSORED_DISPLAY',  path: '/sd/adGroups',                                                                   method: 'GET'  },
];

/**
 * Syncs this profile's ad groups into `advertising_campaign_ad_groups` so the ad-group list can
 * show Ad Group State and Default Bid. Those columns existed in the schema but nothing ever
 * populated them: the table was only written when a user created an ad group through our own UI,
 * so for every synced account it stayed empty and both columns rendered blank.
 *
 * Each page is upserted as it arrives rather than accumulating the whole account in memory, and
 * each page is written as ONE batched multi-row statement rather than a query per ad group.
 * Best-effort: a failure logs and returns without disturbing the campaign sync around it.
 */
async function syncAdGroups(
  client: AmazonAdvertisingClient,
  pool: ReturnType<typeof getTenantPool>,
  data: CampaignSyncJobData,
): Promise<string[]> {
  // Enabled/paused SD ad groups of this profile, for the bid-control check after the sync.
  const sdLive: string[] = [];
  if (!(await ensureAdGroupIdentityIndex(pool, data.dbName))) return sdLive;

  let totalSaved = 0;

  for (const src of AD_GROUP_SOURCES) {
    let nextToken: string | undefined;
    let startIndex = 0;
    let page = 0;

    do {
      let raw: unknown;
      try {
        if (src.method === 'POST') {
          const body: Record<string, unknown> = { maxResults: PAGE_SIZE };
          if (nextToken) body['nextToken'] = nextToken;
          raw = await client.post<unknown>(src.path, body, src.acceptType);
        } else {
          raw = await client.get<unknown>(src.path, {
            // Explicit, lowercase (SD v2 rejects uppercase) and including archived — same filter
            // the SD campaign fetch uses — so every SD ad group that appears in a report gets a
            // state row, not just the ones Amazon's default filter happens to return.
            stateFilter: 'enabled,paused,archived',
            count: String(PAGE_SIZE),
            startIndex: String(startIndex),
          }, src.acceptType);
        }
      } catch (err) {
        // A missing entitlement for one ad type must not stop the other two.
        logger.warn(`campaign-sync: ad-group ${src.adType} page ${page} fetch failed userId=${data.userId}: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }

      const r = raw as { adGroups?: unknown[]; nextToken?: string } | unknown[] | null;
      const items: unknown[] = Array.isArray(r) ? r : (r?.adGroups ?? []);
      nextToken = Array.isArray(r) ? undefined : r?.nextToken;

      if (items.length) {
        const now = Math.floor(Date.now() / 1000);
        const values: Array<Array<string | number | null>> = [];
        for (const it of items) {
          const a = it as Record<string, unknown>;
          const adGroupId = String(a['adGroupId'] ?? '');
          if (!adGroupId) continue;
          if (src.adType === 'SPONSORED_DISPLAY' && ['enabled', 'paused'].includes(String(a['state'] ?? '').toLowerCase())) sdLive.push(adGroupId);
          // SB genuinely has no ad-group bid — store NULL rather than 0 so the UI can tell
          // "not applicable" apart from "a real bid of zero".
          const bid = a['defaultBid'];
          values.push([
            src.adType,
            String(a['campaignId'] ?? ''),
            adGroupId,
            (a['name'] as string | undefined) ?? null,
            // SD reports lowercase states ("enabled"); normalise so the UI's ENABLED check works.
            (a['state'] as string | undefined)?.toUpperCase() ?? null,
            bid === undefined || bid === null ? null : Number(bid),
            data.marketplaceId,
            now,
            now,
          ]);
        }

        if (values.length) {
          try {
            await pool.query(
              `INSERT INTO advertising_campaign_ad_groups
                 (advertising_type, campaign_id, ad_group_id, ad_group_name, ad_group_state,
                  default_bid, marketplace_id, created_at, updated_at)
               VALUES ?
               ON DUPLICATE KEY UPDATE
                 advertising_type = VALUES(advertising_type),
                 campaign_id      = VALUES(campaign_id),
                 ad_group_name    = VALUES(ad_group_name),
                 ad_group_state   = VALUES(ad_group_state),
                 default_bid      = VALUES(default_bid),
                 updated_at       = VALUES(updated_at)`,
              [values],
            );
            totalSaved += values.length;
          } catch (err) {
            logger.warn(`campaign-sync: ad-group upsert failed userId=${data.userId} ${src.adType}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }

      startIndex += PAGE_SIZE;
      page++;
      // Array responses (SD v2) have no token: stop once a short page comes back.
      if (!nextToken && (Array.isArray(r) ? items.length < PAGE_SIZE : true)) break;
    } while (page < MAX_PAGES);
  }

  if (totalSaved > 0) {
    logger.info(`campaign-sync: synced ${totalSaved} ad groups userId=${data.userId} marketplace=${data.marketplaceId}`);
  }
  return sdLive;
}

/**
 * Sync Sponsored Brands *creative* into `sb_campaigns_list`.
 *
 * The campaign loop below reads /sb/v4/campaigns/list, which returns only name, budget,
 * state and dates — there is no headline, logo, product list or landing page on an SB
 * campaign object. Those live on the ad (/sb/v4/ads), which nothing in this codebase
 * called, so every SB campaign showed up with no ad design regardless of whether it was
 * built here or in Amazon's console.
 *
 * One request per page covers the whole profile (no per-campaign fan-out), the ads are
 * grouped by campaign in memory, and the result is written as one batched upsert per
 * profile. `sbCampaigns` carries the campaign-level fields the same table wants, so the
 * two sources are merged into a single write rather than two passes over the table.
 *
 * Best-effort, exactly like syncPortfolios and syncAdGroups: an account without SB
 * entitlement, or an Amazon hiccup, logs and returns without disturbing the SP/SD sync.
 */
async function syncSbAds(
  client: AmazonAdvertisingClient,
  data: CampaignSyncJobData,
  profileId: string,
  sbCampaigns: Map<string, Omit<SbCampaignUpsertRow, 'campaign_id' | 'marketplace_id'>>,
): Promise<void> {
  if (!sbCampaigns.size) return;

  let ads: Record<string, unknown>[] = [];
  try {
    ads = await client.listSbAds();
  } catch (err) {
    logger.warn(`campaign-sync: SB ads fetch failed userId=${data.userId} profileId=${profileId}: ${err instanceof Error ? err.message : String(err)}`);
    // Still fall through: the campaign-level columns are worth storing even when the
    // creative could not be read, and the upsert COALESCEs so it cannot blank out
    // creative that an earlier run already saved.
  }

  const byCampaign = new Map<string, SbAdRecord[]>();
  for (const raw of ads) {
    const campaignId = String(raw['campaignId'] ?? '');
    if (!campaignId) continue;
    const list = byCampaign.get(campaignId);
    if (list) list.push(mapAmazonSbAd(raw));
    else byCampaign.set(campaignId, [mapAmazonSbAd(raw)]);
  }

  const rows: SbCampaignUpsertRow[] = [];
  for (const [campaignId, fields] of sbCampaigns) {
    const campaignAds = byCampaign.get(campaignId);
    rows.push({
      campaign_id:    campaignId,
      marketplace_id: data.marketplaceId,
      profile_id:     profileId,
      ...fields,
      // Only overwrite the creative columns when this run actually read ads for the
      // campaign; otherwise leave the stored values in place (see the COALESCE upsert).
      ...(campaignAds?.length ? summarizeSbAds(campaignAds) : {}),
    });
  }

  try {
    const saved = await advertisingRepository.upsertSbCampaignsLocal(data.dbName, rows);
    logger.info(
      `campaign-sync: synced ${saved} SB campaigns (${byCampaign.size} with creative, ${ads.length} ads) ` +
      `userId=${data.userId} profileId=${profileId}`,
    );
  } catch (err) {
    logger.warn(`campaign-sync: sb_campaigns_list upsert failed userId=${data.userId}: ${err instanceof Error ? err.message : String(err)}`);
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
          start_date:    portfolioYmd(budget['startDate']),
          end_date:      portfolioYmd(budget['endDate']),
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

  // Fetch all Advertising-API profiles for this marketplace (legacy rows included).
  const profiles = await userSettingRepository.listAdvertisingProfileIds(pool, data.marketplaceId);

  if (!profiles.length) {
    logger.info(`campaign-sync: no Advertising-API credentials for marketplace=${data.marketplaceId} userId=${data.userId}`);
    return;
  }

  // all_campaign_list.cost_type (vCPM vs CPC, for the account max bid) on older tenants.
  await ensureCostTypeColumn(data.dbName);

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

  // Budgets and placements Bid Bison last confirmed, read before this sync overwrites them:
  // what changed since, and was not Bid Bison, is an outside change.
  const snapshot: Map<string, CampaignSnapshotRow> | null = await outsideChangeService.campaignSnapshot(data.dbName, data.marketplaceId)
    .catch((err: Error) => { logger.warn(`campaign-sync: no outside-change baseline userId=${data.userId}: ${err.message}`); return null; });

  for (const profileId of profiles) {
    const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId, profileId);
    logger.info(`campaign-sync: syncing profileId=${profileId} marketplace=${data.marketplaceId} userId=${data.userId}`);

    // Campaigns carry only a portfolio_id; the human-readable name lives in
    // campaign_portfolios, which until now was written ONLY by the create/update-portfolio
    // actions. So unless a user happened to create a portfolio through our own UI, the table
    // stayed empty and every "Portfolio" cell rendered blank even though portfolio_id was set.
    // Refresh it here so the name is available wherever campaigns are listed.
    await syncPortfolios(client, data.dbName, data.marketplaceId, data.userId);

    // Ad Group State / Default Bid live only on Amazon's ad-group objects, not in any report
    // table, so they need their own fetch. Reuses this already-authenticated client rather than
    // standing up a separate queue and a second token refresh.
    const sdAdGroups = await syncAdGroups(client, pool, data);
    // Which SD ad groups have an Amazon cost control rule on (Amazon sets their bids).
    await checkSdBidControl(client, data, sdAdGroups);

    // SB campaign-level fields destined for sb_campaigns_list, collected as the SB page of
    // the loop below is walked so the ads sync can merge them into one write per profile.
    const sbCampaigns = new Map<string, Omit<SbCampaignUpsertRow, 'campaign_id' | 'marketplace_id'>>();
    const liveCampaigns: Array<{ campaign_id: string; budget: number | null; placements: { top: number; rest: number; product: number } | null }> = [];

    for (const entry of AD_TYPE_ENTRIES) {
      const rows = await fetchAllCampaigns(client, entry, data.userId);
      let upserted = 0;

      for (const item of rows) {
        const raw = item as Record<string, unknown>;
        const c = normalizeListItem(raw);
        if (!c) continue;
        if (entry.adType === 'SPONSORED_BRANDS') {
          // brandEntityId and servingStatus exist only on the SB v4 campaign object, so
          // they are read here rather than being added to the shared normalizeListItem.
          sbCampaigns.set(c.campaignId, {
            campaign_name:   c.name ?? null,
            budget:          c.budget ?? null,
            budget_type:     c.budgetType ?? null,
            state:           c.state ?? null,
            start_date:      c.startDate ?? null,
            portfolio_id:    c.portfolioId ?? null,
            serving_status:  raw['servingStatus'] !== undefined ? String(raw['servingStatus']) : null,
            brand_entity_id: raw['brandEntityId'] !== undefined ? String(raw['brandEntityId']) : null,
          });
        }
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
          // SB / SD cost type (cpc / vcpm): the account max bid must never cap a vCPM bid.
          const costType = raw['costType'];
          if (costType != null && entry.adType !== 'SPONSORED_PRODUCTS') {
            await pool.query(
              `UPDATE all_campaign_list SET cost_type = ? WHERE campaign_id = ? AND marketplace_id = ? AND ad_type = ?`,
              [String(costType).toLowerCase(), c.campaignId, data.marketplaceId, entry.adType],
            ).catch(() => { /* column not added yet on this tenant: next sync */ });
          }
          // SP placements come with the v3 campaign (dynamicBidding): kept, with the time they
          // were read, as the baseline for outside changes and the placement limit.
          const placements = entry.adType === 'SPONSORED_PRODUCTS' ? placementsOf(raw['dynamicBidding']) : null;
          if (placements) {
            await pool.query(
              `UPDATE all_campaign_list SET top_of_search_placement = ?, rest_of_search_placement = ?, product_pages_placement = ?, placements_synced_at = ?
                WHERE campaign_id = ? AND marketplace_id = ? AND ad_type = ?`,
              [placements.top, placements.rest, placements.product, nowSec, c.campaignId, data.marketplaceId, entry.adType],
            ).catch(() => { /* column not added yet on this tenant: next sync */ });
          }
          // SP bidding strategy (dynamicBidding.strategy: LEGACY_FOR_SALES, AUTO_FOR_SALES, MANUAL),
          // shown by B Mate's campaign settings. The column was never filled before.
          const strategy = entry.adType === 'SPONSORED_PRODUCTS'
            ? (raw['dynamicBidding'] as { strategy?: unknown } | undefined)?.strategy : undefined;
          if (typeof strategy === 'string' && strategy) {
            await pool.query(
              `UPDATE all_campaign_list SET bid_strategy = ? WHERE campaign_id = ? AND marketplace_id = ? AND ad_type = ?`,
              [strategy.slice(0, 100), c.campaignId, data.marketplaceId, entry.adType],
            ).catch(() => { /* column not added yet on this tenant: next sync */ });
          }
          // SP "Adjust reach on and off Amazon" (offAmazonSettings; '{}' = Amazon's default).
          if (entry.adType === 'SPONSORED_PRODUCTS' && raw['offAmazonSettings'] !== undefined) {
            const json = JSON.stringify(raw['offAmazonSettings'] ?? {});
            await pool.query(
              `UPDATE all_campaign_list SET off_amazon_settings = ? WHERE campaign_id = ? AND marketplace_id = ? AND ad_type = ?`,
              [json.slice(0, 2000), c.campaignId, data.marketplaceId, entry.adType],
            ).catch(() => { /* column not added yet on this tenant: next sync */ });
            // Amazon publishes no schema for it: the first non-default value seen is logged once,
            // so "Limit reach to Amazon" can be confirmed from real data (utils/off-amazon.util.ts).
            if (json !== '{}' && !offAmazonShapesSeen.has(json)) {
              offAmazonShapesSeen.add(json);
              logger.info(`campaign-sync: off-Amazon setting seen userId=${data.userId} campaign=${c.campaignId}: ${json.slice(0, 300)}`);
            }
          }
          liveCampaigns.push({ campaign_id: c.campaignId, budget: c.budget ?? null, placements });
        } catch (e) {
          logger.warn(`campaign-sync: upsert error userId=${data.userId} profileId=${profileId} ${entry.adType} campaignId=${c.campaignId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      logger.info(`campaign-sync: upserted ${upserted}/${rows.length} ${entry.adType} profileId=${profileId} userId=${data.userId}`);
      totalUpserted += upserted;
    }

    // Runs after the campaign loop so it has the full SB campaign set for this profile and
    // can pair each campaign with its ads in a single batched write.
    await syncSbAds(client, data, profileId, sbCampaigns);

    // Budgets and placements changed outside Bid Bison (History, limits, a note for Autopilot).
    if (snapshot) await outsideChangeService.afterCampaignSync({ userId: data.userId, dbName: data.dbName, marketplaceId: data.marketplaceId, client }, snapshot, liveCampaigns);
  }

  // "Bring values down to the limits" for budgets and placements, from the values just read.
  await outsideChangeService.enforceCampaignLimits(data.userId, data.dbName, data.marketplaceId);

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


const campaignSyncWorker = registerWorker(new Worker<CampaignSyncJobData>(
  QUEUE_NAMES.CAMPAIGN_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'campaign-sync')) return;
    await syncCampaigns(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 2,
    autorun: false,
  },
));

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

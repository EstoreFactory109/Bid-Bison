import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import {
  AmazonAdvertisingClient, type KeywordEntity, type ListingStatus, type ProductTargetEntity,
} from '../lib/amazon-advertising.client.js';
import { keywordEntityRepository } from '../repositories/keyword-entity.repository.js';
import { productTargetEntityRepository } from '../repositories/product-target-entity.repository.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import { maxBidService } from '../services/max-bid.service.js';
import { maxBidRepository } from '../repositories/max-bid.repository.js';
import { outsideChangeService, type BidSnapshotRow } from '../services/outside-change.service.js';

interface BidSyncJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
}

async function applyBidUpdates(
  pool: ReturnType<typeof getTenantPool>,
  keywords: { keywordId: string; bid: number }[],
  marketplaceId: string,
  reportTable: string,
): Promise<number> {
  const BATCH = 200;
  let updated = 0;

  for (let i = 0; i < keywords.length; i += BATCH) {
    const batch = keywords.slice(i, i + BATCH);
    const caseExpr = batch.map(() => 'WHEN ? THEN ?').join(' ');
    const inPlaceholders = batch.map(() => '?').join(',');
    const bidParams = batch.flatMap(k => [k.keywordId, k.bid]);
    const inParams = batch.map(k => k.keywordId);

    // bid_synced_at: Amazon confirmed this bid now (the baseline for outside-change checks).
    const [res] = await pool.query(
      `UPDATE all_targeting_list
       SET keyword_bid = CASE keyword_id ${caseExpr} ELSE keyword_bid END,
           updated_at = UNIX_TIMESTAMP(), bid_synced_at = UNIX_TIMESTAMP()
       WHERE keyword_id IN (${inPlaceholders}) AND marketplace_id = ?`,
      [...bidParams, ...inParams, marketplaceId],
    ).catch(() => [null]);
    if (res) updated += (res as any).affectedRows ?? 0;

    // Mirror into the report table so the rule evaluator reads fresh bids
    await pool.query(
      `UPDATE ${reportTable}
       SET keyword_bid = CASE keyword_id ${caseExpr} ELSE keyword_bid END,
           updated_at = UNIX_TIMESTAMP()
       WHERE keyword_id IN (${inPlaceholders}) AND marketplace_id = ?`,
      [...bidParams, ...inParams, marketplaceId],
    ).catch(() => null);
  }

  return updated;
}

/**
 * List every SP targeting clause and replace the tenant's mirror with it. Exported for tests.
 * Never throws: a failed listing leaves the previous mirror untouched.
 */
export async function mirrorSpTargets(
  client: Pick<AmazonAdvertisingClient, 'listAllSpTargets'>,
  dbName: string,
  marketplaceId: string,
  userId: string,
  onListed?: (targets: ProductTargetEntity[]) => Promise<void>,
): Promise<boolean> {
  let targets: ProductTargetEntity[];
  try {
    targets = await client.listAllSpTargets();
  } catch (err) {
    logger.warn(`bid-sync: SP target listing failed userId=${userId}: ${(err as Error).message}`);
    return false;
  }
  if (onListed) await onListed(targets).catch((err: Error) => logger.warn(`bid-sync: SP target bids failed userId=${userId}: ${err.message}`));
  try {
    const n = await productTargetEntityRepository.replaceProductTargetEntities(dbName, marketplaceId, targets);
    logger.info(`bid-sync: mirrored ${n} SP targeting clauses userId=${userId}`);
    return true;
  } catch (err) {
    logger.warn(`bid-sync: SP target mirror failed userId=${userId}: ${(err as Error).message}`);
    return false;
  }
}

async function syncKeywordBids(data: BidSyncJobData): Promise<void> {
  const { dbName, marketplaceId, userId } = data;
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const pool = getTenantPool(dbName);

  // The bids Bid Bison last confirmed, read before this sync overwrites them: what changed
  // since, and was not Bid Bison, is an outside change (services/outside-change.service.ts).
  // maxBidRepository.get makes sure the bid_synced_at column exists on older tenants.
  await maxBidRepository.get(dbName, marketplaceId).catch(() => null);
  const snapshot: Map<string, BidSnapshotRow> | null = await outsideChangeService.bidSnapshot(dbName, marketplaceId)
    .catch((err: Error) => { logger.warn(`bid-sync: no outside-change baseline userId=${userId}: ${err.message}`); return null; });
  const liveBids: Array<{ keywordId: string; bid: number }> = [];

  // The same listing calls also yield every keyword's text/match type/state, mirrored into
  // advertising_keyword_targeting — the complete keyword list the harvesting duplicate
  // checks read (the report-derived all_targeting_list misses keywords with no recent
  // activity). Mirrored only after a listing that completed: a failed fetch must not
  // wipe the previous copy.
  const mirrorEntities = async (
    adType: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS',
    entities: KeywordEntity[],
  ): Promise<void> => {
    try {
      const n = await keywordEntityRepository.replaceKeywordEntities(dbName, marketplaceId, adType, entities);
      logger.info(`bid-sync: mirrored ${n} ${adType} keyword entities userId=${userId}`);
    } catch (err) {
      logger.warn(`bid-sync: ${adType} keyword entity mirror failed userId=${userId}: ${(err as Error).message}`);
    }
  };

  // ── SP keywords ────────────────────────────────────────────────────────────
  logger.info(`bid-sync: fetching SP keyword bids userId=${userId} marketplace=${marketplaceId}`);
  const spEntities: KeywordEntity[] = [];
  let spListed = true;
  // A listing cut short (page cap, repeated token) still updates bids, but never replaces
  // the mirror: that would delete keywords that still exist.
  const spStatus: ListingStatus = { complete: false };
  const spKeywords = await client.listAllSpKeywords(spEntities, spStatus).catch((err: Error) => {
    spListed = false;
    logger.warn(`bid-sync: SP keyword fetch failed userId=${userId}: ${err.message}`);
    return [] as { keywordId: string; bid: number }[];
  });
  logger.info(`bid-sync: fetched ${spKeywords.length} SP keywords`);

  liveBids.push(...spKeywords);
  if (spKeywords.length) {
    const updated = await applyBidUpdates(pool, spKeywords, marketplaceId, 'sp_targeting_report');
    logger.info(`bid-sync: SP updated ${updated} rows userId=${userId}`);
  }
  if (spListed && spStatus.complete) await mirrorEntities('SPONSORED_PRODUCTS', spEntities);

  // ── SB keywords ────────────────────────────────────────────────────────────
  logger.info(`bid-sync: fetching SB keyword bids userId=${userId} marketplace=${marketplaceId}`);
  const sbEntities: KeywordEntity[] = [];
  let sbListed = true;
  const sbStatus: ListingStatus = { complete: false };
  const sbKeywords = await client.listAllSbKeywords(sbEntities, sbStatus).catch((err: Error) => {
    sbListed = false;
    logger.warn(`bid-sync: SB keyword fetch failed userId=${userId}: ${err.message}`);
    return [] as { keywordId: string; bid: number }[];
  });
  logger.info(`bid-sync: fetched ${sbKeywords.length} SB keywords`);

  liveBids.push(...sbKeywords);
  if (sbKeywords.length) {
    const updated = await applyBidUpdates(pool, sbKeywords, marketplaceId, 'sb_targeting_report');
    logger.info(`bid-sync: SB updated ${updated} rows userId=${userId}`);
  }
  if (sbListed && sbStatus.complete) await mirrorEntities('SPONSORED_BRANDS', sbEntities);

  // ── SP targeting clauses (entity mirror only) ─────────────────────────────────
  // Mirrored into advertising_product_targeting so "is this ASIN already a product target?"
  // (Keyword Harvesting, ASIN search terms) sees targets that have not served recently.
  // listAllSpTargets throws on a failed or truncated listing, and only a completed one
  // replaces the stored copy.
  // Their live bids go into all_targeting_list as well: SP auto groups (close/loose match,
  // substitutes, complements) and product targets were never refreshed there, so the Keyword
  // Report and the ad-group bid range showed whatever the report row first carried.
  await mirrorSpTargets(client, dbName, marketplaceId, userId, async (targets) => {
    const bids = targets.filter((t) => t.bid != null).map((t) => ({ keywordId: String(t.targetId), bid: Number(t.bid) }));
    liveBids.push(...bids);
    if (!bids.length) return;
    const updated = await applyBidUpdates(pool, bids, marketplaceId, 'sp_targeting_report');
    logger.info(`bid-sync: SP targets updated ${updated} rows userId=${userId}`);
  });

  // ── SB targets ───────────────────────────────────────────────────────────────
  // SB product/category targets were never synced, so their bid showed 0 on the Keyword
  // Report while they cost money per click. Their ids live in keyword_id (targeting-sync
  // takes them from sb_targeting_report). A target Amazon lists without a bid keeps no bid.
  const sbTargets = await client.listAllSbTargets().catch((err: Error) => {
    logger.warn(`bid-sync: SB target fetch failed userId=${userId}: ${err.message}`);
    return [] as Array<{ targetId: string; bid: number | null }>;
  });
  const sbWithBid = sbTargets.filter((t) => t.bid != null).map((t) => ({ keywordId: t.targetId, bid: Number(t.bid) }));
  liveBids.push(...sbWithBid);
  if (sbWithBid.length) {
    const updated = await applyBidUpdates(pool, sbWithBid, marketplaceId, 'sb_targeting_report');
    logger.info(`bid-sync: SB targets updated ${updated} rows userId=${userId}`);
  }

  // ── SD targets ───────────────────────────────────────────────────────────────
  // The SD report carries no bid, so the SD rule engine's current bid comes from
  // all_targeting_list — populated here. SD target ids live in the keyword_id column
  // (targeting-sync stores targeting_id there for SD), so applyBidUpdates keys on it.
  logger.info(`bid-sync: fetching SD target bids userId=${userId} marketplace=${marketplaceId}`);
  const sdTargets = await client.listAllSdTargets().catch((err: Error) => {
    logger.warn(`bid-sync: SD target fetch failed userId=${userId}: ${err.message}`);
    return [] as { targetId: string; bid: number }[];
  });
  logger.info(`bid-sync: fetched ${sdTargets.length} SD targets`);

  if (sdTargets.length) {
    const sdAsKeywords = sdTargets.map(t => ({ keywordId: t.targetId, bid: t.bid }));
    liveBids.push(...sdAsKeywords);
    const updated = await applyBidUpdates(pool, sdAsKeywords, marketplaceId, 'sd_targeting_report');
    logger.info(`bid-sync: SD updated ${updated} rows userId=${userId}`);
  }

  // Bids changed outside Bid Bison since the last sync: History rows (with Amazon's times where
  // its change history has them), a check against the max bid, and a note for Autopilot.
  if (snapshot) await outsideChangeService.afterBidSync({ userId, dbName, marketplaceId, client }, snapshot, liveBids);

  // The live bids are fresh now, including ones changed in the Amazon console: hold them at
  // the seller's max bid when they asked for that (account_max_bids.lower_existing).
  await maxBidService.enforceAfterSync(userId, dbName, marketplaceId);
}

let lastError = '';

const bidSyncWorker = new Worker<BidSyncJobData>(
  QUEUE_NAMES.BID_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'bid-sync')) return;
    await syncKeywordBids(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    autorun: false,
  },
);

bidSyncWorker.on('completed', (job) => {
  logger.info(`bid-sync completed jobId=${job.id} userId=${job.data.userId}`);
});

bidSyncWorker.on('failed', (job, err) => {
  logger.error(`bid-sync failed jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
});

bidSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`bid-sync worker error: ${text}`);
});

void bidSyncWorker.run().catch((err) => {
  logger.error(`bid-sync worker failed to start: ${String(err)}`);
});

export { bidSyncWorker };

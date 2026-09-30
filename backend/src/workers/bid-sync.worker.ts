import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';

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

    const [res] = await pool.query(
      `UPDATE all_targeting_list
       SET keyword_bid = CASE keyword_id ${caseExpr} ELSE keyword_bid END,
           updated_at = UNIX_TIMESTAMP()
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

async function syncKeywordBids(data: BidSyncJobData): Promise<void> {
  const { dbName, marketplaceId, userId } = data;
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const pool = getTenantPool(dbName);

  // ── SP keywords ────────────────────────────────────────────────────────────
  logger.info(`bid-sync: fetching SP keyword bids userId=${userId} marketplace=${marketplaceId}`);
  const spKeywords = await client.listAllSpKeywords().catch((err: Error) => {
    logger.warn(`bid-sync: SP keyword fetch failed userId=${userId}: ${err.message}`);
    return [] as { keywordId: string; bid: number }[];
  });
  logger.info(`bid-sync: fetched ${spKeywords.length} SP keywords`);

  if (spKeywords.length) {
    const updated = await applyBidUpdates(pool, spKeywords, marketplaceId, 'sp_targeting_report');
    logger.info(`bid-sync: SP updated ${updated} rows userId=${userId}`);
  }

  // ── SB keywords ────────────────────────────────────────────────────────────
  logger.info(`bid-sync: fetching SB keyword bids userId=${userId} marketplace=${marketplaceId}`);
  const sbKeywords = await client.listAllSbKeywords().catch((err: Error) => {
    logger.warn(`bid-sync: SB keyword fetch failed userId=${userId}: ${err.message}`);
    return [] as { keywordId: string; bid: number }[];
  });
  logger.info(`bid-sync: fetched ${sbKeywords.length} SB keywords`);

  if (sbKeywords.length) {
    const updated = await applyBidUpdates(pool, sbKeywords, marketplaceId, 'sb_targeting_report');
    logger.info(`bid-sync: SB updated ${updated} rows userId=${userId}`);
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
    const updated = await applyBidUpdates(pool, sdAsKeywords, marketplaceId, 'sd_targeting_report');
    logger.info(`bid-sync: SD updated ${updated} rows userId=${userId}`);
  }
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

import { Worker } from 'bullmq';
import type { RowDataPacket } from 'mysql2/promise';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import type { AmazonNegativeRow, NegativeEntity, NegativeResourceKey } from '../types/advertising.types.js';

interface NegativeSyncJobData {
  userId: string;
  dbName: string;
  marketplaceId: string;
}

const RESOURCES: NegativeResourceKey[] = [
  'SP_AD_GROUP_KEYWORD',
  'SP_CAMPAIGN_KEYWORD',
  'SP_AD_GROUP_TARGET',
  'SP_CAMPAIGN_TARGET',
];

// Which entity table each resource feeds — used to decide whether a given table's
// reconcile pass is safe to run.
const RESOURCE_ENTITY: Record<NegativeResourceKey, NegativeEntity> = {
  SP_AD_GROUP_KEYWORD: 'keyword',
  SP_CAMPAIGN_KEYWORD: 'keyword',
  SP_AD_GROUP_TARGET: 'target',
  SP_CAMPAIGN_TARGET: 'target',
};

/**
 * Pull this tenant's live negatives from Amazon into the tenant DB.
 *
 * Amazon is the source of truth here, unavoidably: advertising reports never contain
 * negatives (they have no metrics), so nothing else in the system knows they exist — and
 * a delete can only be addressed by the Amazon-issued id, which only this sync captures.
 *
 * Reconciliation (soft-deleting rows Amazon no longer returns) is the delicate part. A
 * resource that failed to list looks exactly like a resource with nothing in it, so a
 * partial failure could wipe the user's whole list. The `ok` flag per resource is what
 * separates the two: an entity's reconcile only runs when EVERY resource feeding that
 * entity's table listed cleanly.
 */
async function syncNegatives(data: NegativeSyncJobData): Promise<void> {
  const { dbName, marketplaceId, userId } = data;
  const pool = getTenantPool(dbName);
  const syncedAt = Math.floor(Date.now() / 1000);

  // COALESCE mirrors campaign-sync: legacy credential rows keep profile_id only inside
  // the credential_details JSON.
  const [credRows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
     FROM user_credentials
     WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`,
    [marketplaceId],
  );
  const profiles = [...new Set(credRows.map(r => String(r['profile_id'] ?? '')).filter(Boolean))];

  if (!profiles.length) {
    logger.info(`negative-sync: no Advertising-API credentials for marketplace=${marketplaceId} userId=${userId}`);
    return;
  }

  // Tracks, per entity table, whether every contributing listing succeeded across every
  // profile. One failure anywhere disables that table's reconcile for this run.
  const entityClean: Record<NegativeEntity, boolean> = { keyword: true, target: true };
  // Sponsored Brands negative keywords: a separate endpoint, so a separate clean flag and a
  // separate reconcile — an SB failure must not stop the SP one, nor the other way round.
  let sbClean = true;
  let totalUpserted = 0;

  for (const profileId of profiles) {
    const client = new AmazonAdvertisingClient(dbName, marketplaceId, profileId);

    for (const resource of RESOURCES) {
      const entity = RESOURCE_ENTITY[resource];
      let rows: AmazonNegativeRow[];
      try {
        rows = await client.listNegatives(resource);
      } catch (err) {
        entityClean[entity] = false;
        logger.warn(
          `negative-sync: ${resource} listing failed userId=${userId} profileId=${profileId}: ` +
          `${err instanceof Error ? err.message : String(err)}`,
        );
        continue;
      }

      // ARCHIVED negatives are already inert on Amazon and cannot be deleted again —
      // listing them would only offer the user a button that can never succeed.
      const live = rows.filter(r => String(r.state ?? '').toUpperCase() !== 'ARCHIVED');
      const written = await advertisingRepository.upsertNegatives(
        dbName, marketplaceId, profileId, live, syncedAt,
      );
      totalUpserted += written;

      // A short write means some rows were dropped, so the DB no longer reflects the full
      // Amazon set — same hazard as a failed listing, so reconcile is disabled too.
      if (written < live.length) entityClean[entity] = false;

      logger.info(
        `negative-sync: ${resource} upserted ${written}/${live.length} ` +
        `profileId=${profileId} userId=${userId}`,
      );
    }

    try {
      const sbRows = await client.listSbNegativeKeywords();
      const written = await advertisingRepository.upsertNegatives(
        dbName, marketplaceId, profileId, sbRows, syncedAt,
      );
      totalUpserted += written;
      if (written < sbRows.length) sbClean = false;
      logger.info(
        `negative-sync: SB_AD_GROUP_KEYWORD upserted ${written}/${sbRows.length} ` +
        `profileId=${profileId} userId=${userId}`,
      );
    } catch (err) {
      sbClean = false;
      logger.warn(
        `negative-sync: SB_AD_GROUP_KEYWORD listing failed userId=${userId} profileId=${profileId}: ` +
        `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  for (const entity of ['keyword', 'target'] as const) {
    if (!entityClean[entity]) {
      logger.warn(
        `negative-sync: skipping ${entity} reconcile userId=${userId} marketplace=${marketplaceId} ` +
        `— a listing failed this run, so absent rows cannot be distinguished from removed ones`,
      );
      continue;
    }
    const removed = await advertisingRepository.softDeleteNegativesMissingFromSync(
      dbName, marketplaceId, entity, syncedAt,
    );
    if (removed) {
      logger.info(`negative-sync: soft-deleted ${removed} ${entity} rows no longer on Amazon userId=${userId}`);
    }
  }

  if (sbClean) {
    const removed = await advertisingRepository.softDeleteNegativesMissingFromSync(
      dbName, marketplaceId, 'keyword', syncedAt, 'SPONSORED_BRANDS',
    );
    if (removed) {
      logger.info(`negative-sync: soft-deleted ${removed} SB keyword rows no longer on Amazon userId=${userId}`);
    }
  } else {
    logger.warn(`negative-sync: skipping SB keyword reconcile userId=${userId} marketplace=${marketplaceId}`);
  }

  logger.info(
    `negative-sync: done userId=${userId} marketplace=${marketplaceId} ` +
    `upserted=${totalUpserted} profiles=${profiles.length}`,
  );
}

let lastError = '';

const negativeSyncWorker = new Worker<NegativeSyncJobData>(
  QUEUE_NAMES.NEGATIVE_SYNC,
  async (job) => {
    if (await dataFetchGate.shouldSkip(job.data.userId, 'negative-sync')) return;
    await syncNegatives(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    autorun: false,
  },
);

negativeSyncWorker.on('completed', (job) => {
  logger.info(`negative-sync completed jobId=${job.id} userId=${job.data.userId}`);
});

negativeSyncWorker.on('failed', (job, err) => {
  logger.error(`negative-sync failed jobId=${job?.id} userId=${job?.data.userId}: ${err.message}`);
});

negativeSyncWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`negative-sync worker error: ${text}`);
});

void negativeSyncWorker.run().catch((err) => {
  logger.error(`negative-sync worker failed to start: ${String(err)}`);
});

export { negativeSyncWorker };

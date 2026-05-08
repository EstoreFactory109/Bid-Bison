import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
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

async function syncCampaigns(data: CampaignSyncJobData): Promise<void> {
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const pool = getTenantPool(data.dbName);

  // Request SP campaign list export event
  await pool.query(
    `INSERT INTO system_event_processes
       (event_name, event_type, event_status, priority, marketplace_id, created_at, updated_at)
     VALUES ('Campaign List Sync', 'GET_ALL_CAMPAIGN_LIST', 'IN_PROGRESS', 'MEDIUM', ?, NOW(), NOW())`,
    [data.marketplaceId],
  ).catch(() => null);

  // Fetch SP campaigns from Amazon Ads API
  const spCampaigns = await client.get<AmazonCampaign[]>('/v2/sp/campaigns', {
    stateFilter: 'enabled,paused,archived',
    count:       '100',
  }).catch((err: Error) => {
    logger.warn(`campaign-sync: SP campaigns fetch failed for userId=${data.userId}: ${err.message}`);
    return [] as AmazonCampaign[];
  });

  let upserted = 0;
  for (const c of spCampaigns) {
    await pool.query(
      `INSERT INTO all_campaign_list
         (campaign_id, campaign_name, state, budget, budget_type, portfolio_id, start_date, end_date,
          targeting_type, marketplace_id, ad_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SPONSORED_PRODUCTS', NOW(), NOW())
       ON DUPLICATE KEY UPDATE
         campaign_name = VALUES(campaign_name), state = VALUES(state),
         budget = VALUES(budget), portfolio_id = VALUES(portfolio_id),
         updated_at = NOW()`,
      [
        c.campaignId, c.name ?? null, c.state ?? null, c.budget ?? null,
        c.budgetType ?? null, c.portfolioId ?? null,
        c.startDate ?? null, c.endDate ?? null, c.targetingType ?? null,
        data.marketplaceId,
      ],
    ).catch(() => null);
    upserted++;
  }

  logger.info(`campaign-sync: upserted ${upserted} campaigns userId=${data.userId} marketplace=${data.marketplaceId}`);
}

let lastError = '';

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

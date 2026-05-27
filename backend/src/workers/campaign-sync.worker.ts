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

function parseCampaignListPayload(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object' && Array.isArray((raw as { campaigns?: unknown }).campaigns)) {
    return (raw as { campaigns: unknown[] }).campaigns;
  }
  return [];
}

/** Normalize v2 list item (budget may be a nested object). */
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
    name:           row['name'] as string | undefined,
    state:          row['state'] as string | undefined,
    budget,
    budgetType:     budgetType ?? (row['budgetType'] as string | undefined),
    portfolioId:  row['portfolioId'] as string | undefined,
    startDate:      row['startDate'] as string | undefined,
    endDate:        row['endDate'] as string | undefined,
    targetingType:  row['targetingType'] as string | undefined,
  };
}

async function syncCampaigns(data: CampaignSyncJobData): Promise<void> {
  const client = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const pool = getTenantPool(data.dbName);
  const nowSec = Math.floor(Date.now() / 1000);

  // Request SP campaign list export event
  await pool.query(
    `INSERT INTO system_event_processes
       (event_name, event_type, event_status, priority, marketplace_id, created_at, updated_at)
     VALUES ('Campaign List Sync', 'GET_ALL_CAMPAIGN_LIST', 'IN_PROGRESS', 'MEDIUM', ?, NOW(), NOW())`,
    [data.marketplaceId],
  ).catch(() => null);

  // Fetch SP campaigns from Amazon Ads API (response is usually { campaigns: [...] }, not a bare array)
  const raw = await client.get<unknown>('/sp/campaigns', {
    stateFilter: 'enabled,paused,archived',
    count:       '100',
  }, 'application/vnd.spCampaign.v3+json').catch((err: Error) => {
    logger.warn(`campaign-sync: SP campaigns fetch failed for userId=${data.userId}: ${err.message}`);
    return null;
  });

  const rawRows = parseCampaignListPayload(raw);

  let upserted = 0;
  let insertErrors = 0;
  let firstErr: string | undefined;

  for (const item of rawRows) {
    const c = normalizeListItem(item as Record<string, unknown>);
    if (!c) continue;
    try {
      await pool.query(
        `INSERT INTO all_campaign_list
           (campaign_id, campaign_name, state, budget_amount, budget_type, portfolio_id, start_date, end_date,
            targeting_settings, marketplace_id, ad_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SPONSORED_PRODUCTS', ?, ?)
         ON DUPLICATE KEY UPDATE
           campaign_name = VALUES(campaign_name), state = VALUES(state),
           budget_amount = VALUES(budget_amount), portfolio_id = VALUES(portfolio_id),
           updated_at = VALUES(updated_at)`,
        [
          c.campaignId, c.name ?? null, c.state ?? null, c.budget ?? null,
          c.budgetType ?? null, c.portfolioId ?? null,
          c.startDate ?? null, c.endDate ?? null, c.targetingType ?? null,
          data.marketplaceId,
          nowSec,
          nowSec,
        ],
      );
      upserted++;
    } catch (e) {
      insertErrors++;
      if (!firstErr) firstErr = e instanceof Error ? e.message : String(e);
    }
  }

  if (insertErrors > 0) {
    logger.warn(
      `campaign-sync: ${insertErrors} row insert(s) failed userId=${data.userId} marketplace=${data.marketplaceId}` +
        (firstErr ? ` (first: ${firstErr})` : ''),
    );
  }
  logger.info(`campaign-sync: upserted ${upserted} campaigns userId=${data.userId} marketplace=${data.marketplaceId}`);
}

let lastError = '';

function isInfraFailure(message: string): boolean {
  // DB or network host unreachable — infra problem, not an app bug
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
    // DB / network unreachable — infra issue, not a code bug; log at WARN not ERROR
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

import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import type { Pool } from 'mysql2/promise';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import { subscriptionPauseGate } from '../services/subscription-pause-gate.service.js';
import type { CampaignExecutionJobData, CampaignMutationAction } from '../types/advertising.types.js';

interface ExecutionRecord {
  action: CampaignMutationAction;
  status: 'DRY_RUN_PREVIEW' | 'EXECUTED' | 'SKIPPED' | 'FAILED';
  message: string;
  executedAt: string;
}

// ── Persist execution log (fire-and-forget, non-fatal) ────────────────────────
async function persistLog(
  pool: Pool,
  marketplaceId: string,
  mode: string,
  records: ExecutionRecord[],
): Promise<void> {
  await pool
    .query(
      `INSERT INTO adv_rule_execution_logs
         (marketplace_id, execution_mode, actions_count, execution_preview, executed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, NOW(), NOW(), NOW())`,
      [marketplaceId, mode, records.length, JSON.stringify(records)],
    )
    .catch((err: unknown) => {
      logger.error(`campaign-execution: audit log write failed marketplace=${marketplaceId} actions=${records.length}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    });
}

// ── Live execution — calls Amazon Advertising API ─────────────────────────────
async function executeLive(data: CampaignExecutionJobData): Promise<ExecutionRecord[]> {
  const client  = new AmazonAdvertisingClient(data.dbName, data.marketplaceId);
  const records: ExecutionRecord[] = [];

  for (const action of data.actions) {
    const record: ExecutionRecord = {
      action,
      status:      'FAILED',
      message:     '',
      executedAt:  new Date().toISOString(),
    };

    try {
      switch (action.action) {
        case 'UPDATE_BID': {
          const bid      = Number(action.payload['bid']);
          const kwId     = action.payload['keywordId'] as string | undefined;
          const tgtId    = action.payload['targetId']  as string | undefined;

          if (kwId) {
            await client.updateKeywordBid({ keywordId: kwId, bid });
            record.message = `Updated bid to ${bid} on keyword ${kwId}`;
          } else if (tgtId) {
            await client.updateTargetBid({ targetId: tgtId, bid });
            record.message = `Updated bid to ${bid} on target ${tgtId}`;
          } else {
            throw new Error('UPDATE_BID requires keywordId or targetId in payload');
          }
          record.status = 'EXECUTED';
          break;
        }

        case 'UPDATE_BUDGET': {
          const budget = Number(action.payload['budget']);
          await client.updateCampaignBudget(action.campaignId, budget);
          record.status  = 'EXECUTED';
          record.message = `Updated daily budget to ${budget} on campaign ${action.campaignId}`;
          break;
        }

        case 'PAUSE': {
          await client.pauseCampaign(action.campaignId);
          record.status  = 'EXECUTED';
          record.message = `Paused campaign ${action.campaignId}`;
          break;
        }

        case 'ENABLE': {
          await client.enableCampaign(action.campaignId);
          record.status  = 'EXECUTED';
          record.message = `Enabled campaign ${action.campaignId}`;
          break;
        }

        case 'UPDATE_STATUS': {
          const state = String(action.payload['state'] ?? '');
          if (!state) throw new Error('UPDATE_STATUS requires state in payload');
          await client.updateCampaign({
            campaignId: action.campaignId,
            state: state as 'ENABLED' | 'PAUSED' | 'ARCHIVED',
          });
          record.status  = 'EXECUTED';
          record.message = `Set campaign ${action.campaignId} status to ${state}`;
          break;
        }

        default: {
          record.status  = 'SKIPPED';
          record.message = `Unknown action type: ${action.action}`;
          logger.warn(
            `campaign-execution: unknown action="${action.action}" campaign=${action.campaignId} ` +
            `userId=${data.userId}`,
          );
        }
      }
    } catch (err) {
      const msg      = err instanceof Error ? err.message : String(err);
      record.status  = 'FAILED';
      record.message = `Failed: ${msg}`;
      logger.error(
        `campaign-execution LIVE action=${action.action} campaign=${action.campaignId} ` +
        `FAILED userId=${data.userId}: ${msg}`,
      );
    }

    logger.info(
      `campaign-execution LIVE action=${action.action} campaign=${action.campaignId} ` +
      `status=${record.status} userId=${data.userId}`,
    );
    records.push(record);
  }

  return records;
}

// ── Dry-run — no Amazon API calls ────────────────────────────────────────────
function dryRun(data: CampaignExecutionJobData): ExecutionRecord[] {
  return data.actions.map((action) => {
    logger.info(
      `campaign-execution DRY_RUN action=${action.action} campaign=${action.campaignId} ` +
      `payload=${JSON.stringify(action.payload)} userId=${data.userId}`,
    );
    return {
      action,
      status:     'DRY_RUN_PREVIEW' as const,
      message:    `[DRY_RUN] Would execute ${action.action} on campaign ${action.campaignId}`,
      executedAt: new Date().toISOString(),
    };
  });
}

// ── Main entry point ─────────────────────────────────────────────────────────
async function executeActions(data: CampaignExecutionJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  const records = data.mode === 'live'
    ? await executeLive(data)
    : dryRun(data);

  await persistLog(pool, data.marketplaceId, data.mode, records);

  const executed = records.filter((r) => r.status === 'EXECUTED').length;
  const failed   = records.filter((r) => r.status === 'FAILED').length;

  logger.info(
    `campaign-execution: mode=${data.mode} total=${records.length} ` +
    (data.mode === 'live'
      ? `executed=${executed} failed=${failed} `
      : '') +
    `userId=${data.userId} marketplace=${data.marketplaceId}`,
  );
}

let lastError = '';

const campaignExecutionWorker = registerWorker(new Worker<CampaignExecutionJobData>(
  QUEUE_NAMES.CAMPAIGN_EXECUTION,
  async (job) => {
    if (await subscriptionPauseGate.shouldSkip(job.data.userId, 'campaign-execution')) return;
    await executeActions(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    autorun: false,
  },
));

campaignExecutionWorker.on('completed', (job) => {
  logger.info(`campaign-execution completed jobId=${job.id} mode=${job.data.mode} actions=${job.data.actions.length}`);
});

campaignExecutionWorker.on('failed', (job, err) => {
  logger.error(`campaign-execution failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

campaignExecutionWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`campaign-execution worker error: ${text}`);
});

void campaignExecutionWorker.run().catch((err) => {
  logger.error(`campaign-execution worker failed to start: ${String(err)}`);
});

export { campaignExecutionWorker };

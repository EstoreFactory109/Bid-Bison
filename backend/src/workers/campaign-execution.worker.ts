import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { logger } from '../utils/logger.js';
import type { CampaignExecutionJobData, CampaignMutationAction } from '../types/advertising.types.js';

interface ExecutionRecord {
  action: CampaignMutationAction;
  status: 'DRY_RUN_PREVIEW' | 'EXECUTED' | 'SKIPPED' | 'FAILED';
  message: string;
  executedAt: string;
}

async function executeActions(data: CampaignExecutionJobData): Promise<void> {
  const pool = getTenantPool(data.dbName);

  if (data.mode === 'live') {
    // Live execution is gated — not yet implemented
    // This prevents accidental campaign mutations before the system is fully validated
    throw new Error('Live execution mode is not yet enabled. Use mode=dry_run for simulation.');
  }

  const records: ExecutionRecord[] = [];

  for (const action of data.actions) {
    const record: ExecutionRecord = {
      action,
      status: 'DRY_RUN_PREVIEW',
      message: `[DRY_RUN] Would execute ${action.action} on campaign ${action.campaignId}`,
      executedAt: new Date().toISOString(),
    };

    logger.info(
      `campaign-execution [DRY_RUN] action=${action.action} campaign=${action.campaignId} ` +
      `payload=${JSON.stringify(action.payload)} userId=${data.userId}`,
    );

    records.push(record);
  }

  // Persist dry-run preview to execution log
  await pool.query(
    `INSERT INTO adv_rule_execution_logs
       (marketplace_id, execution_mode, actions_count, execution_preview, executed_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, NOW(), NOW(), NOW())`,
    [
      data.marketplaceId,
      data.mode,
      data.actions.length,
      JSON.stringify(records),
    ],
  ).catch(() => null);

  logger.info(
    `campaign-execution: previewed ${records.length} actions ` +
    `mode=${data.mode} userId=${data.userId} marketplace=${data.marketplaceId}`,
  );
}

let lastError = '';

const campaignExecutionWorker = new Worker<CampaignExecutionJobData>(
  QUEUE_NAMES.CAMPAIGN_EXECUTION,
  async (job) => {
    await executeActions(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 1,
    autorun: false,
  },
);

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

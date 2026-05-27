import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { evaluateRule } from '../utils/rule-engine.util.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { RuleEvaluationJobData, KpiSnapshot } from '../types/advertising.types.js';

function rowToSnapshot(r: RowDataPacket): KpiSnapshot {
  return {
    impressions: Number(r['impressions'] ?? 0),
    clicks:      Number(r['clicks'] ?? 0),
    spend:       Number(r['spend'] ?? 0),
    sales:       Number(r['sales'] ?? 0),
    orders:      Number(r['orders'] ?? 0),
    acos:        Number(r['acos'] ?? 0),
    roas:        Number(r['roas'] ?? 0),
    cpc:         Number(r['cpc'] ?? 0),
    ctr:         Number(r['ctr'] ?? 0),
    cvr:         Number(r['cvr'] ?? 0),
  };
}

function snapshotToMetrics(s: KpiSnapshot): Record<string, number> {
  return s as unknown as Record<string, number>;
}

async function runRuleEvaluation(data: RuleEvaluationJobData): Promise<void> {
  const { start_date, end_date } = getDefaultDateRange();

  const snapshot = await advertisingRepository.getCampaignMetricsSnapshot(
    data.dbName,
    data.marketplaceId,
    start_date,
    end_date,
  );

  const allCampaigns = [...snapshot.sp, ...snapshot.sb, ...snapshot.sd];
  if (!allCampaigns.length) return;

  const pool = getTenantPool(data.dbName);

  const masterRulesWhere = data.masterRuleId
    ? 'marketplace_id = ? AND deleted_at IS NULL AND id = ?'
    : 'marketplace_id = ? AND deleted_at IS NULL AND rule_status = "ACTIVE"';
  const masterParams = data.masterRuleId
    ? [data.marketplaceId, data.masterRuleId]
    : [data.marketplaceId];

  const masterResult = await pool.query<RowDataPacket[]>(
    `SELECT id, name FROM master_rule_data WHERE ${masterRulesWhere}`,
    masterParams,
  ).catch(() => null);

  const masterRows = masterResult ? (masterResult[0] as RowDataPacket[]) : [];
  if (!masterRows.length) return;

  let evaluated = 0;
  let matched = 0;

  for (const master of masterRows) {
    const masterId = Number(master['id']);

    const subResult = await pool.query<RowDataPacket[]>(
      `SELECT id, criteria, bid_change_type, bid_value, bid_value_type, min_bid, max_bid, max_afford_bid
       FROM rule_management WHERE master_rule_id = ? AND deleted_at IS NULL`,
      [masterId],
    ).catch(() => null);

    const subRows = subResult ? (subResult[0] as RowDataPacket[]) : [];

    for (const sub of subRows) {
      let criteria: unknown[];
      try {
        criteria = JSON.parse(String(sub['criteria'] ?? '[]'));
      } catch {
        criteria = [];
      }

      for (const campaign of allCampaigns) {
        const metrics = rowToSnapshot(campaign);
        const result = evaluateRule({ criteria: criteria as never }, snapshotToMetrics(metrics));
        evaluated++;

        if (result.passed) {
          matched++;
          const campaignId = String(campaign['campaign_id'] ?? '');

          if (data.mode === 'dry_run') {
            logger.info(
              `rule-eval [DRY_RUN] ruleId=${sub['id']} masterId=${masterId} ` +
              `campaign=${campaignId} → MATCH (userId=${data.userId})`,
            );
          }

          await pool.query(
            `INSERT INTO adv_applied_rule_logs
               (master_rule_id, rule_id, marketplace_id, campaign_id, execution_status, execution_mode, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
            [masterId, sub['id'], data.marketplaceId, campaignId, 'RULE_APPLIED', data.mode],
          ).catch(() => null);
        }
      }
    }
  }

  logger.info(
    `rule-eval: evaluated ${evaluated} rule-campaign pairs, ${matched} matched ` +
    `mode=${data.mode} userId=${data.userId} marketplace=${data.marketplaceId}`,
  );
}

let lastError = '';

const ruleEvaluationWorker = new Worker<RuleEvaluationJobData>(
  QUEUE_NAMES.RULE_EVALUATION,
  async (job) => {
    await runRuleEvaluation(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 2,
    autorun: false,
  },
);

ruleEvaluationWorker.on('completed', (job) => {
  logger.info(`rule-evaluation completed jobId=${job.id} userId=${job.data.userId} mode=${job.data.mode}`);
});

ruleEvaluationWorker.on('failed', (job, err) => {
  logger.error(`rule-evaluation failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

ruleEvaluationWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`rule-evaluation worker error: ${text}`);
});

void ruleEvaluationWorker.run().catch((err) => {
  logger.error(`rule-evaluation worker failed to start: ${String(err)}`);
});

export { ruleEvaluationWorker };

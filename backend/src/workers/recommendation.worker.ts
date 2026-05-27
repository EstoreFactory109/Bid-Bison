import { Worker } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { QUEUE_NAMES } from '../lib/queue.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { generateRecommendations, prioritizeRecommendations } from '../utils/recommendation.util.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import type { RecommendationJobData, KpiSnapshot } from '../types/advertising.types.js';

function mergeMetrics(rows: RowDataPacket[]): Map<string, KpiSnapshot & { campaign_name: string }> {
  const map = new Map<string, KpiSnapshot & { campaign_name: string }>();
  for (const r of rows) {
    const id = String(r['campaign_id'] ?? '');
    if (!id) continue;
    const existing = map.get(id);
    if (!existing) {
      map.set(id, {
        campaign_name: String(r['campaign_name'] ?? ''),
        impressions:   Number(r['impressions'] ?? 0),
        clicks:        Number(r['clicks'] ?? 0),
        spend:         Number(r['spend'] ?? 0),
        sales:         Number(r['sales'] ?? 0),
        orders:        Number(r['orders'] ?? 0),
        acos:          Number(r['acos'] ?? 0),
        roas:          Number(r['roas'] ?? 0),
        cpc:           Number(r['cpc'] ?? 0),
        ctr:           Number(r['ctr'] ?? 0),
        cvr:           Number(r['cvr'] ?? 0),
      });
    } else {
      existing.impressions += Number(r['impressions'] ?? 0);
      existing.clicks      += Number(r['clicks'] ?? 0);
      existing.spend       += Number(r['spend'] ?? 0);
      existing.sales       += Number(r['sales'] ?? 0);
      existing.orders      += Number(r['orders'] ?? 0);
    }
  }
  return map;
}

async function runRecommendations(data: RecommendationJobData): Promise<void> {
  const defaults = getDefaultDateRange();
  const startDate = data.dateRange?.start ?? defaults.start_date;
  const endDate   = data.dateRange?.end   ?? defaults.end_date;

  const snapshot = await advertisingRepository.getCampaignMetricsSnapshot(
    data.dbName,
    data.marketplaceId,
    startDate,
    endDate,
  );

  const all = [...snapshot.sp, ...snapshot.sb, ...snapshot.sd];
  const campaignMap = mergeMetrics(all);

  if (campaignMap.size === 0) return;

  const pool = getTenantPool(data.dbName);
  let generated = 0;

  for (const [campaignId, metrics] of campaignMap) {
    const recs = prioritizeRecommendations(
      generateRecommendations(metrics, campaignId, metrics.campaign_name),
    );

    for (const rec of recs) {
      await pool.query(
        `INSERT INTO recommendation_alerts_history
           (alert_type, marketplace_id, message, meta_data, is_read, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, NOW(), NOW())
         ON DUPLICATE KEY UPDATE updated_at = NOW()`,
        [
          rec.type,
          data.marketplaceId,
          rec.description,
          JSON.stringify({
            campaign_id:   campaignId,
            campaign_name: metrics.campaign_name,
            severity:      rec.severity,
            priority:      rec.priority,
            suggested_action: rec.suggested_action,
            metrics_snapshot: rec.metrics_snapshot,
          }),
        ],
      ).catch(() => null);
      generated++;
    }
  }

  logger.info(`recommendation: generated ${generated} alerts for userId=${data.userId} marketplace=${data.marketplaceId}`);
}

let lastError = '';

const recommendationWorker = new Worker<RecommendationJobData>(
  QUEUE_NAMES.RECOMMENDATION,
  async (job) => {
    await runRecommendations(job.data);
  },
  {
    connection: redisConnection,
    concurrency: 4,
    autorun: false,
  },
);

recommendationWorker.on('completed', (job) => {
  logger.info(`recommendation completed jobId=${job.id} userId=${job.data.userId}`);
});

recommendationWorker.on('failed', (job, err) => {
  logger.error(`recommendation failed jobId=${job?.id} attempt=${job?.attemptsMade}: ${err.message}`);
});

recommendationWorker.on('error', (err) => {
  const text = err.message || String(err);
  if (text === lastError) return;
  lastError = text;
  logger.error(`recommendation worker error: ${text}`);
});

void recommendationWorker.run().catch((err) => {
  logger.error(`recommendation worker failed to start: ${String(err)}`);
});

export { recommendationWorker };

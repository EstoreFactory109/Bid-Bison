import { Queue } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { trackQueue } from './bullmq-lifecycle.js';
import type {
  TokenRefreshJobData,
  RecommendationJobData,
  RuleEvaluationJobData,
  ReportSyncJobData,
  CampaignSyncJobData,
  CampaignExecutionJobData,
} from '../types/advertising.types.js';
import type { AutopilotJobData } from '../types/autopilot.types.js';

export const QUEUE_NAMES = {
  TOKEN_REFRESH:         'token-refresh',
  RECOMMENDATION:        'recommendation-generation',
  RULE_EVALUATION:       'rule-evaluation',
  REPORT_SYNC:           'report-sync',
  CAMPAIGN_SYNC:         'campaign-sync',
  TARGETING_SYNC:        'targeting-sync',
  ORDER_SYNC:            'order-sync',
  DAYPARTING_EXECUTION:  'dayparting-execution',
  KEYWORD_HARVESTING:    'keyword-harvesting',
  CAMPAIGN_EXECUTION:    'campaign-execution',
  EVENT_SEEDER:          'event-seeder',
  BID_SYNC:              'bid-sync',
  NEGATIVE_SYNC:         'negative-sync',
  FIRST_ANALYSIS_EMAIL:  'first-analysis-email',
  LOG_RETENTION:         'log-retention',
  AUTOPILOT:             'autopilot',
  LIFECYCLE_EMAIL:       'lifecycle-email',
  AMS_INGEST:            'ams-ingest',
  SALES_SNAPSHOT:        'sales-snapshot',
  BMATE_TASK:            'bmate-task',
} as const;

export type QueueName = typeof QUEUE_NAMES[keyof typeof QUEUE_NAMES];

const BASE_OPTIONS = {
  removeOnComplete: { count: 500 },
  removeOnFail:    { count: 500 },
};

function makeQueue<T>(name: string, attempts: number, delay: number, backoffType: 'exponential' | 'fixed' = 'exponential') {
  return trackQueue(new Queue<T>(name, {
    connection: redisConnection,
    defaultJobOptions: {
      ...BASE_OPTIONS,
      attempts,
      backoff: { type: backoffType, delay },
    },
  }));
}

export const tokenRefreshQueue      = makeQueue<TokenRefreshJobData>(QUEUE_NAMES.TOKEN_REFRESH, 3, 10_000);
export const recommendationQueue    = makeQueue<RecommendationJobData>(QUEUE_NAMES.RECOMMENDATION, 3, 15_000);
export const ruleEvaluationQueue    = makeQueue<RuleEvaluationJobData>(QUEUE_NAMES.RULE_EVALUATION, 3, 15_000);
export const reportSyncQueue        = makeQueue<ReportSyncJobData>(QUEUE_NAMES.REPORT_SYNC, 5, 30_000);
export const campaignSyncQueue      = makeQueue<CampaignSyncJobData>(QUEUE_NAMES.CAMPAIGN_SYNC, 3, 20_000);
export const targetingSyncQueue      = makeQueue<{ userId: string; dbName: string }>(QUEUE_NAMES.TARGETING_SYNC, 2, 15_000);
export const orderSyncQueue          = makeQueue<{ userId: string; dbName: string; marketplaceId: string }>(QUEUE_NAMES.ORDER_SYNC, 2, 15_000);
export const daypartingExecutionQueue  = makeQueue<{ userId: string; dbName: string; marketplaceId: string }>(QUEUE_NAMES.DAYPARTING_EXECUTION, 2, 15_000);
export const keywordHarvestingQueue    = makeQueue<{ userId: string; dbName: string; marketplaceId: string; mode: string; masterRuleId?: number }>(QUEUE_NAMES.KEYWORD_HARVESTING, 2, 30_000);
export const campaignExecutionQueue = makeQueue<CampaignExecutionJobData>(QUEUE_NAMES.CAMPAIGN_EXECUTION, 2, 60_000, 'fixed');
// Seeder queue: hourly job that populates system_event_processes
// from user_data_scheduler config — replacing the PHP scheduler seeder.
// Concurrency 1, generous timeout (5 min) for large user bases.
export const seederQueue            = makeQueue<Record<string, never>>(QUEUE_NAMES.EVENT_SEEDER, 2, 60_000, 'fixed');
export const bidSyncQueue           = makeQueue<{ userId: string; dbName: string; marketplaceId: string }>(QUEUE_NAMES.BID_SYNC, 2, 30_000);
// Negative sync: pulls the live negative keyword / negative target set from Amazon into the
// tenant DB. Amazon is the source of truth (reports never contain negatives), so this is the
// only thing that populates the manage-negatives list — and the only source of the Amazon ids
// a delete needs.
export const negativeSyncQueue      = makeQueue<{ userId: string; dbName: string; marketplaceId: string }>(QUEUE_NAMES.NEGATIVE_SYNC, 2, 30_000);
// First-analysis-email check: periodic sweep that sends the "your first analysis is
// ready" (or "please reconnect") email once a new user's first fetch has settled.
export const firstAnalysisEmailQueue = makeQueue<Record<string, never>>(QUEUE_NAMES.FIRST_ANALYSIS_EMAIL, 2, 60_000, 'fixed');
// Trims adv_applied_rule_logs, which nothing else ever deletes from. Fixed backoff and
// few attempts on purpose: a nightly sweep that misses one night simply deletes a little
// more the next, so there is nothing to retry hard for.
export const logRetentionQueue      = makeQueue<Record<string, never>>(QUEUE_NAMES.LOG_RETENTION, 2, 60_000, 'fixed');
// Autopilot planner. Weekly per user+marketplace, plus one-shots on enable and on first
// data arrival. Fixed backoff and few attempts for the same reason as the sweeps above: a
// weekly planner that misses a run simply plans next week, and hammering a failing LLM
// provider on exponential backoff buys nothing the rule-based fallback does not already
// give for free.
export const autopilotQueue         = makeQueue<AutopilotJobData>(QUEUE_NAMES.AUTOPILOT, 2, 60_000, 'fixed');
// Lifecycle email flows (config/lifecycle-flows.ts). A 15-minute sweep over every
// user in a flow, plus one-off ticks for a single user right after an entry event
// so "send immediately" means seconds, not up to a quarter of an hour. Each send
// is claimed in lifecycle_email_log first, so a retried job can never send twice.
export const lifecycleEmailQueue    = makeQueue<{ userId?: number }>(QUEUE_NAMES.LIFECYCLE_EMAIL, 2, 60_000, 'fixed');
// Amazon Marketing Stream records, one job per SQS receive batch (≤10 records). Never keyed on
// the record's idempotency_id: Amazon re-sends corrected records under the same id, and a
// jobId dedupe would silently drop exactly those corrections. Writes are upserts, so a
// redelivered batch is harmless.
export interface AmsIngestJobData { queueDataset: string; records: Array<Record<string, unknown>> }
export const amsIngestQueue         = makeQueue<AmsIngestJobData>(QUEUE_NAMES.AMS_INGEST, 5, 10_000);
// Admin Manage Users "Sales (30d)" / "Products" figures, precomputed onto the users row so
// the list never queries a tenant DB. Same fixed-backoff reasoning as the sweeps above: a
// missed run just leaves the previous figures in place until the next one.
export const salesSnapshotQueue     = makeQueue<Record<string, never>>(QUEUE_NAMES.SALES_SNAPSHOT, 2, 60_000, 'fixed');
// B Mate background tasks (services/bmate-task.service.ts). The job carries only the task id
// and the account it belongs to: the task and its steps live in the database, which is the
// authority. A redelivered or duplicated job is harmless (steps are claimed atomically).
export interface BmateTaskJobData { taskId: number; userId: number }
export const bmateTaskQueue         = makeQueue<BmateTaskJobData>(QUEUE_NAMES.BMATE_TASK, 3, 30_000);

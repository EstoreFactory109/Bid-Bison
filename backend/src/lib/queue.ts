import { Queue } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import type {
  TokenRefreshJobData,
  RecommendationJobData,
  RuleEvaluationJobData,
  ReportSyncJobData,
  CampaignSyncJobData,
  CampaignExecutionJobData,
} from '../types/advertising.types.js';

export const QUEUE_NAMES = {
  TOKEN_REFRESH:        'token-refresh',
  RECOMMENDATION:       'recommendation-generation',
  RULE_EVALUATION:      'rule-evaluation',
  REPORT_SYNC:          'report-sync',
  CAMPAIGN_SYNC:        'campaign-sync',
  CAMPAIGN_EXECUTION:   'campaign-execution',
} as const;

export type QueueName = typeof QUEUE_NAMES[keyof typeof QUEUE_NAMES];

const BASE_OPTIONS = {
  removeOnComplete: { count: 500 },
  removeOnFail:    { count: 500 },
};

function makeQueue<T>(name: string, attempts: number, delay: number, backoffType: 'exponential' | 'fixed' = 'exponential') {
  return new Queue<T>(name, {
    connection: redisConnection,
    defaultJobOptions: {
      ...BASE_OPTIONS,
      attempts,
      backoff: { type: backoffType, delay },
    },
  });
}

export const tokenRefreshQueue      = makeQueue<TokenRefreshJobData>(QUEUE_NAMES.TOKEN_REFRESH, 3, 10_000);
export const recommendationQueue    = makeQueue<RecommendationJobData>(QUEUE_NAMES.RECOMMENDATION, 3, 15_000);
export const ruleEvaluationQueue    = makeQueue<RuleEvaluationJobData>(QUEUE_NAMES.RULE_EVALUATION, 3, 15_000);
export const reportSyncQueue        = makeQueue<ReportSyncJobData>(QUEUE_NAMES.REPORT_SYNC, 5, 30_000);
export const campaignSyncQueue      = makeQueue<CampaignSyncJobData>(QUEUE_NAMES.CAMPAIGN_SYNC, 3, 20_000);
export const campaignExecutionQueue = makeQueue<CampaignExecutionJobData>(QUEUE_NAMES.CAMPAIGN_EXECUTION, 2, 60_000, 'fixed');

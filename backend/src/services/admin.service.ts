import {
  tokenRefreshQueue,
  recommendationQueue,
  ruleEvaluationQueue,
  reportSyncQueue,
  campaignSyncQueue,
} from '../lib/queue.js';
import {
  getAllQueueStats,
  getFailedJobs,
  retryJob,
  drainQueue,
  pauseQueue,
  resumeQueue,
  getJobDiagnostic,
} from '../lib/queue-diagnostics.js';
import { checkTenantDB } from '../utils/healthcheck.util.js';
import { getMetricsSnapshot } from '../utils/op-metrics.util.js';
import { getAllCircuitBreakerStatuses } from '../utils/circuit-breaker.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type {
  QueueHealth,
  AdminSyncTriggerRequest,
  AdminTenantHealth,
  ExecutionDiagnostic,
  MetricsSnapshot,
  CircuitBreakerStatus,
} from '../types/advertising.types.js';
import type { RowDataPacket } from 'mysql2/promise';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';

/** Returns every YYYY-MM-DD date from start through end (inclusive), capped at 90 days. */
function buildDateRange(start?: string, end?: string): string[] {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yStr = yesterday.toISOString().slice(0, 10);

  if (!start && !end) return [yStr];

  const s = new Date(start ?? yStr);
  const e = new Date(end   ?? yStr);
  if (isNaN(s.getTime()) || isNaN(e.getTime()) || s > e) return [yStr];

  const dates: string[] = [];
  const cur = new Date(s);
  while (cur <= e && dates.length < 90) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

export class AdminService {

  // ── Queue Operations ────────────────────────────────────────────────────────

  async getQueueHealth(): Promise<QueueHealth> {
    return getAllQueueStats();
  }

  async getFailedJobs(queueName: string, limit = 50): Promise<ExecutionDiagnostic[]> {
    return getFailedJobs(queueName, 0, limit - 1);
  }

  async replayJob(queueName: string, jobId: string): Promise<void> {
    await retryJob(queueName, jobId);
    logger.info('admin: replayed job', { queue: queueName, jobId });
  }

  async getJobDetails(queueName: string, jobId: string): Promise<ExecutionDiagnostic> {
    return getJobDiagnostic(queueName, jobId);
  }

  async pauseQueue(queueName: string): Promise<void> {
    await pauseQueue(queueName);
  }

  async resumeQueue(queueName: string): Promise<void> {
    await resumeQueue(queueName);
  }

  async drainQueue(queueName: string): Promise<void> {
    await drainQueue(queueName);
  }

  // ── Manual Sync Triggers ────────────────────────────────────────────────────

  async triggerSync(req: AdminSyncTriggerRequest): Promise<{ jobId: string }> {
    const jobId = `admin_${req.syncType}_${req.userId}_${req.marketplaceId}_${Date.now()}`;

    switch (req.syncType) {
      case 'campaign':
        await campaignSyncQueue.add('admin-trigger', {
          userId:        String(req.userId),
          dbName:        req.dbName,
          marketplaceId: req.marketplaceId,
        }, { jobId });
        break;

      case 'token':
        await tokenRefreshQueue.add('admin-trigger', {
          userId:        String(req.userId),
          dbName:        req.dbName,
          marketplaceId: req.marketplaceId,
          credentialType: 'Advertising-API',
        }, { jobId });
        break;

      case 'recommendation':
        await recommendationQueue.add('admin-trigger', {
          userId:        String(req.userId),
          dbName:        req.dbName,
          marketplaceId: req.marketplaceId,
        }, { jobId });
        break;

      case 'rule':
        await ruleEvaluationQueue.add('admin-trigger', {
          userId:        String(req.userId),
          dbName:        req.dbName,
          marketplaceId: req.marketplaceId,
          mode:          'dry_run',
        }, { jobId });
        break;

      case 'report': {
        const adTypes = ['SP', 'SB', 'SD'] as const;

        // Build the list of dates to process.
        // If start_date/end_date are provided use the range; otherwise default to yesterday.
        const dates = buildDateRange(req.start_date, req.end_date);

        await Promise.all(
          dates.flatMap((date) =>
            adTypes.map((adType) =>
              reportSyncQueue.add(
                'admin-trigger',
                {
                  userId:        String(req.userId),
                  dbName:        req.dbName,
                  marketplaceId: req.marketplaceId,
                  adType,
                  reportDate:    date,
                  profile_id:    req.profile_id,
                },
                { jobId: `${jobId}_${adType}_${date}` },
              ),
            ),
          ),
        );
        break;
      }

      default:
        throw new Error(`Unknown sync type: ${req.syncType}`);
    }

    logger.info('admin: triggered sync', { ...req, jobId });
    return { jobId };
  }

  // ── Tenant Diagnostics ──────────────────────────────────────────────────────

  async getTenantHealthReport(userIds?: number[]): Promise<AdminTenantHealth[]> {
    const users = await userRepository.findActiveWithDb().catch(() => []);
    const targets = userIds
      ? users.filter((u) => userIds.includes(Number(u.id)))
      : users.slice(0, 20); // cap at 20 for unfiltered requests

    const results = await Promise.allSettled(
      targets.map(async (u): Promise<AdminTenantHealth> => {
        const check = await checkTenantDB(u.db_name);
        return {
          userId:      Number(u.id),
          dbName:      u.db_name,
          dbReachable: check.state === 'healthy',
          latencyMs:   check.latencyMs,
          error:       check.message,
        };
      }),
    );

    return results.map((r, i) => {
      if (r.status === 'fulfilled') return r.value;
      return {
        userId:      Number(targets[i]!.id),
        dbName:      targets[i]!.db_name,
        dbReachable: false,
        error:       r.reason instanceof Error ? r.reason.message : String(r.reason),
      };
    });
  }

  async getTenantStats(dbName: string): Promise<Record<string, unknown>> {
    const pool = getTenantPool(dbName);
    const [campaigns] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM all_campaign_list',
    ).catch(() => [[{ cnt: 0 }] as RowDataPacket[], null]);

    const [alerts] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM recommendation_alerts_history WHERE DATE(created_at) = CURDATE()',
    ).catch(() => [[{ cnt: 0 }] as RowDataPacket[], null]);

    const [ruleLogs] = await pool.query<RowDataPacket[]>(
      'SELECT COUNT(*) AS cnt FROM adv_rule_logs WHERE DATE(created_at) = CURDATE()',
    ).catch(() => [[{ cnt: 0 }] as RowDataPacket[], null]);

    return {
      dbName,
      campaigns:     (campaigns as RowDataPacket[])[0]?.['cnt'] ?? 0,
      alertsToday:   (alerts as RowDataPacket[])[0]?.['cnt']    ?? 0,
      ruleLogsToday: (ruleLogs as RowDataPacket[])[0]?.['cnt']  ?? 0,
      checkedAt:     new Date().toISOString(),
    };
  }

  // ── System Observability ────────────────────────────────────────────────────

  async getSystemMetrics(): Promise<MetricsSnapshot> {
    return getMetricsSnapshot();
  }

  async getCircuitBreakerStatus(): Promise<CircuitBreakerStatus[]> {
    return getAllCircuitBreakerStatuses();
  }

  async getWorkerStatus(): Promise<Record<string, unknown>> {
    const queueHealth = await getAllQueueStats();
    return {
      queues:   queueHealth.queues,
      uptime:   process.uptime(),
      memory:   process.memoryUsage(),
      pid:      process.pid,
      nodeVersion: process.version,
      checkedAt: new Date().toISOString(),
    };
  }

  // ── Payment settings ──────────────────────────────────────────────────────

  /** Whether Stripe checkout currently collects a card (global toggle). */
  async getStripeCollectCard(): Promise<boolean> {
    return appSettingsRepository.getStripeCollectCard();
  }

  /** Flip the global "collect card at checkout" toggle. */
  async setStripeCollectCard(collect: boolean): Promise<void> {
    await appSettingsRepository.setStripeCollectCard(collect);
  }

  // ── Autopilot ─────────────────────────────────────────────────────────────

  /** Platform-wide Autopilot switch. Defaults to OFF — see the repository comment. */
  async getAutopilotEnabled(): Promise<boolean> {
    return appSettingsRepository.getAutopilotEnabled();
  }

  /** Flip Autopilot on or off for every tenant at once, without a deploy. */
  async setAutopilotEnabled(enabled: boolean): Promise<void> {
    await appSettingsRepository.setAutopilotEnabled(enabled);
  }
}

export const adminService = new AdminService();

import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { adminService } from '../services/admin.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { userRepository } from '../repositories/user.repository.js';
import { logger } from '../utils/logger.js';
import type { AdminSyncTriggerRequest } from '../types/advertising.types.js';

export class AdminController {

  // GET /api/v1/admin/queues
  async getQueueHealth(req: Request, res: Response): Promise<void> {
    try {
      const health = await adminService.getQueueHealth();
      res.json(health);
    } catch (err) {
      logger.error('admin: getQueueHealth failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve queue health' });
    }
  }

  // GET /api/v1/admin/queues/:queueName/jobs/failed
  async getFailedJobs(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      const limit = Math.min(Number(req.query['limit'] ?? 50), 200);
      const jobs = await adminService.getFailedJobs(queueName, limit);
      res.json({ queue: queueName, count: jobs.length, jobs });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('admin: getFailedJobs failed', { error: msg }, req.correlationId);
      res.status(msg.includes('Unknown queue') ? 400 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/jobs/:jobId/replay
  async replayJob(req: Request, res: Response): Promise<void> {
    try {
      const { queueName, jobId } = req.params as { queueName: string; jobId: string };
      await adminService.replayJob(queueName, jobId);
      res.json({ success: true, queue: queueName, jobId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('admin: replayJob failed', { error: msg }, req.correlationId);
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/queues/:queueName/jobs/:jobId
  async getJobDetails(req: Request, res: Response): Promise<void> {
    try {
      const { queueName, jobId } = req.params as { queueName: string; jobId: string };
      const details = await adminService.getJobDetails(queueName, jobId);
      res.json(details);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/pause
  async pauseQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.pauseQueue(queueName);
      res.json({ success: true, queue: queueName, action: 'paused' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('Unknown queue') ? 400 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/resume
  async resumeQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.resumeQueue(queueName);
      res.json({ success: true, queue: queueName, action: 'resumed' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('Unknown queue') ? 400 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/drain
  async drainQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.drainQueue(queueName);
      res.json({ success: true, queue: queueName, action: 'drained' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('Unknown queue') ? 400 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/sync/trigger
  async triggerSync(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as Partial<AdminSyncTriggerRequest>;
      if (!body.userId || !body.marketplaceId || !body.dbName || !body.syncType) {
        res.status(400).json({ error: 'userId, marketplaceId, dbName, syncType are required' });
        return;
      }
      const result = await adminService.triggerSync(body as AdminSyncTriggerRequest);
      res.status(202).json({ success: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('admin: triggerSync failed', { error: msg }, req.correlationId);
      res.status(msg.includes('Unknown') ? 400 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/tenants/health
  async getTenantHealth(req: Request, res: Response): Promise<void> {
    try {
      const raw = req.query['userIds'];
      const userIds = raw
        ? String(raw).split(',').map(Number).filter((n) => !isNaN(n))
        : undefined;
      const report = await adminService.getTenantHealthReport(userIds);
      res.json({ count: report.length, tenants: report });
    } catch (err) {
      logger.error('admin: getTenantHealth failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve tenant health' });
    }
  }

  // GET /api/v1/admin/tenants/:dbName/stats
  async getTenantStats(req: Request, res: Response): Promise<void> {
    try {
      const { dbName } = req.params as { dbName: string };
      const stats = await adminService.getTenantStats(dbName);
      res.json(stats);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes('Unsafe') ? 400 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/metrics
  async getMetrics(req: Request, res: Response): Promise<void> {
    try {
      const snapshot = await adminService.getSystemMetrics();
      res.json(snapshot);
    } catch (err) {
      logger.error('admin: getMetrics failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve metrics' });
    }
  }

  // GET /api/v1/admin/circuit-breakers
  async getCircuitBreakers(req: Request, res: Response): Promise<void> {
    try {
      const statuses = await adminService.getCircuitBreakerStatus();
      res.json({ circuitBreakers: statuses });
    } catch (err) {
      logger.error('admin: getCircuitBreakers failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve circuit breaker status' });
    }
  }

  // GET /api/v1/admin/workers
  async getWorkerStatus(req: Request, res: Response): Promise<void> {
    try {
      const status = await adminService.getWorkerStatus();
      res.json(status);
    } catch (err) {
      logger.error('admin: getWorkerStatus failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve worker status' });
    }
  }

  // GET /api/v1/admin/settings/payment-collection
  async getPaymentCollection(req: Request, res: Response): Promise<void> {
    try {
      const collectCard = await adminService.getStripeCollectCard();
      res.json({ data: { collect_card: collectCard } });
    } catch (err) {
      logger.error('admin: getPaymentCollection failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve payment collection setting' });
    }
  }

  // POST /api/v1/admin/settings/payment-collection  { collect_card: boolean }
  async setPaymentCollection(req: Request, res: Response): Promise<void> {
    try {
      const { collect_card } = req.body as { collect_card?: unknown };
      if (typeof collect_card !== 'boolean') {
        res.status(400).json({ error: 'collect_card (boolean) is required' });
        return;
      }
      await adminService.setStripeCollectCard(collect_card);
      logger.info(`admin: stripe collect_card set to ${collect_card} by user=${req.user?.id}`);
      res.json({
        status: true,
        message: collect_card
          ? 'Card collection enabled — checkout will require a credit card.'
          : 'Card collection disabled — checkout will not require a credit card.',
        data: { collect_card },
      });
    } catch (err) {
      logger.error('admin: setPaymentCollection failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to update payment collection setting' });
    }
  }

  // GET /api/v1/admin/users/connection-status?user_ids=1,2,3
  async getUserConnectionStatus(req: Request, res: Response): Promise<void> {
    try {
      const raw = String(req.query['user_ids'] ?? '');
      const ids = raw.split(',').map(s => s.trim()).filter(Boolean).slice(0, 100);

      if (ids.length === 0) {
        res.json({ status: true, data: {} });
        return;
      }

      const result: Record<string, { sp_connected: boolean; ads_connected: boolean; amz_seller_type: string | null }> = {};

      await Promise.all(
        ids.map(async (id) => {
          try {
            const user = await userRepository.findById(id);
            if (!user?.db_name) {
              result[id] = { sp_connected: false, ads_connected: false, amz_seller_type: null };
              return;
            }
            const pool = getTenantPool(user.db_name);
            const [rows] = await pool.query<RowDataPacket[]>(
              `SELECT credential_type, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.seller_type')) AS seller_type
               FROM user_credentials WHERE status = 1 AND deleted_at IS NULL`
            );
            const types = new Set(rows.map((r) => String(r['credential_type'])));
            const advRow = (rows as RowDataPacket[]).find((r) => String(r['credential_type']) === 'Advertising-API');
            result[id] = {
              sp_connected:    types.has('SP-API'),
              ads_connected:   types.has('Advertising-API'),
              amz_seller_type: (advRow?.['seller_type'] as string) ?? null,
            };
          } catch {
            result[id] = { sp_connected: false, ads_connected: false, amz_seller_type: null };
          }
        })
      );

      res.json({ status: true, data: result });
    } catch (err) {
      logger.error('admin: getUserConnectionStatus failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve connection status' });
    }
  }
}

export const adminController = new AdminController();

import { Router } from 'express';
import {
  getSystemHealth,
  checkRedis,
  checkMySQL,
  getIntegrationHealth,
  checkTenantDB,
} from '../utils/healthcheck.util.js';
import { getAllQueueStats } from '../lib/queue-diagnostics.js';
import { adminService } from '../services/admin.service.js';
import { logger } from '../utils/logger.js';
import type { HealthState } from '../types/advertising.types.js';

const router = Router();

// ── /health — fast liveness check ────────────────────────────────────────────
router.get('/health', async (req, res) => {
  try {
    const health = await getSystemHealth();
    const statusCode = health.status === 'unhealthy' ? 503 : 200;
    res.status(statusCode).json(health);
  } catch (err) {
    logger.error('health: system check failed', { error: String(err) });
    res.status(503).json({
      status:    'unhealthy' as HealthState,
      uptime:    process.uptime(),
      components: [],
      checkedAt: new Date().toISOString(),
      error:     'Health check failed unexpectedly',
    });
  }
});

// ── /health/queues — BullMQ queue statistics ──────────────────────────────────
router.get('/health/queues', async (req, res) => {
  try {
    const queueHealth = await getAllQueueStats();
    const hasFailures = queueHealth.queues.some((q) => q.failed > 0);
    res.status(200).json({
      status:    hasFailures ? ('degraded' as HealthState) : ('healthy' as HealthState),
      ...queueHealth,
    });
  } catch (err) {
    logger.error('health: queue check failed', { error: String(err) });
    res.status(503).json({
      status:     'unhealthy' as HealthState,
      queues:     [],
      stalledJobs: 0,
      checkedAt:  new Date().toISOString(),
      error:      String(err),
    });
  }
});

// ── /health/workers — worker + process info ───────────────────────────────────
router.get('/health/workers', async (req, res) => {
  try {
    const workerStatus = await adminService.getWorkerStatus();
    res.json({ status: 'healthy' as HealthState, ...workerStatus });
  } catch (err) {
    logger.error('health: workers check failed', { error: String(err) });
    res.status(503).json({ status: 'unhealthy' as HealthState, error: String(err) });
  }
});

// ── /health/tenants — sample of tenant DB connectivity ───────────────────────
router.get('/health/tenants', async (req, res) => {
  try {
    const raw = req.query['dbNames'];
    if (raw && typeof raw === 'string') {
      const names = raw.split(',').map((n) => n.trim()).filter(Boolean);
      const checks = await Promise.allSettled(names.map(checkTenantDB));
      const components = checks.map((r, i) => {
        if (r.status === 'fulfilled') return r.value;
        return {
          name:      `tenant:${names[i]}`,
          state:     'unhealthy' as HealthState,
          message:   r.reason instanceof Error ? r.reason.message : String(r.reason),
          checkedAt: new Date().toISOString(),
        };
      });
      const anyUnhealthy = components.some((c) => c.state === 'unhealthy');
      const anyDegraded  = components.some((c) => c.state === 'degraded');
      const overall: HealthState = anyUnhealthy ? 'unhealthy' : anyDegraded ? 'degraded' : 'healthy';
      res.json({ status: overall, components, checkedAt: new Date().toISOString() });
    } else {
      // Generic tenant health from admin service (checks top-N active tenants)
      const report = await adminService.getTenantHealthReport();
      const unhealthy = report.filter((t) => !t.dbReachable).length;
      const status: HealthState = unhealthy > 0
        ? (unhealthy === report.length ? 'unhealthy' : 'degraded')
        : 'healthy';
      res.json({ status, tenants: report, checkedAt: new Date().toISOString() });
    }
  } catch (err) {
    logger.error('health: tenants check failed', { error: String(err) });
    res.status(503).json({ status: 'unhealthy' as HealthState, error: String(err) });
  }
});

// ── /health/integrations — external API reachability ─────────────────────────
router.get('/health/integrations', async (req, res) => {
  try {
    const integrationHealth = await getIntegrationHealth();
    const statusCode = integrationHealth.status === 'unhealthy' ? 503 : 200;
    res.status(statusCode).json(integrationHealth);
  } catch (err) {
    logger.error('health: integrations check failed', { error: String(err) });
    res.status(503).json({
      status:     'unhealthy' as HealthState,
      components: [],
      checkedAt:  new Date().toISOString(),
      error:      String(err),
    });
  }
});

// ── /health/liveness — Kubernetes-style minimal liveness probe ────────────────
router.get('/health/liveness', (_req, res) => {
  res.json({ status: 'ok', pid: process.pid, uptime: process.uptime() });
});

// ── /health/readiness — Kubernetes-style readiness (needs DB + Redis) ─────────
router.get('/health/readiness', async (req, res) => {
  try {
    const [redisHealth, mysqlHealth] = await Promise.all([checkRedis(), checkMySQL()]);
    const ready = redisHealth.state === 'healthy' && mysqlHealth.state === 'healthy';
    res.status(ready ? 200 : 503).json({
      ready,
      components: [redisHealth, mysqlHealth],
      checkedAt:  new Date().toISOString(),
    });
  } catch (err) {
    res.status(503).json({ ready: false, error: String(err) });
  }
});

export default router;

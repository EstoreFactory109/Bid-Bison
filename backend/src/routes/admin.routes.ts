import { Router } from 'express';
import { adminController } from '../controllers/admin.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';

const router = Router();

// All admin routes require authentication AND ROLE_SUPER_ADMIN
router.use(authMiddleware);
router.use(adminMiddleware);

// ── Queue health & diagnostics ────────────────────────────────────────────────
router.get('/admin/queues',                                      (req, res) => adminController.getQueueHealth(req, res));
router.get('/admin/queues/:queueName/jobs/failed',               (req, res) => adminController.getFailedJobs(req, res));
router.get('/admin/queues/:queueName/jobs/:jobId',               (req, res) => adminController.getJobDetails(req, res));
router.post('/admin/queues/:queueName/jobs/:jobId/replay',       (req, res) => adminController.replayJob(req, res));
router.post('/admin/queues/:queueName/pause',                    (req, res) => adminController.pauseQueue(req, res));
router.post('/admin/queues/:queueName/resume',                   (req, res) => adminController.resumeQueue(req, res));
router.post('/admin/queues/:queueName/drain',                    (req, res) => adminController.drainQueue(req, res));

// ── Manual sync triggers ──────────────────────────────────────────────────────
router.post('/admin/sync/trigger',                               (req, res) => adminController.triggerSync(req, res));

// ── Tenant diagnostics ────────────────────────────────────────────────────────
router.get('/admin/tenants/health',                              (req, res) => adminController.getTenantHealth(req, res));
router.get('/admin/tenants/:dbName/stats',                       (req, res) => adminController.getTenantStats(req, res));

// ── System observability ──────────────────────────────────────────────────────
router.get('/admin/metrics',                                     (req, res) => adminController.getMetrics(req, res));
router.get('/admin/circuit-breakers',                            (req, res) => adminController.getCircuitBreakers(req, res));
router.get('/admin/workers',                                     (req, res) => adminController.getWorkerStatus(req, res));

export default router;

import { Router } from 'express';
import { adminController } from '../controllers/admin.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';
import { emailLogController } from '../controllers/email-log.controller.js';
import { aiHealthController } from '../controllers/ai-health.controller.js';
import { googleDriveController } from '../controllers/google-drive.controller.js';
import { userActivityController } from '../controllers/user-activity.controller.js';

const router = Router();

const auth = [authMiddleware, adminMiddleware] as const;

// ── Queue health & diagnostics ────────────────────────────────────────────────
router.get('/admin/queues',                                      ...auth, (req, res) => adminController.getQueueHealth(req, res));
router.get('/admin/queues/:queueName/jobs/failed',               ...auth, (req, res) => adminController.getFailedJobs(req, res));
router.get('/admin/queues/:queueName/jobs/:jobId',               ...auth, (req, res) => adminController.getJobDetails(req, res));
router.post('/admin/queues/:queueName/jobs/:jobId/replay',       ...auth, (req, res) => adminController.replayJob(req, res));
router.post('/admin/queues/:queueName/pause',                    ...auth, (req, res) => adminController.pauseQueue(req, res));
router.post('/admin/queues/:queueName/resume',                   ...auth, (req, res) => adminController.resumeQueue(req, res));
router.post('/admin/queues/:queueName/drain',                    ...auth, (req, res) => adminController.drainQueue(req, res));

// ── Manual sync triggers ──────────────────────────────────────────────────────
router.post('/admin/sync/trigger',                               ...auth, (req, res) => adminController.triggerSync(req, res));

// ── Tenant diagnostics ────────────────────────────────────────────────────────
router.get('/admin/tenants/health',                              ...auth, (req, res) => adminController.getTenantHealth(req, res));
router.get('/admin/tenants/:dbName/stats',                       ...auth, (req, res) => adminController.getTenantStats(req, res));

// ── System observability ──────────────────────────────────────────────────────
router.get('/admin/metrics',                                     ...auth, (req, res) => adminController.getMetrics(req, res));
router.get('/admin/circuit-breakers',                            ...auth, (req, res) => adminController.getCircuitBreakers(req, res));
router.get('/admin/workers',                                     ...auth, (req, res) => adminController.getWorkerStatus(req, res));

// ── AI health ─────────────────────────────────────────────────────────────────
router.get('/admin/ai-health',                                   ...auth, (req, res) => aiHealthController.report(req, res));
router.get('/admin/ai-health/:userId/impact',                    ...auth, (req, res) => aiHealthController.impact(req, res));

// ── Email logs ────────────────────────────────────────────────────────────────
router.get('/admin/email-logs',                                  ...auth, (req, res) => emailLogController.list(req, res));
router.get('/admin/email-logs/:id',                              ...auth, (req, res) => emailLogController.get(req, res));

// ── User activity (who is using Bid Bison, pages viewed) ───────────────────────
router.get('/admin/user-activity',                               ...auth, (req, res) => userActivityController.overview(req, res));
router.get('/admin/user-activity/users/:userId',                 ...auth, (req, res) => userActivityController.timeline(req, res));

// ── Payment settings ────────────────────────────────────────────────────────
router.get('/admin/settings/payment-collection',                 ...auth, (req, res) => adminController.getPaymentCollection(req, res));
router.post('/admin/settings/payment-collection',                ...auth, (req, res) => adminController.setPaymentCollection(req, res));

// ── Autopilot platform switch ────────────────────────────────────────────────────────
// Defaults to OFF. Autopilot spends seller budget unattended, so "on" must always be a
// decision someone made, never the side effect of a deploy.
// ── Google Drive (weekly email copies) ──────────────────────────────────────────
router.get('/admin/google-drive',                                ...auth, (req, res) => googleDriveController.status(req, res));
router.get('/admin/google-drive/folder',                         ...auth, (req, res) => googleDriveController.folder(req, res));
router.post('/admin/google-drive/connect-url',                   ...auth, (req, res) => googleDriveController.connectUrl(req, res));
router.post('/admin/google-drive/callback',                      ...auth, (req, res) => googleDriveController.callback(req, res));
router.post('/admin/google-drive/test',                          ...auth, (req, res) => googleDriveController.test(req, res));
router.delete('/admin/google-drive',                             ...auth, (req, res) => googleDriveController.disconnect(req, res));

router.get('/admin/settings/autopilot',                          ...auth, (req, res) => adminController.getAutopilotSetting(req, res));
router.post('/admin/settings/autopilot',                         ...auth, (req, res) => adminController.setAutopilotSetting(req, res));

// ── User connection status ───────────────────────────────────────────────────
// ── Amazon Marketing Stream ─────────────────────────────────────────────────────────
router.get('/admin/ams/overview',                                ...auth, (req, res) => adminController.getAmsOverview(req, res));
router.get('/admin/ams/subscriptions',                           ...auth, (req, res) => adminController.getAmsSubscriptions(req, res));
router.post('/admin/ams/subscribe',                              ...auth, (req, res) => adminController.subscribeAms(req, res));
router.post('/admin/ams/reconcile',                              ...auth, (req, res) => adminController.reconcileAms(req, res));

router.get('/admin/users/connection-status',                     ...auth, (req, res) => adminController.getUserConnectionStatus(req, res));
router.post('/admin/users/:id/cancel-subscription',               ...auth, (req, res) => adminController.cancelUserSubscription(req, res));
router.post('/admin/users/:id/managed-plan',                       ...auth, (req, res) => adminController.setManagedPlan(req, res));
router.post('/admin/users/:id/weekly-email',                       ...auth, (req, res) => adminController.setWeeklyEmail(req, res));
router.get('/admin/agency-clients/:agencyId',                    ...auth, (req, res) => adminController.getAgencyClients(req, res));

export default router;

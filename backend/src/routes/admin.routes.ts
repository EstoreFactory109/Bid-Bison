import { Router } from 'express';
import { adminController } from '../controllers/admin.controller.js';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';
import { emailLogController } from '../controllers/email-log.controller.js';
import { bmateController } from '../controllers/bmate.controller.js';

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

// ── Email logs ────────────────────────────────────────────────────────────────
router.get('/admin/email-logs',                                  ...auth, (req, res) => emailLogController.list(req, res));

// ── Payment settings ────────────────────────────────────────────────────────
router.get('/admin/settings/payment-collection',                 ...auth, (req, res) => adminController.getPaymentCollection(req, res));
router.post('/admin/settings/payment-collection',                ...auth, (req, res) => adminController.setPaymentCollection(req, res));

// ── Autopilot platform switch ────────────────────────────────────────────────────────
// Defaults to OFF. Autopilot spends seller budget unattended, so "on" must always be a
// decision someone made, never the side effect of a deploy.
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
router.get('/admin/agency-clients/:agencyId',                    ...auth, (req, res) => adminController.getAgencyClients(req, res));

// ── B Mate: admin-only AI assistant on one seller account ─────────────────────
// Changes only run through /actions/:id/confirm, after an admin presses Confirm.
router.get('/admin/bmate/accounts',                        ...auth, (req, res) => bmateController.accounts(req, res));
router.get('/admin/bmate/accounts/:userId/marketplaces',   ...auth, (req, res) => bmateController.marketplaces(req, res));
router.get('/admin/bmate/conversations',                   ...auth, (req, res) => bmateController.conversations(req, res));
router.get('/admin/bmate/conversations/:id',               ...auth, (req, res) => bmateController.conversation(req, res));
router.post('/admin/bmate/chat',                           ...auth, (req, res) => bmateController.chat(req, res));
router.post('/admin/bmate/actions/:id/confirm',            ...auth, (req, res) => bmateController.decide(req, res));
router.post('/admin/bmate/actions/:id/cancel',             ...auth, (req, res) => bmateController.decide(req, res));

export default router;

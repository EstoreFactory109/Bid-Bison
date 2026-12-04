import type { Request, Response } from "express";
import { reportAccessIssues } from '../utils/sp-report-access.util.js';
import { salesCurrency } from "../services/user-management.service.js";
import type { RowDataPacket } from "mysql2/promise";
import { adminService } from "../services/admin.service.js";
import { getTenantPool } from "../lib/tenant-db.js";
import { userRepository } from "../repositories/user.repository.js";
import { userManagementRepository } from "../repositories/user-management.repository.js";
import { stripeClient } from "../lib/stripe.client.js";
import { logger } from "../utils/logger.js";
import { subscriptionService, ManagedPlanError } from "../services/subscription.service.js";
import { invalidateAdminUsersList } from "../utils/cache.util.js";
import type { AdminSyncTriggerRequest } from "../types/advertising.types.js";
import { amsSubscriptionRepository } from "../repositories/ams-subscription.repository.js";
import { amsSubscriptionService } from "../services/ams-subscription.service.js";
import { daypartingMonitorService } from "../services/dayparting-monitor.service.js";
import { getAmsDestinations, isAmsAllowedForUser, isAmsEnabled } from "../config/ams.config.js";
import { clientErrorMessage } from '../utils/client-error.util.js';

export class AdminController {
  // GET /api/v1/admin/queues
  async getQueueHealth(req: Request, res: Response): Promise<void> {
    try {
      const health = await adminService.getQueueHealth();
      res.json(health);
    } catch (err) {
      logger.error(
        "admin: getQueueHealth failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve queue health" });
    }
  }

  // GET /api/v1/admin/queues/:queueName/jobs/failed
  async getFailedJobs(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      const limit = Math.min(Number(req.query["limit"] ?? 50), 200);
      const jobs = await adminService.getFailedJobs(queueName, limit);
      res.json({ queue: queueName, count: jobs.length, jobs });
    } catch (err) {
      const msg = clientErrorMessage(err);
      logger.error(
        "admin: getFailedJobs failed",
        { error: msg },
        req.correlationId,
      );
      res
        .status(msg.includes("Unknown queue") ? 400 : 500)
        .json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/jobs/:jobId/replay
  async replayJob(req: Request, res: Response): Promise<void> {
    try {
      const { queueName, jobId } = req.params as {
        queueName: string;
        jobId: string;
      };
      await adminService.replayJob(queueName, jobId);
      res.json({ success: true, queue: queueName, jobId });
    } catch (err) {
      const msg = clientErrorMessage(err);
      logger.error(
        "admin: replayJob failed",
        { error: msg },
        req.correlationId,
      );
      res.status(msg.includes("not found") ? 404 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/queues/:queueName/jobs/:jobId
  async getJobDetails(req: Request, res: Response): Promise<void> {
    try {
      const { queueName, jobId } = req.params as {
        queueName: string;
        jobId: string;
      };
      const details = await adminService.getJobDetails(queueName, jobId);
      res.json(details);
    } catch (err) {
      const msg = clientErrorMessage(err);
      res.status(msg.includes("not found") ? 404 : 500).json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/pause
  async pauseQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.pauseQueue(queueName);
      res.json({ success: true, queue: queueName, action: "paused" });
    } catch (err) {
      const msg = clientErrorMessage(err);
      res
        .status(msg.includes("Unknown queue") ? 400 : 500)
        .json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/resume
  async resumeQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.resumeQueue(queueName);
      res.json({ success: true, queue: queueName, action: "resumed" });
    } catch (err) {
      const msg = clientErrorMessage(err);
      res
        .status(msg.includes("Unknown queue") ? 400 : 500)
        .json({ error: msg });
    }
  }

  // POST /api/v1/admin/queues/:queueName/drain
  async drainQueue(req: Request, res: Response): Promise<void> {
    try {
      const { queueName } = req.params as { queueName: string };
      await adminService.drainQueue(queueName);
      res.json({ success: true, queue: queueName, action: "drained" });
    } catch (err) {
      const msg = clientErrorMessage(err);
      res
        .status(msg.includes("Unknown queue") ? 400 : 500)
        .json({ error: msg });
    }
  }

  // POST /api/v1/admin/sync/trigger
  async triggerSync(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as Partial<AdminSyncTriggerRequest>;
      if (
        !body.userId ||
        !body.marketplaceId ||
        !body.dbName ||
        !body.syncType
      ) {
        res
          .status(400)
          .json({
            error: "userId, marketplaceId, dbName, syncType are required",
          });
        return;
      }
      const result = await adminService.triggerSync(
        body as AdminSyncTriggerRequest,
      );
      res.status(202).json({ success: true, ...result });
    } catch (err) {
      const msg = clientErrorMessage(err);
      logger.error(
        "admin: triggerSync failed",
        { error: msg },
        req.correlationId,
      );
      res.status(msg.includes("Unknown") ? 400 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/tenants/health
  async getTenantHealth(req: Request, res: Response): Promise<void> {
    try {
      const raw = req.query["userIds"];
      const userIds = raw
        ? String(raw)
            .split(",")
            .map(Number)
            .filter((n) => !isNaN(n))
        : undefined;
      const report = await adminService.getTenantHealthReport(userIds);
      res.json({ count: report.length, tenants: report });
    } catch (err) {
      logger.error(
        "admin: getTenantHealth failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve tenant health" });
    }
  }

  // GET /api/v1/admin/tenants/:dbName/stats
  async getTenantStats(req: Request, res: Response): Promise<void> {
    try {
      const { dbName } = req.params as { dbName: string };
      const stats = await adminService.getTenantStats(dbName);
      res.json(stats);
    } catch (err) {
      const msg = clientErrorMessage(err);
      res.status(msg.includes("Unsafe") ? 400 : 500).json({ error: msg });
    }
  }

  // GET /api/v1/admin/metrics
  async getMetrics(req: Request, res: Response): Promise<void> {
    try {
      const snapshot = await adminService.getSystemMetrics();
      res.json(snapshot);
    } catch (err) {
      logger.error(
        "admin: getMetrics failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve metrics" });
    }
  }

  // GET /api/v1/admin/circuit-breakers
  async getCircuitBreakers(req: Request, res: Response): Promise<void> {
    try {
      const statuses = await adminService.getCircuitBreakerStatus();
      res.json({ circuitBreakers: statuses });
    } catch (err) {
      logger.error(
        "admin: getCircuitBreakers failed",
        { error: String(err) },
        req.correlationId,
      );
      res
        .status(500)
        .json({ error: "Failed to retrieve circuit breaker status" });
    }
  }

  // GET /api/v1/admin/workers
  async getWorkerStatus(req: Request, res: Response): Promise<void> {
    try {
      const status = await adminService.getWorkerStatus();
      res.json(status);
    } catch (err) {
      logger.error(
        "admin: getWorkerStatus failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve worker status" });
    }
  }

  // GET /api/v1/admin/settings/payment-collection
  async getPaymentCollection(req: Request, res: Response): Promise<void> {
    try {
      const collectCard = await adminService.getStripeCollectCard();
      res.json({ data: { collect_card: collectCard } });
    } catch (err) {
      logger.error(
        "admin: getPaymentCollection failed",
        { error: String(err) },
        req.correlationId,
      );
      res
        .status(500)
        .json({ error: "Failed to retrieve payment collection setting" });
    }
  }

  // POST /api/v1/admin/settings/payment-collection  { collect_card: boolean }
  async setPaymentCollection(req: Request, res: Response): Promise<void> {
    try {
      const { collect_card } = req.body as { collect_card?: unknown };
      if (typeof collect_card !== "boolean") {
        res.status(400).json({ error: "collect_card (boolean) is required" });
        return;
      }
      await adminService.setStripeCollectCard(collect_card);
      logger.info(
        `admin: stripe collect_card set to ${collect_card} by user=${req.user?.id}`,
      );
      res.json({
        status: true,
        message: collect_card
          ? "Card collection enabled, checkout will require a credit card."
          : "Card collection disabled, checkout will not require a credit card.",
        data: { collect_card },
      });
    } catch (err) {
      logger.error(
        "admin: setPaymentCollection failed",
        { error: String(err) },
        req.correlationId,
      );
      res
        .status(500)
        .json({ error: "Failed to update payment collection setting" });
    }
  }

  // GET /api/v1/admin/settings/autopilot
  async getAutopilotSetting(req: Request, res: Response): Promise<void> {
    try {
      const enabled = await adminService.getAutopilotEnabled();
      res.json({ data: { autopilot_enabled: enabled } });
    } catch (err) {
      logger.error(
        "admin: getAutopilotSetting failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve Autopilot setting" });
    }
  }

  // POST /api/v1/admin/settings/autopilot  { autopilot_enabled: boolean }
  async setAutopilotSetting(req: Request, res: Response): Promise<void> {
    try {
      const { autopilot_enabled } = req.body as { autopilot_enabled?: unknown };
      if (typeof autopilot_enabled !== "boolean") {
        res.status(400).json({ error: "autopilot_enabled (boolean) is required" });
        return;
      }
      await adminService.setAutopilotEnabled(autopilot_enabled);
      logger.info(
        `admin: autopilot_enabled set to ${autopilot_enabled} by user=${req.user?.id}`,
      );
      res.json({
        status: true,
        message: autopilot_enabled
          ? "Autopilot enabled, sellers who have switched it on will be planned for."
          : "Autopilot disabled platform-wide, no new plans will be generated for anyone.",
        data: { autopilot_enabled },
      });
    } catch (err) {
      logger.error(
        "admin: setAutopilotSetting failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to update Autopilot setting" });
    }
  }

  // GET /api/v1/admin/users/connection-status?user_ids=1,2,3
  async getUserConnectionStatus(req: Request, res: Response): Promise<void> {
    try {
      const raw = String(req.query["user_ids"] ?? "");
      const ids = raw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 100);

      if (ids.length === 0) {
        res.json({ status: true, data: {} });
        return;
      }

      const result: Record<
        string,
        {
          sp_connected: boolean;
          ads_connected: boolean;
          amz_seller_type: string | null;
          card_connected: boolean;
          brand_name: string | null;
          /** SP-API is connected but Amazon refuses its reports (orders, inventory, listings): the seller must reconnect. */
          sp_refused?: boolean;
          sp_refused_reason?: string | null;
        }
      > = {};

      await Promise.all(
        ids.map(async (id) => {
          try {
            const user = await userRepository.findById(id);

            // Card connected: check Stripe for a real payment method
            // Card connected: use the same Stripe helper used by the rest of the app.
            // This checks the customer's default payment method and falls back to
            // attached card payment methods when no customer-level default is set.
            let card_connected = false;

            if (user?.stripe_id) {
              try {
                card_connected = await stripeClient.hasDefaultPaymentMethod(
                  user.stripe_id,
                );
              } catch {
                // Stripe unavailable or test-mode customer — leave false
              }
            }

            if (!user?.db_name) {
              result[id] = {
                sp_connected: false,
                ads_connected: false,
                amz_seller_type: null,
                card_connected,
                brand_name: null,
              };
              return;
            }
            const pool = getTenantPool(user.db_name);
            // seller_name is a plain column on user_credentials but is never written by
            // insertCredential — the real brand name lives inside the credential_details
            // JSON blob (same place the Settings > Accounts page reads it from).
            const [rows] = await pool.query<RowDataPacket[]>(
              `SELECT credential_type,
                      JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.seller_type')) AS seller_type,
                      JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.seller_name')) AS brand_seller_name,
                      marketplace_id, credential_details, reconnect_required_at, report_access_denied
               FROM user_credentials WHERE status = 1 AND deleted_at IS NULL`,
            );
            const types = new Set(
              rows.map((r) => String(r["credential_type"])),
            );
            const advRow = (rows as RowDataPacket[]).find(
              (r) => String(r["credential_type"]) === "Advertising-API",
            );
            // Prefer the Advertising-API credential's brand name (matches the
            // Settings > Accounts page), falling back to the SP-API credential's.
            // A user with multiple connected marketplaces/brands only shows one here.
            const brandRow =
              (rows as RowDataPacket[]).find(
                (r) =>
                  String(r["credential_type"]) === "Advertising-API" &&
                  !!r["brand_seller_name"],
              ) ??
              (rows as RowDataPacket[]).find((r) => !!r["brand_seller_name"]);
            // A connected SP-API that Amazon refuses reports for (403 / revoked) is not healthy:
            // the green tick hid it (Simply Clean AU, Dec 2026).
            const spRows = (rows as RowDataPacket[]).filter((r) => String(r["credential_type"]) === "SP-API");
            const refusedReports = reportAccessIssues(spRows);
            const needsReconnect = spRows.some((r) => r["reconnect_required_at"] != null);
            const sp_refused = refusedReports.length > 0 || needsReconnect;
            result[id] = {
              sp_refused,
              sp_refused_reason: sp_refused
                ? needsReconnect
                  ? "The Amazon Selling Partner connection needs to be reconnected."
                  : `Amazon refuses ${refusedReports.length} report(s) for this connection (${[...new Set(refusedReports.map((i) => i.report))].slice(0, 3).join(", ")}). The seller must reconnect Amazon Selling Partner.`
                : null,
              sp_connected: types.has("SP-API"),
              ads_connected: types.has("Advertising-API"),
              amz_seller_type: (advRow?.["seller_type"] as string) ?? null,
              card_connected,
              brand_name: (brandRow?.["brand_seller_name"] as string) ?? null,
            };
          } catch {
            result[id] = {
              sp_connected: false,
              ads_connected: false,
              amz_seller_type: null,
              card_connected: false,
              brand_name: null,
            };
          }
        }),
      );

      res.json({ status: true, data: result });
    } catch (err) {
      logger.error(
        "admin: getUserConnectionStatus failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve connection status" });
    }
  }

  // POST /api/v1/admin/users/:id/managed-plan  { enabled: boolean }
  // Puts a seller on (or takes them off) the ESF-managed Pro plan.
  async setManagedPlan(req: Request, res: Response): Promise<void> {
    const id = String(req.params["id"]);
    const enabled = (req.body as { enabled?: unknown })?.enabled;
    if (typeof enabled !== "boolean") {
      res.status(400).json({ success: false, message: "enabled (boolean) is required" });
      return;
    }
    try {
      if (enabled) await subscriptionService.grantManagedPlan(id);
      else await subscriptionService.revokeManagedPlan(id);
      void invalidateAdminUsersList();
      res.json({
        status: true,
        message: enabled ? "Account converted to the Pro plan." : "Pro plan removed from this account.",
      });
    } catch (err) {
      if (err instanceof ManagedPlanError) {
        res.status(400).json({ success: false, message: err.message });
        return;
      }
      logger.error("admin: setManagedPlan failed", { userId: id, enabled, error: String(err) }, req.correlationId);
      res.status(500).json({ success: false, message: clientErrorMessage(err, "Failed to update the plan") });
    }
  }

  // POST /api/v1/admin/users/:id/weekly-email  { enabled: boolean }
  // Manage Users -> Stop weekly email: the seller's weekly reports (sales, spend, the AI
  // summary, the lifecycle weekly report) stop or start again. Same switch as the seller's own
  // email preferences (users.weekly_report_subscribed).
  async setWeeklyEmail(req: Request, res: Response): Promise<void> {
    const id = String(req.params["id"]);
    const enabled = (req.body as { enabled?: unknown })?.enabled;
    if (typeof enabled !== "boolean") {
      res.status(400).json({ success: false, message: "enabled (boolean) is required" });
      return;
    }
    try {
      await userRepository.setWeeklyReportSubscribed(id, enabled ? 1 : 0);
      void invalidateAdminUsersList();
      res.json({ status: true, message: enabled ? "Weekly email turned back on." : "Weekly email stopped for this account." });
    } catch (err) {
      logger.error("admin: setWeeklyEmail failed", { userId: id, enabled, error: String(err) }, req.correlationId);
      res.status(500).json({ success: false, message: clientErrorMessage(err, "Failed to update the weekly email") });
    }
  }

  // POST /api/v1/admin/users/:id/cancel-subscription  { when: 'period_end' | 'now' }
  async cancelUserSubscription(req: Request, res: Response): Promise<void> {
    const id = String(req.params["id"]);
    const when = (req.body as { when?: unknown })?.when;
    if (when !== "period_end" && when !== "now") {
      res.status(400).json({ success: false, message: "when must be 'period_end' or 'now'" });
      return;
    }
    try {
      await subscriptionService.adminCancelSubscription(id, when);
      void invalidateAdminUsersList();
      res.json({
        status: true,
        message: when === "now"
          ? "Subscription cancelled. The account no longer has access."
          : "Subscription will end at the end of the current billing period.",
      });
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (err instanceof ManagedPlanError || (statusCode && statusCode < 500)) {
        res.status(statusCode && statusCode < 500 ? statusCode : 400).json({ success: false, message: (err as Error).message });
        return;
      }
      logger.error("admin: cancelUserSubscription failed", { userId: id, when, error: String(err) }, req.correlationId);
      res.status(500).json({ success: false, message: clientErrorMessage(err, "Failed to cancel the subscription") });
    }
  }

  // GET /api/v1/admin/agency-clients/:agencyId
  async getAgencyClients(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = String(req.params["agencyId"]);
      const sellerIds =
        await userManagementRepository.getSellerIdsForAgency(agencyId);
      if (sellerIds.length === 0) {
        res.json({ status: true, data: [] });
        return;
      }
      const users = await userManagementRepository.findSellersByIds(sellerIds);
      const data = users.map((u) => {
        const { password, db_name, verification_code, ...rest } = u as any;
        void password;
        void db_name;
        void verification_code;
        return {
          ...rest,
          password: null,
          amazon_advertising_client_id: null,
          amazon_advertising_client_secret: null,
          amazon_advertising_return_url: null,
          amazon_advertising_response: null,
          amazon_advertising_access_token: null,
          amazon_advertising_refresh_token: null,
          amazon_advertising_access_token_expiry: null,
          amazon_advertising_token_type: null,
          sales_30d_currency: salesCurrency(u),
          seller_ids: [],
        };
      });
      res.json({ status: true, data });
    } catch (err) {
      logger.error(
        "admin: getAgencyClients failed",
        { error: String(err) },
        req.correlationId,
      );
      res.status(500).json({ error: "Failed to retrieve agency clients" });
    }
  }

  // ── Amazon Marketing Stream ────────────────────────────────────────────────

  // GET /api/v1/admin/ams/subscriptions?user_id=
  async getAmsSubscriptions(req: Request, res: Response): Promise<void> {
    try {
      const userId = Number(req.query["user_id"]) || undefined;
      const rows = await amsSubscriptionRepository.list(userId ? { userId } : {});
      res.json({
        data: {
          enabled: isAmsEnabled(),
          destinations_configured: Object.keys(getAmsDestinations()),
          subscriptions: rows,
        },
      });
    } catch (err) {
      logger.error("admin: getAmsSubscriptions failed", { error: String(err) }, req.correlationId);
      res.status(500).json({ error: "Failed to list Marketing Stream subscriptions" });
    }
  }

  // GET /api/v1/admin/ams/overview — every subscribed account: feed, autopilot, latest plan
  async getAmsOverview(req: Request, res: Response): Promise<void> {
    try {
      const accounts = await daypartingMonitorService.overview();
      res.json({ data: { accounts } });
    } catch (err) {
      logger.error("admin: getAmsOverview failed", { error: String(err) }, req.correlationId);
      res.status(500).json({ error: "Failed to load the Marketing Stream overview" });
    }
  }

  // POST /api/v1/admin/ams/subscribe  { user_id }
  async subscribeAms(req: Request, res: Response): Promise<void> {
    try {
      const userId = Number((req.body as { user_id?: unknown }).user_id);
      if (!Number.isInteger(userId) || userId <= 0) {
        res.status(400).json({ error: "user_id is required" });
        return;
      }
      if (!isAmsAllowedForUser(userId)) {
        res.status(409).json({ error: "Marketing Stream is disabled or this user is not on AMS_ALLOWED_USER_IDS" });
        return;
      }
      const result = await amsSubscriptionService.subscribeUser(userId);
      const subscriptions = await amsSubscriptionRepository.list({ userId });
      res.json({ data: { ...result, subscriptions } });
    } catch (err) {
      logger.error("admin: subscribeAms failed", { error: String(err) }, req.correlationId);
      res.status(500).json({ error: "Failed to create Marketing Stream subscriptions" });
    }
  }

  // POST /api/v1/admin/ams/reconcile  { user_id? }
  async reconcileAms(req: Request, res: Response): Promise<void> {
    try {
      const userId = Number((req.body as { user_id?: unknown }).user_id) || undefined;
      const result = await amsSubscriptionService.reconcile(userId);
      res.json({ data: result });
    } catch (err) {
      logger.error("admin: reconcileAms failed", { error: String(err) }, req.correlationId);
      res.status(500).json({ error: "Failed to reconcile Marketing Stream subscriptions" });
    }
  }
}

export const adminController = new AdminController();

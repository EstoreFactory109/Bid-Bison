import 'dotenv/config';
import app from './app/app.js';
import { logger } from './utils/logger.js';
import { schedulerService } from './services/scheduler.service.js';
import { credentialConstraintService, schemaIndexBackfillService, mainDbMigrationService, negativeCriteriaBackfillService, appliedRuleLogTimeBackfillService, dayPartingBroadcastMarkerBackfillService, dayPartingBidStateBackfillService, inventoryGuardStateBackfillService, autopilotSchemaBackfillService, migrationReconcileService } from './services/user-db-migration.service.js';
import { aiStrategyReportBackfillService, refreshWindowBackfillService, returnsReportBackfillService, eventSeederService } from './services/event-seeder.service.js';
import { integrationCompleteEmailService } from './services/integration-complete-email.service.js';
import { paymentStatusService } from './services/payment-status.service.js';
import { getEnvPlans } from './lib/stripe-plans.js';
import { startTenantPoolSweeper } from './lib/tenant-db.js';
import { amsPollerService } from './services/ams-poller.service.js';
import { startStaleActionSweeper } from './services/bmate.service.js';
import { closeAllWorkers } from './lib/bullmq-lifecycle.js';

// ── Last-resort error handlers ────────────────────────────────────────────────
// The API and every BullMQ worker share this one process. On Node 20 an
// unhandled promise rejection kills it, so one forgotten `.catch` on a
// fire-and-forget write would take everything down. Log it and keep running.
// A synchronous uncaught exception leaves the process in an unknown state:
// log it and exit so the container restarts cleanly.
process.on('unhandledRejection', (reason: unknown) => {
  const text = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  logger.error(`Unhandled promise rejection (kept running): ${text}`);
});
process.on('uncaughtException', (err: Error) => {
  logger.error(`Uncaught exception, exiting: ${err.stack ?? err.message}`);
  process.exit(1);
});
import './workers/user-db-migration.worker.js';
import './workers/token-refresh.worker.js';
import './workers/recommendation.worker.js';
import './workers/rule-evaluation.worker.js';
import './workers/report-sync.worker.js';
import './workers/campaign-sync.worker.js';
import './workers/targeting-sync.worker.js';
import './workers/order-sync.worker.js';
import './workers/dayparting-execution.worker.js';
import './workers/keyword-harvesting.worker.js';
import './workers/campaign-execution.worker.js';
import './workers/event-seeder.worker.js';     // seeds system_event_processes from user_data_scheduler
import './workers/bid-sync.worker.js';
import './workers/negative-sync.worker.js';
import './workers/email-sequence.worker.js';
import './workers/first-analysis-email.worker.js';
import './workers/log-retention.worker.js';  // nightly trim of adv_applied_rule_logs
import './workers/autopilot.worker.js';     // weekly AI planner; writes strategies, never bids
import './workers/lifecycle-email.worker.js'; // lifecycle flow emails; all flows on unless LIFECYCLE_FLOWS says otherwise
import './workers/ams-ingest.worker.js';      // Marketing Stream records → tenant hourly tables
import './workers/sales-snapshot.worker.js';  // admin list Sales (30d) / Products, every 6h
import './workers/bmate-task.worker.js';      // B Mate background tasks (durable, DB is the authority)
import { ensureOffers } from './lib/stripe-offers.js';

// ── Required-env validation ───────────────────────────────────────────────────
// Fail fast at startup rather than blowing up mid-request with a cryptic error.
const REQUIRED_ENV: readonly string[] = [
  'JWT_SECRET', 'DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'REDIS_HOST',
];
const missingEnv = REQUIRED_ENV.filter((key) => !process.env[key]);
if (missingEnv.length) {
  logger.error(`Missing required environment variables: ${missingEnv.join(', ')}`);
  logger.error('Set them in .env (see .env.example) before starting the server.');
  process.exit(1);
}

// ── Subscription-plan configuration check ─────────────────────────────────────
// Deliberately loud but NOT fatal: an unconfigured catalogue must not take the
// whole app down, but it silently breaks signup and must never pass unnoticed.
//
// With no plans configured: every plan card renders "Unavailable", checkout is
// impossible, and — worst — the no-card signup trial cannot be created, so with
// the collect-card toggle OFF every new user lands with stripe_status = null and
// is locked out of the product immediately.
if (getEnvPlans().length === 0) {
  logger.error('=========================================================');
  logger.error('NO SUBSCRIPTION PLANS CONFIGURED, signup and billing are broken.');
  logger.error('Set STRIPE_{STARTER,GROWTH,SCALE,UNLIMITED}_{PRICE,PRODUCT}_ID in .env.');
  logger.error('Until then, new users cannot start a trial or subscribe.');
  logger.error('=========================================================');
} else {
  const monthly = getEnvPlans().filter((p) => p.interval === 'month').map((p) => p.key);
  const yearly = new Set(getEnvPlans().filter((p) => p.interval === 'year').map((p) => p.key));
  if (monthly.length < 4) {
    logger.warn(`Only ${monthly.length}/4 subscription plans configured (${monthly.join(', ')}), the rest are unavailable for purchase.`);
  }
  const noYearly = monthly.filter((key) => !yearly.has(key));
  if (noYearly.length > 0) {
    logger.warn(`No yearly price for: ${noYearly.join(', ')}, set STRIPE_<TIER>_YEARLY_PRICE_ID to offer yearly billing.`);
  }
}

const PORT = Number(process.env['PORT'] ?? '3000');

// Sync main-DB schema BEFORE the server starts accepting requests so no query
// can race against a missing column. The per-column try-catch in applyTable means
// a single failure doesn't block the rest of the columns from being added.
mainDbMigrationService.syncSchema()
  .then(() => logger.info('Main-DB schema sync complete'))
  .catch((err: Error) => logger.error(`Main-DB schema sync failed: ${err.message}`))
  .finally(() => {
    const server = app.listen(PORT, () => {
      logger.info(`Server running on http://localhost:${PORT}`);
      // Close tenant pools nothing has queried in a while. Without this, every
      // tenant the process ever touches keeps a connection for the life of the
      // process — and startup walks all of them to build the schedule, so that is
      // the entire fleet regardless of who is actually active.
      startTenantPoolSweeper();
      // Marketing Stream SQS long-poll. No-op unless AMS_ENABLED=true.
      amsPollerService.start();
      // B Mate changes left `running` by a crash become `uncertain` (never re-run).
      startStaleActionSweeper();
      // Start scheduler after server is listening so DB is ready
      schedulerService.start().catch((err: Error) => {
        logger.error(`Scheduler failed to start: ${err.message}`);
      });
      // Link offers (?offer=BISON50): create their Stripe Coupon / Promotion Code
      // when missing. Idempotent, logs per offer, never blocks serving.
      ensureOffers().catch((err: Error) => {
        logger.error(`Offer sync failed: ${err.message}`);
      });
      // Admin "Paid" count: read every Stripe customer's card / payment state once after
      // the columns ship. Later sweeps ride the 6-hour sales-snapshot job.
      paymentStatusService.backfillOnce().catch((err: Error) => {
        logger.error(`Payment-status backfill failed: ${err.message}`);
      });
      // Backfill the one-account-per-marketplace DB constraint on existing tenants.
      // Non-blocking and idempotent — never prevents the server from serving traffic.
      credentialConstraintService.enforceForAllTenants().catch((err: Error) => {
        logger.error(`Credential-constraint backfill failed: ${err.message}`);
      });
      // Backfill new advertising/product indexes on existing tenants so the
      // product-ads listing query is fast. Non-blocking and idempotent.
      // Chained after the schema backfill (not concurrent) to avoid a burst of
      // simultaneous tenant-DB connections at startup.
      schemaIndexBackfillService.ensureForAllTenants()
        .catch((err: Error) => {
          logger.error(`Schema-index backfill failed: ${err.message}`);
        })
        .then(() => negativeCriteriaBackfillService.ensureForAllTenants()
          .then(() => logger.info('negative_criteria backfill complete'))
          .catch((err: Error) => logger.error(`negative_criteria backfill failed: ${err.message}`))
        )
        .then(() => dayPartingBroadcastMarkerBackfillService.ensureForAllTenants()
          .then(() => logger.info('day_parting broadcast-marker backfill complete'))
          .catch((err: Error) => logger.error(`day_parting broadcast-marker backfill failed: ${err.message}`))
        )
        // day_parting_bid_state holds each keyword's pre-day-parting baseline bid. Unlike the
        // column backfills above this one is load-bearing: dayparting-execution reads the table
        // first and does not swallow a missing-table error, so day-parting is dead on any tenant
        // that has not been backfilled. Existing tenants never re-run migrateDatabase().
        .then(() => dayPartingBidStateBackfillService.ensureForAllTenants()
          .then(() => logger.info('day_parting_bid_state backfill complete'))
          .catch((err: Error) => logger.error(`day_parting_bid_state backfill failed: ${err.message}`))
        )
        // adv_inventory_guard_state records which product ads the inventory guard
        // paused. Load-bearing for the same reason as day_parting_bid_state: without
        // it a 'products'-scoped rule cannot run at all, and running blind could pause
        // a product with no way to re-enable it.
        .then(() => inventoryGuardStateBackfillService.ensureForAllTenants()
          .then(() => logger.info('adv_inventory_guard_state backfill complete'))
          .catch((err: Error) => logger.error(`adv_inventory_guard_state backfill failed: ${err.message}`))
        )
        // autopilot_settings / autopilot_plans. Harsher than the two above if skipped:
        // those degrade to "that feature is dead on this tenant", these degrade to
        // "GET /autopilot/settings returns 500 and the weekly worker dies every run",
        // because both read the settings table before doing anything else.
        .then(() => autopilotSchemaBackfillService.ensureForAllTenants()
          .then(() => logger.info('autopilot schema backfill complete'))
          .catch((err: Error) => logger.error(`autopilot schema backfill failed: ${err.message}`))
        )
        // Widen the rolling refresh windows on existing tenants: the orders
        // report over the range a seller looks at, the advertising reports over
        // Amazon'''s 14-day attribution window. At the old 7 days both stopped
        // re-syncing early — orders kept the state they were first fetched in
        // (cancellations never seen, Total Sales high) and ad reports lost every
        // conversion attributed on days 8-14 (ad sales low). Changes config rows
        // only; the next nightly seeding pass creates the re-download events.
        // Harvest log rows written with a YYYYMMDDHHMMSS time -> milliseconds like the rest.
        .then(() => appliedRuleLogTimeBackfillService.ensureForAllTenants()
          .catch((err: Error) => logger.error(`applied-rule-log time backfill failed: ${err.message}`))
        )
        .then(() => refreshWindowBackfillService.ensureForAllTenants()
          .then(() => logger.info('refresh-window backfill complete'))
          .catch((err: Error) => logger.error(`refresh-window backfill failed: ${err.message}`))
        )
        // Closes the integration-complete email latch for every user whose first
        // analysis was already resolved before that email existed, so nobody is
        // told about an integration that finished months ago. Latched in
        // app_settings — a no-op after the first successful run.
        .then(() => integrationCompleteEmailService.backfillExistingUsers()
          .catch((err: Error) => logger.error(`integration-complete rollout backfill failed: ${err.message}`))
        )
        // Re-drive tenants whose schema never fully landed. Signup builds the four
        // onboarding tables inline and queues the rest, so a lost job leaves a user
        // able to connect Amazon but with nowhere for their reports to go — and the
        // scheduler skips them silently. This is the only thing that notices.
        .then(() => migrationReconcileService.run()
          .catch((err: Error) => logger.error(`migration reconcile failed: ${err.message}`))
        )
        .finally(() => {
          // Backfill the 'SB Targeting' + 'SD Targeting' scheduler configs on existing
          // tenants so the SB/SD AI-strategy rule engines have data to read. Idempotent.
          // Retry once on total failure, then re-run daily so a failed/partial pass self-heals
          // instead of leaving sb/sd_targeting_report empty until the next deploy.
          const runBackfill = async (): Promise<void> => {
            for (let attempt = 1; attempt <= 2; attempt++) {
              try { await aiStrategyReportBackfillService.ensureForAllTenants(); return; }
              catch (err) {
                logger.error(`AI-strategy report backfill attempt ${attempt}/2 failed: ${(err as Error).message}`);
              }
            }
          };
          void runBackfill();
          // FBA returns report for accounts connected before it existed; off unless RETURNS_REPORT_ENABLED=true.
          void returnsReportBackfillService.ensureForAllTenants()
            .catch((err: Error) => logger.error(`returns report backfill failed: ${err.message}`));
          // ESF Pro plan accounts left on a stale 'canceled' (cut off from data fetching) are repaired at boot and nightly (seedAll).
          void eventSeederService.repairManagedPlans().catch((err: Error) =>
            logger.error(`ESF Pro plan repair failed: ${err.message}`));
          // Daily self-heal (idempotent: insertDefaultSchedulerConfigs dedupes existing rows).
          setInterval(() => { void runBackfill(); }, 24 * 60 * 60 * 1000).unref();
        });
    });

      server.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE') {
          logger.error(`Port ${PORT} is already in use. Set a different PORT in .env`);
        } else {
          logger.error(`Server error: ${err.message}`);
        }
        process.exit(1);
      });

      // ── Graceful shutdown ───────────────────────────────────────────────────
      // On SIGTERM (Docker stop / Kubernetes pod eviction) or SIGINT (Ctrl-C) we
      // stop accepting new connections, let in-flight requests drain (up to 10 s).
      // Workers stop taking new jobs and get the same window to finish the active ones;
      // a job cut off mid-run would otherwise stall and be re-run (Amazon writes twice).
      let shuttingDown = false;
      function gracefulShutdown(signal: string): void {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info(`${signal} received, gracefully shutting down...`);
        void amsPollerService.stop().catch((err: unknown) => {
          logger.error(`AMS poller stop failed: ${err instanceof Error ? err.message : String(err)}`);
        });
        const workersClosed = closeAllWorkers();
        server.close((err) => {
          if (err) {
            logger.error(`Error during shutdown: ${err.message}`);
            process.exit(1);
          }
          logger.info('HTTP server closed, waiting for workers to finish active jobs...');
          void workersClosed.then(() => {
            logger.info('Workers closed. Exiting.');
            process.exit(0);
          });
        });
        setTimeout(() => {
          logger.error('Graceful shutdown timed out, forcing exit');
          process.exit(1);
        }, 10_000).unref();
      }

      process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
      process.on('SIGINT',  () => gracefulShutdown('SIGINT'));
  });

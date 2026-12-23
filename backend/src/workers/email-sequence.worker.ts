import { Worker } from 'bullmq';
import { registerWorker } from '../lib/bullmq-lifecycle.js';
import type { Job } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { EMAIL_SEQUENCE_QUEUE, emailSequenceQueue, DAY_MS } from '../queues/email-sequence.queue.js';
import type { EmailJobData } from '../queues/email-sequence.queue.js';
import { userRepository } from '../repositories/user.repository.js';
import { userSettingRepository } from '../repositories/user-setting.repository.js';
import { describeError, isMissingTenantSchema } from '../utils/error-cause.util.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { onboardingAutomationService } from '../services/onboarding-automation.service.js';
import { aiWeeklyDigestService } from '../services/ai-weekly-digest.service.js';
import { aiActivityService } from '../services/ai-activity.service.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import { dataFetchGate } from '../services/data-fetch-gate.service.js';
import type { RowDataPacket } from 'mysql2/promise';
import {
  sendWelcomeConnectedEmail,
  sendWelcomeNotConnectedEmail,
  sendFollowUpEmail,
  sendConnectNudgeEmail,
  sendTrustObjectionEmail,
  sendLiveCallOfferEmail,
  sendFinalNudgeEmail,
  sendConnectedInsightEmail,
  sendInactiveLoginEmail,
  sendTrialEndingEmail,
  sendAiFirstCheckEmail,
  type AiEmailStats,
  sendDataArrivedEmail,
  sendReconnectRequiredEmail,
  sendWeeklyReportEmail,
  sendAiWeeklySummaryEmail,
  sendAlertEmail,
  sendAutopilotNoticeEmail,
  sendOtpReminderEmail,
  AUTH_EMAILS_HANDLED_BY_ESF,
  sendNextStepAdminNotification,
  sendCardNotConnectedNotification,
  sendIntegrationCompleteEmail,
} from '../services/mail.service.js';
import { opsDigestService } from '../services/ops-digest.service.js';
import { aiProgressReportService } from '../services/ai-progress-report.service.js';
import { scheduledReportService } from '../services/scheduled-report.service.js';
import { isLifecycleFlowEnabled, WEEKLY_REPORT_FLOW } from '../config/lifecycle-flows.js';
import { lifecycleRepository } from '../repositories/lifecycle.repository.js';
import { fetchIntegrationSummary } from '../services/integration-complete-email.service.js';
import { getTenantConnectionState } from '../lib/tenant-connection.js';
import { stripeClient } from '../lib/stripe.client.js';
import { INTERNAL_USER_TYPES } from '../constants/user-types.js';
import {
  fetchWeeklyReportData,
  generateWeeklyReportPdf,
  generateWeeklyAnalysis,
} from '../services/weekly-report-pdf.service.js';
import { computeStructuralInsight } from '../services/structural-insight.service.js';

const NOTIFY_EMAILS = (process.env['NOTIFY_EMAILS'] ?? '')
  .split(',')
  .map((e) => e.trim())
  .filter(Boolean);

/**
 * A missing tenant DB or credentials table (never provisioned, failed migration) means
 * "not connected", as before. Any other error (connection lost, timeout) is thrown so the
 * job fails and BullMQ retries it: it used to return false, which sent the "connect your
 * Amazon account" emails to sellers who were already connected whenever their database
 * hiccupped. Every caller checks this before sending or queueing, so a retry never
 * repeats an email.
 */
async function hasAllCredentials(dbName: string): Promise<boolean> {
  try {
    return await userSettingRepository.hasBothApisConnected(dbName);
  } catch (err) {
    if (isMissingTenantSchema(describeError(err))) return false;
    throw err;
  }
}


export type DataArrivedMetrics = {
  spend: number;
  sales: number;
  acos: number;
  roas: number;
  clicks: number;
  impressions: number;
  enabledCampaigns: number;
};

async function fetchDataArrivedMetrics(dbName: string): Promise<DataArrivedMetrics | null> {
  try {
    const pool = getTenantPool(dbName);

    const [adRows] = await pool.query<RowDataPacket[]>(`
      SELECT
        COALESCE(SUM(cost),        0) AS spend,
        COALESCE(SUM(attr_sales),  0) AS sales,
        COALESCE(SUM(clicks),      0) AS clicks,
        COALESCE(SUM(impressions), 0) AS impressions
      FROM (
        SELECT cost, sales7d AS attr_sales, clicks, impressions
          FROM sp_campaigns_report
         WHERE report_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
        UNION ALL
        SELECT cost, sales AS attr_sales, clicks, impressions
          FROM sb_campaigns_report
         WHERE report_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
        UNION ALL
        SELECT cost, sales AS attr_sales, clicks, impressions
          FROM sd_campaigns_report
         WHERE report_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
      ) _c
    `);

    const [campRows] = await pool.query<RowDataPacket[]>(`
      SELECT COUNT(DISTINCT campaign_id) AS cnt
        FROM all_campaign_list
       WHERE UPPER(state) = 'ENABLED'
    `);

    const ad   = (adRows as RowDataPacket[])[0] ?? {};
    const camp = (campRows as RowDataPacket[])[0] ?? {};

    const spend = Number(ad['spend']) || 0;
    const sales = Number(ad['sales']) || 0;

    return {
      spend,
      sales,
      acos:             spend > 0 && sales > 0 ? (spend / sales) * 100 : 0,
      roas:             spend > 0 ? sales / spend : 0,
      clicks:           Number(ad['clicks'])      || 0,
      impressions:      Number(ad['impressions'])  || 0,
      enabledCampaigns: Number(camp['cnt'])        || 0,
    };
  } catch (err) {
    logger.warn(`email-worker: fetchDataArrivedMetrics failed for ${dbName}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function processJob(job: Job<EmailJobData>): Promise<void> {
  const { type, userId, email, name, dbName, followupNumber, alertType, alertMessage, marketplaceId, trialDaysLeft, hasPaymentMethod } = job.data;

  switch (type) {
    // ── Legacy — never enqueued after this deploy (see auth.service.ts's
    // completeSignup / user-setting.service.ts's notifyAccountConnected, which now
    // enqueue the email1-6 types below instead). Kept unchanged so any job already
    // sitting in Redis with a pre-deploy delay (up to 3 days) still processes
    // correctly. Safe to delete these two cases + their mail.service.ts templates
    // once confirmed no legacy jobs remain (emailSequenceQueue.getJobs(['delayed'])).
    case 'signup-check': {
      const user = await userRepository.findById(userId);
      // Resolve freshest email/name in case they changed after signup
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping signup-check for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name
        ? await hasAllCredentials(user.db_name)
        : false;

      if (isConnected) {
        await sendWelcomeConnectedEmail(userEmail, userName, userId);
      } else {
        await sendWelcomeNotConnectedEmail(userEmail, userName, userId);
        for (let i = 1; i <= 3; i++) {
          await emailSequenceQueue
            .add(
              'followup',
              { type: 'followup', userId, email: userEmail, name: userName, followupNumber: i as 1 | 2 | 3 },
              { jobId: `email-followup-${userId}-${i}`, delay: i * DAY_MS },
            )
            .catch((err: Error) =>
              logger.warn(`email-worker: failed to queue followup-${i} for userId=${userId}: ${err.message}`),
            );
        }
      }

      if (NOTIFY_EMAILS[0]) {
        const note = isConnected ? 'next-step email sent, Amazon connected' : 'next-step email sent, Amazon not yet connected';
        await sendNextStepAdminNotification(NOTIFY_EMAILS[0], userName, userEmail, note).catch(
          (err: Error) => logger.warn(`email-worker: admin next-step notification failed: ${err.message}`),
        );
      }
      break;
    }

    case 'followup': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping followup-${followupNumber} for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name
        ? await hasAllCredentials(user.db_name)
        : false;

      if (isConnected) {
        logger.info(`email-worker: skipping followup-${followupNumber} for userId=${userId} (already connected)`);
        return;
      }

      await sendFollowUpEmail(userEmail, userName, followupNumber ?? 1, userId);
      break;
    }

    // ── Lifecycle sequence: Email 1-6 ─────────────────────────────────────────

    case 'email1-connect-nudge': {
      // Unconditional — sent immediately at signup regardless of connection status.
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email1-connect-nudge for userId=${userId} (unsubscribed)`);
        return;
      }

      await sendConnectNudgeEmail(userEmail, userName, userId);
      break;
    }

    case 'email2-trust-objection': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email2-trust-objection for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name ? await hasAllCredentials(user.db_name) : false;
      if (isConnected) {
        logger.info(`email-worker: skipping email2-trust-objection for userId=${userId} (already connected)`);
        return;
      }

      const variant = user?.sample_data_clicked_at != null ? 'clicked_sample' : 'no_click';
      await sendTrustObjectionEmail(userEmail, userName, userId, variant);
      break;
    }

    case 'email3-live-call-offer': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email3-live-call-offer for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name ? await hasAllCredentials(user.db_name) : false;
      if (isConnected) {
        logger.info(`email-worker: skipping email3-live-call-offer for userId=${userId} (already connected)`);
        return;
      }

      // Only the engaged-but-unconnected segment gets the call offer — zero-engagement
      // users are handled by email4-final-nudge instead.
      if (user?.first_click_at == null) {
        logger.info(`email-worker: skipping email3-live-call-offer for userId=${userId} (no engagement)`);
        return;
      }

      await sendLiveCallOfferEmail(userEmail, userName, userId);
      break;
    }

    case 'email4-final-nudge': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email4-final-nudge for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name ? await hasAllCredentials(user.db_name) : false;
      if (isConnected) {
        logger.info(`email-worker: skipping email4-final-nudge for userId=${userId} (already connected)`);
        return;
      }

      // Only the zero-engagement segment — engaged users already got email3 instead.
      if (user?.first_click_at != null) {
        logger.info(`email-worker: skipping email4-final-nudge for userId=${userId} (already engaged via email3)`);
        return;
      }

      await sendFinalNudgeEmail(userEmail, userName, userId);
      break;
    }

    case 'email5-connected-insight': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email5-connected-insight for userId=${userId} (unsubscribed)`);
        return;
      }

      // The insight is computed live from the Amazon Ads API. A seller past the
      // no-card window can still reconnect (credential routes stay open on a
      // locked account), so gate the call; the email goes out without it, as it
      // already does when the insight fails.
      let insight: { headline: string; detail: string } | null = null;
      if (user?.db_name && marketplaceId && (await dataFetchGate.isAllowed(userId))) {
        try {
          const result = await computeStructuralInsight(user.db_name, marketplaceId);
          if (result.available) insight = { headline: result.headline, detail: result.detail };
        } catch (err) {
          logger.warn(`email-worker: computeStructuralInsight failed for userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      await sendConnectedInsightEmail(userEmail, userName, userId, insight);
      break;
    }

    case 'email6-inactive-login': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping email6-inactive-login for userId=${userId} (unsubscribed)`);
        return;
      }

      const isConnected = user?.db_name ? await hasAllCredentials(user.db_name) : false;
      if (!isConnected) {
        logger.info(`email-worker: skipping email6-inactive-login for userId=${userId} (no longer connected)`);
        return;
      }

      // Bail if the user has logged in since connecting — last_active_at is stamped
      // at login only, so this is a proxy for "activity," not literal in-app action.
      if (user?.last_active_at != null && user.connected_at != null && user.last_active_at >= user.connected_at) {
        logger.info(`email-worker: skipping email6-inactive-login for userId=${userId} (active since connect)`);
        return;
      }

      await sendInactiveLoginEmail(userEmail, userName, userId);
      break;
    }

    // Transactional billing notice — deliberately NOT gated on email_subscribed,
    // since silently losing access is worse than an unwanted email.
    case 'trial-ending': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      // The trial may have been resolved between enqueue and fire (card added,
      // plan purchased, subscription cancelled) — only nudge a live trial.
      if (user?.stripe_status !== 'trialing') {
        logger.info(`email-worker: skipping trial-ending for userId=${userId} (status=${user?.stripe_status})`);
        return;
      }

      // What the AI has done so far, when it has done anything. Best-effort: a failed read
      // sends the plain notice, never none.
      let ai: AiEmailStats | null = null;
      if (user?.db_name) {
        const r = await aiActivityService.retention(user.db_name).catch(() => null);
        if (r?.has_ai) {
          ai = {
            checks: r.checks, keywordsManaged: r.keywords_managed, currency: r.currency,
            savedAmount: r.saved.amount, savedTerms: r.saved.terms, foundKeywords: r.found.count,
            successRate: r.success.rate,
          };
        }
      }
      await sendTrialEndingEmail(userEmail, userName, trialDaysLeft ?? 3, hasPaymentMethod === true, ai);
      break;
    }

    case 'ai-first-check': {
      const user = await userRepository.findById(userId);
      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping ai-first-check for userId=${userId} (unsubscribed)`);
        return;
      }
      // Only a live trial: after that the trial banner and weekly emails carry the story.
      if (user?.stripe_status !== 'trialing' || !job.data.aiCheck) {
        logger.info(`email-worker: skipping ai-first-check for userId=${userId} (status=${user?.stripe_status})`);
        return;
      }
      await sendAiFirstCheckEmail(user.email ?? email, user.name ?? name, job.data.aiCheck, userId);
      break;
    }

    case 'data-arrived': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping data-arrived for userId=${userId} (unsubscribed)`);
        return;
      }

      const metrics = user?.db_name ? await fetchDataArrivedMetrics(user.db_name) : null;
      // Lead with setting up Autopilot when the seller can and has not answered yet.
      // Best-effort: a failed check sends the email without the offer, never no email.
      const offerAutopilot = user
        ? await onboardingAutomationService.needsPrompt(String(user.id)).then(async (needs) =>
            needs && (await appSettingsRepository.getAutopilotEnabled().catch(() => false))).catch(() => false)
        : false;
      await sendDataArrivedEmail(userEmail, userName, metrics, userId, offerAutopilot);
      break;
    }

    case 'first-analysis-failed': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping first-analysis-failed for userId=${userId} (unsubscribed)`);
        return;
      }

      await sendReconnectRequiredEmail(userEmail, userName, userId);
      break;
    }

    case 'weekly-performance': {
      const user = await userRepository.findById(userId);
      if (!user?.email || !user.db_name) return;

      if (user.email_subscribed === 0) {
        logger.info(`email-worker: skipping weekly-performance for userId=${userId} (unsubscribed)`);
        return;
      }
      // The weekly report's own switch (Manage Users -> Stop weekly email, or the seller's
      // email preferences). Covers the AI summary sent with it too.
      if (user.weekly_report_subscribed === 0) {
        logger.info(`email-worker: skipping weekly-performance for userId=${userId} (weekly email off)`);
        return;
      }

      // Once fetching is paused the numbers stop moving; a weekly report of
      // frozen data would read as a broken product, not a reason to add a card.
      if (!(await dataFetchGate.isAllowed(userId))) {
        logger.info(`email-worker: skipping weekly-performance for userId=${userId} (data fetching paused)`);
        return;
      }

      /**
       * Accounts the automation is running get a SECOND email, alongside the usual one.
       *
       * They answer different questions and both are wanted. The standard report is the
       * account's own Amazon numbers — what is there, whatever caused it. This one is what
       * the automation did about them. Replacing the first with the second would take away
       * figures a seller still checks; sending only the first would leave the thing they are
       * paying for invisible.
       *
       * Sent BEFORE the standard report so the two arrive in a sensible order, and its
       * failure is caught inside `sendAiWeekly` — a problem building this digest must not
       * cost the seller their ordinary report.
       *
       * Also BEFORE the lifecycle check below: the lifecycle weekly report replaces only the
       * standard report, and has no AI section. With this after it, a paying seller (card
       * added) running Autopilot never got the AI summary at all (Sameera, Nov 2026).
       */
      let onAi = false;
      try {
        onAi = await aiWeeklyDigestService.isOnAiAutomation(user.db_name);
      } catch (err) {
        logger.warn(`email-worker: could not tell if userId=${userId} is on AI automation - ${String(err)}`);
      }

      if (onAi) {
        // A marketplace with nothing to report sends nothing — a weekly "0 changes" email is
        // how a seller learns to delete this one unopened. The standard report goes either
        // way, so a quiet week still leaves them with a weekly email.
        await sendAiWeekly(
          { email: user.email, name: user.name, db_name: user.db_name },
          userId,
        );
      }

      // Lifecycle flow 5 replaces the standard report for the accounts it covers (those
      // that reached card_added); everyone else keeps getting this one.
      if (isLifecycleFlowEnabled(WEEKLY_REPORT_FLOW) && (await lifecycleRepository.hasEvent(user.id, 'card_added'))) {
        logger.info(`email-worker: skipping weekly-performance for userId=${userId} (lifecycle weekly report)`);
        return;
      }

      const pool = getTenantPool(user.db_name);

      // Fetch all active marketplaces for this user
      const [mktRows] = await pool
        .query<RowDataPacket[]>(
          `SELECT DISTINCT marketplace_id FROM user_credentials WHERE status = 1 AND marketplace_id IS NOT NULL`,
        )
        .catch(() => [[] as RowDataPacket[]]);

      const marketplaceIds = (mktRows as RowDataPacket[])
        .map((r) => r['marketplace_id'] as string)
        .filter(Boolean);

      if (marketplaceIds.length === 0) {
        logger.warn(`email-worker: weekly-performance userId=${userId}, no active marketplaces, skipping`);
        return;
      }

      // company_name is the seller's own business/brand identity; seller_name is the legacy
      // Amazon storefront name — fall back to it when company_name was never set.
      const brandName = user.company_name || user.seller_name || null;

      for (const marketplaceId of marketplaceIds) {
        try {
          const data = await fetchWeeklyReportData(pool, marketplaceId);
          const pdfBuffer = await generateWeeklyReportPdf(data, user.name ?? 'Seller');
          const analysis = generateWeeklyAnalysis(data);
          await sendWeeklyReportEmail(user.email, user.name ?? 'there', pdfBuffer, analysis, userId, brandName);
          logger.info(
            `email-worker: weekly-performance sent userId=${userId} marketplace=${marketplaceId}`,
          );
        } catch (err) {
          logger.error(
            `email-worker: weekly-performance failed userId=${userId} marketplace=${marketplaceId}: ${String(err)}`,
          );
        }
      }
      break;
    }

    case 'alert': {
      const alertUser = await userRepository.findById(userId);
      if (alertUser?.email_subscribed === 0) {
        logger.info(`email-worker: skipping alert for userId=${userId} (unsubscribed)`);
        return;
      }
      await sendAlertEmail(email, name, alertType ?? 'Alert', alertMessage ?? '', userId);
      break;
    }

    case 'autopilot-notice': {
      const user = await userRepository.findById(userId);
      if (!user?.email || !job.data.autopilotNotice) {
        logger.info(`email-worker: skipping autopilot-notice for userId=${userId} (no address or notice)`);
        return;
      }
      if (user.email_subscribed === 0) {
        logger.info(`email-worker: skipping autopilot-notice for userId=${userId} (unsubscribed)`);
        return;
      }
      await sendAutopilotNoticeEmail(user.email, user.name ?? '', job.data.autopilotNotice, userId);
      break;
    }

    case 'otp-reminder': {
      // Jobs queued before the switch: sign-up and verification are on eStore Factory now,
      // so neither the reminder nor the team note about it goes out.
      if (AUTH_EMAILS_HANDLED_BY_ESF) {
        logger.info(`email-worker: skipping otp-reminder for userId=${userId} (handled by eStore Factory)`);
        return;
      }
      const user = await userRepository.findById(userId);
      if (user?.email_verify === 1) {
        logger.info(`email-worker: skipping otp-reminder for userId=${userId} (already verified)`);
        return;
      }
      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping otp-reminder for userId=${userId} (unsubscribed)`);
        return;
      }
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;
      await sendOtpReminderEmail(userEmail, userName, userId);
      if (NOTIFY_EMAILS[0]) {
        await sendNextStepAdminNotification(NOTIFY_EMAILS[0], userName, userEmail, 'OTP reminder sent, email not yet verified').catch(
          (err: Error) => logger.warn(`email-worker: admin otp-reminder notification failed: ${err.message}`),
        );
      }
      break;
    }

    // ── Integration complete: the follow-up to data-arrived ────────────────
    // Only large accounts reach this — the sweep that enqueues it suppresses
    // itself for anyone already complete when data-arrived fired.
    case 'integration-complete': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      if (user?.email_subscribed === 0) {
        logger.info(`email-worker: skipping integration-complete for userId=${userId} (unsubscribed)`);
        return;
      }

      // Same cutoff the sweep used, so the count describes the onboarding
      // backlog rather than every event the nightly refresh has since created.
      const summary = user?.db_name
        ? await fetchIntegrationSummary(user.db_name, user.first_analysis_email_sent_at ?? null)
        : null;

      await sendIntegrationCompleteEmail(userEmail, userName, userId, summary);
      break;
    }

    // ── Team-facing notifications (NOTIFY_EMAILS, never the user) ─────────────

    // Enqueued at signup with a ~48h delay. Self-gating: everything that could
    // have changed in those two days — card added, subscription cancelled, the
    // account taken over by an agency — is re-checked here, so the alert only
    // fires for accounts that are genuinely still without a card.
    case 'card-not-connected': {
      const user = await userRepository.findById(userId);
      if (!user || user.deleted_at) {
        logger.info(`email-worker: skipping card-not-connected for userId=${userId} (missing or deleted)`);
        return;
      }
      if (INTERNAL_USER_TYPES.includes(Number(user.user_type))) return;
      // Agency-managed clients are billed through their agency, never directly.
      if (user.parent) {
        logger.info(`email-worker: skipping card-not-connected for userId=${userId} (agency-managed)`);
        return;
      }
      // Pays eStore Factory directly; an admin put it on the ESF Pro plan.
      if (user.managed_plan_at != null) {
        logger.info(`email-worker: skipping card-not-connected for userId=${userId} (ESF-managed plan)`);
        return;
      }
      // A cancellation already sent its own, better-targeted notification.
      if (user.stripe_status === 'canceled' || user.stripe_status === 'inactive') {
        logger.info(`email-worker: skipping card-not-connected for userId=${userId} (status=${user.stripe_status})`);
        return;
      }
      if (user.stripe_id && (await stripeClient.hasDefaultPaymentMethod(user.stripe_id))) {
        logger.info(`email-worker: skipping card-not-connected for userId=${userId} (card on file)`);
        return;
      }

      const connection = await getTenantConnectionState(user.db_name);
      const phone = [user.country_code, user.contact_no]
        .filter((p) => p != null && String(p).trim() !== '')
        .join(' ')
        .trim();
      const daysSinceSignup = user.created_at
        ? Math.max(1, Math.floor((Date.now() / 1000 - user.created_at) / 86_400))
        : 2;

      await sendCardNotConnectedNotification({
        name:            user.name ?? 'Unknown',
        email:           user.email,
        userId:          String(user.id),
        phone:           phone || 'Not provided',
        joinedAt:        user.created_at ?? null,
        daysSinceSignup,
        stripeStatus:    user.stripe_status ?? null,
        amazonConnected: connection === null ? null : connection.both,
      });
      break;
    }

    // The end-of-day roll-up. Registered as a repeatable by the scheduler, so
    // this case fires once a day regardless of any individual user.
    case 'ops-daily-digest': {
      await opsDigestService.run();
      break;
    }

    case 'ai-weekly-progress': {
      await aiProgressReportService.sendWeekly();
      break;
    }

    case 'scheduled-reports-sweep': {
      await scheduledReportService.runDue();
      break;
    }

    default:
      logger.warn(`email-worker: unknown job type "${type}" for userId=${userId}`);
  }
}

const emailSequenceWorker = registerWorker(new Worker<EmailJobData>(
  EMAIL_SEQUENCE_QUEUE,
  processJob,
  {
    connection:  redisConnection,
    concurrency: 5,
    autorun:     false,
  },
));

emailSequenceWorker.on('completed', (job) => {
  logger.info(`email-worker: completed job=${job.id} type=${job.data.type} userId=${job.data.userId}`);
});

emailSequenceWorker.on('failed', (job, err) => {
  logger.error(
    `email-worker: failed job=${job?.id} type=${job?.data?.type} userId=${job?.data?.userId}: ${err.message}`,
  );
});

emailSequenceWorker.on('error', (err) => {
  logger.error(`email-worker: worker error: ${err.message}`);
});

void emailSequenceWorker.run().catch((err: Error) => {
  logger.error(`Email sequence worker failed to start: ${err.message}`);
});

export { emailSequenceWorker };

/**
 * Sends the AI summary for every marketplace that has something to say.
 *
 * Per marketplace rather than one combined email: the figures are per-marketplace and in that
 * marketplace's own currency, so adding dollars to yen to save an email would be arithmetic
 * nobody asked for. A marketplace with no changes is skipped rather than sent empty.
 *
 * Nothing in here throws. One marketplace failing must not cost the others theirs, and none
 * of it may cost the seller the standard report that follows.
 */
async function sendAiWeekly(
  user: { email: string; name?: string | null; db_name: string },
  userId: string,
): Promise<number> {
  const marketplaces = await aiWeeklyDigestService.activeMarketplaces(user.db_name).catch(() => []);
  let sent = 0;

  for (const marketplaceId of marketplaces) {
    try {
      const digest = await aiWeeklyDigestService.build(user.db_name, marketplaceId);
      if (!digest) {
        logger.info(`email-worker: ai-weekly nothing to report userId=${userId} marketplace=${marketplaceId}`);
        continue;
      }
      await sendAiWeeklySummaryEmail(user.email, user.name ?? 'there', digest, userId);
      sent += 1;
      logger.info(`email-worker: ai-weekly sent userId=${userId} marketplace=${marketplaceId}`);
    } catch (err) {
      logger.error(`email-worker: ai-weekly failed userId=${userId} marketplace=${marketplaceId}: ${String(err)}`);
    }
  }

  return sent;
}

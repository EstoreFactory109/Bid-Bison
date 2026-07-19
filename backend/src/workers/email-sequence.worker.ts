import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import { redisConnection } from '../queues/redis.js';
import { EMAIL_SEQUENCE_QUEUE, emailSequenceQueue } from '../queues/email-sequence.queue.js';
import type { EmailJobData } from '../queues/email-sequence.queue.js';
import { userRepository } from '../repositories/user.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import {
  sendWelcomeConnectedEmail,
  sendWelcomeNotConnectedEmail,
  sendFollowUpEmail,
  sendDataArrivedEmail,
  sendReconnectRequiredEmail,
  sendWeeklyPerformanceEmail,
  sendAlertEmail,
  sendOtpReminderEmail,
  sendNextStepAdminNotification,
} from '../services/mail.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const NOTIFY_EMAILS = (process.env['NOTIFY_EMAILS'] ?? '')
  .split(',')
  .map((e) => e.trim())
  .filter(Boolean);

async function hasAllCredentials(dbName: string): Promise<boolean> {
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT credential_type FROM user_credentials WHERE status = 1',
    );
    const types = new Set((rows as RowDataPacket[]).map((r) => String(r['credential_type'])));
    return types.has('SP-API') && types.has('Advertising-API');
  } catch {
    return false;
  }
}

type WeeklyMetrics = { spend: number; sales: number; impressions: number; clicks: number };

async function fetchWeeklyMetrics(dbName: string): Promise<WeeklyMetrics | null> {
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(`
      SELECT
        COALESCE(SUM(cost), 0)                 AS spend,
        COALESCE(SUM(attributed_sales_14d), 0) AS sales,
        COALESCE(SUM(impressions), 0)           AS impressions,
        COALESCE(SUM(clicks), 0)                AS clicks
      FROM all_campaign_list
      WHERE updated_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
    `);
    const row = (rows as RowDataPacket[])[0];
    if (!row) return null;
    return {
      spend:       Number(row['spend'])       || 0,
      sales:       Number(row['sales'])       || 0,
      impressions: Number(row['impressions']) || 0,
      clicks:      Number(row['clicks'])      || 0,
    };
  } catch {
    return null;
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
        SELECT cost, sales14d AS attr_sales, clicks, impressions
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
       WHERE UPPER(campaign_status) = 'ENABLED'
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
  } catch {
    return null;
  }
}

async function processJob(job: Job<EmailJobData>): Promise<void> {
  const { type, userId, email, name, dbName, followupNumber, alertType, alertMessage } = job.data;

  switch (type) {
    case 'signup-check': {
      const user = await userRepository.findById(userId);
      // Resolve freshest email/name in case they changed after signup
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;

      const isConnected = user?.db_name
        ? await hasAllCredentials(user.db_name)
        : false;

      if (isConnected) {
        await sendWelcomeConnectedEmail(userEmail, userName);
      } else {
        await sendWelcomeNotConnectedEmail(userEmail, userName);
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
        const note = isConnected ? 'next-step email sent — Amazon connected' : 'next-step email sent — Amazon not yet connected';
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

      const isConnected = user?.db_name
        ? await hasAllCredentials(user.db_name)
        : false;

      if (isConnected) {
        logger.info(`email-worker: skipping followup-${followupNumber} for userId=${userId} (already connected)`);
        return;
      }

      await sendFollowUpEmail(userEmail, userName, followupNumber ?? 1);
      break;
    }

    case 'data-arrived': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;
      const metrics = user?.db_name ? await fetchDataArrivedMetrics(user.db_name) : null;
      await sendDataArrivedEmail(userEmail, userName, metrics);
      break;
    }

    case 'first-analysis-failed': {
      const user = await userRepository.findById(userId);
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;
      await sendReconnectRequiredEmail(userEmail, userName);
      break;
    }

    case 'weekly-performance': {
      const user = await userRepository.findById(userId);
      if (!user?.email) return;
      const db      = user.db_name ?? dbName;
      const metrics = db ? await fetchWeeklyMetrics(db) : null;
      await sendWeeklyPerformanceEmail(user.email, user.name ?? 'there', metrics ?? null);
      break;
    }

    case 'alert': {
      await sendAlertEmail(email, name, alertType ?? 'Alert', alertMessage ?? '');
      break;
    }

    case 'otp-reminder': {
      const user = await userRepository.findById(userId);
      if (user?.email_verify === 1) {
        logger.info(`email-worker: skipping otp-reminder for userId=${userId} (already verified)`);
        return;
      }
      const userEmail = user?.email ?? email;
      const userName  = user?.name  ?? name;
      await sendOtpReminderEmail(userEmail, userName);
      if (NOTIFY_EMAILS[0]) {
        await sendNextStepAdminNotification(NOTIFY_EMAILS[0], userName, userEmail, 'OTP reminder sent — email not yet verified').catch(
          (err: Error) => logger.warn(`email-worker: admin otp-reminder notification failed: ${err.message}`),
        );
      }
      break;
    }

    default:
      logger.warn(`email-worker: unknown job type "${type}" for userId=${userId}`);
  }
}

const emailSequenceWorker = new Worker<EmailJobData>(
  EMAIL_SEQUENCE_QUEUE,
  processJob,
  {
    connection:  redisConnection,
    concurrency: 5,
    autorun:     false,
  },
);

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

import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;
import * as cron from 'node-cron';
import mysql from 'mysql2/promise';
import { runReportRequester }  from './crons/reportRequester';
import { runReportDownloader } from './crons/reportDownloader';
import { runImageSyncer }      from './crons/imageSyncer';
import { getMasterPool, closeMasterPool } from './db/masterDb';
import { connectUserDb }       from './db/userDb';
import {
  getUsersWithPendingReports,
  resetInProgressEvents,
  getPendingCount,
  updateMasterPendingReports,
} from './db/queries';
import { logger }              from './utils/logger';

const REQUESTER_SCHEDULE   = process.env.REQUESTER_CRON_SCHEDULE   ?? '*/10 * * * *';
const DOWNLOADER_SCHEDULE  = process.env.DOWNLOADER_CRON_SCHEDULE  ?? '*/5 * * * *';
const IMAGE_SYNCER_SCHEDULE = process.env.IMAGE_SYNCER_CRON_SCHEDULE ?? '0 */4 * * *';

// Guards: prevent overlap if a cycle is still running when the next fires
let requesterRunning   = false;
let downloaderRunning  = false;
let imageSyncerRunning = false;

function scheduleRequester(): void {
  cron.schedule(REQUESTER_SCHEDULE, async () => {
    if (requesterRunning) {
      logger.warn('Requester still running — skipping this tick');
      return;
    }
    requesterRunning = true;
    try {
      await runReportRequester();
    } catch (err) {
      logger.error('Unhandled error in requester cycle', { error: String(err) });
    } finally {
      requesterRunning = false;
    }
  });
}

function scheduleDownloader(): void {
  cron.schedule(DOWNLOADER_SCHEDULE, async () => {
    if (downloaderRunning) {
      logger.warn('Downloader still running — skipping this tick');
      return;
    }
    downloaderRunning = true;
    try {
      await runReportDownloader();
    } catch (err) {
      logger.error('Unhandled error in downloader cycle', { error: String(err) });
    } finally {
      downloaderRunning = false;
    }
  });
}

function scheduleImageSyncer(): void {
  cron.schedule(IMAGE_SYNCER_SCHEDULE, async () => {
    if (imageSyncerRunning) {
      logger.warn('ImageSyncer still running — skipping this tick');
      return;
    }
    imageSyncerRunning = true;
    try {
      await runImageSyncer();
    } catch (err) {
      logger.error('Unhandled error in image-syncer cycle', { error: String(err) });
    } finally {
      imageSyncerRunning = false;
    }
  });
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} received — shutting down gracefully`);

  // Wait up to 60s for running cycles to finish
  const deadline = Date.now() + 60_000;
  while ((requesterRunning || downloaderRunning || imageSyncerRunning) && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
  }

  await closeMasterPool();
  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM').catch(err => { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));
process.on('SIGINT',  () => shutdown('SIGINT').catch(err =>  { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));

// On startup reset any events left IN_PROGRESS by a previous container crash.
// IN_PROGRESS should only last seconds during active download — anything
// stuck at boot time means the last container died mid-cycle.
async function recoverStuckEvents(): Promise<void> {
  const masterPool = getMasterPool();
  let users: Awaited<ReturnType<typeof getUsersWithPendingReports>>;
  try {
    users = await getUsersWithPendingReports(masterPool);
  } catch (err) {
    logger.warn('Startup recovery: failed to fetch users', { error: String(err) });
    return;
  }

  if (!users.length) return;

  const masterHost = process.env.DB_HOST     || '';
  const masterUser = process.env.DB_USER     || '';
  const masterPass = process.env.DB_PASSWORD || '';

  let totalReset = 0;
  for (const user of users) {
    const dbHost = user.hostname || masterHost;
    const dbUser = user.username || masterUser;
    const dbPass = user.password || masterPass;

    let conn: mysql.Connection | null = null;
    try {
      conn = await connectUserDb(dbHost, dbUser, dbPass, user.db_name);
      const reset = await resetInProgressEvents(conn);
      if (reset > 0) {
        totalReset += reset;
        logger.info('Startup recovery: reset stuck events', { userId: user.id, reset });
        const pending = await getPendingCount(conn);
        await updateMasterPendingReports(masterPool, user.id, pending);
      }
    } catch (err) {
      logger.warn('Startup recovery: failed for user', { userId: user.id, error: String(err) });
    } finally {
      if (conn) await conn.end().catch(() => {});
    }
  }

  if (totalReset > 0) {
    logger.info('Startup recovery complete', { totalReset });
  }
}

logger.info('ts-pipeline starting', {
  requesterSchedule:   REQUESTER_SCHEDULE,
  downloaderSchedule:  DOWNLOADER_SCHEDULE,
  imageSyncerSchedule: IMAGE_SYNCER_SCHEDULE,
});

recoverStuckEvents().catch(err =>
  logger.warn('Startup recovery error', { error: String(err) }),
).then(() => {
  scheduleRequester();
  scheduleDownloader();
  scheduleImageSyncer();
  logger.info('All crons scheduled — pipeline running');
});

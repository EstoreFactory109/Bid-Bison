import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;
import * as cron from 'node-cron';
import mysql from 'mysql2/promise';
import { runReportRequester }  from './crons/reportRequester';
import { runReportDownloader } from './crons/reportDownloader';
import { runImageSyncer }      from './crons/imageSyncer';
import { runSharedDocuments }  from './crons/sharedDocuments';
import { startQueueLoop, QueueLoopHandle } from './crons/queueLoop';
import { getMasterPool, closeMasterPool } from './db/masterDb';
import { connectUserDb }       from './db/userDb';
import {
  getUsersWithPendingReports,
  resetInProgressEvents,
  getPendingCount,
  updateMasterPendingReports,
} from './db/queries';
import { logger }              from './utils/logger';
import { closeQuietly }        from './utils/sql';

const REQUESTER_SCHEDULE   = process.env.REQUESTER_CRON_SCHEDULE   ?? '*/10 * * * *';
const DOWNLOADER_SCHEDULE  = process.env.DOWNLOADER_CRON_SCHEDULE  ?? '*/5 * * * *';
const IMAGE_SYNCER_SCHEDULE = process.env.IMAGE_SYNCER_CRON_SCHEDULE ?? '0 */4 * * *';

// A run still flagged "running" after CRON_MAX_RUN_MINUTES is logged as possibly hung on
// every tick, but a second run is never started beside it: the requester and downloader do
// not claim events, so two runs at once would request or save the same report twice.
// A run that is still going after CRON_HUNG_EXIT_MINUTES is treated as a real hang: the
// process exits, Docker restarts it (restart: unless-stopped) and startup recovery resets
// events left IN_PROGRESS. Before, one await that never settled skipped its cron for good.
/**
 * `loop` = the queue loop (crons/queueLoop.ts) requests and downloads reports all the time;
 * anything else = the Requester / Downloader crons. The image syncer is a cron either way.
 */
const PIPELINE_MODE = (process.env.PIPELINE_MODE ?? 'cron').trim().toLowerCase() === 'loop' ? 'loop' : 'cron';
let queueLoop: QueueLoopHandle | null = null;

const MAX_RUN_MS = (Number(process.env.CRON_MAX_RUN_MINUTES) || 60) * 60_000;
const HUNG_EXIT_MS = (Number(process.env.CRON_HUNG_EXIT_MINUTES) || 360) * 60_000;

interface CronJob {
  /** As in the log lines: 'Requester', 'Downloader', 'ImageSyncer'. */
  name:      string;
  /** As in "Unhandled error in <cycle> cycle". */
  cycle:     string;
  run:       () => Promise<void>;
  /** Start time of the run in flight, null when idle. Guards against overlap. */
  startedAt: number | null;
}

const jobs: CronJob[] = [
  { name: 'Requester',   cycle: 'requester',    run: runReportRequester,  startedAt: null },
  { name: 'Downloader',  cycle: 'downloader',   run: runReportDownloader, startedAt: null },
  { name: 'ImageSyncer', cycle: 'image-syncer', run: runImageSyncer,      startedAt: null },
  // orders files eStore Factory shares (BIDBISON_SHARED_ORDERS; own = returns at once)
  { name: 'SharedDocs',  cycle: 'shared-documents', run: () => runSharedDocuments(), startedAt: null },
];

function scheduleGuarded(schedule: string, job: CronJob): void {
  cron.schedule(schedule, async () => {
    if (job.startedAt !== null) {
      const runningMs = Date.now() - job.startedAt;
      if (runningMs >= HUNG_EXIT_MS) {
        logger.error(`${job.name} has been running for ${Math.round(runningMs / 60_000)} min, treating it as hung: exiting so the container restarts`, {
          runningMs, hungExitMs: HUNG_EXIT_MS,
        });
        process.exit(1);
      }
      if (runningMs >= MAX_RUN_MS) {
        logger.error(`${job.name} has been running for ${Math.round(runningMs / 60_000)} min, possibly hung; skipping this tick`, {
          runningMs, maxRunMs: MAX_RUN_MS,
        });
      } else {
        logger.warn(`${job.name} still running — skipping this tick`);
      }
      return;
    }
    const startedAt = Date.now();
    job.startedAt = startedAt;
    try {
      await job.run();
    } catch (err) {
      logger.error(`Unhandled error in ${job.cycle} cycle`, { error: String(err) });
    } finally {
      if (job.startedAt === startedAt) job.startedAt = null;
    }
  });
}

function anyRunning(): boolean {
  return jobs.some(j => j.startedAt !== null);
}

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} received — shutting down gracefully`);

  // Wait up to 60s for running cycles to finish
  const deadline = Date.now() + 60_000;
  // The queue loop stops taking users and lets the visits in flight finish (bounded below).
  const loopStopped = queueLoop ? queueLoop.stop() : Promise.resolve();
  await Promise.race([loopStopped, new Promise(r => setTimeout(r, 60_000))]);
  while (anyRunning() && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
  }

  await closeMasterPool();
  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM').catch(err => { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));
process.on('SIGINT',  () => shutdown('SIGINT').catch(err =>  { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));

// A stray rejection is logged and the daemon carries on (each cron run has its
// own error handling). An uncaught exception leaves the process in an unknown
// state: log it and exit non-zero so Docker restarts the container.
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    error: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception, exiting', { error: err?.message ?? String(err), stack: err?.stack });
  process.exit(1);
});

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
      await closeQuietly(conn);
    }
  }

  if (totalReset > 0) {
    logger.info('Startup recovery complete', { totalReset });
  }
}

logger.info('ts-pipeline starting', {
  mode:                PIPELINE_MODE,
  requesterSchedule:   REQUESTER_SCHEDULE,
  downloaderSchedule:  DOWNLOADER_SCHEDULE,
  imageSyncerSchedule: IMAGE_SYNCER_SCHEDULE,
});

recoverStuckEvents().catch(err =>
  logger.warn('Startup recovery error', { error: String(err) }),
).then(() => {
  if (PIPELINE_MODE === 'loop') {
    queueLoop = startQueueLoop();
  } else {
    scheduleGuarded(REQUESTER_SCHEDULE,    jobs[0]!);
    scheduleGuarded(DOWNLOADER_SCHEDULE,   jobs[1]!);
  }
  scheduleGuarded(IMAGE_SYNCER_SCHEDULE, jobs[2]!);
  scheduleGuarded(process.env.SHARED_DOCS_CRON || '*/10 * * * *', jobs[3]!);
  logger.info('All crons scheduled — pipeline running', { mode: PIPELINE_MODE });
});

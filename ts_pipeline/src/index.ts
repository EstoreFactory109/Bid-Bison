import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;
import * as cron from 'node-cron';
import { runReportRequester }  from './crons/reportRequester';
import { runReportDownloader } from './crons/reportDownloader';
import { closeMasterPool }     from './db/masterDb';
import { logger }              from './utils/logger';

const REQUESTER_SCHEDULE  = process.env.REQUESTER_CRON_SCHEDULE  ?? '*/30 * * * *';
const DOWNLOADER_SCHEDULE = process.env.DOWNLOADER_CRON_SCHEDULE ?? '*/5 * * * *';

// Guards: prevent overlap if a cycle is still running when the next fires
let requesterRunning  = false;
let downloaderRunning = false;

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

async function shutdown(signal: string): Promise<void> {
  logger.info(`${signal} received — shutting down gracefully`);

  // Wait up to 60s for running cycles to finish
  const deadline = Date.now() + 60_000;
  while ((requesterRunning || downloaderRunning) && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1000));
  }

  await closeMasterPool();
  logger.info('Shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM').catch(err => { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));
process.on('SIGINT',  () => shutdown('SIGINT').catch(err =>  { logger.error('Shutdown error', { error: String(err) }); process.exit(1); }));

logger.info('ts-pipeline starting', {
  requesterSchedule:  REQUESTER_SCHEDULE,
  downloaderSchedule: DOWNLOADER_SCHEDULE,
});

scheduleRequester();
scheduleDownloader();

logger.info('Both crons scheduled — pipeline running');

"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const node_cron_1 = __importDefault(require("node-cron"));
const reportRequester_1 = require("./crons/reportRequester");
const reportDownloader_1 = require("./crons/reportDownloader");
const masterDb_1 = require("./db/masterDb");
const logger_1 = require("./utils/logger");
const REQUESTER_SCHEDULE = process.env.REQUESTER_CRON_SCHEDULE ?? '*/30 * * * *';
const DOWNLOADER_SCHEDULE = process.env.DOWNLOADER_CRON_SCHEDULE ?? '*/5 * * * *';
// Guards: prevent overlap if a cycle is still running when the next fires
let requesterRunning = false;
let downloaderRunning = false;
function scheduleRequester() {
    node_cron_1.default.schedule(REQUESTER_SCHEDULE, async () => {
        if (requesterRunning) {
            logger_1.logger.warn('Requester still running — skipping this tick');
            return;
        }
        requesterRunning = true;
        try {
            await (0, reportRequester_1.runReportRequester)();
        }
        catch (err) {
            logger_1.logger.error('Unhandled error in requester cycle', { error: String(err) });
        }
        finally {
            requesterRunning = false;
        }
    });
}
function scheduleDownloader() {
    node_cron_1.default.schedule(DOWNLOADER_SCHEDULE, async () => {
        if (downloaderRunning) {
            logger_1.logger.warn('Downloader still running — skipping this tick');
            return;
        }
        downloaderRunning = true;
        try {
            await (0, reportDownloader_1.runReportDownloader)();
        }
        catch (err) {
            logger_1.logger.error('Unhandled error in downloader cycle', { error: String(err) });
        }
        finally {
            downloaderRunning = false;
        }
    });
}
async function shutdown(signal) {
    logger_1.logger.info(`${signal} received — shutting down gracefully`);
    // Wait up to 60s for running cycles to finish
    const deadline = Date.now() + 60000;
    while ((requesterRunning || downloaderRunning) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 1000));
    }
    await (0, masterDb_1.closeMasterPool)();
    logger_1.logger.info('Shutdown complete');
    process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
logger_1.logger.info('ts-pipeline starting', {
    requesterSchedule: REQUESTER_SCHEDULE,
    downloaderSchedule: DOWNLOADER_SCHEDULE,
});
scheduleRequester();
scheduleDownloader();
logger_1.logger.info('Both crons scheduled — pipeline running');

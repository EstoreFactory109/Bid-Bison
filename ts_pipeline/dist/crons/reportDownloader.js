"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runReportDownloader = runReportDownloader;
const masterDb_1 = require("../db/masterDb");
const userDb_1 = require("../db/userDb");
const queries_1 = require("../db/queries");
const spApi_1 = require("../api/spApi");
const advApi_1 = require("../api/advApi");
const advSaver_1 = require("../savers/advSaver");
const spApiSaver_1 = require("../savers/spApiSaver");
const types_1 = require("../types");
const logger_1 = require("../utils/logger");
const retry_1 = require("../utils/retry");
const MAX_PER_USER = Number(process.env.MAX_EVENTS_PER_USER_DOWNLOADER ?? 10);
const INTER_USER_DELAY = Number(process.env.INTER_USER_DELAY_MS ?? 500);
// ─── SP Report Download ───────────────────────────────────────────────────────
async function handleSpEvent(conn, userId, eventId, _eventName, marketplaceId, _marketplace, details) {
    const creds = await (0, queries_1.getSpCredentials)(conn, marketplaceId);
    if (!creds) {
        await (0, queries_1.setEventFailed)(conn, eventId, 'SP credentials not found');
        return;
    }
    const reportId = details.report_id;
    const status = await (0, spApi_1.getSpReportStatus)(creds, marketplaceId, reportId);
    if (status.processingStatus === 'IN_QUEUE' || status.processingStatus === 'IN_PROGRESS') {
        // Still processing — undo IN_PROGRESS, wait next cycle (no retry increment)
        await (0, queries_1.setEventPending)(conn, eventId);
        logger_1.logger.debug('SP report still processing', { userId, eventId, reportId });
        return;
    }
    if (status.processingStatus === 'DONE' && status.reportDocumentId) {
        const raw = await (0, spApi_1.downloadSpReport)(creds, marketplaceId, status.reportDocumentId);
        const region = marketplaceId.startsWith('A39') ? 'FE' :
            ['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2', 'A1AM78C64UM0Y8', 'A2Q3Y263D00KWC'].includes(marketplaceId) ? 'NA' : 'EU';
        const hasData = await (0, spApiSaver_1.saveSpApiReport)(conn, details.report_name, raw, eventId, marketplaceId, region);
        if (hasData) {
            await (0, queries_1.setEventDone)(conn, eventId);
            logger_1.logger.info('SP report downloaded and saved', { userId, eventId, action: 'sp_download' });
        }
        else {
            await (0, queries_1.setEventNoData)(conn, eventId);
            logger_1.logger.info('SP report returned NO_DATA', { userId, eventId });
        }
        return;
    }
    // FATAL or CANCELLED
    logger_1.logger.warn('SP report FATAL/CANCELLED', {
        userId, eventId, reportId, status: status.processingStatus,
    });
    await (0, queries_1.setEventFailed)(conn, eventId, `Amazon status: ${status.processingStatus}`);
}
// ─── ADV Report Download ──────────────────────────────────────────────────────
async function handleAdvEvent(conn, userId, eventId, _eventName, marketplaceId, marketplace, details) {
    const creds = await (0, queries_1.getAdvCredentials)(conn, marketplaceId);
    if (!creds) {
        await (0, queries_1.setEventFailed)(conn, eventId, 'ADV credentials not found');
        return;
    }
    const reportId = details.report_id;
    const status = await (0, advApi_1.getAdvReportStatus)(creds, reportId);
    if (status.status === 'PENDING' || status.status === 'PROCESSING') {
        // Still processing — undo IN_PROGRESS (no retry increment)
        await (0, queries_1.setEventPending)(conn, eventId);
        logger_1.logger.debug('ADV report still processing', { userId, eventId, reportId });
        return;
    }
    if (status.status === 'COMPLETED') {
        const downloadUrl = status.location ?? status.url;
        if (!downloadUrl) {
            await (0, queries_1.setEventFailed)(conn, eventId, 'COMPLETED but no download URL');
            return;
        }
        const data = await (0, advApi_1.downloadAdvReport)(downloadUrl);
        const hasData = data.length > 0 && await (0, advSaver_1.saveAdvData)(conn, details.campaign_type, details.record_type, data, eventId, marketplace, marketplaceId, creds.profile_id);
        if (hasData) {
            await (0, queries_1.setEventDone)(conn, eventId);
            logger_1.logger.info('ADV report downloaded and saved', {
                userId, eventId, action: 'adv_download', rows: data.length,
            });
        }
        else {
            await (0, queries_1.setEventNoData)(conn, eventId);
            logger_1.logger.info('ADV report returned NO_DATA', { userId, eventId });
        }
        return;
    }
    // FAILED
    logger_1.logger.warn('ADV report FAILED', { userId, eventId, reportId, status: status.status });
    await (0, queries_1.setEventFailed)(conn, eventId, `Amazon ADV status: ${status.status}`);
}
// ─── Per-user downloader ──────────────────────────────────────────────────────
async function processUserDownloader(userId, dbName, dbHost, dbUser, dbPass) {
    let conn = null;
    try {
        conn = await (0, userDb_1.connectUserDb)(dbHost, dbUser, dbPass, dbName);
        const eventTypes = [types_1.SP_REPORT, types_1.ADVERTISING_REPORT];
        for (const eventType of eventTypes) {
            const events = await (0, queries_1.getPhase2Events)(conn, eventType, MAX_PER_USER);
            if (!events.length)
                continue;
            for (const event of events) {
                const details = JSON.parse(event.event_details || '{}');
                if (!details.report_id) {
                    logger_1.logger.warn('Phase 2 event has no report_id — skipping', { userId, eventId: event.id });
                    continue;
                }
                await (0, queries_1.setEventInProgress)(conn, event.id);
                try {
                    if (eventType === types_1.SP_REPORT) {
                        await handleSpEvent(conn, userId, event.id, event.event_name, event.marketplace_id, event.marketplace, details);
                    }
                    else if (eventType === types_1.ADVERTISING_REPORT) {
                        await handleAdvEvent(conn, userId, event.id, event.event_name, event.marketplace_id, event.marketplace, details);
                    }
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    logger_1.logger.error('Download handler threw', { userId, eventId: event.id, error: msg });
                    try {
                        await (0, queries_1.setEventFailed)(conn, event.id, msg.substring(0, 500));
                        await (0, queries_1.logError)(conn, event.id, event.event_name, msg);
                    }
                    catch { /* ignore cleanup failures */ }
                }
                await (0, retry_1.sleep)(200);
            }
        }
        return await (0, queries_1.getPendingCount)(conn);
    }
    finally {
        if (conn)
            await conn.end();
    }
}
// ─── Public runner ────────────────────────────────────────────────────────────
async function runReportDownloader() {
    logger_1.logger.info('Downloader cycle started', { action: 'downloader_start' });
    const masterPool = (0, masterDb_1.getMasterPool)();
    let users;
    try {
        users = await (0, queries_1.getUsersWithPendingReports)(masterPool);
    }
    catch (err) {
        logger_1.logger.error('Failed to fetch users from master DB', {
            action: 'downloader_start', error: String(err),
        });
        return;
    }
    if (!users.length) {
        logger_1.logger.info('No users with pending reports', { action: 'downloader_start' });
        return;
    }
    const masterHost = process.env.DB_HOST ?? '';
    const masterUser = process.env.DB_USER ?? '';
    const masterPass = process.env.DB_PASSWORD ?? '';
    for (const user of users) {
        const dbHost = user.hostname || masterHost;
        const dbUser = user.username || masterUser;
        const dbPass = user.password || masterPass;
        try {
            const pendingCount = await processUserDownloader(user.id, user.db_name, dbHost, dbUser, dbPass);
            await (0, queries_1.updateMasterPendingReports)(masterPool, user.id, pendingCount);
        }
        catch (err) {
            logger_1.logger.error('Downloader failed for user', {
                userId: user.id, db: user.db_name, error: String(err),
            });
        }
        await (0, retry_1.sleep)(INTER_USER_DELAY);
    }
    logger_1.logger.info('Downloader cycle complete', { action: 'downloader_done', users: users.length });
}

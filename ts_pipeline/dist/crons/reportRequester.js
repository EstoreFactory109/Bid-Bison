"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.runReportRequester = runReportRequester;
const masterDb_1 = require("../db/masterDb");
const userDb_1 = require("../db/userDb");
const queries_1 = require("../db/queries");
const spApi_1 = require("../api/spApi");
const advApi_1 = require("../api/advApi");
const types_1 = require("../types");
const logger_1 = require("../utils/logger");
const retry_1 = require("../utils/retry");
const MAX_PER_USER = Number(process.env.MAX_EVENTS_PER_USER_REQUESTER ?? 5);
const INTER_USER_DELAY = Number(process.env.INTER_USER_DELAY_MS ?? 500);
async function processUserRequester(userId, dbName, dbHost, dbUser, dbPass) {
    let conn = null;
    try {
        conn = await (0, userDb_1.connectUserDb)(dbHost, dbUser, dbPass, dbName);
        // Watchdog: reset stuck IN_PROGRESS events (>30 min)
        const stuckMinutes = Number(process.env.STUCK_THRESHOLD_MINUTES ?? 30);
        const reset = await (0, queries_1.resetStuckEvents)(conn, undefined, stuckMinutes);
        if (reset > 0) {
            logger_1.logger.warn('Reset stuck events', { userId, action: 'watchdog', count: reset });
        }
        // Collect all PENDING events with no report_id (status=0) across both event types
        const eventTypes = [types_1.SP_REPORT, types_1.ADVERTISING_REPORT];
        let totalRequested = 0;
        for (const eventType of eventTypes) {
            if (await (0, queries_1.hasInProgressEvent)(conn, eventType)) {
                logger_1.logger.debug('Skipping event type — already IN_PROGRESS', { userId, eventType });
                continue;
            }
            const events = await (0, queries_1.getPhase1Events)(conn, eventType, MAX_PER_USER);
            if (!events.length)
                continue;
            for (const event of events) {
                const details = JSON.parse(event.event_details || '{}');
                try {
                    if (eventType === types_1.SP_REPORT) {
                        if (!details.report_name || !details.data_start_time || !details.data_end_time) {
                            logger_1.logger.warn('SP event missing required fields', { userId, eventId: event.id });
                            continue;
                        }
                        const creds = await (0, queries_1.getSpCredentials)(conn, event.marketplace_id);
                        if (!creds) {
                            logger_1.logger.warn('SP credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id });
                            await (0, queries_1.setEventFailed)(conn, event.id, 'SP credentials not found');
                            continue;
                        }
                        const reportId = await (0, spApi_1.createSpReport)(creds, event.marketplace_id, details.report_name.toUpperCase(), details.data_start_time, details.data_end_time);
                        details.report_id = reportId;
                        await (0, queries_1.saveReportId)(conn, event.id, details);
                        totalRequested++;
                        logger_1.logger.info('SP report requested', {
                            userId, eventId: event.id, action: 'sp_request',
                            reportType: details.report_name, reportId,
                        });
                    }
                    else if (eventType === types_1.ADVERTISING_REPORT) {
                        if (!details.campaign_type || !details.record_type || !details.data_start_time || !details.data_end_time) {
                            logger_1.logger.warn('ADV event missing required fields', { userId, eventId: event.id });
                            continue;
                        }
                        const creds = await (0, queries_1.getAdvCredentials)(conn, event.marketplace_id);
                        if (!creds) {
                            logger_1.logger.warn('ADV credentials not found', { userId, eventId: event.id, marketplaceId: event.marketplace_id });
                            await (0, queries_1.setEventFailed)(conn, event.id, 'ADV credentials not found');
                            continue;
                        }
                        const body = (0, advApi_1.buildAdvReportBody)(details.campaign_type, details.record_type, details.data_start_time, details.data_end_time);
                        if (!body) {
                            logger_1.logger.warn('Could not build ADV report body', {
                                userId, eventId: event.id,
                                campaignType: details.campaign_type, recordType: details.record_type,
                            });
                            await (0, queries_1.setEventFailed)(conn, event.id, 'Unknown campaign_type/record_type combination');
                            continue;
                        }
                        const reportId = await (0, advApi_1.createAdvReport)(creds, body);
                        details.report_id = reportId;
                        await (0, queries_1.saveReportId)(conn, event.id, details);
                        totalRequested++;
                        logger_1.logger.info('ADV report requested', {
                            userId, eventId: event.id, action: 'adv_request',
                            campaignType: details.campaign_type, recordType: details.record_type, reportId,
                        });
                    }
                    // Respect Amazon rate limits between requests
                    await (0, retry_1.sleep)(500);
                }
                catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    // Auth errors should not be retried
                    const status = err?.response?.status;
                    if (status === 401 || status === 403) {
                        logger_1.logger.error('Auth error — marking FAILED', { userId, eventId: event.id, status });
                        await (0, queries_1.setEventFailed)(conn, event.id, `Auth error ${status}: ${msg}`);
                    }
                    else {
                        logger_1.logger.warn('Report request error — incrementing retry', {
                            userId, eventId: event.id, error: msg,
                        });
                        await (0, queries_1.setEventFailed)(conn, event.id, msg);
                    }
                    try {
                        await (0, queries_1.logError)(conn, event.id, event.event_name, msg);
                    }
                    catch { /* ignore log failures */ }
                }
            }
        }
        return await (0, queries_1.getPendingCount)(conn);
    }
    finally {
        if (conn)
            await conn.end();
    }
}
async function runReportRequester() {
    logger_1.logger.info('Requester cycle started', { action: 'requester_start' });
    const masterPool = (0, masterDb_1.getMasterPool)();
    let users;
    try {
        users = await (0, queries_1.getUsersWithPendingReports)(masterPool);
    }
    catch (err) {
        logger_1.logger.error('Failed to fetch users from master DB', {
            action: 'requester_start', error: String(err),
        });
        return;
    }
    if (!users.length) {
        logger_1.logger.info('No users with pending reports', { action: 'requester_start' });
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
            const pendingCount = await processUserRequester(user.id, user.db_name, dbHost, dbUser, dbPass);
            await (0, queries_1.updateMasterPendingReports)(masterPool, user.id, pendingCount);
        }
        catch (err) {
            logger_1.logger.error('Requester failed for user', {
                userId: user.id, db: user.db_name, error: String(err),
            });
        }
        await (0, retry_1.sleep)(INTER_USER_DELAY);
    }
    logger_1.logger.info('Requester cycle complete', { action: 'requester_done', users: users.length });
}

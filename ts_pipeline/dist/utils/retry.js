"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sleep = sleep;
exports.withRetry = withRetry;
const logger_1 = require("./logger");
async function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}
async function withRetry(fn, options = {}) {
    const { attempts = 3, delayMs = 1000, label = 'operation' } = options;
    for (let i = 1; i <= attempts; i++) {
        try {
            return await fn();
        }
        catch (err) {
            const isLast = i === attempts;
            const msg = err instanceof Error ? err.message : String(err);
            if (isLast) {
                logger_1.logger.warn(`${label} failed after ${attempts} attempts: ${msg}`);
                throw err;
            }
            logger_1.logger.debug(`${label} attempt ${i} failed, retrying in ${delayMs}ms: ${msg}`);
            await sleep(delayMs * i);
        }
    }
    throw new Error('unreachable');
}

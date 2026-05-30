"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getLwaToken = getLwaToken;
exports.evictLwaToken = evictLwaToken;
const axios_1 = __importDefault(require("axios"));
const logger_1 = require("../utils/logger");
const LWA_URL = 'https://api.amazon.com/auth/o2/token';
// cached per clientId
const tokenCache = new Map();
async function getLwaToken(clientId, clientSecret, refreshToken) {
    const cached = tokenCache.get(clientId);
    // refresh if missing or expires within 5 minutes
    if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) {
        return cached.token;
    }
    const resp = await axios_1.default.post(LWA_URL, new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
    }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 });
    const { access_token, expires_in } = resp.data;
    tokenCache.set(clientId, {
        token: access_token,
        expiresAt: Date.now() + expires_in * 1000,
    });
    logger_1.logger.debug('LWA token refreshed', { action: 'lwa_refresh', clientId });
    return access_token;
}
function evictLwaToken(clientId) {
    tokenCache.delete(clientId);
}

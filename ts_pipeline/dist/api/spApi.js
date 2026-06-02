"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createSpReport = createSpReport;
exports.getSpReportStatus = getSpReportStatus;
exports.downloadSpReport = downloadSpReport;
const axios_1 = __importDefault(require("axios"));
const aws4 = __importStar(require("aws4"));
const zlib_1 = __importDefault(require("zlib"));
const util_1 = require("util");
const client_sts_1 = require("@aws-sdk/client-sts");
const lwaAuth_1 = require("./lwaAuth");
const logger_1 = require("../utils/logger");
const retry_1 = require("../utils/retry");
const gunzip = (0, util_1.promisify)(zlib_1.default.gunzip);
// ─── Region helpers ──────────────────────────────────────────────────────────
const MARKETPLACE_REGION = {
    ATVPDKIKX0DER: { spRegion: 'na', awsRegion: 'us-east-1' },
    A2EUQ1WTGCTBG2: { spRegion: 'na', awsRegion: 'us-east-1' },
    A1AM78C64UM0Y8: { spRegion: 'na', awsRegion: 'us-east-1' },
    A2Q3Y263D00KWC: { spRegion: 'na', awsRegion: 'us-east-1' },
    A1F83G8C2ARO7P: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A1PA6795UKMFR9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A13V1IB3VIYZZH: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    APJ6JRA9NG5V4: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A1RKKUPIHCS9HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A1805IZSGTT6HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A1C3SOZRARQ6R3: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A2NODRKZP88ZB9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A33AVAJ2PDY3EV: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A2VIGQ35RCS4UG: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A21TJRUUN4KGV: { spRegion: 'eu', awsRegion: 'eu-west-1' },
    A19VAU5U5O7RUS: { spRegion: 'fe', awsRegion: 'us-west-2' },
    A1VC38T7YXB528: { spRegion: 'fe', awsRegion: 'us-west-2' },
    A39IBJ37TRP1C6: { spRegion: 'fe', awsRegion: 'us-west-2' },
};
const SP_API_HOST = {
    na: 'sellingpartnerapi-na.amazon.com',
    eu: 'sellingpartnerapi-eu.amazon.com',
    fe: 'sellingpartnerapi-fe.amazon.com',
};
const stsCache = new Map();
async function assumeRole(creds, awsRegion) {
    const cached = stsCache.get(creds.role_arn);
    if (cached && cached.expiration.getTime() - Date.now() > 5 * 60 * 1000) {
        return cached;
    }
    const sts = new client_sts_1.STSClient({
        region: awsRegion,
        credentials: { accessKeyId: creds.access_key, secretAccessKey: creds.secret_key },
    });
    const result = await sts.send(new client_sts_1.AssumeRoleCommand({
        RoleArn: creds.role_arn,
        RoleSessionName: 'bid-bison-pipeline',
        DurationSeconds: 3600,
    }));
    const temp = {
        accessKeyId: result.Credentials.AccessKeyId,
        secretAccessKey: result.Credentials.SecretAccessKey,
        sessionToken: result.Credentials.SessionToken,
        expiration: result.Credentials.Expiration,
    };
    stsCache.set(creds.role_arn, temp);
    return temp;
}
// ─── Signed SP API request ───────────────────────────────────────────────────
async function spRequest(method, path, marketplaceId, creds, body) {
    const regionInfo = MARKETPLACE_REGION[marketplaceId] ?? MARKETPLACE_REGION['ATVPDKIKX0DER'];
    const host = SP_API_HOST[regionInfo.spRegion];
    const lwaToken = await (0, lwaAuth_1.getLwaToken)(creds.client_id, creds.client_secret, creds.refresh_token);
    const tempCreds = await assumeRole(creds, regionInfo.awsRegion);
    const bodyStr = body ? JSON.stringify(body) : undefined;
    const opts = aws4.sign({
        host,
        method,
        path,
        headers: {
            'Content-Type': 'application/json',
            'x-amz-access-token': lwaToken,
        },
        body: bodyStr,
        service: 'execute-api',
        region: regionInfo.awsRegion,
    }, {
        accessKeyId: tempCreds.accessKeyId,
        secretAccessKey: tempCreds.secretAccessKey,
        sessionToken: tempCreds.sessionToken,
    });
    const response = await (0, axios_1.default)({
        method,
        url: `https://${host}${path}`,
        headers: opts.headers,
        data: body,
        timeout: 30000,
    });
    return response.data;
}
async function createSpReport(creds, marketplaceId, reportType, dataStartTime, dataEndTime) {
    const body = {
        reportType,
        dataStartTime: new Date(dataStartTime).toISOString(),
        dataEndTime: new Date(dataEndTime).toISOString(),
        marketplaceIds: [marketplaceId],
    };
    if (reportType === 'GET_SALES_AND_TRAFFIC_REPORT') {
        body.reportOptions = { dateGranularity: 'DAY', asinGranularity: 'SKU' };
    }
    let retries = 0;
    while (retries < 3) {
        try {
            const resp = await spRequest('POST', '/reports/2021-06-30/reports', marketplaceId, creds, body);
            return resp.reportId;
        }
        catch (err) {
            const status = err?.response?.status;
            if (status === 429) {
                logger_1.logger.warn('SP API QuotaExceeded, waiting 65s');
                await (0, retry_1.sleep)(65000);
                retries++;
                continue;
            }
            throw err;
        }
    }
    throw new Error('SP createReport failed after retries');
}
async function getSpReportStatus(creds, marketplaceId, reportId) {
    return spRequest('GET', `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`, marketplaceId, creds);
}
async function downloadSpReport(creds, marketplaceId, reportDocumentId) {
    const doc = await spRequest('GET', `/reports/2021-06-30/documents/${encodeURIComponent(reportDocumentId)}`, marketplaceId, creds);
    const resp = await axios_1.default.get(doc.url, { responseType: 'arraybuffer', timeout: 120000 });
    const raw = Buffer.from(resp.data);
    if (doc.compressionAlgorithm === 'GZIP') {
        return gunzip(raw);
    }
    return raw;
}

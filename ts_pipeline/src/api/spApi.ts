import axios from 'axios';
import * as aws4 from 'aws4';
import zlib from 'zlib';
import { promisify } from 'util';
import { STSClient, AssumeRoleCommand } from '@aws-sdk/client-sts';
import { getLwaToken } from './lwaAuth';
import { SpCredentials } from '../types';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';
import {
  spRateLimiter, sellerRateKey, SpOperation, SpRateLimitedError,
  SP_USAGE_PLANS, SP_REPORT_TYPE_LIMITS, SP_RATE_MAX_WAIT_MS,
  headerOf, parseRetryAfterMs, parseRateLimitHeader,
} from '../utils/spRateLimiter';

const gunzip = promisify(zlib.gunzip);

// ─── Region helpers ──────────────────────────────────────────────────────────

const MARKETPLACE_REGION: Record<string, { spRegion: 'na' | 'eu' | 'fe'; awsRegion: string }> = {
  ATVPDKIKX0DER: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2EUQ1WTGCTBG2: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1AM78C64UM0Y8: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2Q3Y263D00KWC: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1F83G8C2ARO7P: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1PA6795UKMFR9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A13V1IB3VIYZZH: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  APJ6JRA9NG5V4:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1RKKUPIHCS9HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1805IZSGTT6HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1C3SOZRARQ6R3: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2NODRKZP88ZB9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A33AVAJ2PDY3EV: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2VIGQ35RCS4UG: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A21TJRUUN4KGV:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  // These five were missing, so their sellers fell through to the NA endpoint
  // below — which answers an EU-authorized seller with 403 Unauthorized on every
  // call, indistinguishable from a missing role.
  AMEN7PMS3EDWL:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Belgium
  A28R8C7NBKEWEA: { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Ireland
  A17E79C6D8DWNP: { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Saudi Arabia
  ARBP9OOSHTCHU:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // Egypt
  AE08WJ6YKNBMC:  { spRegion: 'eu', awsRegion: 'eu-west-1' }, // South Africa
  A19VAU5U5O7RUS: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A1VC38T7YXB528: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A39IBJ37TRP1C6: { spRegion: 'fe', awsRegion: 'us-west-2' },
};

const SP_API_HOST: Record<string, string> = {
  na: 'sellingpartnerapi-na.amazon.com',
  eu: 'sellingpartnerapi-eu.amazon.com',
  fe: 'sellingpartnerapi-fe.amazon.com',
};

// ─── STS temp-creds cache (per role_arn) ─────────────────────────────────────

interface TempCreds {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration: Date;
}

const stsCache = new Map<string, TempCreds>();

async function getAwsCredentials(creds: SpCredentials, awsRegion: string): Promise<TempCreds> {
  // If no role_arn, use direct AWS keys (no STS needed)
  if (!creds.role_arn || creds.role_arn.trim().length < 20) {
    return {
      accessKeyId:     creds.access_key,
      secretAccessKey: creds.secret_key,
      expiration:      new Date(Date.now() + 3600 * 1000),
    };
  }

  const cached = stsCache.get(creds.role_arn);
  if (cached && cached.expiration.getTime() - Date.now() > 5 * 60 * 1000) {
    return cached;
  }

  const sts = new STSClient({
    region: awsRegion,
    credentials: { accessKeyId: creds.access_key, secretAccessKey: creds.secret_key },
  });

  const result = await sts.send(new AssumeRoleCommand({
    RoleArn:         creds.role_arn,
    RoleSessionName: 'bid-bison-pipeline',
    DurationSeconds: 3600,
  }));

  const temp: TempCreds = {
    accessKeyId:     result.Credentials!.AccessKeyId!,
    secretAccessKey: result.Credentials!.SecretAccessKey!,
    sessionToken:    result.Credentials!.SessionToken!,
    expiration:      result.Credentials!.Expiration!,
  };
  stsCache.set(creds.role_arn, temp);
  return temp;
}

// ─── Signed SP API request ───────────────────────────────────────────────────

/**
 * Which usage plan a call spends. `reportType` adds that report type's own
 * request limit (createReport only). Calls without one (Catalog) are not paced.
 */
interface SpRateScope { op: SpOperation; reportType?: string }

/**
 * Take a token for `scope` from the seller's buckets, sleeping up to
 * SP_RATE_MAX_WAIT_MS for it. Throws SpRateLimitedError (nothing sent) when the
 * next token is further away than that: the caller defers to its next tick
 * instead of pinning a worker for a minute per report.
 */
async function acquireSpToken(sellerKey: string, scope: SpRateScope): Promise<void> {
  const typePlan = scope.reportType ? SP_REPORT_TYPE_LIMITS[scope.reportType.toUpperCase()] : undefined;
  const typeKey  = typePlan ? `${sellerKey}|${scope.op}|${scope.reportType!.toUpperCase()}` : '';
  const opKey    = `${sellerKey}|${scope.op}`;
  const opPlan   = SP_USAGE_PLANS[scope.op];

  let typeWait = 0;
  if (typePlan) {
    const r = spRateLimiter.reserve(typeKey, typePlan, SP_RATE_MAX_WAIT_MS);
    if (!r.ok) throw new SpRateLimitedError(scope.op, 'reportType', r.retryInMs, false);
    typeWait = r.waitMs;
  }
  const r = spRateLimiter.reserve(opKey, opPlan, SP_RATE_MAX_WAIT_MS);
  if (!r.ok) {
    if (typePlan) spRateLimiter.refund(typeKey, typePlan);
    throw new SpRateLimitedError(scope.op, 'seller', r.retryInMs, false);
  }
  const wait = Math.max(typeWait, r.waitMs);
  if (wait > 0) await sleep(wait);
}

/** How many times one call may be sent when Amazon's 429 hold is short. */
const SP_RATE_MAX_ATTEMPTS = Math.max(1, Number(process.env.SP_RATE_MAX_ATTEMPTS ?? 2) || 1);

async function spRequest<T>(
  method: 'GET' | 'POST',
  path: string,
  marketplaceId: string,
  creds: SpCredentials,
  body?: object,
  rateScope?: SpRateScope,
): Promise<T> {
  if (!rateScope) return spRequestOnce<T>(method, path, marketplaceId, creds, body);

  const sellerKey = sellerRateKey(creds);
  const opKey     = `${sellerKey}|${rateScope.op}`;
  const opPlan    = SP_USAGE_PLANS[rateScope.op];

  for (let attempt = 1; ; attempt++) {
    await acquireSpToken(sellerKey, rateScope);
    try {
      const { data, headers } = await spRequestOnce<T>(method, path, marketplaceId, creds, body, true);
      spRateLimiter.onSuccess(opKey, opPlan, parseRateLimitHeader(headerOf(headers, 'x-amzn-RateLimit-Limit')));
      return data;
    } catch (err) {
      const resp = (err as { response?: { status?: number; data?: unknown; headers?: Record<string, unknown> } })?.response;
      if (resp?.status !== 429) throw err;

      const holdMs = spRateLimiter.penalize(
        opKey, opPlan, parseRetryAfterMs(headerOf(resp.headers, 'retry-after'), Date.now()),
      );
      logger.warn('SP-API throttled (429), holding this seller back', {
        action: 'sp_throttled', operation: rateScope.op, reportType: rateScope.reportType,
        credentialId: creds.id, marketplaceId, holdMs, attempt,
      });
      // A short hold (getReport refills at 2/s) is worth waiting out once more;
      // a long one (createReport/getReportDocument refill at 1/min) is the next
      // tick's job — the bucket now holds every later call back without
      // sending it.
      if (attempt >= SP_RATE_MAX_ATTEMPTS || holdMs > SP_RATE_MAX_WAIT_MS) {
        throw new SpRateLimitedError(rateScope.op, 'seller', holdMs, true, resp);
      }
    }
  }
}

async function spRequestOnce<T>(
  method: 'GET' | 'POST',
  path: string,
  marketplaceId: string,
  creds: SpCredentials,
  body?: object,
): Promise<T>;
async function spRequestOnce<T>(
  method: 'GET' | 'POST',
  path: string,
  marketplaceId: string,
  creds: SpCredentials,
  body: object | undefined,
  withHeaders: true,
): Promise<{ data: T; headers: unknown }>;
async function spRequestOnce<T>(
  method: 'GET' | 'POST',
  path: string,
  marketplaceId: string,
  creds: SpCredentials,
  body?: object,
  withHeaders = false,
): Promise<T | { data: T; headers: unknown }> {
  let regionInfo = MARKETPLACE_REGION[marketplaceId];
  if (!regionInfo) {
    logger.warn('SP-API: marketplace has no region mapping — defaulting to NA (expect 403 if the seller is EU/FE)', {
      action: 'sp_region', marketplaceId,
    });
    regionInfo = MARKETPLACE_REGION['ATVPDKIKX0DER'];
  }
  const host = SP_API_HOST[regionInfo.spRegion];

  const lwaToken  = await getLwaToken(creds.client_id, creds.client_secret, creds.refresh_token);
  const tempCreds = await getAwsCredentials(creds, regionInfo.awsRegion);

  const bodyStr = body ? JSON.stringify(body) : undefined;

  const opts = aws4.sign(
    {
      host,
      method,
      path,
      headers: {
        'Content-Type':       'application/json',
        'x-amz-access-token': lwaToken,
      },
      body:    bodyStr,
      service: 'execute-api',
      region:  regionInfo.awsRegion,
    },
    {
      accessKeyId:     tempCreds.accessKeyId,
      secretAccessKey: tempCreds.secretAccessKey,
      ...(tempCreds.sessionToken ? { sessionToken: tempCreds.sessionToken } : {}),
    },
  );

  const response = await axios({
    method,
    url:     `https://${host}${path}`,
    headers: opts.headers as Record<string, string>,
    data:    bodyStr,   // must match the signed string exactly
    timeout: 30000,
  });

  return withHeaders ? { data: response.data as T, headers: response.headers } : response.data as T;
}

// ─── Public API ──────────────────────────────────────────────────────────────

interface CreateReportResponse { reportId: string }
interface ReportStatusResponse {
  processingStatus: 'IN_QUEUE' | 'IN_PROGRESS' | 'DONE' | 'FATAL' | 'CANCELLED';
  reportDocumentId?: string;
}
interface ReportDocumentResponse { url: string; compressionAlgorithm?: string }

export async function createSpReport(
  creds: SpCredentials,
  marketplaceId: string,
  reportType: string,
  dataStartTime: string,
  dataEndTime: string,
): Promise<string> {
  // Amazon cancels date-range reports (orders, sales & traffic, financial, …) whose
  // window is empty. The event seeder sets data_start_time == data_end_time (same day),
  // producing a zero-width window that gets CANCELLED. Expand such windows to cover the
  // full start day so date-range reports generate; snapshot reports (merchant listings,
  // FBA inventory) ignore the window, so this is harmless for them.
  const startD = new Date(dataStartTime);
  let endD = new Date(dataEndTime);
  if (!(endD.getTime() > startD.getTime())) {
    endD = new Date(startD.getTime() + 24 * 60 * 60 * 1000 - 1); // start day 23:59:59.999
  }

  const body: Record<string, unknown> = {
    reportType,
    dataStartTime: startD.toISOString(),
    dataEndTime:   endD.toISOString(),
    marketplaceIds: [marketplaceId],
  };

  if (reportType === 'GET_SALES_AND_TRAFFIC_REPORT') {
    body.reportOptions = { dateGranularity: 'DAY', asinGranularity: 'SKU' };
  }

  // Paced by the seller's createReport bucket (and the report type's own limit).
  // Throttling surfaces as SpRateLimitedError, which the requester defers to a
  // later tick without counting it as a failure.
  const resp = await spRequest<CreateReportResponse>(
    'POST',
    '/reports/2021-06-30/reports',
    marketplaceId,
    creds,
    body,
    { op: 'createReport', reportType },
  );
  return resp.reportId;
}

export async function getSpReportStatus(
  creds: SpCredentials,
  marketplaceId: string,
  reportId: string,
): Promise<ReportStatusResponse> {
  return spRequest<ReportStatusResponse>(
    'GET',
    `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`,
    marketplaceId,
    creds,
    undefined,
    { op: 'getReport' },
  );
}

export async function downloadSpReport(
  creds: SpCredentials,
  marketplaceId: string,
  reportDocumentId: string,
): Promise<Buffer> {
  const doc = await spRequest<ReportDocumentResponse>(
    'GET',
    `/reports/2021-06-30/documents/${encodeURIComponent(reportDocumentId)}`,
    marketplaceId,
    creds,
    undefined,
    { op: 'getReportDocument' },
  );

  const resp = await axios.get<Buffer>(doc.url, { responseType: 'arraybuffer', timeout: 120000 });
  const raw  = Buffer.from(resp.data);

  if (doc.compressionAlgorithm === 'GZIP') {
    return gunzip(raw) as Promise<Buffer>;
  }
  return raw;
}

// ─── Catalog Items API ────────────────────────────────────────────────────────

interface CatalogItemsResponse {
  items?: Array<{
    asin: string;
    images?: Array<{
      marketplaceId: string;
      images: Array<{ variant: string; link: string }>;
    }>;
    summaries?: Array<{
      marketplaceId: string;
      itemName?: string;
      brand?: string;
      brandName?: string;
    }>;
    relationships?: Array<{
      marketplaceId: string;
      relationships: Array<{
        type?: string;
        parentAsins?: string[];
        childAsins?: string[];
      }>;
    }>;
  }>;
}

export interface CatalogItemData {
  imageUrl?: string;
  itemName?: string;
  brandName?: string;
  /** Set only when Amazon reports this ASIN as a variation child; absent for standalone/parent ASINs. */
  parentAsin?: string;
  /**
   * True whenever Amazon actually returned this item (so relationships were checked),
   * even if it turned out to have no parent. Lets callers persist "confirmed standalone"
   * as distinct from "not checked yet", so standalone ASINs aren't re-queried forever.
   */
  relationshipsChecked?: boolean;
}

/**
 * Returns a map of ASIN → { image, title, brand, parentAsin } for the given
 * marketplace, pulled from the Catalog Items API in one call (images + summaries +
 * relationships). Only fields Amazon returns are set; callers fill DB columns
 * without clobbering existing values.
 */
export async function fetchCatalogItems(
  creds: SpCredentials,
  marketplaceId: string,
  asins: string[],
): Promise<Record<string, CatalogItemData>> {
  if (!asins.length) return {};
  const qs = `identifiers=${encodeURIComponent(asins.join(','))}&identifiersType=ASIN&includedData=images,summaries,relationships&marketplaceIds=${encodeURIComponent(marketplaceId)}`;
  const data = await spRequest<CatalogItemsResponse>(
    'GET',
    `/catalog/2022-04-01/items?${qs}`,
    marketplaceId,
    creds,
  );
  const result: Record<string, CatalogItemData> = {};
  for (const item of data.items ?? []) {
    if (!item.asin) continue;
    const mktImages = item.images?.find(x => x.marketplaceId === marketplaceId) ?? item.images?.[0];
    const link = mktImages?.images?.find(x => x.variant === 'MAIN')?.link ?? mktImages?.images?.[0]?.link;
    const summary = item.summaries?.find(x => x.marketplaceId === marketplaceId) ?? item.summaries?.[0];
    const mktRelationships = item.relationships?.find(x => x.marketplaceId === marketplaceId) ?? item.relationships?.[0];
    const parentAsin = mktRelationships?.relationships?.find(r => r.parentAsins?.length)?.parentAsins?.[0];
    const entry: CatalogItemData = { relationshipsChecked: true };
    if (link)                        entry.imageUrl  = link;
    if (summary?.itemName)           entry.itemName  = summary.itemName;
    if (summary?.brand ?? summary?.brandName) entry.brandName = summary.brand ?? summary.brandName;
    if (parentAsin)                  entry.parentAsin = parentAsin;
    // Always record the item once Amazon has returned it — even with no fields set,
    // this marks the ASIN as checked so it isn't re-queried on every future cron run.
    result[item.asin] = entry;
  }
  return result;
}

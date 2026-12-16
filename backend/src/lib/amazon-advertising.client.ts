import https from 'node:https';
import { lwaRefresh } from '../utils/lwa-refresh.util.js';
import { toSdCampaignUpdate, toSpTargetType, toStCampaignUpdate } from '../utils/campaign-create.util.js';
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from './tenant-db.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { normalizePortfolioPolicy, portfolioBudgetBody, portfolioYmd } from '../utils/portfolio-budget.util.js';
import { logger } from '../utils/logger.js';
import { AmazonAdsError, amazonRetryClock, retryDecision, UNKNOWN_OUTCOME_PREFIX } from '../utils/amazon-retry.util.js';
import { capBidsForAmazon } from '../repositories/max-bid.repository.js';
import { collectPages, type Paged, type PageStop } from '../utils/amazon-listing.util.js';
import type { MaxBidAdType } from '../utils/max-bid.util.js';
import type {
  AdCredential,
  CampaignUpdatePayload,
  KeywordBidUpdatePayload,
  TargetBidUpdatePayload,
  AdApiUpdateResponse,
  CreateKeywordItem,
  CreateNegativeKeywordItem,
  AmazonNegativeRow,
  NegativeDeleteOutcome,
  NegativeEntity,
  NegativeLevel,
  NegativeResourceKey,
  ProductTargetItem,
  CategoryTargetItem,
  ProductAdRow,
} from '../types/advertising.types.js';


const ADS_REQUEST_TIMEOUT_MS = 120_000;

/** A caller that must not wait on retries gets the decision with retry switched off. */
function noRetryIf<D extends { retry: boolean }>(noRetry: boolean | undefined, d: D): D {
  return noRetry && d.retry ? { ...d, retry: false } : d;
}
const AD_API_BASE: Record<string, string> = {
  na: 'https://advertising-api.amazon.com',
  eu: 'https://advertising-api-eu.amazon.com',
  fe: 'https://advertising-api-fe.amazon.com',
};

// Max entities per bulk bid/state update request. Amazon rejects oversized batches
// with a 400 INVALID_ARGUMENT ("Value '[...]' failed to satisfy constraint"). 100 sits
// at or below every update endpoint's array-size limit (SP v3 ≤1000, SB/SD v2 ≤100),
// so it can never trip that validation regardless of ad type.
const BULK_UPDATE_CHUNK = 100;

// Safety caps for the listAll*() pagination loops below — mirrors the MAX_PAGES guard
// already used in campaign-sync.worker.ts. These bound an already-broken pagination
// signal (e.g. Amazon ignoring startIndex/nextToken) to a finite loop instead of an
// unbounded one; set far above any realistic account size so a correctly-terminating
// account is never truncated.
/** Whether a full listing completed (filled in by the list method). */
export interface ListingStatus { complete: boolean; stop?: PageStop }

const SP_KEYWORDS_MAX_PAGES = 1000; // 500/page → up to 500,000 keywords
const SB_KEYWORDS_MAX_PAGES = 1000; // 100/page → up to 100,000 keywords
const SD_TARGETS_MAX_PAGES  = 1000; // 100/page → up to 100,000 targets
const SP_PRODUCT_ADS_MAX_PAGES = 500; // 500/page, a bounded loop if nextToken never clears
const SD_PRODUCT_ADS_MAX_PAGES = 1000; // 100/page → up to 100,000 SD product ads
const SB_ADS_MAX_PAGES = 1000; // 100/page → up to 100,000 SB ads

// Max ids per SP v3 list-filter array. The filters are validated separately from the
// update arrays, so this is kept independent of BULK_UPDATE_CHUNK.
const LIST_FILTER_CHUNK = 100;

// ── Negative keyword / target resources ──────────────────────────────────────

const NEGATIVE_PAGE_SIZE = 500;
const NEGATIVE_MAX_PAGES = 200; // 500/page → up to 100,000 negatives per resource

interface NegativeResourceSpec {
  listPath: string;
  deletePath: string;
  /** Vendor media type — Amazon 415s on a mismatched one, and each resource has its own. */
  contentType: string;
  /** Expected array key in the list response. */
  listKey: string;
  /** Key the delete endpoint expects its id-set filter under. */
  deleteFilterKey: string;
  level: NegativeLevel;
  entity: NegativeEntity;
}

/**
 * Endpoint map for the four SP negative resources.
 *
 * These paths and media types are the documented SP v3 shapes, but this file has a long
 * history of Amazon disagreeing with the documentation (see the SB/SP notes on
 * bulkUpdateSpTargetBids and listAllSbKeywords). Both readers here are deliberately
 * tolerant — `pickArray` falls back to any array-valued property, `findResultWrapper` to
 * any object carrying success/error — so a wrong key degrades instead of silently
 * returning an empty list. A wrong *path* or media type will still surface as a 4xx from
 * post(), which the sync worker logs per resource without aborting the others.
 */
const NEGATIVE_RESOURCE_SPECS: Record<NegativeResourceKey, NegativeResourceSpec> = {
  SP_AD_GROUP_KEYWORD: {
    listPath: '/sp/negativeKeywords/list',
    deletePath: '/sp/negativeKeywords/delete',
    contentType: 'application/vnd.spNegativeKeyword.v3+json',
    listKey: 'negativeKeywords',
    deleteFilterKey: 'negativeKeywordIdFilter',
    level: 'AD_GROUP',
    entity: 'keyword',
  },
  SP_CAMPAIGN_KEYWORD: {
    listPath: '/sp/campaignNegativeKeywords/list',
    deletePath: '/sp/campaignNegativeKeywords/delete',
    contentType: 'application/vnd.spCampaignNegativeKeyword.v3+json',
    listKey: 'campaignNegativeKeywords',
    deleteFilterKey: 'campaignNegativeKeywordIdFilter',
    level: 'CAMPAIGN',
    entity: 'keyword',
  },
  SP_AD_GROUP_TARGET: {
    listPath: '/sp/negativeTargets/list',
    deletePath: '/sp/negativeTargets/delete',
    contentType: 'application/vnd.spNegativeTargetingClause.v3+json',
    listKey: 'negativeTargetingClauses',
    deleteFilterKey: 'negativeTargetIdFilter',
    level: 'AD_GROUP',
    entity: 'target',
  },
  SP_CAMPAIGN_TARGET: {
    listPath: '/sp/campaignNegativeTargets/list',
    deletePath: '/sp/campaignNegativeTargets/delete',
    contentType: 'application/vnd.spCampaignNegativeTargetingClause.v3+json',
    listKey: 'campaignNegativeTargetingClauses',
    deleteFilterKey: 'campaignNegativeTargetIdFilter',
    level: 'CAMPAIGN',
    entity: 'target',
  },
};

/**
 * Matches both spellings of "not found" this API uses: `entityNotFoundError` (camelCase,
 * the `errorType`) and `ENTITY_NOT_FOUND` (the nested `reason`). The optional separator is
 * what covers both — a pattern requiring the underscore silently misses every camelCase
 * one, and a delete of something already gone would then be reported as a failure forever,
 * leaving a row that can never be cleaned up.
 */
const NOT_FOUND_RE = /not[_\s-]?found/i;

/**
 * Flatten one v3 error entry.
 *
 * Verified against a live SP profile — the useful fields are NOT where the top level
 * suggests. An entry looks like:
 *
 *   { index: 0, errors: [{ errorType: 'entityNotFoundError',
 *       errorValue: { entityNotFoundError: { entityId, message, reason, cause } } }] }
 *
 * so the human-readable message and the entity id live two levels down, under a key named
 * after the error type itself. Reading `errors[0].message` (the obvious guess) yields
 * undefined for every error Amazon actually returns.
 */
function readErrorEntry(entry: Record<string, unknown>): {
  code: string; details?: string; entityId?: string; reason?: string;
} {
  const first = Array.isArray(entry['errors'])
    ? ((entry['errors'] as Record<string, unknown>[])[0] ?? {})
    : {};
  const code = String(first['errorType'] ?? entry['code'] ?? 'ERROR');

  // The payload is keyed by the error type; fall back to the sole value if the key differs.
  const errorValue = (first['errorValue'] ?? {}) as Record<string, unknown>;
  const detail = (errorValue[code] ?? Object.values(errorValue)[0] ?? {}) as Record<string, unknown>;

  const str = (v: unknown): string | undefined =>
    v === undefined || v === null || v === '' ? undefined : String(v);

  return {
    code,
    details: str(detail['message']) ?? str(first['message']) ?? str(entry['details']) ?? str(entry['description']),
    entityId: str(detail['entityId']),
    reason: str(detail['reason']),
  };
}

/** Every id field name the four delete responses might use, in preference order. */
const DELETE_ID_KEYS = [
  'negativeKeywordId', 'campaignNegativeKeywordId',
  'negativeTargetId', 'campaignNegativeTargetId',
  'keywordId', 'targetId',
];

/** The declared array key, else the first array-valued property, else empty. */
function pickArray(resp: Record<string, unknown> | null | undefined, key: string): unknown[] {
  if (!resp) return [];
  if (Array.isArray(resp[key])) return resp[key] as unknown[];
  for (const value of Object.values(resp)) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

/** Find the `{ success, error }` object in a v3 mutation response, whatever it is keyed under. */
function findResultWrapper(
  raw: Record<string, unknown> | null | undefined,
): { success: Record<string, unknown>[]; error: Record<string, unknown>[] } | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidates = [raw, ...Object.values(raw)];
  for (const c of candidates) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
    const o = c as Record<string, unknown>;
    if (Array.isArray(o['success']) || Array.isArray(o['error'])) {
      return {
        success: (o['success'] as Record<string, unknown>[]) ?? [],
        error: (o['error'] as Record<string, unknown>[]) ?? [],
      };
    }
  }
  return null;
}

/**
 * Flatten one Amazon negative into our row shape.
 *
 * Negative targets carry their subject inside `expression: [{ type, value }]` while
 * negative keywords carry plain `keywordText` + `matchType`; both land in the same table,
 * so the columns the other kind does not use stay null. A row with no id is dropped — it
 * could never be deleted, so listing it would only offer the user a broken button.
 */
function normalizeNegativeRow(
  item: Record<string, unknown>,
  spec: NegativeResourceSpec,
): AmazonNegativeRow | null {
  const amazonId = DELETE_ID_KEYS.map((k) => item[k]).find((v) => v !== undefined && v !== null && String(v) !== '');
  if (!amazonId) return null;

  const expr = Array.isArray(item['expression']) ? (item['expression'] as Record<string, unknown>[])[0] : null;
  const str = (v: unknown): string | null => (v === undefined || v === null || v === '' ? null : String(v));

  return {
    amazon_id: String(amazonId),
    level: spec.level,
    entity: spec.entity,
    campaign_id: str(item['campaignId']),
    ad_group_id: str(item['adGroupId']),
    keyword_text: str(item['keywordText']),
    match_type: str(item['matchType']),
    expression_type: str(expr?.['type']),
    expression_value: str(expr?.['value']),
    state: str(item['state'])?.toUpperCase() ?? null,
  };
}

/** Marks the one failure a seller can actually do something about. */
export const AMAZON_REAUTH_CODE = 'AMAZON_REAUTH_REQUIRED';

export interface AmazonReauthError extends Error { code?: string; status?: number }

/**
 * One keyword entity as Amazon lists it — every keyword, whether or not it has ever
 * served. The report-derived all_targeting_list only knows keywords that had activity
 * in its 30-day window, so this is what "does this keyword already exist?" reads.
 */
export interface KeywordEntity {
  keywordId: string;
  campaignId: string;
  adGroupId: string;
  keywordText: string;
  matchType: string;
  state: string;
  bid: number | null;
}

/**
 * One Sponsored Products targeting clause as Amazon lists it (POST /sp/targets/list):
 * manual product / category targets and the auto-targeting groups alike. Only the first
 * expression term is kept — every manual product target Bid Bison reads or creates has
 * exactly one (`ASIN_SAME_AS` "B0…").
 */
export interface ProductTargetEntity {
  targetId: string;
  campaignId: string;
  adGroupId: string;
  /** e.g. ASIN_SAME_AS, ASIN_EXPANDED_FROM, ASIN_CATEGORY_SAME_AS, QUERY_HIGH_REL_MATCHES. */
  expressionType: string;
  expressionValue: string;
  resolvedExpressionType: string;
  resolvedExpressionValue: string;
  /** MANUAL or AUTO. */
  targetingType: string;
  state: string;
  bid: number | null;
}

/** A manual SP product target on one ASIN — what a harvested ASIN search term becomes. */
export interface SpAsinTargetItem {
  campaign_id: string;
  ad_group_id: string;
  asin: string;
  bid?: number;
  state?: 'ENABLED' | 'PAUSED';
}

/** An ad-group-level SP negative product target on one ASIN. */
export interface SpNegativeAsinTargetItem {
  campaign_id: string;
  /** Empty = a campaign-level negative (it blocks the ASIN in every ad group of the campaign). */
  ad_group_id?: string | null;
  asin: string;
}

/** SP v3 media types for (negative) targeting clauses — Amazon 415s on any other. */
const SP_TARGETING_CLAUSE_V3 = 'application/vnd.spTargetingClause.v3+json';
const SP_NEGATIVE_TARGETING_CLAUSE_V3 = 'application/vnd.spNegativeTargetingClause.v3+json';
const SP_TARGETS_PAGE_SIZE = 500;
const SP_TARGETS_MAX_PAGES = 1000; // 500/page → up to 500,000 targeting clauses

export function isAmazonReauthError(err: unknown): boolean {
  return (err as AmazonReauthError)?.code === AMAZON_REAUTH_CODE;
}

/**
 * Turns an LWA refresh failure into something worth showing a seller.
 *
 * `invalid_grant` means the authorisation is gone — revoked in Seller Central, or expired —
 * and no retry will fix it. The raw body was reaching the screen verbatim, so a seller
 * opening AI Strategies met 400 characters of Amazon JSON including an error_index blob,
 * which tells them nothing about the one thing they can do: reconnect.
 *
 * Every other status keeps the original text. Those are our problem, not theirs, and
 * flattening them all into one friendly sentence would hide real faults.
 */
function amazonRefreshError(status: number, body: string): Error {
  if (/invalid_grant/i.test(body)) {
    const err = new Error(
      'Your Amazon Advertising connection needs to be re-authorised. ' +
      'Reconnect it from Settings → Amazon accounts to use this feature.',
    ) as AmazonReauthError;
    err.code = AMAZON_REAUTH_CODE;
    err.status = 409;
    return err;
  }
  return new Error(`Advertising token refresh failed: HTTP ${status}: ${body}`);
}

/**
 * v2-style { strategy, adjustments[{ predicate, percentage }] } merged onto the live v3
 * dynamicBidding. Pure, for the tests. A placement the change sets to 0% is SENT as 0: Amazon
 * keeps a placement left out of the list at its old value, so dropping it could never bring a
 * boost back to 0% (verified live on account 192, Nov 2026: 7% stayed 7%). A 0% the change does
 * not touch is left out, as before.
 */
export function mergeDynamicBidding(
  live: { strategy?: string | null; placementBidding?: Array<{ placement: string; percentage: number }> } | null,
  change: { strategy?: string; adjustments?: Array<{ predicate: string; percentage: number }> },
): { strategy: string; placementBidding: Array<{ placement: string; percentage: number }> } {
  const byPlacement = new Map<string, number>();
  for (const pb of live?.placementBidding ?? []) byPlacement.set(pb.placement, Number(pb.percentage));
  const setByChange = new Set<string>();
  for (const a of change.adjustments ?? []) { byPlacement.set(a.predicate, Number(a.percentage)); setByChange.add(a.predicate); }
  return {
    strategy: change.strategy ?? live?.strategy ?? 'LEGACY_FOR_SALES',
    placementBidding: [...byPlacement]
      .filter(([placement, pct]) => pct > 0 || setByChange.has(placement))
      .map(([placement, percentage]) => ({ placement, percentage })),
  };
}

/**
 * SP v3 campaign dates are YYYY-MM-DD. The create path's fallback (and v2-era callers) send
 * YYYYMMDD, which v3 rejects with INVALID_ARGUMENT on startDate. Pure, for the tests.
 */
const SB_TARGET_UPDATE_ACCEPT = 'application/vnd.updatetargetsresponse.v3+json';

/** One SB target in the PUT /sb/targets body (numeric ids, as the spec types them). */
function sbTargetBody(u: { targetId: string | number; adGroupId?: string; campaignId?: string }, change: Record<string, unknown>): Record<string, unknown> {
  return {
    targetId: Number(u.targetId),
    ...(u.adGroupId ? { adGroupId: Number(u.adGroupId) } : {}),
    ...(u.campaignId ? { campaignId: Number(u.campaignId) } : {}),
    ...change,
  };
}

/**
 * The SB target update answer, `{ updateTargetSuccessResults, updateTargetErrorResults }`
 * keyed by `targetRequestIndex`, as one entry per request in order. Pure, for the tests.
 */
export function normalizeSbTargetUpdate(raw: unknown, ids: string[]): AdApiUpdateResponse[] {
  const r = (raw ?? {}) as { updateTargetSuccessResults?: Array<Record<string, unknown>>; updateTargetErrorResults?: Array<Record<string, unknown>> };
  const out: AdApiUpdateResponse[] = ids.map((id) => ({ code: 'UNKNOWN_RESPONSE', targetId: id, details: 'Amazon did not confirm this change.' } as AdApiUpdateResponse));
  for (const s of r.updateTargetSuccessResults ?? []) {
    const i = Number(s['targetRequestIndex']);
    if (i >= 0 && i < ids.length) out[i] = { code: 'SUCCESS', targetId: String(s['targetId'] ?? ids[i]) } as AdApiUpdateResponse;
  }
  for (const e of r.updateTargetErrorResults ?? []) {
    const i = Number(e['targetRequestIndex']);
    const why = String(e['details'] ?? e['message'] ?? e['code'] ?? 'Amazon refused it');
    if (i >= 0 && i < ids.length) out[i] = { code: String(e['code'] ?? 'ERROR'), targetId: ids[i], details: why } as AdApiUpdateResponse;
  }
  return out;
}

export function toV3Date(value: unknown): unknown {
  const v = typeof value === 'string' ? value.trim() : value;
  return typeof v === 'string' && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6)}` : v;
}

/**
 * Amazon's per-item answers carry the entity id on success, but a v3/v4 REFUSAL usually
 * carries only `index` (its place in the request). Without the id the caller cannot match
 * it, and every refusal was logged as "No response from Amazon for this entity" with
 * Amazon's reason lost (account audit, Nov 2026: Dhananjay 20 of 21 AI bid changes, Ravi 78
 * of 79). Fills the id from the request by index; a plain v2 array of the same length as the
 * request is matched by position. Answers that already name their entity are left alone.
 * Pure, for the tests.
 */
export function withIdsByIndex<T>(rows: AdApiUpdateResponse[], batch: T[], idOf: (item: T) => string): AdApiUpdateResponse[] {
  const named = (r: AdApiUpdateResponse) => !!(r.campaignId || r.keywordId || r.targetId || (r as { adId?: string }).adId);
  const byPosition = rows.length === batch.length && rows.every((r) => typeof r.index !== 'number');
  return rows.map((r, i) => {
    if (named(r)) return r;
    const at = typeof r.index === 'number' ? r.index : byPosition ? i : -1;
    const item = at >= 0 && at < batch.length ? batch[at] : undefined;
    return item === undefined ? r : { ...r, campaignId: idOf(item) };
  });
}

export class AmazonAdvertisingClient {
  constructor(
    private readonly dbName: string,
    private readonly marketplaceId: string,
    private readonly profileId?: string,
  ) {}

  /**
   * The lowest bid this marketplace accepts, used only where a caller supplies no bid at
   * all. It used to be a hardcoded 0.02 — a US cent, sent as the bid for a new keyword on
   * every marketplace including the ones where a cent is not a unit of the currency.
   */
  /**
   * The seller's max bid (account_max_bids), applied to every bid this client sends. Copies
   * are returned; a missing bid becomes the default bid first, so that is held too.
   */
  private capBids<T extends { bid?: number }>(
    adType: MaxBidAdType, items: T[],
    idOf?: (item: T) => string | null | undefined,
    campaignOf?: (item: T) => string | null | undefined,
  ): Promise<T[]> {
    return capBidsForAmazon(this.dbName, this.marketplaceId, adType, items, {
      bidOf: (i) => i.bid ?? this.defaultBid,
      withBid: (i, bid) => ({ ...i, bid }),
      idOf, campaignOf,
    });
  }

  /** Same, for an ad group's `defaultBid` (a payload in Amazon's own shape). */
  private async capDefaultBid(adType: MaxBidAdType, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (payload['defaultBid'] == null) return payload;
    const [out] = await capBidsForAmazon(this.dbName, this.marketplaceId, adType, [payload], {
      bidOf: (p) => Number(p['defaultBid']),
      withBid: (p, bid) => ({ ...p, defaultBid: bid }),
    });
    return out;
  }

  private get defaultBid(): number {
    return getBidLimits(this.marketplaceId).minBid ?? 0.02;
  }

  async getCredential(): Promise<AdCredential> {
    const pool = getTenantPool(this.dbName);
    // When profileId is provided, scope the query to that specific profile.
    // COALESCE handles legacy rows where profile_id column is NULL but the value
    // is inside the credential_details JSON (saved before column was populated).
    const sql = this.profileId
      ? `SELECT credential_details FROM user_credentials
         WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?
           AND COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) = ?
         LIMIT 1`
      : `SELECT credential_details FROM user_credentials
         WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?
         LIMIT 1`;
    const params = this.profileId ? [this.marketplaceId, this.profileId] : [this.marketplaceId];
    const [rows] = await pool.query<RowDataPacket[]>(sql, params);
    if (!rows.length) {
      throw new Error('Advertising credential not found. Please connect advertising first.');
    }
    try {
      return JSON.parse(rows[0]['credential_details'] as string) as AdCredential;
    } catch {
      throw new Error('Advertising credential could not be read. Please reconnect advertising.');
    }
  }

  // force=true bypasses the expiry/validity cache and always calls LWA.
  // Used when an API call returns 403 — the stored token may look valid but has
  // been revoked or expired on Amazon's side while the DB expiry is stale.
  private async resolveToken(cred: AdCredential, force = false): Promise<string> {
    const now = Math.floor(Date.now() / 1000);

    // Python Lambda historically stored expiry as 'access_token_exprity' (typo).
    // Fall back to the typo key so already-valid tokens are not needlessly refreshed.
    const rawCred = cred as unknown as Record<string, unknown>;
    const expiry = Number(rawCred['access_token_expiry'] ?? rawCred['access_token_exprity'] ?? 0);

    // LWA tokens always start with 'Atza|' and are 200+ chars.
    // If the stored token is malformed (e.g. a 44-char base64 hash from a corrupted write),
    // force a refresh even when the expiry hasn't passed — otherwise every API call 403s.
    const tokenLooksValid = typeof cred.access_token === 'string'
      && cred.access_token.startsWith('Atza|')
      && cred.access_token.length > 100;

    if (!force && expiry && now < expiry && tokenLooksValid) {
      return cred.access_token;
    }

    if (!tokenLooksValid) {
      logger.warn(`[token] malformed access_token for marketplace=${this.marketplaceId}, forcing refresh via refresh_token`);
    } else if (force) {
      logger.info(`[token] force-refreshing token for marketplace=${this.marketplaceId} (triggered by 403)`);
    } else {
      logger.info(`[token] refreshing expired token for marketplace=${this.marketplaceId}`);
    }

    // Shared LWA exchange (node:https, agent:false, 15 s timeout): see lwa-refresh.util.ts.
    const data = await lwaRefresh(
      { refresh_token: cred.refresh_token, client_id: cred.client_id, client_secret: cred.client_secret },
      { label: 'Advertising token refresh', httpError: amazonRefreshError },
    );
    const newExpiry = now + (data.expires_in ?? 3600);

    const updatedDetails = JSON.stringify({
      ...cred,
      access_token: data.access_token,
      access_token_expiry: newExpiry,
    });
    const pool = getTenantPool(this.dbName);
    // Scope the UPDATE to this specific profile — without a profile filter the old
    // code overwrote ALL profiles for this marketplace with one account's token.
    const updateSql = this.profileId
      ? `UPDATE user_credentials SET credential_details=?, updated_at=?
         WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?
           AND COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) = ?`
      : `UPDATE user_credentials SET credential_details=?, updated_at=?
         WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`;
    const updateParams = this.profileId
      ? [updatedDetails, now, this.marketplaceId, this.profileId]
      : [updatedDetails, now, this.marketplaceId];
    await pool.query(updateSql, updateParams);

    return data.access_token;
  }

  private async headers(cred: AdCredential, contentType = 'application/json', acceptOverride?: string): Promise<Record<string, string>> {
    const raw = await this.resolveToken(cred);
    const token = typeof raw === 'string' ? raw.trim().replace(/^Bearer\s+/i, '') : '';
    if (!token) {
      throw new Error('Advertising access token is empty after refresh. Check user_credentials JSON.');
    }
    // Most v3 vendor types expect Accept == Content-Type. But some endpoints use a PAIRED
    // request/response media type (e.g. SB keyword updates: Content-Type application/json,
    // Accept application/vnd.sbkeywordresponse.v3+json) — acceptOverride sets Accept explicitly.
    const accept = acceptOverride ?? (contentType.includes('vnd.') ? contentType : 'application/json');
    return {
      Authorization: `Bearer ${token}`,
      'Amazon-Advertising-API-ClientId': String(cred.client_id ?? '').trim(),
      'Amazon-Advertising-API-Scope': String(cred.profile_id ?? '').trim(),
      'Content-Type': contentType,
      Accept: accept,
    };
  }

  private baseUrl(region: string): string {
    return AD_API_BASE[region] ?? AD_API_BASE['na']!;
  }

  /**
   * The one way this client talks to Amazon. Keeps the existing behaviour (a 403 refreshes
   * the token once, 207 Multi-Status counts as an answer, errors read
   * "Amazon Ads API <status>: <body>") and adds bounded retries: 429 for every call, 5xx and
   * network errors for reads only (utils/amazon-retry.util.ts). A change that fails with a
   * 5xx or no answer throws an AmazonAdsError marked `ambiguous`: it may have been applied.
   */
  private async send<T>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    o: { query?: Record<string, string>; body?: unknown; contentType?: string; acceptOverride?: string; acceptType?: string; ok207?: boolean; noRetry?: boolean } = {},
  ): Promise<T> {
    const cred = await this.getCredential();
    const url = new URL(path, this.baseUrl(cred.region ?? 'na'));
    if (o.query) for (const [k, v] of Object.entries(o.query)) url.searchParams.set(k, v);
    const hdrs = await this.headers(cred, o.contentType, o.acceptOverride);
    if (o.acceptType) hdrs['Accept'] = o.acceptType;
    const body = o.body === undefined ? undefined : JSON.stringify(o.body);
    let refreshed = false;
    let waited = 0;
    for (let attempt = 1; ; attempt++) {
      let resp: Response;
      try {
        // 120 s cap (undici's own default is 300 s): a hung answer must not hold a worker
        // slot for minutes. A timeout is a "no answer" and goes through retryDecision below,
        // so a change that timed out is still reported as ambiguous, never retried blindly.
        resp = await fetch(url.toString(), {
          method, headers: hdrs, ...(body !== undefined ? { body } : {}),
          signal: AbortSignal.timeout(ADS_REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        const d = noRetryIf(o.noRetry, retryDecision({ method, path: url.pathname, status: null, attempt, waitedMs: waited }));
        if (!d.retry) {
          throw new AmazonAdsError(`Amazon Ads API request failed: ${(err as Error).message}`, null, d.reason === 'ambiguous');
        }
        logger.warn(`ad-client: ${method} ${url.pathname} got no answer (attempt ${attempt}), retrying in ${d.waitMs}ms`);
        waited += d.waitMs;
        await amazonRetryClock.sleep(d.waitMs);
        continue;
      }
      // On 403 the stored token may be revoked/expired on Amazon's side even when our DB
      // expiry looks valid. Force-refresh once and send again: Amazon refused it, nothing ran.
      if (resp.status === 403 && !refreshed) {
        refreshed = true;
        const fresh = (await this.resolveToken(cred, true)).trim().replace(/^Bearer\s+/i, '');
        hdrs['Authorization'] = `Bearer ${fresh}`;
        attempt--;
        continue;
      }
      if (resp.ok || (o.ok207 && resp.status === 207)) {
        // An empty 2xx body (Amazon applied the change and said nothing) is an answer,
        // not a parse failure.
        let text: string;
        try {
          text = await resp.text();
        } catch (err) {
          // The timeout also covers reading the body. Amazon answered 2xx, so a change may
          // already be applied: report it as ambiguous (never retried), not as failed.
          throw new AmazonAdsError(`Amazon Ads API answered ${resp.status} but the body could not be read: ${(err as Error).message}`, resp.status, method !== 'GET');
        }
        return (text.trim() ? JSON.parse(text) : {}) as T;
      }
      const d = noRetryIf(o.noRetry, retryDecision({ method, path: url.pathname, status: resp.status, attempt, retryAfter: resp.headers.get('retry-after'), waitedMs: waited }));
      if (!d.retry) {
        const text = await resp.text().catch((err: unknown) => `(body unreadable: ${(err as Error).message})`);
        throw new AmazonAdsError(`Amazon Ads API ${resp.status}: ${text}`, resp.status, d.reason === 'ambiguous');
      }
      logger.warn(`ad-client: ${method} ${url.pathname} answered ${resp.status} (attempt ${attempt}, ${d.reason}), retrying in ${d.waitMs}ms`);
      waited += d.waitMs;
      await amazonRetryClock.sleep(d.waitMs);
    }
  }

  async get<T = unknown>(path: string, queryParams?: Record<string, string>, acceptType?: string): Promise<T> {
    return this.send<T>('GET', path, { query: queryParams, acceptType });
  }

  async post<T = unknown>(path: string, body: unknown, contentType?: string, acceptOverride?: string): Promise<T> {
    // v3 create endpoints return 207 Multi-Status on partial success: that is still "ok".
    return this.send<T>('POST', path, { body, contentType, acceptOverride, ok207: true });
  }

  async put<T = unknown>(path: string, body: unknown, contentType?: string, acceptOverride?: string): Promise<T> {
    return this.send<T>('PUT', path, { body, contentType, acceptOverride, ok207: true });
  }

  async del<T = unknown>(path: string, acceptType?: string): Promise<T> {
    return this.send<T>('DELETE', path, { acceptType });
  }

  // ── Mutation helpers ────────────────────────────────────────────────────────

  // ── Shared response normalizer ──────────────────────────────────────────────
  // Handles v2 array format [{ code, campaignId }] and
  // v3 wrapped formats { campaigns/keywords/targets: { success: [], error: [] } }
  private normalizeUpdateResponse(raw: unknown): AdApiUpdateResponse[] {
    // Plain arrays (SB/SD v2-style answers) put the reason under `description` (or `message`),
    // which no reader looked at: SB refusals were logged as a bare "INVALID_ARGUMENT".
    if (Array.isArray(raw)) {
      return (raw as Array<AdApiUpdateResponse & { description?: string; message?: string }>).map((r) =>
        r && typeof r === 'object' && !r.details && (r.description || r.message)
          ? { ...r, details: String(r.description ?? r.message) }
          : r);
    }
    const w = raw as any;
    // Pick whichever v3 wrapper key is present. SP auto/product targets return a
    // `targetingClauses` wrapper (not `targets`) — include it or applied bids look failed.
    const wrapper = w?.campaigns ?? w?.keywords ?? w?.targets ?? w?.targetingClauses ?? w?.productAds ?? w?.ads;
    if (wrapper) {
      const out: AdApiUpdateResponse[] = [];
      // `adId` is read FIRST: a product-ad entry carries campaignId too, so any
      // other order puts the campaign id where the caller looks for the ad id and
      // every entity then logs as failed. No other wrapper carries adId, so this
      // is inert for keywords/targets/campaigns.
      for (const s of wrapper.success ?? []) {
        out.push({
          code: 'SUCCESS',
          campaignId: s.adId ?? s.campaignId ?? s.keywordId ?? s.targetId,
          ...(typeof s.index === 'number' && { index: s.index }),
          ...(s.adId && { adId: s.adId }),
          // Kept in its own field as well as the coalesced one: create callers look up
          // keywordId to write the new keyword locally, and would otherwise find it only
          // under campaignId. Purely additive for every existing reader.
          ...(s.keywordId && { keywordId: String(s.keywordId) }),
        } as AdApiUpdateResponse);
      }
      for (const e of wrapper.error ?? []) {
        // v4 nests the real reason in errors[]; the v3 shapes put it at the top level.
        // Reading the nested one only as a fallback keeps every existing caller's
        // message identical while giving v4 a message instead of a bare 'ERROR'.
        const nested = Array.isArray(e.errors) ? e.errors[0] : null;
        out.push({
          code: e.code || nested?.errorType || 'ERROR',
          // SP v3 puts the words under errorValue.<kind>.message; without it the page only
          // showed the bare code ("entityNotFoundError").
          details: e.details ?? nested?.message
            ?? Object.values((nested?.errorValue ?? {}) as Record<string, any>).map((v) => v?.message).find(Boolean),
          campaignId: e.adId ?? e.campaignId ?? e.keywordId ?? e.targetId,
          ...(typeof e.index === 'number' && { index: e.index }),
          ...(e.adId && { adId: e.adId }),
        });
      }
      return out;
    }
    return [];
  }

  async updateCampaign(payload: CampaignUpdatePayload): Promise<AdApiUpdateResponse[]> {
    // SP v3 — replaces deprecated PUT /v2/sp/campaigns
    const raw = await this.put(
      '/sp/campaigns',
      { campaigns: [await this.toV3Campaign(payload)] },
      'application/vnd.spCampaign.v3+json',
    );
    return this.normalizeUpdateResponse(raw);
  }

  // SP bulk update — v3 wraps all payloads in one request
  async bulkUpdateSPCampaigns(payloads: CampaignUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const campaigns = await Promise.all(payloads.map((p) => this.toV3Campaign(p)));
    const raw = await this.put('/sp/campaigns', { campaigns }, 'application/vnd.spCampaign.v3+json');
    return this.normalizeUpdateResponse(raw);
  }

  /**
   * One SP campaign update in v3 shape.
   *
   * v3 has no `bidding`: it is `dynamicBidding { strategy, placementBidding[] }`, with
   * placements named `placement` (v2 said `predicate`), and the placement list REPLACES the
   * live one. Sending the v2 shape (as this did) changed nothing, so the bid strategy and
   * placement boosts could not be edited. A partial change is merged with the live values,
   * so raising top of search does not wipe the product-page boost.
   */
  private async toV3Campaign(p: CampaignUpdatePayload): Promise<Record<string, unknown>> {
    const v3: Record<string, unknown> = { campaignId: p.campaignId };
    if (p.state)       v3['state']       = p.state;
    if (p.name)        v3['name']        = p.name;
    if (p.budget)      v3['budget']      = p.budget;
    if (p.endDate)     v3['endDate']     = p.endDate;
    if (p.portfolioId) v3['portfolioId'] = p.portfolioId;
    // null takes the campaign out of its portfolio (the v3 field is nullable).
    if (p.portfolioId === null) v3['portfolioId'] = null;
    if (p.offAmazonSettings) v3['offAmazonSettings'] = p.offAmazonSettings;
    if (p.bidding && (p.bidding.strategy || p.bidding.adjustments?.length)) {
      // Always from the live values, and no fallback: guessing them could wipe a boost.
      v3['dynamicBidding'] = mergeDynamicBidding(await this.getCampaignBidding(p.campaignId), p.bidding);
    }
    return v3;
  }

  // SB (Sponsored Brands) campaigns are on the v4 API. Verified live: the old
  // PUT /sb/campaigns (application/json) returns 406; PUT /sb/v4/campaigns with
  // application/vnd.sbcampaignresource.v4+json and a {campaigns:[...]} body works
  // (207 with a {campaigns:{success,error}} wrapper that normalizeUpdateResponse handles).
  async bulkUpdateSBCampaigns(payloads: CampaignUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const campaigns = payloads.map(p => {
      const v4: Record<string, unknown> = { campaignId: p.campaignId };
      if (p.state)            v4.state   = p.state;
      if ((p as any).name)    v4.name    = (p as any).name;
      // SB v4 takes the budget as a plain number. The SP-style { budgetType, budget } object is
      // refused with 400 "Start of structure or map found where not expected" (verified live on
      // 192, Dec 2026), so SB budget edits, undo and the monthly budget pacer never landed.
      if (p.budget)           v4.budget  = typeof p.budget === 'number' ? p.budget : Number(p.budget.budget);
      if (p.portfolioId !== undefined) v4.portfolioId = p.portfolioId;
      // SB v4 takes the end date as YYYY-MM-DD; it used to be dropped, so a bulk end-date
      // change sent { campaignId } alone and was reported as done.
      if (p.endDate)          v4.endDate = toV3Date(p.endDate);
      return v4;
    });
    const raw = await this.put('/sb/v4/campaigns', { campaigns }, 'application/vnd.sbcampaignresource.v4+json');
    return this.normalizeUpdateResponse(raw);
  }

  /**
   * SD campaigns: PUT /sd/campaigns with the SD shape (sponsored-display 3.0 spec): numeric
   * campaignId, lower-case state, budget as a plain number, YYYYMMDD dates. The SP-style body
   * this used to send was refused ("Unrecognized state: PAUSED", 422 for the budget object,
   * verified live), so SD pause/enable and budget changes never reached Amazon.
   */
  async bulkUpdateSDCampaigns(payloads: CampaignUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const raw = await this.put('/sd/campaigns', payloads.map(toSdCampaignUpdate), 'application/json');
    return this.normalizeUpdateResponse(raw);
  }

  /**
   * Sponsored TV campaigns: PUT /st/campaigns (vnd.stCampaign.v1). `/tv/campaigns` is not an
   * Ads API route. An end date needs the start date with it, so that is read first.
   */
  async bulkUpdateTVCampaigns(payloads: CampaignUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const ct = 'application/vnd.stCampaign.v1+json';
    const needStart = payloads.filter((p) => p.endDate).map((p) => String(p.campaignId));
    const starts = new Map<string, string>();
    if (needStart.length) {
      const live = await this.post<{ campaigns?: Array<{ campaignId?: string; startDate?: string }> }>('/st/campaigns/list', { campaignIdFilter: { include: needStart } }, ct).catch(() => null);
      for (const c of live?.campaigns ?? []) if (c.campaignId && c.startDate) starts.set(String(c.campaignId), c.startDate);
    }
    const campaigns = payloads.map((p) => toStCampaignUpdate(p, starts.get(String(p.campaignId))));
    const raw = await this.put('/st/campaigns', { campaigns }, ct);
    return this.normalizeUpdateResponse(raw);
  }

  async pauseCampaign(campaignId: string): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({ campaignId, state: 'PAUSED' });
  }

  async enableCampaign(campaignId: string): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({ campaignId, state: 'ENABLED' });
  }

  async updateKeywordBid(input: KeywordBidUpdatePayload): Promise<AdApiUpdateResponse[]> {
    const [payload] = await this.capBids('SP', [input]);
    const raw = await this.put('/sp/keywords', { keywords: [{ keywordId: payload.keywordId, bid: payload.bid }] }, 'application/vnd.spKeyword.v3+json');
    return this.normalizeUpdateResponse(raw);
  }

  async updateTargetBid(input: TargetBidUpdatePayload): Promise<AdApiUpdateResponse[]> {
    const [payload] = await this.capBids('SP', [input]);
    // SP targets use the targetingClauses body + spTargetingClause.v3 media type
    // (plain spTarget.v3 → 415; body key `targets` → 400).
    const raw = await this.put('/sp/targets', { targetingClauses: [{ targetId: payload.targetId, bid: payload.bid }] }, 'application/vnd.spTargetingClause.v3+json');
    return this.normalizeUpdateResponse(raw);
  }

  async updateCampaignBudget(campaignId: string, budget: number, budgetType = 'DAILY'): Promise<AdApiUpdateResponse[]> {
    return this.updateCampaign({
      campaignId,
      budget: { budgetType, budget },
    });
  }

  // ── Wave 8: Campaign / Ad-group creation & bulk mutation ───────────────────

  async createCampaign(payload: Record<string, unknown>): Promise<unknown> {
    // SP v3 API — budget is nested, no campaignType field
    const v3: Record<string, unknown> = {
      name:          payload['name'],
      state:         payload['state'],
      targetingType: payload['targetingType'],
      startDate:     toV3Date(payload['startDate']),
      budget: {
        budgetType: payload['budgetType'] ?? 'DAILY',
        budget:     payload['budget'],
      },
    };
    if (payload['endDate'])    v3['endDate']    = toV3Date(payload['endDate']);
    if (payload['portfolioId']) v3['portfolioId'] = payload['portfolioId'];
    // v3 takes `dynamicBidding { strategy, placementBidding }`; the v2 `bidding` sent here before
    // was ignored, so a campaign was created with Amazon's default strategy whatever was chosen
    // (Sleep Mate, Nov 2026: "down only, all placements 0%" set by hand in the console).
    const bidding = payload['bidding'] as { strategy?: string; adjustments?: Array<{ predicate: string; percentage: number }> } | undefined;
    if (bidding && (bidding.strategy || bidding.adjustments?.length)) v3['dynamicBidding'] = mergeDynamicBidding(null, bidding);
    if (payload['offAmazonSettings']) v3['offAmazonSettings'] = payload['offAmazonSettings'];
    return this.post<unknown>('/sp/campaigns', { campaigns: [v3] }, 'application/vnd.spcampaign.v3+json');
  }

  /**
   * Sponsored Brands campaign creation — v4.
   *
   * The old POST /sb/campaigns (bare array, application/json) is the same dead v3 route
   * that PUT /sb/campaigns turned out to be: SB moved wholesale to /sb/v4 with the
   * sbcampaignresource media type, which is what bulkUpdateSBCampaigns and the
   * /sb/v4/campaigns/list call in campaign-sync already use.
   *
   * Note what is NOT here: headline, logo, ASINs, landing page. In v4 none of those are
   * campaign properties — they live on the AD (see createSBAds), so an SB launch is a
   * three-step campaign → ad group → ad sequence, not one call.
   */
  async createSBCampaign(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    const raw = await this.post<unknown>(
      '/sb/v4/campaigns', { campaigns: [payload] }, AmazonAdvertisingClient.SB_CAMPAIGN_V4,
    );
    return this.normalizeCreateResponse(raw, 'campaigns', 1);
  }

  async createSDCampaign(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    return this.post<AdApiUpdateResponse[]>('/sd/campaigns', [payload]);
  }

  async createSBAdGroup(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    const raw = await this.post<unknown>(
      '/sb/v4/adGroups', { adGroups: [payload] }, AmazonAdvertisingClient.SB_AD_GROUP_V4,
    );
    return this.normalizeCreateResponse(raw, 'adGroups', 1);
  }

  async createSDAdGroup(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    return this.post<AdApiUpdateResponse[]>('/sd/adGroups', [payload]);
  }

  // ── Sponsored Brands ads (the creative layer) ───────────────────────────────
  // Everything a shopper actually sees — ad format, headline, brand logo, the ASINs and
  // the landing page — is a property of the SB *ad*, not of the campaign or the ad group.
  // Nothing in this codebase touched /sb/v4/ads before, so SB creative was neither sent on
  // create nor read back on sync.

  /**
   * Create SB ads.
   *
   * VERIFIED LIVE: creation is per ad FORMAT — there is no generic create endpoint.
   *   POST /sb/v4/ads                     -> 403 AWS SigV4 fallthrough (not an Ads route)
   *   POST /sb/v4/ads/productCollection   -> 400 "Ad list cannot be empty" (route is real)
   *   ...storeSpotlight / video / brandVideo likewise
   * Updates are the opposite way round: PUT /sb/v4/ads is the real one and the
   * format-specific PUTs do not exist. Hence createSBAds routes and updateSBAds does not.
   *
   * The format therefore lives in the PATH, so `adFormat` is stripped from each body -
   * it is not a field on the resource (the read shape reports the format as
   * `creative.type`, never as a top-level adFormat).
   *
   * Ads are grouped by format, each group posted to its own endpoint, and results written
   * back at the caller's original indexes so the returned array stays aligned with the
   * input regardless of how the batching fell out.
   */
  async createSBAds(ads: Record<string, unknown>[]): Promise<AdApiUpdateResponse[]> {
    if (!ads.length) return [];

    const out: AdApiUpdateResponse[] = new Array(ads.length);
    const byFormat = new Map<string, number[]>();
    ads.forEach((ad, i) => {
      const format = String(ad['adFormat'] ?? 'PRODUCT_COLLECTION').toUpperCase();
      const bucket = byFormat.get(format);
      if (bucket) bucket.push(i); else byFormat.set(format, [i]);
    });

    for (const [format, indexes] of byFormat) {
      const path = AmazonAdvertisingClient.SB_AD_CREATE_PATHS[format];
      if (!path) {
        for (const i of indexes) {
          out[i] = {
            code: 'UNSUPPORTED_AD_FORMAT',
            details: `Sponsored Brands has no create endpoint for ad format '${format}'. `
              + `Supported: ${Object.keys(AmazonAdvertisingClient.SB_AD_CREATE_PATHS).join(', ')}.`,
          };
        }
        continue;
      }

      for (let offset = 0; offset < indexes.length; offset += BULK_UPDATE_CHUNK) {
        const slice = indexes.slice(offset, offset + BULK_UPDATE_CHUNK);
        // The endpoint already states the format; sending it again risks a 400 on an
        // unexpected property.
        const batch = slice.map(i => {
          const { adFormat: _ignored, ...rest } = ads[i]!;
          return rest;
        });
        try {
          const raw = await this.post<unknown>(path, { ads: batch }, AmazonAdvertisingClient.SB_AD_V4);
          const results = this.normalizeCreateResponse(raw, 'ads', batch.length);
          slice.forEach((original, j) => { out[original] = results[j]!; });
        } catch (err) {
          // Isolate the failure to this format/batch so the other formats still apply,
          // mirroring runChunkedUpdate's per-batch error containment.
          const reason = err instanceof Error ? err.message : String(err);
          logger.warn(`ad-client: createSBAds ${path} (${batch.length} ads) failed: ${reason}`);
          for (const i of slice) out[i] = { code: 'ERROR', details: reason };
        }
      }
    }
    return out;
  }

  /**
   * Create Sponsored Brands keywords.
   *
   * SB keywords are a different resource from SP keywords: POST /sp/keywords with an SB
   * campaign id is rejected, so campaign creation must route SB targeting here. Uses the
   * same PAIRED media type as the SB keyword bid update above (plain application/json in,
   * sbkeywordresponse.v3 Accept out) — the one combination verified to work on /sb/keywords.
   */
  async createSBKeywords(input: CreateKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    if (!input.length) return [];
    const keywords = await this.capBids('SB', input, undefined, (k) => String(k.campaign_id));
    return this.runChunkedUpdate(keywords, k => String(k.keyword_text), async (batch) => {
      const body = batch.map(k => ({
        campaignId:  String(k.campaign_id),
        adGroupId:   String(k.ad_group_id),
        keywordText: k.keyword_text,
        // /sb/keywords takes lower-case match types ("EXACT" was refused: "Keyword was
        // specified without a valid match type", verified live).
        // No `state`: the create refuses it ("The noted field is not allowed"); new SB
        // keywords start enabled.
        matchType:   String(k.match_type ?? 'exact').toLowerCase(),
        bid:         k.bid ?? this.defaultBid,
      }));
      return this.normalizeUpdateResponse(
        await this.post('/sb/keywords', body, 'application/json', AmazonAdvertisingClient.SB_KW_ACCEPT));
    });
  }

  /** Update SB ads in place (name/state, and the creative + landing page). */
  async updateSBAds(ads: Record<string, unknown>[]): Promise<AdApiUpdateResponse[]> {
    if (!ads.length) return [];
    return this.runChunkedUpdate(ads, a => String(a['adId'] ?? ''), async (batch) =>
      this.normalizeUpdateResponse(
        await this.put('/sb/v4/ads', { ads: batch }, AmazonAdvertisingClient.SB_AD_V4)));
  }

  /**
   * Page through every SB ad on this profile, optionally narrowed to specific campaigns.
   *
   * Returns the raw Amazon ad objects — the caller decides how to map them, since the
   * creative sub-object differs by adFormat (a VIDEO ad has videoAssetIds where a
   * PRODUCT_COLLECTION ad has asins + brandLogo).
   */
  async listSbAds(campaignIds?: string[]): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    const PAGE = 100;
    let nextToken: string | undefined;
    let page = 0;
    do {
      const body: Record<string, unknown> = {
        maxResults: PAGE,
        stateFilter: { include: ['ENABLED', 'PAUSED', 'ARCHIVED'] },
      };
      if (campaignIds?.length) body['campaignIdFilter'] = { include: campaignIds.map(String) };
      if (nextToken) body['nextToken'] = nextToken;

      const resp = await this.post<{ ads?: Record<string, unknown>[]; nextToken?: string }>(
        '/sb/v4/ads/list', body, AmazonAdvertisingClient.SB_AD_V4,
      );
      const items = resp?.ads ?? [];
      out.push(...items);
      nextToken = resp?.nextToken;
      page++;
      if (!nextToken || items.length === 0) break;
    } while (page < SB_ADS_MAX_PAGES);
    return out;
  }

  /**
   * Sponsored TV campaign. The old `/tv/campaigns` is not an Ads API route (403 SigV4
   * fallthrough); the API is `/st/*` with vnd.st*.v1 media types. The response is the v3
   * shape `{ campaigns: { success: [{ campaignId, index }], error } }`.
   */
  async createTVCampaign(payload: Record<string, unknown>): Promise<unknown> {
    return this.post<unknown>('/st/campaigns', { campaigns: [payload] }, 'application/vnd.stCampaign.v1+json');
  }

  async createTVAdGroup(payload: Record<string, unknown>): Promise<unknown> {
    return this.post<unknown>('/st/adGroups', { adGroups: [payload] }, 'application/vnd.stAdGroup.v1+json');
  }

  async createSPAdGroup(payload: Record<string, unknown>): Promise<unknown> {
    return this.post<unknown>('/sp/adGroups', { adGroups: [await this.capDefaultBid('SP', payload)] }, 'application/vnd.spadgroup.v3+json');
  }

  async updateAdGroup(payload: Record<string, unknown>): Promise<AdApiUpdateResponse[]> {
    return this.put<AdApiUpdateResponse[]>('/v2/sp/adGroups', [await this.capDefaultBid('SP', payload)]);
  }

  // ── Keyword mutation ────────────────────────────────────────────────────────

  /**
   * Normalize a v3 CREATE response into an array aligned to the REQUEST order.
   *
   * v3 returns `{ <wrapper>: { success: [{index, ...}], error: [{index, errors:[...]}] } }`.
   * Callers match results to their input by position, so we place each entry at its reported
   * `index` rather than concatenating success-then-error (which would misalign them).
   * An unparseable shape is reported as a failure, never a silent success.
   */
  private normalizeCreateResponse(raw: unknown, wrapperKey: string, count: number): AdApiUpdateResponse[] {
    // Legacy/flat array response — already index-aligned.
    if (Array.isArray(raw)) return raw as AdApiUpdateResponse[];

    const wrapper = (raw as any)?.[wrapperKey];
    const out: AdApiUpdateResponse[] = new Array(count).fill(null).map(() => ({
      code: 'UNKNOWN_RESPONSE',
      details: 'Amazon returned an unrecognized response; creation could not be confirmed.',
    } as AdApiUpdateResponse));
    if (!wrapper) {
      logger.warn(`ad-client: unrecognized create response for '${wrapperKey}': ${JSON.stringify(raw)?.slice(0, 800)}`);
      return out;
    }
    if ((wrapper.error ?? []).length) {
      // The full body, once, at the point of failure — the per-entry `details` below is
      // condensed for the UI, and a create rejection is exactly when the whole thing matters.
      logger.warn(`ad-client: create rejected for '${wrapperKey}': ${JSON.stringify(wrapper.error)?.slice(0, 1200)}`);
    }

    for (const s of wrapper.success ?? []) {
      const i = Number(s?.index ?? -1);
      // Each id gets its OWN field: an SB ad response carries campaignId, adGroupId AND adId
      // at once, so folding them into one field would let the campaign id shadow the ad id
      // and every lookup would read the wrong entity. keywordId keeps its historical
      // adGroupId fallback so existing keyword/ad-group callers are unaffected.
      const entry = {
        code: 'SUCCESS',
        // `negativeKeywordId` is what the negative-keyword create actually returns —
        // verified live: {"negativeKeywords":{"success":[{"index":0,"negativeKeywordId":"..."}]}}.
        // Reading only `keywordId` meant every negative was created and its id thrown away,
        // so it could not be written locally and stayed invisible in Manage negatives until
        // the next daily sync — long enough that one added by mistake could not be undone.
        // The negative-target spellings are here for the same reason, ahead of any caller.
        keywordId: s?.keywordId ?? s?.negativeKeywordId ?? s?.campaignNegativeKeywordId
          ?? s?.negativeTargetId ?? s?.campaignNegativeTargetingClauseId ?? s?.adGroupId,
        ...(s?.campaignId !== undefined && { campaignId: String(s.campaignId) }),
        ...(s?.adGroupId  !== undefined && { adGroupId:  String(s.adGroupId) }),
        // (Negative) targeting-clause creates return the new id as `targetId`.
        ...(s?.targetId   !== undefined && { targetId:   String(s.targetId) }),
        ...(s?.adId       !== undefined && { adId:       String(s.adId) }),
      } as AdApiUpdateResponse;
      if (i >= 0 && i < count) out[i] = entry; else out.push(entry);
    }
    for (const e of wrapper.error ?? []) {
      const i = Number(e?.index ?? -1);
      // v3 nests per-item problems in errors[]; fall back to top-level code/details.
      const first = Array.isArray(e?.errors) ? e.errors[0] : null;
      const code = first?.errorType ?? e?.code ?? 'ERROR';
      // Last resort: serialize the whole entry. A bare code like INVALID_ARGUMENT with no
      // message is unactionable — it says a field is wrong without saying which — and
      // Amazon does not use a consistent key for the reason across SB/SP resources. Keeping
      // the raw entry means the reason always reaches the caller, whatever it is called.
      const details = first?.message ?? e?.details ?? e?.description
        ?? (Object.keys(e ?? {}).length ? JSON.stringify(e) : undefined);
      const entry = { code, details } as AdApiUpdateResponse;
      if (i >= 0 && i < count) out[i] = entry; else out.push(entry);
    }
    return out;
  }

  async createKeywords(input: CreateKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    const keywords = await this.capBids('SP', input);
    // SP v3 — replaces deprecated POST /v2/sp/keywords (now 404 "Method Not Found")
    const body = keywords.map(k => ({
      campaignId:  String(k.campaign_id),
      adGroupId:   String(k.ad_group_id),
      keywordText: k.keyword_text,
      matchType:   k.match_type,
      bid:         k.bid ?? this.defaultBid,
      state:       k.state ?? 'ENABLED',
    }));
    const raw = await this.post<unknown>(
      '/sp/keywords', { keywords: body }, 'application/vnd.spKeyword.v3+json',
    );
    return this.normalizeCreateResponse(raw, 'keywords', body.length);
  }

  /**
   * Create Sponsored Products negative keywords.
   *
   * An item WITH an ad_group_id is an ad-group negative (POST /sp/negativeKeywords); an item
   * without one is a campaign negative (POST /sp/campaignNegativeKeywords). The rule worker
   * negates per campaign and never has an ad group, and used to be sent to the ad-group
   * resource with adGroupId "undefined" — which Amazon rejects, so every rule-driven negative
   * keyword silently failed. Results come back in request order across both resources.
   */
  async createNegativeKeywords(negKeywords: CreateNegativeKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    if (!negKeywords.length) return [];
    const hasAdGroup = (k: CreateNegativeKeywordItem) =>
      k.ad_group_id !== undefined && k.ad_group_id !== null && String(k.ad_group_id).trim() !== '';
    const adGroupIdx  = negKeywords.map((k, i) => (hasAdGroup(k) ? i : -1)).filter(i => i >= 0);
    const campaignIdx = negKeywords.map((k, i) => (hasAdGroup(k) ? -1 : i)).filter(i => i >= 0);

    const results: AdApiUpdateResponse[] = new Array(negKeywords.length);

    if (adGroupIdx.length) {
      // SP v3 — replaces deprecated POST /v2/sp/negativeKeywords
      const body = adGroupIdx.map(i => {
        const k = negKeywords[i]!;
        return {
          campaignId:  String(k.campaign_id),
          adGroupId:   String(k.ad_group_id),
          keywordText: k.keyword_text,
          matchType:   k.match_type ?? 'NEGATIVE_EXACT',
          state:       'ENABLED',
        };
      });
      const raw = await this.post<unknown>(
        '/sp/negativeKeywords', { negativeKeywords: body }, 'application/vnd.spNegativeKeyword.v3+json',
      );
      this.normalizeCreateResponse(raw, 'negativeKeywords', body.length)
        .forEach((r, j) => { results[adGroupIdx[j]!] = r; });
    }

    if (campaignIdx.length) {
      const body = campaignIdx.map(i => {
        const k = negKeywords[i]!;
        return {
          campaignId:  String(k.campaign_id),
          keywordText: k.keyword_text,
          matchType:   k.match_type ?? 'NEGATIVE_EXACT',
          state:       'ENABLED',
        };
      });
      const raw = await this.post<unknown>(
        '/sp/campaignNegativeKeywords',
        { campaignNegativeKeywords: body },
        'application/vnd.spCampaignNegativeKeyword.v3+json',
      );
      this.normalizeCreateResponse(raw, 'campaignNegativeKeywords', body.length)
        .forEach((r, j) => { results[campaignIdx[j]!] = r; });
    }

    return results;
  }

  /**
   * Create Sponsored Brands negative keywords.
   *
   * A different resource from SP negatives: POST /sb/negativeKeywords, a flat array body,
   * camelCase match types (negativeExact / negativePhrase) and both campaignId AND adGroupId
   * required. Uses the same paired media types as createSBKeywords above (application/json
   * in, sbkeywordresponse.v3 out), which is the combination Amazon documents for this path
   * and the one already verified on /sb/keywords. At most 100 per request, which
   * runChunkedUpdate enforces.
   */
  async createSBNegativeKeywords(negKeywords: CreateNegativeKeywordItem[]): Promise<AdApiUpdateResponse[]> {
    if (!negKeywords.length) return [];
    return this.runChunkedUpdate(negKeywords, k => String(k.keyword_text), async (batch) => {
      const body = batch.map(k => ({
        campaignId:  String(k.campaign_id),
        adGroupId:   String(k.ad_group_id),
        keywordText: k.keyword_text,
        matchType:   k.match_type === 'NEGATIVE_PHRASE' ? 'negativePhrase' : 'negativeExact',
      }));
      return this.normalizeUpdateResponse(
        await this.post('/sb/negativeKeywords', body, 'application/json', AmazonAdvertisingClient.SB_KW_ACCEPT));
    });
  }

  // ── Negative keywords / targets: list & delete ──────────────────────────────

  /**
   * List every negative of one resource kind, paginated.
   *
   * `stateFilter` is deliberately NOT sent. The four resources do not accept the same
   * state enum (campaign negatives have no PAUSED), and an unsupported filter value is a
   * 400 on an endpoint we otherwise have no reason to fail on. Archived rows are cheap to
   * drop after the fact, so the caller filters instead.
   *
   * The response key is read from the spec but falls back to "the first array-valued
   * property", so a spec whose key name is wrong degrades to still-working rather than to
   * silently returning nothing.
   */
  async listNegatives(resource: NegativeResourceKey): Promise<AmazonNegativeRow[]> {
    const spec = NEGATIVE_RESOURCE_SPECS[resource];
    const all: AmazonNegativeRow[] = [];
    let nextToken: string | undefined;
    let page = 0;

    do {
      const body: Record<string, unknown> = { maxResults: NEGATIVE_PAGE_SIZE };
      if (nextToken) body['nextToken'] = nextToken;

      const resp = await this.post<Record<string, unknown>>(spec.listPath, body, spec.contentType);
      const items = pickArray(resp, spec.listKey);
      for (const item of items) {
        const row = normalizeNegativeRow(item as Record<string, unknown>, spec);
        if (row) all.push(row);
      }

      nextToken = typeof resp?.['nextToken'] === 'string' ? (resp['nextToken'] as string) : undefined;
      page++;
      if (items.length === 0) break;
    } while (nextToken && page < NEGATIVE_MAX_PAGES);

    if (nextToken) {
      logger.warn(
        `ad-client: listNegatives(${resource}) hit MAX_PAGES=${NEGATIVE_MAX_PAGES} with a nextToken ` +
        `still pending, returning ${all.length} rows, possibly truncated`,
      );
    }
    return all;
  }

  /**
   * Delete negatives on Amazon, in batches of BULK_UPDATE_CHUNK.
   *
   * Returns one outcome per requested id rather than a positional array: the delete
   * endpoints take a *filter* (a set of ids), so lining results back up by position is
   * fragile, and the caller has exactly one question per id — "is it gone on Amazon?".
   *
   * ENTITY_NOT_FOUND counts as `ok`. The entity is not on Amazon, which is the state the
   * caller asked for; treating it as a failure would strand a row in our DB forever,
   * un-deletable because the delete keeps "failing".
   *
   * A batch that throws marks only that batch's ids failed — the remaining batches still run.
   */
  async deleteNegatives(
    resource: NegativeResourceKey,
    ids: string[],
  ): Promise<Map<string, NegativeDeleteOutcome>> {
    const spec = NEGATIVE_RESOURCE_SPECS[resource];
    const out = new Map<string, NegativeDeleteOutcome>();

    for (let i = 0; i < ids.length; i += BULK_UPDATE_CHUNK) {
      const batch = ids.slice(i, i + BULK_UPDATE_CHUNK);
      try {
        const raw = await this.post<Record<string, unknown>>(
          spec.deletePath,
          { [spec.deleteFilterKey]: { include: batch } },
          spec.contentType,
        );
        for (const [id, outcome] of this.readDeleteOutcomes(raw, batch)) out.set(id, outcome);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.warn(
          `ad-client: deleteNegatives(${resource}) batch ${Math.floor(i / BULK_UPDATE_CHUNK)} ` +
          `(${batch.length} ids) failed: ${reason}`,
        );
        for (const id of batch) out.set(id, { ok: false, code: 'ERROR', details: reason });
      }
    }
    return out;
  }

  /**
   * List the live Sponsored Brands negative keywords.
   *
   * SB has one negative resource (ad-group level, keywords only) and it is NOT the SP v3
   * shape: a paged GET by startIndex/count that returns a bare array, like listAllSbKeywords.
   * Only `enabled` is asked for — an archived SB negative is permanent and inert, so there is
   * nothing a seller could do with it.
   */
  async listSbNegativeKeywords(): Promise<AmazonNegativeRow[]> {
    const all: AmazonNegativeRow[] = [];
    const PAGE = 100;
    let startIndex = 0;
    let pageNum = 0;

    while (pageNum < SB_KEYWORDS_MAX_PAGES) {
      const resp = await this.get<Array<Record<string, unknown>>>(
        `/sb/negativeKeywords?startIndex=${startIndex}&count=${PAGE}&stateFilter=enabled`,
        undefined,
        'application/vnd.sbnegativekeyword.v3.2+json',
      );
      const page = Array.isArray(resp) ? resp : [];
      for (const kw of page) {
        const id = kw['keywordId'];
        if (id === undefined || id === null || String(id) === '') continue;
        const mt = String(kw['matchType'] ?? '').toLowerCase();
        all.push({
          amazon_id: String(id),
          level: 'AD_GROUP',
          entity: 'keyword',
          campaign_id: kw['campaignId'] != null ? String(kw['campaignId']) : null,
          ad_group_id: kw['adGroupId'] != null ? String(kw['adGroupId']) : null,
          keyword_text: kw['keywordText'] != null ? String(kw['keywordText']) : null,
          // negativeExact / negativePhrase → the names the SP rows and the UI use
          match_type: mt.includes('phrase') ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT',
          expression_type: null,
          expression_value: null,
          state: kw['state'] != null ? String(kw['state']).toUpperCase() : null,
          advertising_type: 'SPONSORED_BRANDS',
        });
      }
      pageNum++;
      if (page.length < PAGE) break;
      startIndex += PAGE;
    }

    if (pageNum >= SB_KEYWORDS_MAX_PAGES) {
      // A truncated list must not reconcile — the caller treats a throw as "listing failed".
      throw new Error(`listSbNegativeKeywords hit MAX_PAGES=${SB_KEYWORDS_MAX_PAGES}, list is truncated`);
    }
    return all;
  }

  /**
   * Archive Sponsored Brands negative keywords — Amazon's only way to remove one, and permanent.
   *
   * One DELETE per id (SB has no bulk delete). Same contract as deleteNegatives: one outcome
   * per id, NOT_FOUND counts as gone, and a failed call fails only its own id.
   */
  async deleteSbNegativeKeywords(ids: string[]): Promise<Map<string, NegativeDeleteOutcome>> {
    const out = new Map<string, NegativeDeleteOutcome>();
    for (const id of ids) {
      try {
        const raw = await this.del<Record<string, unknown>>(
          `/sb/negativeKeywords/${encodeURIComponent(id)}`,
          AmazonAdvertisingClient.SB_KW_ACCEPT,
        );
        const code = String(raw?.['code'] ?? 'SUCCESS');
        if (code === 'SUCCESS' || NOT_FOUND_RE.test(code)) out.set(id, { ok: true, code });
        else out.set(id, { ok: false, code, details: String(raw?.['description'] ?? raw?.['details'] ?? '') });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (/Amazon Ads API 404\b/.test(reason) || NOT_FOUND_RE.test(reason)) {
          out.set(id, { ok: true, code: 'NOT_FOUND' });
          continue;
        }
        logger.warn(`ad-client: deleteSbNegativeKeywords id=${id} failed: ${reason}`);
        out.set(id, { ok: false, code: 'ERROR', details: reason });
      }
    }
    return out;
  }

  /**
   * Read a v3 `{ <wrapper>: { success: [...], error: [...] } }` delete response into
   * per-id outcomes.
   *
   * Entries are matched by their own id field when present and by `index` into the
   * request batch otherwise. Any id the response never mentions is reported as a failure,
   * never as a silent success — an unconfirmed delete must not soft-delete our row.
   */
  private readDeleteOutcomes(
    raw: Record<string, unknown> | null | undefined,
    batch: string[],
  ): Map<string, NegativeDeleteOutcome> {
    const out = new Map<string, NegativeDeleteOutcome>();
    const wrapper = findResultWrapper(raw);

    const idOf = (entry: Record<string, unknown>, fallbackIndex: unknown): string | null => {
      for (const key of DELETE_ID_KEYS) {
        const v = entry[key];
        if (v !== undefined && v !== null && String(v) !== '') return String(v);
      }
      const i = Number(fallbackIndex ?? -1);
      return i >= 0 && i < batch.length ? batch[i]! : null;
    };

    for (const s of (wrapper?.success ?? [])) {
      const id = idOf(s, s?.['index']);
      if (id) out.set(id, { ok: true });
    }
    for (const e of (wrapper?.error ?? [])) {
      const { code, details, entityId, reason } = readErrorEntry(e);
      const id = entityId ?? idOf(e, e?.['index']);
      if (!id) continue;
      // Already absent on Amazon — the requested end state, so not a failure. Both spellings
      // are checked because this API uses both: `errorType` is camelCase
      // (`entityNotFoundError`) while the nested `reason` is SCREAMING_SNAKE
      // (`ENTITY_NOT_FOUND`). An optional separator covers each.
      const gone = NOT_FOUND_RE.test(code) || NOT_FOUND_RE.test(reason ?? '') || /not find|not found/i.test(details ?? '');
      out.set(id, gone ? { ok: true, code } : { ok: false, code, details });
    }

    for (const id of batch) {
      if (!out.has(id)) {
        out.set(id, {
          ok: false,
          code: 'UNKNOWN_RESPONSE',
          details: 'Amazon did not report this id in its delete response; removal could not be confirmed.',
        });
      }
    }
    return out;
  }

  async createProductAds(
    ads: Array<{ campaign_id: string; ad_group_id: string; asin?: string; sku?: string; state?: string }>,
  ): Promise<AdApiUpdateResponse[]> {
    const productAds = ads.map(a => ({
      campaignId: a.campaign_id,
      adGroupId:  a.ad_group_id,
      ...(a.asin && { asin: a.asin }),
      ...(a.sku  && { sku:  a.sku  }),
      state: a.state ?? 'ENABLED',
    }));
    // In batches, like the bulk updates: one request with hundreds of products can hit
    // Amazon's per-call array limit. Results come back in the same order as `ads`.
    const out: AdApiUpdateResponse[] = [];
    for (let i = 0; i < productAds.length; i += BULK_UPDATE_CHUNK) {
      const raw = await this.post<unknown>('/sp/productAds', { productAds: productAds.slice(i, i + BULK_UPDATE_CHUNK) }, 'application/vnd.spProductAd.v3+json');
      out.push(...this.normalizeUpdateResponse(raw));
    }
    return out;
  }

  /**
   * Split a bulk bid/state update into BULK_UPDATE_CHUNK-sized batches, run each
   * through `fn`, and concatenate the per-batch responses. This keeps every request
   * under Amazon's per-call array-size limit (the cause of the 400 INVALID_ARGUMENT
   * failures on large SP keyword updates).
   *
   * Errors are isolated per batch: a batch that fails does NOT abort the remaining
   * batches. Instead each entity in the failed batch gets a synthetic ERROR response
   * (carrying the real reason) so callers still log those entities as 'failed' with a
   * meaningful message while successful batches are applied and reported normally.
   */
  private async runChunkedUpdate<T>(
    items: T[],
    idOf: (item: T) => string,
    fn: (batch: T[]) => Promise<AdApiUpdateResponse[]>,
  ): Promise<AdApiUpdateResponse[]> {
    const out: AdApiUpdateResponse[] = [];
    for (let i = 0; i < items.length; i += BULK_UPDATE_CHUNK) {
      const batch = items.slice(i, i + BULK_UPDATE_CHUNK);
      try {
        out.push(...withIdsByIndex(await fn(batch), batch, idOf));
      } catch (err) {
        // A change Amazon may have applied (5xx or no answer) is said so: it must be checked,
        // not simply sent again.
        const reason = err instanceof AmazonAdsError && err.ambiguous
          ? `${UNKNOWN_OUTCOME_PREFIX} ${err.message}`
          : err instanceof Error ? err.message : String(err);
        logger.warn(
          `ad-client: bulk update batch ${Math.floor(i / BULK_UPDATE_CHUNK)} ` +
          `(${batch.length} items) failed: ${reason}`,
        );
        for (const item of batch) {
          // campaignId is the id carrier the response normalizer / caller's result
          // map coalesce on (keywordId ?? targetId ?? campaignId).
          // `details` is the field AdApiUpdateResponse declares and every reader
          // reads; this used to be `description`, which no reader of the declared
          // type could see.
          out.push({ code: 'ERROR', details: reason, campaignId: idOf(item) });
        }
      }
    }
    return out;
  }

  async bulkUpdateKeywordBids(input: KeywordBidUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const updates = await this.capBids('SP', input);
    return this.runChunkedUpdate(updates, u => String(u.keywordId), async (batch) => {
      const keywords = batch.map(u => ({ keywordId: u.keywordId, bid: u.bid }));
      const raw = await this.put('/sp/keywords', { keywords }, 'application/vnd.spKeyword.v3+json');
      return this.normalizeUpdateResponse(raw);
    });
  }

  async bulkUpdateKeywordStates(updates: { keywordId: string; state: string }[]): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.keywordId), async (batch) => {
      const keywords = batch.map(u => ({ keywordId: u.keywordId, state: u.state }));
      const raw = await this.put('/sp/keywords', { keywords }, 'application/vnd.spKeyword.v3+json');
      return this.normalizeUpdateResponse(raw);
    });
  }

  // SP targets (incl. auto-targeting clauses: substitutes/complements/loose-match) use the
  // targetingClauses body + spTargetingClause.v3 media type. Verified live: plain spTarget.v3
  // → 415, body key `targets` → 400, `targetingClauses` + spTargetingClause.v3 → 207/success.
  async bulkUpdateSpTargetBids(input: TargetBidUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const updates = await this.capBids('SP', input);
    return this.runChunkedUpdate(updates, u => String(u.targetId), async (batch) => {
      const targetingClauses = batch.map(u => ({ targetId: u.targetId, bid: u.bid }));
      const raw = await this.put('/sp/targets', { targetingClauses }, 'application/vnd.spTargetingClause.v3+json');
      return this.normalizeUpdateResponse(raw);
    });
  }

  async bulkUpdateSpTargetStates(updates: { targetId: string; state: string }[]): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.targetId), async (batch) => {
      const targetingClauses = batch.map(u => ({ targetId: u.targetId, state: u.state }));
      const raw = await this.put('/sp/targets', { targetingClauses }, 'application/vnd.spTargetingClause.v3+json');
      return this.normalizeUpdateResponse(raw);
    });
  }

  /**
   * Enable/pause SP product ads — one advertised ASIN inside one ad group.
   *
   * This is the narrowest lever available for taking a single product out of a
   * campaign: pausing the ad group or the campaign would also silence every other
   * ASIN sharing it. Used by the inventory guard, which pauses a product whose
   * stock cover has run low and re-enables it once restocked.
   *
   * Same media type as createProductAds (`spProductAd.v3`), which is the verified
   * one for this resource; the response is a `{ productAds: { success, error } }`
   * wrapper that normalizeUpdateResponse reads by adId.
   */
  async bulkUpdateProductAdStates(updates: { adId: string; state: string }[]): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.adId), async (batch) => {
      const productAds = batch.map(u => ({ adId: u.adId, state: u.state }));
      const raw = await this.put('/sp/productAds', { productAds }, 'application/vnd.spProductAd.v3+json');
      return this.normalizeUpdateResponse(raw);
    });
  }

  /**
   * Enable/pause Sponsored Display product ads.
   *
   * SD is still on the v2 shape, like bulkUpdateSdTargetStates just above: a bare
   * array in and a bare array of `{code, adId}` out, no vendor media type. The
   * inventory guard needs it because a stocked-out product is usually advertised
   * in both SP and SD, and pausing only the SP side would leave it selling — or
   * failing to sell — through the other.
   *
   * NOTE: verify the SD productAds endpoint against the current Amazon SD API
   * before relying on live results — same caveat class as listAllSdTargets.
   */
  async bulkUpdateSdProductAdStates(updates: { adId: string; state: string }[]): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.adId), async (batch) => {
      const raw = await this.put('/sd/productAds', batch.map(u => ({ adId: u.adId, state: u.state })));
      return this.normalizeUpdateResponse(raw);
    });
  }

  // ── Sponsored Brands bid updates (AI Strategies — SB) ───────────────────────
  // Responses run through normalizeUpdateResponse so the caller's result map always
  // gets a flat AdApiUpdateResponse[] whether Amazon returns a v2 array or a v3 wrapper
  // ({keywords:{success,error}}) — otherwise a wrapper shape would make every entity
  // log as 'failed' even when the bid actually applied.
  // SB keyword updates use a PAIRED media type (verified live): request body is plain
  // application/json, response Accept is application/vnd.sbkeywordresponse.v3+json. Sending the
  // sbkeyword.v3 type as Content-Type gives 415; sending it as Accept gives 406. Response runs
  // through normalizeUpdateResponse to flatten either an array or a {keywords:{success,error}} wrapper.
  private static readonly SB_KW_ACCEPT = 'application/vnd.sbkeywordresponse.v3+json';

  // ── Sponsored Brands v4 media types ─────────────────────────────────────────
  // SB v4 uses one vendor media type per resource for BOTH Content-Type and Accept.
  // headers() already mirrors a `vnd.` content type onto Accept, so passing these as
  // the contentType argument is enough. Kept as named constants because a typo here
  // surfaces as an opaque 406/415 rather than a validation error.
  private static readonly SB_CAMPAIGN_V4 = 'application/vnd.sbcampaignresource.v4+json';
  private static readonly SB_AD_GROUP_V4 = 'application/vnd.sbadgroupresource.v4+json';
  private static readonly SB_AD_V4       = 'application/vnd.sbadresource.v4+json';

  /** SB ad CREATE endpoints, one per ad format. See createSBAds for why these are split. */
  private static readonly SB_AD_CREATE_PATHS: Record<string, string> = {
    PRODUCT_COLLECTION: '/sb/v4/ads/productCollection',
    STORE_SPOTLIGHT:    '/sb/v4/ads/storeSpotlight',
    VIDEO:              '/sb/v4/ads/video',
    BRAND_VIDEO:        '/sb/v4/ads/brandVideo',
  };
  /**
   * Amazon refuses every SB keyword update without its ad group ("Keyword was specified
   * without an ad group id"). Callers that do not know it (bulk on/off, History undo) get it
   * from the synced keyword lists. A lookup failure leaves it missing, and Amazon says why.
   */
  private async withSbAdGroups<T extends { keywordId: string | number; adGroupId?: string | number }>(rows: T[]): Promise<T[]> {
    const missing = [...new Set(rows.filter((r) => !r.adGroupId).map((r) => String(r.keywordId)))];
    if (!missing.length) return rows;
    const found = new Map<string, string>();
    try {
      const pool = getTenantPool(this.dbName);
      const marks = missing.map(() => '?').join(',');
      const [a] = await pool.query<RowDataPacket[]>(
        `SELECT keyword_id, MAX(ad_group_id) AS ad_group_id FROM all_targeting_list
          WHERE keyword_id IN (${marks}) AND ad_group_id IS NOT NULL AND ad_group_id <> '' GROUP BY keyword_id`, missing);
      for (const r of a) found.set(String(r['keyword_id']), String(r['ad_group_id']));
      const rest = missing.filter((id) => !found.has(id));
      if (rest.length) {
        const [b] = await pool.query<RowDataPacket[]>(
          `SELECT keyword_id, MAX(ad_group_id) AS ad_group_id FROM advertising_keyword_targeting
            WHERE keyword_id IN (${rest.map(() => '?').join(',')}) AND ad_group_id IS NOT NULL AND ad_group_id <> '' GROUP BY keyword_id`, rest)
          .catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
        for (const r of b) found.set(String(r['keyword_id']), String(r['ad_group_id']));
      }
    } catch (err) {
      logger.warn(`ad-client: SB keyword ad group lookup failed db=${this.dbName}: ${(err as Error).message}`);
    }
    return rows.map((r) => (r.adGroupId ? r : { ...r, adGroupId: found.get(String(r.keywordId)) }));
  }

  async bulkUpdateSbKeywordBids(input: KeywordBidUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const updates = await this.withSbAdGroups(await this.capBids('SB', input, (u) => String(u.keywordId)));
    return this.runChunkedUpdate(updates, u => String(u.keywordId),
      // SB requires adGroupId on each keyword ("Keyword was specified without an ad group id").
      async (batch) => this.normalizeUpdateResponse(await this.put(
        '/sb/keywords',
        batch.map(u => ({ keywordId: u.keywordId, adGroupId: u.adGroupId, bid: u.bid })),
        'application/json', AmazonAdvertisingClient.SB_KW_ACCEPT)));
  }

  /** SB keyword on/off. Needs the ad group like bids do, and takes the state in lower case. */
  async bulkUpdateSbKeywordStates(input: { keywordId: string; state: string; adGroupId?: string }[]): Promise<AdApiUpdateResponse[]> {
    const updates = await this.withSbAdGroups(input);
    return this.runChunkedUpdate(updates, u => String(u.keywordId),
      async (batch) => this.normalizeUpdateResponse(await this.put('/sb/keywords',
        batch.map(u => ({ keywordId: u.keywordId, adGroupId: u.adGroupId, state: String(u.state).toLowerCase() })),
        'application/json', AmazonAdvertisingClient.SB_KW_ACCEPT)));
  }

  // ⚠️ SB product/category target bid updates. NO CALLER in the codebase (AI strategies are
  // keyword-based). The correct Amazon contract could NOT be determined by live probing —
  // /sb/targets returns 406 for every Accept tried and /sb/targets/list returns 415 for every
  // Content-Type tried. DO NOT rely on this without confirming the endpoint against current
  // Amazon docs first; it will fail (406) as written. Left in place (unused) rather than shipped
  // as a wrong guess.
  /**
   * SB product/category target bids. Per the sponsored-brands 3.0 spec: PUT /sb/targets with
   * `{ targets: [{ targetId, adGroupId, campaignId, bid }] }` and Accept
   * `application/vnd.updatetargetsresponse.v3+json`. This used to send a bare array with the
   * Accept `vnd.sbtargetresponse.v3` (406 every time), so SB target bids never changed.
   * Results are index-aligned to `updates`.
   */
  async bulkUpdateSbTargetBids(input: Array<TargetBidUpdatePayload & { adGroupId?: string; campaignId?: string }>): Promise<AdApiUpdateResponse[]> {
    const updates = await this.capBids('SB', input, (u) => String(u.targetId), (u) => u.campaignId);
    return this.runChunkedUpdate(updates, u => String(u.targetId), async (batch) => normalizeSbTargetUpdate(
      await this.put('/sb/targets', { targets: batch.map((u) => sbTargetBody(u, { bid: u.bid })) }, 'application/json', SB_TARGET_UPDATE_ACCEPT),
      batch.map((u) => String(u.targetId)),
    ));
  }

  /** SB target on/off, same route and shape as the bid update (state is lower case). */
  async bulkUpdateSbTargetStates(updates: Array<{ targetId: string; state: string; adGroupId?: string; campaignId?: string }>): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.targetId), async (batch) => normalizeSbTargetUpdate(
      await this.put('/sb/targets', { targets: batch.map((u) => sbTargetBody(u, { state: String(u.state).toLowerCase() })) }, 'application/json', SB_TARGET_UPDATE_ACCEPT),
      batch.map((u) => String(u.targetId)),
    ));
  }

  /** Every SB target with its live bid (POST /sb/targets/list, paged by nextToken). */
  async listAllSbTargets(): Promise<Array<{ targetId: string; bid: number | null; state: string | null }>> {
    const out: Array<{ targetId: string; bid: number | null; state: string | null }> = [];
    let nextToken: string | undefined;
    for (let page = 0; page < 50; page++) {
      const raw = await this.post<{ targets?: Array<{ targetId?: number | string; bid?: number | null; state?: string }>; nextToken?: string }>(
        '/sb/targets/list', { maxResults: 1000, ...(nextToken ? { nextToken } : {}) }, 'application/json', 'application/vnd.sblisttargetsresponse.v3+json',
      );
      for (const t of raw?.targets ?? []) {
        if (t?.targetId == null) continue;
        out.push({ targetId: String(t.targetId), bid: typeof t.bid === 'number' ? t.bid : null, state: t.state ? String(t.state).toUpperCase() : null });
      }
      nextToken = raw?.nextToken || undefined;
      if (!nextToken) break;
    }
    return out;
  }

  // ── Sponsored Display target bid updates (AI Strategies — SD Lanes A/B) ──────
  async bulkUpdateSdTargetBids(input: TargetBidUpdatePayload[]): Promise<AdApiUpdateResponse[]> {
    const updates = await this.capBids('SD', input, (u) => String(u.targetId));
    return this.runChunkedUpdate(updates, u => String(u.targetId),
      async (batch) => this.normalizeUpdateResponse(await this.put('/v2/sd/targets', batch)));
  }

  async bulkUpdateSdTargetStates(updates: { targetId: string; state: string }[]): Promise<AdApiUpdateResponse[]> {
    return this.runChunkedUpdate(updates, u => String(u.targetId),
      async (batch) => this.normalizeUpdateResponse(await this.put('/v2/sd/targets', batch.map(u => ({ targetId: u.targetId, state: u.state })))));
  }

  // ── Product / category targeting ────────────────────────────────────────────

  /**
   * SP manual product targets (ASIN, brand, expanded ASIN...). SP v3: POST /sp/targets with a
   * `targetingClauses` body and UPPER_SNAKE types. The v2 route this used to call answers
   * 404 Method Not Found, so every product target from campaign creation and the targeting
   * page was silently lost. Results are index-aligned to `targets`.
   */
  async createProductTargets(targets: ProductTargetItem[]): Promise<AdApiUpdateResponse[]> {
    return this.createSpTargetingClauses(targets.map(t => ({
      campaign_id: t.campaign_id, ad_group_id: t.ad_group_id, state: t.state, bid: t.bid,
      type: toSpTargetType(t.expression_type), value: t.value,
    })));
  }

  /** SP category targets (ASIN_CATEGORY_SAME_AS), on the same v3 route. */
  async createCategoryTargets(targets: CategoryTargetItem[]): Promise<AdApiUpdateResponse[]> {
    return this.createSpTargetingClauses(targets.map(t => ({
      campaign_id: t.campaign_id, ad_group_id: t.ad_group_id, state: t.state, bid: t.bid,
      type: 'ASIN_CATEGORY_SAME_AS', value: t.category_id,
    })));
  }

  private async createSpTargetingClauses(input: Array<{ campaign_id: string; ad_group_id: string; state?: string; bid?: number; type: string; value: string }>): Promise<AdApiUpdateResponse[]> {
    if (!input.length) return [];
    const items = await this.capBids('SP', input);
    return this.runChunkedUpdate(items, t => String(t.value), async (batch) => {
      const targetingClauses = batch.map(t => ({
        campaignId:     String(t.campaign_id),
        adGroupId:      String(t.ad_group_id),
        expression:     [{ type: t.type, value: String(t.value).trim() }],
        expressionType: 'MANUAL',
        state:          String(t.state ?? 'ENABLED').toUpperCase() === 'PAUSED' ? 'PAUSED' : 'ENABLED',
        bid:            t.bid ?? this.defaultBid,
      }));
      const raw = await this.post<unknown>('/sp/targets', { targetingClauses }, SP_TARGETING_CLAUSE_V3);
      return this.normalizeCreateResponse(raw, 'targetingClauses', batch.length);
    });
  }

  // ── Sponsored Display product ads and targets (their own /sd routes) ─────────

  /** SD product ads, 100 per call. Body is a plain array; the response is a plain array. */
  async createSDProductAds(ads: Array<Record<string, unknown>>): Promise<AdApiUpdateResponse[]> {
    const out: AdApiUpdateResponse[] = [];
    for (let i = 0; i < ads.length; i += BULK_UPDATE_CHUNK) {
      out.push(...await this.post<AdApiUpdateResponse[]>('/sd/productAds', ads.slice(i, i + BULK_UPDATE_CHUNK)));
    }
    return out;
  }

  async createSDTargets(targets: Array<Record<string, unknown>>): Promise<AdApiUpdateResponse[]> {
    const out: AdApiUpdateResponse[] = [];
    for (let i = 0; i < targets.length; i += BULK_UPDATE_CHUNK) {
      out.push(...await this.post<AdApiUpdateResponse[]>('/sd/targets', targets.slice(i, i + BULK_UPDATE_CHUNK)));
    }
    return out;
  }

  /**
   * SD targeting recommendations for the advertised ASINs: categories and similar products to
   * target. POST /sd/targets/recommendations (sponsored-display 3.0 spec, v3.4 media type).
   */
  async getSdTargetRecommendations(asins: string[], tactic: 'T00020' | 'T00030' = 'T00020'): Promise<unknown> {
    const ct = 'application/vnd.sdtargetingrecommendations.v3.4+json';
    return this.post<unknown>('/sd/targets/recommendations', {
      tactic, products: asins.slice(0, 50).map((asin) => ({ asin })),
      // Audience campaigns (T00030) get Amazon's audiences; asking them for PRODUCT as well
      // is refused outright ("Invalid request body", verified live).
      typeFilter: tactic === 'T00030' ? ['CATEGORY', 'AUDIENCE'] : ['PRODUCT', 'CATEGORY'],
    }, ct);
  }

  // ── Creative assets (video upload) ─────────────────────────────────────────
  // Creative Asset Library spec: POST /assets/upload gives a 15-minute upload URL that only
  // takes PUT; the file is PUT there, then POST /assets/register turns it into an asset.

  async createAssetUploadLocation(fileName: string): Promise<string> {
    const r = await this.post<{ url?: string }>('/assets/upload', { fileName }, 'application/json', 'application/vnd.creativeassetsuploadresponse.v3+json');
    if (!r?.url) throw new Error('Amazon did not return an upload location for the video.');
    return r.url;
  }

  /** PUT the file to the upload URL as a stream, so a 500MB video never sits in memory. */
  async putFileToUploadLocation(url: string, filePath: string, size: number, contentType = 'video/mp4'): Promise<void> {
    const { createReadStream } = await import('node:fs');
    await new Promise<void>((resolve, reject) => {
      const req = https.request(url, { method: 'PUT', headers: { 'Content-Type': contentType, 'Content-Length': size } }, (res) => {
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => (res.statusCode && res.statusCode < 300 ? resolve() : reject(new Error(`Video upload to Amazon failed (${res.statusCode}): ${body.slice(0, 300)}`))));
      });
      req.on('error', reject);
      createReadStream(filePath).on('error', reject).pipe(req);
    });
  }

  async registerAsset(i: { url: string; name: string; asins?: string[] }): Promise<{ assetId?: string; versionId?: string; failedSpecChecks?: unknown }> {
    return this.post('/assets/register', {
      url: i.url, name: i.name, assetType: 'VIDEO', assetSubTypeList: ['BACKGROUND_VIDEO'],
      ...(i.asins?.length ? { asinList: i.asins.slice(0, 100) } : {}),
    }, 'application/json', 'application/vnd.creativeassetsregisterresponse.v3+json');
  }

  /** Sponsored TV ads (the shell a video creative hangs on). */
  async createSTAds(ads: Array<Record<string, unknown>>): Promise<AdApiUpdateResponse[]> {
    if (!ads.length) return [];
    const raw = await this.post<unknown>('/st/ads', { ads }, 'application/vnd.stAd.v1+json');
    return this.normalizeCreateResponse(raw, 'ads', ads.length);
  }

  /** Sponsored TV creatives: a registered video asset attached to an ad group. */
  async createSTCreatives(creatives: Array<Record<string, unknown>>): Promise<AdApiUpdateResponse[]> {
    if (!creatives.length) return [];
    const raw = await this.post<unknown>('/st/creatives', { creatives }, 'application/vnd.stCreative.v1+json');
    return this.normalizeCreateResponse(raw, 'creatives', creatives.length);
  }

  /**
   * Archive campaigns of one ad type (verified live, Oct 2026). Archiving cannot be undone.
   *   SP: POST /sp/campaigns/delete (a v3 update refuses state ARCHIVED)
   *   SB: POST /sb/v4/campaigns/delete
   *   SD: PUT /sd/campaigns with state 'archived'
   * Sponsored TV has no archive or delete through the API ("not supported on the DSP path").
   */
  async archiveCampaigns(adType: 'SP' | 'SB' | 'SD', ids: string[]): Promise<AdApiUpdateResponse[]> {
    if (!ids.length) return [];
    if (adType === 'SD') return this.bulkUpdateSDCampaigns(ids.map((id) => ({ campaignId: id, state: 'ARCHIVED' })));
    const [path, ct] = adType === 'SB'
      ? ['/sb/v4/campaigns/delete', AmazonAdvertisingClient.SB_CAMPAIGN_V4]
      : ['/sp/campaigns/delete', 'application/vnd.spCampaign.v3+json'];
    const raw = await this.post<unknown>(path, { campaignIdFilter: { include: ids.map(String) } }, ct);
    return this.normalizeCreateResponse(raw, 'campaigns', ids.length);
  }

  /** Sponsored TV targeting clauses (categories, content genres). */
  async createSTTargets(targets: Array<Record<string, unknown>>): Promise<AdApiUpdateResponse[]> {
    if (!targets.length) return [];
    const raw = await this.post<unknown>('/st/targets', { targetingClauses: targets }, 'application/vnd.stTargetingClause.v1+json');
    return this.normalizeCreateResponse(raw, 'targetingClauses', targets.length);
  }

  /**
   * Create manual SP product targets on single ASINs (`asin="B0…"` in the console) — what a
   * converting ASIN search term is harvested as. A product is targeted as a product; creating
   * the ten characters as a keyword would match shoppers typing them, not the product page.
   *
   * SP v3: POST /sp/targets with a `targetingClauses` body and the spTargetingClause.v3 media
   * type — the same resource and media type bulkUpdateSpTargetBids uses (verified live for
   * updates). Chunked at BULK_UPDATE_CHUNK with per-batch error isolation, and each batch's
   * results are index-aligned to the request, so the returned array lines up with `items`.
   */
  async createSpAsinTargets(input: SpAsinTargetItem[]): Promise<AdApiUpdateResponse[]> {
    if (!input.length) return [];
    const items = await this.capBids('SP', input);
    return this.runChunkedUpdate(items, t => String(t.asin), async (batch) => {
      const targetingClauses = batch.map(t => ({
        campaignId:     String(t.campaign_id),
        adGroupId:      String(t.ad_group_id),
        expression:     [{ type: 'ASIN_SAME_AS', value: String(t.asin).trim().toUpperCase() }],
        expressionType: 'MANUAL',
        state:          t.state ?? 'ENABLED',
        bid:            t.bid ?? this.defaultBid,
      }));
      const raw = await this.post<unknown>('/sp/targets', { targetingClauses }, SP_TARGETING_CLAUSE_V3);
      return this.normalizeCreateResponse(raw, 'targetingClauses', batch.length);
    });
  }

  /**
   * Create ad-group-level SP negative product targets on single ASINs — what a wasteful ASIN
   * search term is blocked with (a negative KEYWORD of the ASIN text would not stop the
   * product placement). POST /sp/negativeTargets, `negativeTargetingClauses` body, the
   * spNegativeTargetingClause.v3 media type (the one listNegatives already reads this
   * resource with). Same chunking and alignment contract as createSpAsinTargets.
   */
  /**
   * SP negative product targets (ASIN). With an ad group they go to /sp/negativeTargets; without
   * one, to the campaign level (/sp/campaignNegativeTargets), which blocks the ASIN in every ad
   * group of the campaign. Results come back in the request's order.
   */
  async createSpNegativeAsinTargets(items: SpNegativeAsinTargetItem[]): Promise<AdApiUpdateResponse[]> {
    if (!items.length) return [];
    const out: AdApiUpdateResponse[] = new Array(items.length);
    const levels = [
      { idx: items.map((t, i) => (t.ad_group_id ? i : -1)).filter((i) => i >= 0), campaign: false },
      { idx: items.map((t, i) => (t.ad_group_id ? -1 : i)).filter((i) => i >= 0), campaign: true },
    ];
    for (const { idx, campaign } of levels) {
      if (!idx.length) continue;
      const res = await this.runChunkedUpdate(idx.map((i) => items[i]!), t => String(t.asin), async (batch) => {
        const clauses = batch.map(t => ({
          campaignId: String(t.campaign_id),
          ...(campaign ? {} : { adGroupId: String(t.ad_group_id) }),
          expression: [{ type: 'ASIN_SAME_AS', value: String(t.asin).trim().toUpperCase() }],
          state:      'ENABLED',
        }));
        const key = campaign ? 'campaignNegativeTargetingClauses' : 'negativeTargetingClauses';
        const raw = await this.post<unknown>(
          campaign ? '/sp/campaignNegativeTargets' : '/sp/negativeTargets',
          { [key]: clauses },
          campaign ? NEGATIVE_RESOURCE_SPECS.SP_CAMPAIGN_TARGET.contentType : SP_NEGATIVE_TARGETING_CLAUSE_V3,
        );
        return this.normalizeCreateResponse(raw, key, batch.length);
      });
      idx.forEach((orig, j) => { out[orig] = res[j]!; });
    }
    return out;
  }

  /**
   * Every SP targeting clause in the profile (manual product/category targets and auto
   * groups), paginated by nextToken. The report-derived all_targeting_list only knows targets
   * that served recently, so this is what "is this ASIN already targeted?" reads (mirrored into
   * advertising_product_targeting by bid-sync).
   *
   * No stateFilter is sent (see listNegatives for why); archived rows are dropped by readers.
   * THROWS when the page cap is hit with a nextToken still pending: callers replace their
   * stored copy with this list, and a truncated one would delete targets that still exist.
   */
  /**
   * The targeting clauses of one SP ad group (POST /sp/targets/list, adGroupIdFilter). For an
   * AUTO ad group these are the four groups Amazon creates by itself (close match, loose match,
   * substitutes, complements), which cannot be created, only updated.
   */
  async listSpTargetsInAdGroup(adGroupId: string): Promise<Array<{ targetId: string; type: string; bid: number | null; state: string }>> {
    const resp = await this.post<Record<string, unknown>>('/sp/targets/list',
      { adGroupIdFilter: { include: [String(adGroupId)] }, maxResults: 100 }, SP_TARGETING_CLAUSE_V3);
    return (pickArray(resp, 'targetingClauses') as Record<string, unknown>[])
      .filter((t) => t && t['targetId'] != null)
      .map((t) => {
        const expr = Array.isArray(t['expression']) ? (t['expression'] as Record<string, unknown>[])[0] : undefined;
        return {
          targetId: String(t['targetId']),
          type: String(expr?.['type'] ?? '').toUpperCase(),
          bid: t['bid'] != null ? Number(t['bid']) : null,
          state: String(t['state'] ?? '').toUpperCase(),
        };
      });
  }

  async listAllSpTargets(): Promise<ProductTargetEntity[]> {
    const all: ProductTargetEntity[] = [];
    let nextToken: string | undefined;
    let page = 0;
    const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));

    do {
      const body: Record<string, unknown> = { maxResults: SP_TARGETS_PAGE_SIZE };
      if (nextToken) body['nextToken'] = nextToken;
      const resp = await this.post<Record<string, unknown>>('/sp/targets/list', body, SP_TARGETING_CLAUSE_V3);
      const items = pickArray(resp, 'targetingClauses') as Record<string, unknown>[];
      for (const t of items) {
        if (!t || t['targetId'] === undefined || t['targetId'] === null) continue;
        const expr = Array.isArray(t['expression']) ? (t['expression'] as Record<string, unknown>[])[0] : undefined;
        const resolved = Array.isArray(t['resolvedExpression'])
          ? (t['resolvedExpression'] as Record<string, unknown>[])[0] : undefined;
        all.push({
          targetId: str(t['targetId']),
          campaignId: str(t['campaignId']),
          adGroupId: str(t['adGroupId']),
          expressionType: str(expr?.['type']).toUpperCase(),
          expressionValue: str(expr?.['value']),
          resolvedExpressionType: str(resolved?.['type']).toUpperCase(),
          resolvedExpressionValue: str(resolved?.['value']),
          targetingType: str(t['expressionType']).toUpperCase(),
          state: str(t['state']).toUpperCase(),
          bid: t['bid'] !== undefined && t['bid'] !== null ? Number(t['bid']) : null,
        });
      }
      nextToken = typeof resp?.['nextToken'] === 'string' && resp['nextToken'] ? (resp['nextToken'] as string) : undefined;
      page++;
      if (items.length === 0) break;
    } while (nextToken && page < SP_TARGETS_MAX_PAGES);

    if (nextToken) {
      throw new Error(`listAllSpTargets hit MAX_PAGES=${SP_TARGETS_MAX_PAGES}, list is truncated`);
    }
    return all;
  }

  // ── Placement ───────────────────────────────────────────────────────────────

  /** An SP campaign's bid strategy and placement boosts, live (v3; the v2 GET is gone, 404). */
  /**
   * Amazon's change history (POST /history, SP and SB only) for some campaigns: the campaigns'
   * own changes plus their keywords' and product targets'. Verified live (Oct 2026): it
   * answers only for named entities (`eventTypeIds`) or parents, at most 10 per request; the
   * window must start under 90 days ago; it does NOT say who made a change. Each event:
   * `{ changeType, previousValue, newValue, timestamp (ms), entityType, entityId, metadata }`.
   * Bounded: `maxPagesPerChunk` pages of 200 per 10 campaigns.
   */
  async changeHistory(campaignIds: string[], fromMs: number, toMs: number, maxPagesPerChunk = 3): Promise<Array<Record<string, unknown>>> {
    const from = Math.max(fromMs, toMs - 89 * 86_400_000);
    const out: Array<Record<string, unknown>> = [];
    for (let i = 0; i < campaignIds.length; i += 10) {
      const ids = campaignIds.slice(i, i + 10);
      const parents = ids.map((campaignId) => ({ campaignId }));
      let token: string | undefined;
      for (let page = 0; page < maxPagesPerChunk; page++) {
        const r = await this.post<Record<string, unknown>>('/history', {
          fromDate: from, toDate: toMs, count: 200, sort: { direction: 'ASC', key: 'DATE' },
          eventTypes: { CAMPAIGN: { eventTypeIds: ids }, KEYWORD: { parents }, PRODUCT_TARGETING: { parents } },
          ...(token ? { nextToken: token } : {}),
        }, 'application/json', 'application/vnd.historyresponse.v1.1+json');
        out.push(...((r?.['events'] as Array<Record<string, unknown>>) ?? []));
        token = typeof r?.['nextToken'] === 'string' && r['nextToken'] ? String(r['nextToken']) : undefined;
        if (!token) break;
      }
    }
    return out;
  }

  /**
   * Today's budget usage per campaign: Amazon's % of the daily budget spent so far in the
   * marketplace's day (`/sp|sb|sd/campaigns/budget/usage`, 100 ids per call, a read; verified on
   * account 192, Nov 2026). Ids Amazon could not answer come back in `errors`.
   */
  async getBudgetUsage(
    adType: 'SP' | 'SB' | 'SD', campaignIds: readonly string[],
  ): Promise<{ usage: Array<{ campaignId: string; budget: number; usedPct: number; updatedAt: string | null }>; errors: Array<{ campaignId: string; reason: string }> }> {
    const path = `/${adType.toLowerCase()}/campaigns/budget/usage`;
    const usage: Array<{ campaignId: string; budget: number; usedPct: number; updatedAt: string | null }> = [];
    const errors: Array<{ campaignId: string; reason: string }> = [];
    for (let i = 0; i < campaignIds.length; i += 100) {
      const ids = campaignIds.slice(i, i + 100);
      const r = await this.post<{ success?: Array<Record<string, unknown>>; error?: Array<Record<string, unknown>> }>(path, { campaignIds: ids }, 'application/json');
      for (const x of r?.success ?? []) {
        usage.push({
          campaignId: String(x['campaignId']), budget: Number(x['budget'] ?? 0), usedPct: Number(x['budgetUsagePercent'] ?? 0),
          updatedAt: typeof x['usageUpdatedTimestamp'] === 'string' ? x['usageUpdatedTimestamp'] : null,
        });
      }
      for (const x of r?.error ?? []) {
        const idx = Number(x['index']);
        errors.push({ campaignId: String(x['campaignId'] ?? ids[idx] ?? ''), reason: String(x['message'] ?? x['code'] ?? 'not answered') });
      }
    }
    return { usage, errors };
  }

  async getCampaignBidding(campaignId: string): Promise<{ campaignId: string; strategy: string | null; placementBidding: Array<{ placement: string; percentage: number }> }> {
    const r = await this.post<{ campaigns?: Array<Record<string, unknown>> }>(
      '/sp/campaigns/list',
      { campaignIdFilter: { include: [String(campaignId)] } },
      'application/vnd.spCampaign.v3+json',
    );
    const c = r?.campaigns?.[0];
    if (!c) throw new Error('Campaign not found on Amazon');
    const db = (c['dynamicBidding'] ?? {}) as { strategy?: string; placementBidding?: Array<{ placement: string; percentage: number }> };
    return { campaignId: String(campaignId), strategy: db.strategy ?? null, placementBidding: db.placementBidding ?? [] };
  }

  async updateCampaignBidding(
    campaignId: string,
    adjustments: Array<{ predicate: string; percentage: number }>,
  ): Promise<AdApiUpdateResponse[]> {
    // Route through updateCampaign so it goes to the v3 endpoint
    return this.updateCampaign({ campaignId, bidding: { adjustments } } as any);
  }

  // ── Bid suggestions ─────────────────────────────────────────────────────────

  async getBidSuggestions(
    adGroupId: string,
    targets: Array<{ type: string; value?: string }>,
  ): Promise<Record<string, unknown>> {
    return this.post<Record<string, unknown>>('/v2/sp/targets/bidRecommendations', {
      adGroupId,
      targetingExpressions: targets,
    });
  }

  /**
   * Amazon's suggested bids for keywords that already exist in an SP ad group (v4 theme-based
   * bid recommendations, BIDS_FOR_EXISTING_AD_GROUP). Verified live on account 192 (Nov 2026):
   * three `suggestedBid` values per expression, low to high, in the marketplace currency.
   * Answers 422 when the ad group has no products. Returns the highest suggestion per
   * "<MATCH>|<keyword text lower case>".
   */
  async getExistingKeywordBidTops(
    campaignId: string, adGroupId: string,
    keywords: Array<{ keyword: string; matchType: string }>,
  ): Promise<Map<string, number>> {
    const media = 'application/vnd.spthemebasedbidrecommendation.v4+json';
    const out = new Map<string, number>();
    for (let i = 0; i < keywords.length; i += 100) {
      const part = keywords.slice(i, i + 100);
      const res = await this.post<{ bidRecommendations?: Array<{ bidRecommendationsForTargetingExpressions?: Array<{
        targetingExpression?: { type?: string; value?: string }; bidValues?: Array<{ suggestedBid?: number }>;
      }> }> }>('/sp/targets/bid/recommendations', {
        campaignId: String(campaignId), adGroupId: String(adGroupId), recommendationType: 'BIDS_FOR_EXISTING_AD_GROUP',
        targetingExpressions: part.map((k) => ({ type: `KEYWORD_${k.matchType.toUpperCase()}_MATCH`, value: k.keyword })),
      }, media, media);
      for (const theme of res?.bidRecommendations ?? []) {
        for (const r of theme.bidRecommendationsForTargetingExpressions ?? []) {
          const m = /^KEYWORD_(EXACT|PHRASE|BROAD)_MATCH$/.exec(String(r.targetingExpression?.type ?? ''));
          const top = Math.max(0, ...(r.bidValues ?? []).map((v) => Number(v.suggestedBid) || 0));
          if (!m || !(top > 0)) continue;
          const key = `${m[1]}|${String(r.targetingExpression?.value ?? '').toLowerCase()}`;
          out.set(key, Math.max(out.get(key) ?? 0, top));
        }
      }
    }
    return out;
  }

  async getKeywordBidSuggestions(
    adGroupId: string,
    keywords: Array<{ keyword: string; matchType: string }>,
  ): Promise<Record<string, unknown>> {
    return this.post<Record<string, unknown>>('/v2/sp/keywords/bidRecommendations', {
      adGroupId,
      keywords,
    });
  }

  // ── Wave 9: Campaign Creation Helpers ────────────────────────────────────────

  /**
   * SP keyword suggestions, v4 (the v2 route answers 404 "Could not find resource"; v3 gives a bid for BROAD only, v4 one per match type). For the
   * advertised ASINs (KEYWORDS_FOR_ASINS) or an existing ad group (KEYWORDS_FOR_ADGROUP, which
   * needs its campaign too). Returns keyword targets with matchType, rank and suggestedBid.
   */
  async getKeywordTargetingSuggestions(payload: { asins?: string[]; adGroupId?: string; campaignId?: string; maxResults?: number }): Promise<unknown> {
    const media = 'application/vnd.spkeywordsrecommendation.v4+json';
    const byAdGroup = !!(payload.adGroupId && payload.campaignId);
    return this.post<unknown>('/sp/targets/keywords/recommendations', {
      ...(byAdGroup
        ? { recommendationType: 'KEYWORDS_FOR_ADGROUP', adGroupId: String(payload.adGroupId), campaignId: String(payload.campaignId) }
        : { recommendationType: 'KEYWORDS_FOR_ASINS', asins: (payload.asins ?? []).slice(0, 50) }),
      maxRecommendations: Math.min(Math.max(Number(payload.maxResults) || 100, 1), 200),
      sortDimension: 'CLICKS',
    }, media, media);
  }

  /**
   * SP product targets to suggest for the advertised ASINs. v3 (the v2 route answers 404):
   * returns `{ recommendations: [{ recommendedAsin, themes }], nextCursor }`.
   */
  async getProductTargetingSuggestions(payload: { asins?: string[]; maxResults?: number; cursor?: string }): Promise<unknown> {
    return this.post<unknown>('/sp/targets/products/recommendations', {
      adAsins: (payload.asins ?? []).slice(0, 50), count: Math.min(Math.max(Number(payload.maxResults) || 10, 1), 100),
      ...(payload.cursor ? { cursor: payload.cursor } : {}),
    }, 'application/vnd.spproductrecommendation.v3+json');
  }

  /** SP categories to suggest. v3: returns `{ categories: [{ id, name, path, canBeTargeted }] }`. */
  async getCategoryTargetingSuggestions(payload: { asins?: string[] }): Promise<unknown> {
    return this.post<unknown>('/sp/targets/categories/recommendations', {
      asins: (payload.asins ?? []).slice(0, 50), includeAncestor: false,
    }, 'application/vnd.spproducttargeting.v3+json');
  }

  /**
   * The Brand Registry brands this profile may run Sponsored Brands under.
   *
   * VERIFIED LIVE (profile on ATVPDKIKX0DER): GET /brands with a wildcard Accept returns
   *   [{ brandId, brandEntityId, brandRegistryName }]
   *
   * The Accept header is the whole trick, and it is deliberately the wildcard:
   *   - /v2/hsa/brands        -> 404, the endpoint this codebase used to call is gone
   *   - /sb/brands            -> 404
   *   - /brands + any of a dozen vnd.sbbrand / vnd.brand spellings, and plain
   *     application/json      -> 406 "No match for accept header"
   *   - /brands + the wildcard Accept -> 200
   * So the path is right and the resource answers with a vendor media type whose name is
   * not discoverable from the outside. Wildcarding matches whatever that is, and keeps
   * matching if Amazon revises it again - which is the failure this method has already
   * had once. (See scripts/probe-sb-brands.ts, which is what established the above.)
   */
  async getBrandsList(params?: Record<string, string>): Promise<unknown> {
    return this.get<unknown>('/brands', params, '*/*');
  }

  async getAdGroupList(params?: Record<string, string>): Promise<unknown> {
    return this.get<unknown>('/v2/sp/adGroups', params);
  }

  /**
   * Live SP v3 ad-group lookup for specific campaigns.
   *
   * The DB-backed ad-group list is built from *report* tables, which are empty for most
   * campaigns (no traffic yet / report lag), so the UI's ad-group picker comes up blank.
   * This asks Amazon directly, which always knows the real ad groups.
   */
  async listSpAdGroupsByCampaigns(
    campaignIds: string[],
  ): Promise<Array<{ adGroupId: string; name: string; campaignId: string; state?: string }>> {
    if (!campaignIds.length) return [];
    const out: Array<{ adGroupId: string; name: string; campaignId: string; state?: string }> = [];
    let nextToken: string | undefined;
    let page = 0;
    do {
      const body: Record<string, unknown> = {
        maxResults: 500,
        campaignIdFilter: { include: campaignIds.map(String) },
      };
      if (nextToken) body['nextToken'] = nextToken;
      const resp = await this.post<{
        nextToken?: string;
        adGroups?: Array<{ adGroupId: string; name?: string; campaignId: string; state?: string }>;
      }>('/sp/adGroups/list', body, 'application/vnd.spAdGroup.v3+json');
      for (const ag of resp?.adGroups ?? []) {
        if (ag?.adGroupId) {
          out.push({
            adGroupId: String(ag.adGroupId),
            name: String(ag.name ?? ag.adGroupId),
            campaignId: String(ag.campaignId ?? ''),
            state: ag.state,
          });
        }
      }
      nextToken = resp?.nextToken;
      page++;
    } while (nextToken && page < 10);
    return out;
  }

  async getNegativeTargetingBrandSuggestions(payload: Record<string, unknown>): Promise<unknown> {
    // v2/sp/negativeTargets/brands/recommendations is deprecated — use brand search instead
    const keyword = String(payload['keyword'] ?? '');
    if (!keyword) return [];
    return this.get<unknown>('/v1/brands/search', { keyword, matchType: 'BROAD' });
  }

  async getNegativeTargetingBrandSearch(params?: Record<string, string>): Promise<unknown> {
    return this.get<unknown>('/v1/brands/search', params);
  }

  async getTargetingCategoriesList(payload: { asins?: string[] }): Promise<unknown> {
    return this.getCategoryTargetingSuggestions(payload);
  }

  async createStoresAssets(
    brandEntityId: string,
    mediaType: string | null,
    fileBuffer: Buffer,
    fileName: string,
  ): Promise<unknown> {
    const cred = await this.getCredential();
    const token = (await this.resolveToken(cred)).trim().replace(/^Bearer\s+/i, '');
    const base = this.baseUrl(cred.region ?? 'na');
    // VERIFIED LIVE: the path carries NO version prefix. /v2/stores/assets and
    // /v1/stores/assets both 404 ("Could not find resource for full path"), while
    // GET /stores/assets?brandEntityId=... returns 200 — and unversioned answers
    // "The brandEntityId may not be empty for seller" when that param is missing,
    // which is the route confirming itself. Same class of rot as /v2/hsa/brands:
    // this method had no caller until the SB creative form needed a logo upload.
    const url = new URL('/stores/assets', base).toString();
    const boundary = `FormBoundary${Date.now()}`;
    const assetInfoJson = JSON.stringify({ brandEntityId, mediaType });
    const nl = '\r\n';
    const headerPart = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="assetInfo"',
      'Content-Type: application/json',
      '',
      assetInfoJson,
      `--${boundary}`,
      `Content-Disposition: form-data; name="asset"; filename="${fileName}"`,
      'Content-Type: application/octet-stream',
      '',
      '',
    ].join(nl);
    const footer = `${nl}--${boundary}--${nl}`;
    const bodyBuffer = Buffer.concat([
      Buffer.from(headerPart, 'utf-8'),
      fileBuffer,
      Buffer.from(footer, 'utf-8'),
    ]);
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Amazon-Advertising-API-ClientId': cred.client_id,
        'Amazon-Advertising-API-Scope': cred.profile_id,
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
      },
      body: bodyBuffer,
    });
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`Amazon Ads API ${resp.status}: ${text}`);
    }
    return resp.json();
  }

  async createPortfolio(payload: Record<string, unknown>): Promise<unknown> {
    return this.post<unknown>('/portfolios', { portfolios: [payload] });
  }

  async updatePortfolio(payload: Record<string, unknown>): Promise<unknown> {
    return this.put<unknown>('/portfolios', { portfolios: [payload] });
  }

  // Portfolio budget-cap update for portfolio rules. Amazon's portfolio budget is its own shape
  // { amount, currencyCode, startDate, endDate, policy } (NOT the campaign-style {budgetType,budget}).
  // Callers pass the portfolio's EXISTING policy/dates so only the cap amount changes. The response
  // wrapper { portfolios: { success:[{portfolioId}], error:[{description}] } } is not covered by
  // normalizeUpdateResponse (which keys on campaign/keyword/target), so parse it here.
  /** The portfolio's budget as Amazon holds it now (undefined: not found, or no budget set). */
  async getPortfolioBudget(portfolioId: string): Promise<Record<string, unknown> | undefined> {
    const resp = await this.post<{ portfolios?: Array<Record<string, unknown>> }>(
      '/portfolios/list', {}, 'application/vnd.portfolios.v3+json',
    );
    const p = (resp?.portfolios ?? []).find((x) => String(x?.['portfolioId']) === String(portfolioId));
    const b = p?.['budget'];
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : undefined;
  }

  /**
   * Sets a portfolio's cap. Amazon wants policy MONTHLY_RECURRING / DATE_RANGE / NO_CAP and
   * YYYY-MM-DD dates (the old "dateRange" + YYYYMMDD was refused). What the caller leaves out
   * (policy, dates, currency) is read from the portfolio on Amazon, so only the amount changes.
   * policy NO_CAP removes the cap.
   */
  async updatePortfolioBudget(
    portfolioId: string,
    budget: { amount?: number; currencyCode?: string; startDate?: string; endDate?: string; policy?: string },
  ): Promise<{ ok: boolean; portfolioId: string; reason?: string }> {
    let input = { ...budget };
    const policy = normalizePortfolioPolicy(budget.policy);
    if (policy !== 'NO_CAP' && (!policy || (policy === 'DATE_RANGE' && !portfolioYmd(budget.startDate)) || !budget.currencyCode)) {
      const live = await this.getPortfolioBudget(portfolioId).catch(() => undefined);
      if (live) {
        input = {
          ...input,
          policy: budget.policy ?? (live['policy'] as string | undefined),
          currencyCode: budget.currencyCode ?? (live['currencyCode'] as string | undefined),
          startDate: portfolioYmd(budget.startDate) ?? portfolioYmd(live['startDate']),
          endDate: portfolioYmd(budget.endDate) ?? portfolioYmd(live['endDate']),
        };
      }
    }
    const built = portfolioBudgetBody(input);
    if (!built.ok) return { ok: false, portfolioId, reason: built.reason };
    const raw = (await this.updatePortfolio({ portfolioId, budget: built.budget })) as Record<string, unknown>;
    const obj = raw?.['portfolios'] as Record<string, unknown> | undefined;
    const success = (obj?.['success'] as Record<string, unknown>[] | undefined) ?? [];
    const error = (obj?.['error'] as Record<string, unknown>[] | undefined) ?? [];
    if (success.some((s) => String(s?.['portfolioId']) === String(portfolioId)) || (success.length > 0 && error.length === 0)) {
      return { ok: true, portfolioId };
    }
    const reason = error[0]?.['description'] ?? error[0]?.['details'] ?? 'Amazon did not confirm the portfolio budget update';
    return { ok: false, portfolioId, reason: String(reason) };
  }

  async getBudgetRecommendedEvents(campaignId: string): Promise<unknown> {
    return this.get<unknown>(`/v2/sp/campaigns/${campaignId}/budget/recommendations/events`);
  }

  /**
   * @param entities Optional collector: when given, EVERY listed keyword (bid or not) is
   *   pushed onto it with its text, match type, state and placement. Same API calls.
   * @param status Optional: set to whether the listing completed. A listing cut short (page
   *   cap, repeated nextToken) still returns what it read, for bids, but must not replace
   *   a stored complete copy. Keywords repeated across pages are kept once.
   */
  async listAllSpKeywords(entities?: KeywordEntity[], status?: ListingStatus): Promise<{ keywordId: string; bid: number }[]> {
    type Kw = { keywordId: string; bid?: number; campaignId?: string; adGroupId?: string; keywordText?: string; matchType?: string; state?: string };
    const paged = await collectPages<Kw>({
      maxPages: SP_KEYWORDS_MAX_PAGES,
      key: (kw) => String(kw.keywordId),
      fetchPage: async (token) => {
        const body: Record<string, unknown> = { count: 500 };
        if (token) body['nextToken'] = token;
        const resp = await this.post<{ nextToken?: string; keywords?: Kw[] }>('/sp/keywords/list', body, 'application/vnd.spKeyword.v3+json');
        return { items: (resp?.keywords ?? []).filter((k) => k?.keywordId), next: resp?.nextToken };
      },
    });
    return this.keywordListing('listAllSpKeywords', paged, entities, status);
  }

  /** @param entities Optional collector, @param status completeness — see listAllSpKeywords. */
  async listAllSbKeywords(entities?: KeywordEntity[], status?: ListingStatus): Promise<{ keywordId: string; bid: number }[]> {
    const PAGE = 100;
    type Kw = { keywordId?: string; bid?: number; state?: string; campaignId?: string | number; adGroupId?: string | number; keywordText?: string; matchType?: string };
    const paged = await collectPages<Kw>({
      maxPages: SB_KEYWORDS_MAX_PAGES,
      key: (kw) => String(kw.keywordId),
      // startIndex paging, carried as the token: a short page is the last one.
      fetchPage: async (token) => {
        const startIndex = Number(token ?? 0);
        // SB moved off the /v2 namespace: the correct endpoint is GET /sb/keywords with the
        // sbkeyword.v3 vendor media type. (/v2/sb/keywords returns 404; plain Accept returns 406.)
        const resp = await this.get<Kw[]>(
          `/sb/keywords?startIndex=${startIndex}&count=${PAGE}&stateFilter=enabled,paused`,
          undefined,
          'application/vnd.sbkeyword.v3+json',
        );
        const page = Array.isArray(resp) ? resp : [];
        return { items: page.filter((k) => k?.keywordId), next: page.length < PAGE ? null : String(startIndex + PAGE) };
      },
    });
    return this.keywordListing('listAllSbKeywords', paged, entities, status);
  }

  /** Bids and (optionally) entities from a keyword listing, plus its completeness. */
  private keywordListing(
    name: string,
    paged: Paged<{ keywordId?: string; bid?: number; campaignId?: string | number; adGroupId?: string | number; keywordText?: string; matchType?: string; state?: string }>,
    entities?: KeywordEntity[],
    status?: ListingStatus,
  ): { keywordId: string; bid: number }[] {
    const all: { keywordId: string; bid: number }[] = [];
    for (const kw of paged.items) {
      if (kw.keywordId && kw.bid != null) all.push({ keywordId: String(kw.keywordId), bid: Number(kw.bid) });
      if (entities && kw.keywordId && kw.keywordText) {
        entities.push({
          keywordId: String(kw.keywordId),
          campaignId: String(kw.campaignId ?? ''),
          adGroupId: String(kw.adGroupId ?? ''),
          keywordText: String(kw.keywordText),
          matchType: String(kw.matchType ?? '').toUpperCase(),
          state: String(kw.state ?? '').toUpperCase(),
          bid: kw.bid != null ? Number(kw.bid) : null,
        });
      }
    }
    if (status) { status.complete = paged.complete; status.stop = paged.stop; }
    if (!paged.complete) {
      logger.warn(`ad-client: ${name} stopped early (${paged.stop}) after ${paged.pages} pages, returning ${all.length} keywords, possibly truncated`);
    }
    if (paged.duplicates) logger.info(`ad-client: ${name} dropped ${paged.duplicates} keywords repeated across pages`);
    return all;
  }

  /**
   * List all SD targets with their current bids, for bid-sync to populate
   * all_targeting_list (the SD rule engine's current-bid source). Mirrors
   * listAllSbKeywords' v2 paginated GET. Targets on vCPM/no-bid campaigns come back
   * with bid null/absent and are skipped (bid-only entities are what the engine needs).
   *
   * NOTE: verify the SD targets-list endpoint/response shape against the current
   * Amazon SD API before relying on live results (same caveat class as SB).
   */
  async listAllSdTargets(): Promise<{ targetId: string; bid: number }[]> {
    const all: { targetId: string; bid: number }[] = [];
    const PAGE = 100;
    let startIndex = 0;
    let pageNum = 0;

    while (pageNum < SD_TARGETS_MAX_PAGES) {
      const resp = await this.get<Array<{ targetId?: string; bid?: number; state?: string }>>(
        `/sd/targets?startIndex=${startIndex}&count=${PAGE}&stateFilter=enabled,paused`,
      );
      const page = Array.isArray(resp) ? resp : [];
      for (const tg of page) {
        if (tg.targetId && tg.bid != null) {
          all.push({ targetId: String(tg.targetId), bid: Number(tg.bid) });
        }
      }
      pageNum++;
      if (page.length < PAGE) break;
      startIndex += PAGE;
    }

    if (pageNum >= SD_TARGETS_MAX_PAGES) {
      logger.warn(
        `ad-client: listAllSdTargets hit MAX_PAGES=${SD_TARGETS_MAX_PAGES}, ` +
        `returning ${all.length} targets, possibly truncated`,
      );
    }

    return all;
  }

  /**
   * The optimization rules (cost control) of one SD ad group, as Amazon answers them. A read:
   * campaign-sync uses it to tell ad groups whose bids Amazon sets (utils/sd-bid-control.util.ts
   * parses the answer; its populated shape is not confirmed, so it is passed through raw).
   */
  async getSdAdGroupOptimizationRules(adGroupId: string): Promise<unknown> {
    // A probe run up to 30 times per sync: no retries, so an endpoint that answers 5xx
    // costs one quick call instead of a 30 s retry budget each time.
    return this.send<unknown>('GET', `/sd/adGroups/${encodeURIComponent(String(adGroupId))}/optimizationRules`, { noRetry: true });
  }

  /**
   * The LIVE state of specific SP product ads.
   *
   * Live state is the reason this exists. sp_advertised_product_report already maps
   * ASIN → ad id, but carries no ad state, and the inventory guard must not pause an
   * ad the seller already paused: doing so would record that ad as "paused by us"
   * and re-enable it later, overriding a deliberate decision. So the guard pauses
   * only ads Amazon reports as ENABLED right now.
   *
   * Filtered by ad id, not by campaign: the caller already knows exactly which ads
   * it cares about, and asking by campaign would page through every ad in those
   * campaigns — tens of thousands on a large account — to use a handful.
   *
   * `states` is passed as a stateFilter AND re-checked by the caller, so a filter
   * Amazon ignores cannot quietly widen what gets paused.
   */
  /**
   * Every SP product ad of the profile in the given states (POST /sp/productAds/list with a
   * stateFilter, paged by nextToken). For "products with stock and no campaign".
   */
  async listAllSpProductAds(states: string[] = ['ENABLED']): Promise<ProductAdRow[]> {
    const out: ProductAdRow[] = [];
    const seen = new Set<string>();
    let nextToken: string | undefined;
    for (let page = 0; page < 200; page++) {
      const resp = await this.post<{ nextToken?: string; productAds?: Array<Record<string, unknown>> }>(
        '/sp/productAds/list',
        { maxResults: 500, stateFilter: { include: states }, ...(nextToken ? { nextToken } : {}) },
        'application/vnd.spProductAd.v3+json',
      );
      for (const ad of resp.productAds ?? []) {
        const adId = String(ad['adId'] ?? '').trim();
        if (!adId || seen.has(adId)) continue;
        seen.add(adId);
        const asin = String(ad['asin'] ?? '').trim().toUpperCase();
        const sku = String(ad['sku'] ?? '').trim();
        out.push({
          adId, campaignId: String(ad['campaignId'] ?? ''), adGroupId: String(ad['adGroupId'] ?? ''),
          state: String(ad['state'] ?? '').toUpperCase(), ...(asin && { asin }), ...(sku && { sku }),
        });
      }
      nextToken = resp.nextToken || undefined;
      if (!nextToken) break;
    }
    return out;
  }

  async listSpProductAds(opts: { adIds: string[]; states?: string[] }): Promise<ProductAdRow[]> {
    const adIds = [...new Set(opts.adIds.map(id => String(id ?? '').trim()).filter(Boolean))];
    if (!adIds.length) return [];

    const out: ProductAdRow[] = [];
    const seen = new Set<string>();

    // Chunked because the filter array has its own size limit; each chunk paginates
    // independently. A chunk normally returns in one page.
    for (let i = 0; i < adIds.length; i += LIST_FILTER_CHUNK) {
      const chunk = adIds.slice(i, i + LIST_FILTER_CHUNK);
      let nextToken: string | undefined;
      let page = 0;

      do {
        const body: Record<string, unknown> = {
          maxResults: 500,
          adIdFilter: { include: chunk },
          ...(opts.states?.length && { stateFilter: { include: opts.states } }),
          ...(nextToken && { nextToken }),
        };

        const resp = await this.post<{
          nextToken?: string;
          productAds?: Array<Record<string, unknown>>;
        }>('/sp/productAds/list', body, 'application/vnd.spProductAd.v3+json');

        for (const ad of resp.productAds ?? []) {
          const adId = String(ad['adId'] ?? '').trim();
          // A duplicate can only arrive from overlapping pages; dropping it here
          // keeps the caller's per-ASIN counts honest.
          if (!adId || seen.has(adId)) continue;
          seen.add(adId);
          const asin = String(ad['asin'] ?? '').trim().toUpperCase();
          const sku  = String(ad['sku']  ?? '').trim();
          out.push({
            adId,
            campaignId: String(ad['campaignId'] ?? ''),
            adGroupId:  String(ad['adGroupId'] ?? ''),
            state:      String(ad['state'] ?? '').toUpperCase(),
            ...(asin && { asin }),
            ...(sku  && { sku }),
          });
        }

        nextToken = resp.nextToken;
        page++;
      } while (nextToken && page < SP_PRODUCT_ADS_MAX_PAGES);

      if (nextToken) {
        logger.warn(
          `ad-client: listSpProductAds hit MAX_PAGES=${SP_PRODUCT_ADS_MAX_PAGES} for an ad-id chunk ` +
          `- returning ${out.length} ads so far, possibly truncated`,
        );
      }
    }

    return out;
  }

  /**
   * Sponsored Display product ads with their live state.
   *
   * Unlike the SP listing this one cannot ask for specific ad ids: SD is on the
   * v2 shape, which pages the whole account through startIndex/count and offers
   * only a stateFilter. So the caller filters the returned rows down to the ads it
   * cares about. That is acceptable here because the guard reads this list only on
   * a day when some product actually has to be paused, which is rare — but it is
   * the reason the SP path uses an id filter and this one does not.
   *
   * NOTE: verify the endpoint and response shape against the current Amazon SD API
   * before relying on live results — same caveat class as listAllSdTargets.
   */
  async listSdProductAds(opts?: { states?: string[] }): Promise<ProductAdRow[]> {
    const all: ProductAdRow[] = [];
    const seen = new Set<string>();
    const PAGE = 100;
    const stateFilter = (opts?.states?.length ? opts.states : ['enabled', 'paused'])
      .map(s => s.toLowerCase())
      .join(',');

    let startIndex = 0;
    let pageNum = 0;

    while (pageNum < SD_PRODUCT_ADS_MAX_PAGES) {
      const resp = await this.get<Array<Record<string, unknown>>>(
        `/sd/productAds?startIndex=${startIndex}&count=${PAGE}&stateFilter=${stateFilter}`,
      );
      const page = Array.isArray(resp) ? resp : [];

      for (const ad of page) {
        const adId = String(ad['adId'] ?? '').trim();
        if (!adId || seen.has(adId)) continue;
        seen.add(adId);
        const asin = String(ad['asin'] ?? '').trim().toUpperCase();
        const sku = String(ad['sku'] ?? '').trim();
        all.push({
          adId,
          campaignId: String(ad['campaignId'] ?? ''),
          adGroupId: String(ad['adGroupId'] ?? ''),
          state: String(ad['state'] ?? '').toUpperCase(),
          ...(asin && { asin }),
          ...(sku && { sku }),
        });
      }

      pageNum++;
      if (page.length < PAGE) break;
      startIndex += PAGE;
    }

    if (pageNum >= SD_PRODUCT_ADS_MAX_PAGES) {
      logger.warn(
        `ad-client: listSdProductAds hit MAX_PAGES=${SD_PRODUCT_ADS_MAX_PAGES}, ` +
        `returning ${all.length} ads, possibly truncated`,
      );
    }

    return all;
  }
}

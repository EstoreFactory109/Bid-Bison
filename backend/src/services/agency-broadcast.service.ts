import { userManagementRepository } from '../repositories/user-management.repository.js';
import { rulePresetService } from './rule-preset.service.js';
import { advertisingService, parseSubRule, SBSD_ALLOWED_ACTIONS } from './advertising.service.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { isAgencyUserType } from '../constants/user-types.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { getPresetByKey } from '../config/rule-presets.js';
import { logger } from '../utils/logger.js';
import { parseStrategyAdType } from '../utils/ad-type.util.js';
import { withLock } from '../utils/keyed-mutex.util.js';
import { agencyBroadcastStatusRepository, type BroadcastType } from '../repositories/agency-broadcast-status.repository.js';
import { getExchangeRates } from '../lib/exchange-rate.client.js';
import type { MasterRuleInput } from '../types/advertising.types.js';

// Caps how many client tenant-DB operations run simultaneously per broadcast call. Without
// this, `clients.map(...)` fired straight into Promise.all/allSettled opened one new tenant
// connection pool (5 connections each) and ran one query chain per client, all at once — for
// an agency with N clients that's up to 5×N simultaneous MySQL connection attempts and N
// result sets resident together, with N unbounded (getSellerIdsForAgency has no LIMIT).
// Every per-client callback in this file already catches its own errors internally and never
// rejects, so bounding concurrency here changes nothing about which clients succeed or fail —
// only how many run at once. Results are returned in input order (not completion order),
// which is a *stronger* guarantee than before: nothing here previously guaranteed any order.
const BROADCAST_CONCURRENCY = 5;

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = nextIndex++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

// Last-resort seed only — used when neither a live fetch nor the Redis cache has ever
// produced a rate (see exchange-rate.client.ts's getExchangeRates). Not meant to stay
// accurate on its own; it exists so the system is never left with nothing. Covers every
// currency exchangerate-api.com returns, not just the marketplaces this app currently
// supports, so a newly added marketplace never silently falls through to a 1:1 default.
export const USD_EXCHANGE_RATES: Record<string, number> = {
  USD: 1.0,
  AED: 3.6725,
  AFN: 65.7361,
  ALL: 80.7859,
  AMD: 366.2779,
  ANG: 1.79,
  AOA: 923.7214,
  ARS: 1496.3132,
  AUD: 1.4176,
  AWG: 1.79,
  AZN: 1.6996,
  BAM: 1.6931,
  BBD: 2.0,
  BDT: 123.7325,
  BGN: 1.6931,
  BHD: 0.376,
  BIF: 2989.7067,
  BMD: 1.0,
  BND: 1.2813,
  BOB: 12.134,
  BRL: 5.1211,
  BSD: 1.0,
  BTN: 95.134,
  BWP: 13.7635,
  BYN: 2.9433,
  BZD: 2.0,
  CAD: 1.4024,
  CDF: 2277.6539,
  CHF: 0.8078,
  CLF: 0.0231,
  CLP: 912.0131,
  CNH: 6.7481,
  CNY: 6.7622,
  COP: 3198.3009,
  CRC: 453.2848,
  CUP: 24.0,
  CVE: 95.4544,
  CZK: 20.9453,
  DJF: 177.721,
  DKK: 6.4609,
  DZD: 132.8312,
  EGP: 49.8029,
  ERN: 15.0,
  ETB: 161.3118,
  EUR: 0.8657,
  FJD: 2.2128,
  FKP: 0.7426,
  FOK: 6.4611,
  GBP: 0.7425,
  GEL: 2.6197,
  GGP: 0.7426,
  GHS: 11.7331,
  GIP: 0.7426,
  GMD: 74.4953,
  GNF: 8783.5544,
  GTQ: 7.6241,
  GYD: 209.3266,
  HKD: 7.844,
  HNL: 26.7967,
  HRK: 6.5225,
  HTG: 130.8699,
  HUF: 313.2753,
  IDR: 17925.347,
  ILS: 3.0047,
  IMP: 0.7426,
  INR: 95.1671,
  IQD: 1311.7708,
  IRR: 1296113.74,
  ISK: 122.8143,
  JEP: 0.7426,
  JMD: 158.5225,
  JOD: 0.709,
  JPY: 157.6096,
  KES: 129.3566,
  KGS: 87.5314,
  KHR: 4044.3901,
  KID: 1.4176,
  KMF: 425.8874,
  KRW: 1423.6229,
  KWD: 0.3086,
  KYD: 0.8333,
  KZT: 469.6618,
  LAK: 22462.6319,
  LBP: 89500.0,
  LKR: 335.5883,
  LRD: 180.3547,
  LSL: 16.3237,
  LYD: 6.3702,
  MAD: 9.3135,
  MDL: 17.4179,
  MGA: 4293.9948,
  MKD: 53.39,
  MMK: 2099.8432,
  MNT: 3630.374,
  MOP: 8.0792,
  MRU: 40.1912,
  MUR: 46.9945,
  MVR: 15.4501,
  MWK: 1740.462,
  MXN: 17.2323,
  MYR: 4.0933,
  MZN: 63.781,
  NAD: 16.3237,
  NGN: 1362.2605,
  NIO: 36.7772,
  NOK: 9.5241,
  NPR: 152.2144,
  NZD: 1.6999,
  OMR: 0.3845,
  PAB: 1.0,
  PEN: 3.3859,
  PGK: 4.4433,
  PHP: 60.7465,
  PKR: 278.009,
  PLN: 3.7243,
  PYG: 5968.6974,
  QAR: 3.64,
  RON: 4.5453,
  RSD: 101.6864,
  RUB: 81.0778,
  RWF: 1473.0218,
  SAR: 3.75,
  SBD: 7.9565,
  SCR: 14.2904,
  SDG: 544.4368,
  SEK: 9.4879,
  SGD: 1.2813,
  SHP: 0.7426,
  SLE: 24.6203,
  SLL: 24620.281,
  SOS: 572.0417,
  SRD: 38.1341,
  SSP: 5072.2821,
  STN: 21.2092,
  SYP: 121.7834,
  SZL: 16.3237,
  THB: 33.1197,
  TJS: 9.2354,
  TMT: 3.5003,
  TND: 2.9223,
  TOP: 2.3724,
  TRY: 47.5931,
  TTD: 6.7613,
  TVD: 1.4176,
  TWD: 32.2019,
  TZS: 2644.1716,
  UAH: 44.6975,
  UGX: 3704.551,
  UYU: 40.2048,
  UZS: 11895.0364,
  VES: 755.9001,
  VND: 26152.495,
  VUV: 119.3155,
  WST: 2.6972,
  XAF: 567.8498,
  XCD: 2.7,
  XCG: 1.79,
  XDR: 0.7317,
  XOF: 567.8498,
  XPF: 103.3035,
  YER: 238.2772,
  ZAR: 16.3239,
  ZMW: 19.0418,
  ZWG: 26.6313,
  ZWL: 26.6313,
};

function getMarketplaceName(marketplaceId: string): string {
  const m = getMarketplaceById(marketplaceId);
  if (!m) return marketplaceId;
  return `${m.name} (${m.sales_channel})`;
}

function getMarketplaceCurrency(marketplaceId: string): string {
  return getMarketplaceById(marketplaceId)?.currency_code ?? 'USD';
}

// `rates` is fetched once per broadcast/apply call (see getExchangeRates) and threaded
// through every per-marketplace conversion in that call — never fetched per-marketplace.
function convertBidFromUsd(amountUsd: number, marketplaceId: string, rates: Record<string, number>): number {
  const currency = getMarketplaceCurrency(marketplaceId);
  const rate = rates[currency] ?? 1;
  const converted = amountUsd * rate;
  return currency === 'JPY' ? Math.round(converted) : Math.round(converted * 100) / 100;
}

function convertSubRuleBids(subRules: any[], marketplaceId: string, rates: Record<string, number>): any[] {
  return subRules.map((sr) => ({
    ...sr,
    min_bid: sr.min_bid != null ? convertBidFromUsd(Number(sr.min_bid), marketplaceId, rates) : sr.min_bid,
    max_bid: sr.max_bid != null ? convertBidFromUsd(Number(sr.max_bid), marketplaceId, rates) : sr.max_bid,
  }));
}

/**
 * A broadcast rule shares ONE sub_rules array across every ad type the agency selects, but
 * Sponsored Brands only supports keyword-scoped bid actions and Sponsored Display only
 * supports target-scoped bid actions (Amazon's own API constraint — see
 * advertising.service.ts's assertAdTypeSupported, which this mirrors exactly). Broadcasting
 * the same sub-rule to every selected ad type without checking this is what caused "Sponsored
 * Display rules can target products/targets only" to fail an entire client even when only one
 * ad type's worth of sub-rules was actually incompatible.
 *
 * Sponsored Products has no restriction, so every sub-rule is compatible with it. For SB/SD,
 * a sub-rule is only compatible if its bid_change_type is a supported bid action AND its scope
 * (rule_type) — explicit or defaulted, same default assertAdTypeSupported uses — matches what
 * that ad type requires. Filtering here (before createRule is ever called) means a rule that
 * mixes keyword-scoped and target-scoped sub-rules for a multi-ad-type broadcast now routes
 * each sub-rule to only the ad type(s) it's valid for, instead of crashing the whole ad type.
 */
function isSubRuleCompatibleWithAdType(
  sub: { rule_type?: string | null; bid_change_type?: string | null },
  adType: string,
): boolean {
  if (adType === 'SPONSORED_PRODUCTS') return true;
  const wantScope = adType === 'SPONSORED_BRANDS' ? 'keywords' : 'targets';
  const action = String(sub.bid_change_type ?? '');
  if (!SBSD_ALLOWED_ACTIONS.has(action)) return false;
  const scope = String(sub.rule_type ?? wantScope);
  return scope === wantScope;
}

/**
 * Deletes only the existing master_rule_data row(s) for this (name, marketplace) that belong
 * to this SPECIFIC ad type, before a fresh one is created for it.
 *
 * The dedup delete used to match on just (name, marketplace_id), with no ad-type filter at
 * all. A multi-ad-type broadcast processes SP, then SB, then SD for the SAME marketplace in
 * one loop — each one's "dedup" delete was silently wiping out whichever ad type's row had
 * just been created by the PREVIOUS iteration (since it matched the same name+marketplace),
 * before the rule-evaluation worker ever got a chance to see it. Net effect: only the last ad
 * type processed for a given marketplace actually survived and ran — the others were created
 * then immediately deleted, so their "applied" status was misleading.
 *
 * Ad type isn't its own column — it's derived the same way parseStrategyAdType reads it
 * everywhere else (SB/SD stamp `{ad_type}` in `description`; anything else defaults to SP) —
 * so matching is done in JS against parseStrategyAdType's output per row, not attempted as a
 * JSON path expression in SQL, to guarantee it can never drift from the one true definition.
 */
async function deleteStaleRuleForAdType(
  clientPool: ReturnType<typeof getTenantPool>,
  name: string,
  marketplaceId: string,
  adType: string,
): Promise<void> {
  const [existingRows] = await clientPool.execute<any[]>(
    `SELECT id, description FROM master_rule_data
     WHERE name = ? AND marketplace_id = ? AND rule_mode != 'AI_STRATEGY'`,
    [name, marketplaceId],
  );
  const staleIds = (existingRows as Array<{ id: number; description: string | null }>)
    .filter((r) => parseStrategyAdType(r.description) === adType)
    .map((r) => r.id);
  if (staleIds.length === 0) return;

  const placeholders = staleIds.map(() => '?').join(', ');
  await clientPool.execute(`DELETE FROM rule_management WHERE master_rule_id IN (${placeholders})`, staleIds);
  await clientPool.execute(`DELETE FROM master_rule_data WHERE id IN (${placeholders})`, staleIds);
}

/**
 * Removes this agency's previously-broadcast AI strategy for one preset + marketplace from a
 * single client DB, so the caller can insert a fresh copy without stacking duplicates.
 *
 * Deliberately scoped by `broadcast_by_agency_id`: a client can also apply the same preset to
 * themselves from their own dashboard, and an automatic background replay must never destroy
 * that. (Note this is narrower than broadcastAiStrategy's own inline delete, which matches on
 * preset + marketplace alone and so also removes a client's self-applied strategy — that
 * pre-existing behaviour is intentionally left untouched here.)
 *
 * Sub-rules are deleted before their master rows, matching deleteStaleRuleForAdType and
 * deleteAgencyStrategy.
 */
async function deleteStaleStrategyForPreset(
  clientPool: ReturnType<typeof getTenantPool>,
  agencyId: number,
  presetKey: string,
  marketplaceId: string,
): Promise<void> {
  await clientPool.execute(
    `DELETE rm FROM rule_management rm
       INNER JOIN master_rule_data mrd ON rm.master_rule_id = mrd.id
     WHERE mrd.marketplace_id = ?
       AND mrd.rule_mode = 'AI_STRATEGY'
       AND JSON_VALID(mrd.description) = 1
       AND JSON_UNQUOTE(JSON_EXTRACT(mrd.description, '$.preset_key')) = ?
       AND JSON_EXTRACT(mrd.description, '$.broadcast_by_agency_id') = ?`,
    [marketplaceId, presetKey, agencyId],
  );
  await clientPool.execute(
    `DELETE FROM master_rule_data
     WHERE marketplace_id = ?
       AND rule_mode = 'AI_STRATEGY'
       AND JSON_VALID(description) = 1
       AND JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key')) = ?
       AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
    [marketplaceId, presetKey, agencyId],
  );
}

/**
 * Removes this agency's previously-broadcast day-parting config for one name + marketplace +
 * campaign type from a single client DB, so the caller can insert a fresh copy without stacking
 * duplicates.
 *
 * Day-parting spans four tables (day_parting_data, day_parting_configuration,
 * day_parting_campaign, plus the adv_day_parting bridge the execution worker reads, which is
 * keyed by campaign rather than by schedule). Rather than re-implement that teardown, this
 * resolves the matching schedule ids and delegates each to the repository's existing
 * deleteDayparting, which already unwinds all four correctly.
 *
 * Scoped by `broadcast_by_agency_id` so a schedule the client created themselves is never touched.
 */
async function deleteStaleDaypartingForIdentity(
  dbName: string,
  agencyId: number,
  name: string,
  marketplaceId: string,
  campaignType: string,
): Promise<void> {
  const clientPool = getTenantPool(dbName);
  const [rows] = await clientPool.execute<any[]>(
    `SELECT id FROM day_parting_data
     WHERE name = ? AND marketplace_id = ? AND campaign_type = ? AND broadcast_by_agency_id = ?`,
    [name, marketplaceId, campaignType, agencyId],
  );
  for (const row of rows as Array<{ id: number }>) {
    await advertisingRepository.deleteDayparting(dbName, row.id);
  }
}

/** Parses a raw DB column that should be a JSON array — tolerates it already being an array,
 * a JSON string, or missing/invalid (→ []). Used when replaying a stored master_rule_data row. */
function safeJsonArray(v: unknown): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string') return [];
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Same as safeJsonArray but for a JSON object column (days_data/timing_data). */
function safeJsonObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === 'object') return v as Record<string, unknown>;
  if (typeof v !== 'string') return {};
  try {
    const parsed = JSON.parse(v);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

interface BroadcastClientResult {
  clientId: number;
  clientName: string;
  email: string;
  status: 'applied' | 'failed' | 'no_campaigns';
  campaigns?: number;
  error?: string;
}

export interface BroadcastSummary {
  applied: number;
  failed: number;
  no_campaigns: number;
  total: number;
  results: BroadcastClientResult[];
}

const agencyBroadcastService = {
  async assertAgency(userId: string): Promise<void> {
    const user = await userManagementRepository.findById(userId);
    if (!user || !isAgencyUserType(user.user_type ?? 0)) {
      throw new Error('Forbidden: only agency accounts can use broadcast');
    }
  },

  async getClients(agencyId: string): Promise<Array<{ id: number; name: string; email: string; db_name: string }>> {
    const clientIds = await userManagementRepository.getSellerIdsForAgency(agencyId);
    if (clientIds.length === 0) return [];
    const users = await userManagementRepository.findSellersByIds(clientIds);
    return users
      .filter((u) => u.db_name)
      .map((u) => ({ id: u.id, name: u.name, email: u.email, db_name: u.db_name! }));
  },

  async getCampaigns(
    dbName: string,
    marketplaceId: string,
    campaignType: string,
  ): Promise<Array<{ campaign_id: string; campaign_name: string }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.execute<any[]>(
      `SELECT campaign_id, campaign_name
       FROM all_campaign_list
       WHERE marketplace_id = ? AND ad_type = ? AND UPPER(state) = 'ENABLED'`,
      [marketplaceId, campaignType],
    );
    return (rows as Array<{ campaign_id: string; campaign_name: string }>).filter((r) => r.campaign_id);
  },

  async getClientMarketplaceIds(dbName: string): Promise<string[]> {
    try {
      const pool = getTenantPool(dbName);
      const [rows] = await pool.execute<any[]>(
        `SELECT DISTINCT marketplace_id FROM all_campaign_list
           WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL AND marketplace_id != ''
         UNION
         SELECT DISTINCT marketplace_id FROM user_credentials
           WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL
             AND marketplace_id IS NOT NULL AND marketplace_id != ''
         UNION
         SELECT DISTINCT marketplace_id FROM user_data_scheduler
           WHERE marketplace_id IS NOT NULL AND marketplace_id != ''`,
      );
      return (rows as Array<{ marketplace_id: string }>).map((r) => r.marketplace_id).filter(Boolean);
    } catch (err) {
      logger.warn(`getClientMarketplaceIds: failed for db ${dbName}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  },

  /**
   * Explains why a broadcast (rule / AI strategy / day-parting) never landed on one client.
   * Live-probes the client's current campaigns first — no enabled campaigns of the relevant
   * ad type(s) is by far the most common reason, and needs no history at all. Only when the
   * client DOES have matching campaigns (so campaign availability isn't the explanation) does
   * this fall back to the exact error last recorded in agency_broadcast_status.
   */
  async explainNotApplied(
    agencyId: number,
    broadcastType: BroadcastType,
    broadcastKey: string,
    clientId: number,
    dbName: string,
    adTypes: string[],
  ): Promise<string> {
    let hasCampaigns = false;
    try {
      const marketplaceIds = await this.getClientMarketplaceIds(dbName);
      outer:
      for (const mktId of marketplaceIds) {
        for (const campType of adTypes) {
          const campaigns = await this.getCampaigns(dbName, mktId, campType);
          if (campaigns.length > 0) { hasCampaigns = true; break outer; }
        }
      }
    } catch {
      // Probe itself failed (e.g. tenant DB unreachable) — fall through to the stored outcome.
    }

    if (!hasCampaigns) {
      const typeLabel = adTypes.map((t) => t.replaceAll('_', ' ').toLowerCase()).join(', ');
      return `No enabled ${typeLabel} campaigns were found for this client.`;
    }

    const stored = await agencyBroadcastStatusRepository.getOutcome({
      agencyId, broadcastType, broadcastKey, clientId,
    }).catch(() => null);
    if (stored?.status === 'failed' && stored.error_message) return stored.error_message;
    return 'This client has matching campaigns, but the broadcast has not completed yet — try re-broadcasting.';
  },

  async getClientMarketplaces(agencyId: string): Promise<Array<{ marketplace_id: string; marketplace_name: string; client_count: number }>> {
    const clients = await this.getClients(agencyId);
    const counts = new Map<string, number>();

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
      try {
        const pool = getTenantPool(client.db_name);
        const [rows] = await pool.execute<any[]>(
          `SELECT DISTINCT marketplace_id FROM all_campaign_list
             WHERE UPPER(state) = 'ENABLED' AND marketplace_id IS NOT NULL AND marketplace_id != ''
           UNION
           SELECT DISTINCT marketplace_id FROM user_credentials
             WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL
               AND marketplace_id IS NOT NULL AND marketplace_id != ''
           UNION
           SELECT DISTINCT marketplace_id FROM user_data_scheduler
             WHERE marketplace_id IS NOT NULL AND marketplace_id != ''`,
        );
        for (const row of rows as Array<{ marketplace_id: string }>) {
          if (row.marketplace_id) counts.set(row.marketplace_id, (counts.get(row.marketplace_id) ?? 0) + 1);
        }
      } catch (err) {
        logger.warn(`getClientMarketplaces: skipped client ${client.id} (${client.db_name})`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    return Array.from(counts.entries())
      .map(([marketplace_id, client_count]) => ({
        marketplace_id,
        marketplace_name: getMarketplaceName(marketplace_id),
        client_count,
      }))
      .sort((a, b) => b.client_count - a.client_count);
  },

  async broadcastAiStrategy(
    agencyId: string,
    input: {
      preset_key: string;
      marketplace_id: string; // 'ALL' = every marketplace the client has
      marketplace_name?: string;
      campaign_type: string | string[];
      target_acos: number;
      break_even?: number;
      bid_floor?: number;
      bid_ceiling?: number;
    },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    const campaignTypes = Array.isArray(input.campaign_type) ? input.campaign_type : [input.campaign_type];
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];
    // Fetched once for this whole broadcast — never per client or per marketplace.
    const rates = await getExchangeRates(USD_EXCHANGE_RATES);

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const marketplaceIds = applyToAll
            ? await this.getClientMarketplaceIds(client.db_name)
            : [input.marketplace_id];

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            for (const campType of campaignTypes) {
              const campaigns = await this.getCampaigns(client.db_name, mktId, campType);
              if (campaigns.length === 0) continue;

              // Delete-then-create is not atomic, and several independent triggers can write
              // strategies to this same client concurrently (see keyed-mutex.util.ts). Serialize
              // per client DB so two writers can't both delete, then both insert.
              await withLock(client.db_name, async () => {
                // Dedup: hard-delete any existing AI strategy for this preset+marketplace in client DB.
                // CASE WHEN JSON_VALID guards against non-JSON descriptions (old rows, empty strings).
                // Try-catch ensures this never blocks the apply.
                try {
                  const clientPool = getTenantPool(client.db_name);
                  await clientPool.execute(
                    `DELETE rm FROM rule_management rm
                       INNER JOIN master_rule_data mrd ON rm.master_rule_id = mrd.id
                     WHERE mrd.marketplace_id = ?
                       AND mrd.rule_mode = 'AI_STRATEGY'
                       AND CASE WHEN JSON_VALID(mrd.description) = 1
                                 THEN JSON_UNQUOTE(JSON_EXTRACT(mrd.description, '$.preset_key'))
                                 ELSE NULL
                            END = ?`,
                    [mktId, input.preset_key],
                  );
                  await clientPool.execute(
                    `DELETE FROM master_rule_data
                     WHERE marketplace_id = ?
                       AND rule_mode = 'AI_STRATEGY'
                       AND CASE WHEN JSON_VALID(description) = 1
                                 THEN JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key'))
                                 ELSE NULL
                            END = ?`,
                    [mktId, input.preset_key],
                  );
                } catch {
                  // best-effort — proceed with apply
                }

                const bidFloor   = applyToAll ? convertBidFromUsd(input.bid_floor   ?? 0.2, mktId, rates) : input.bid_floor;
                const bidCeiling = applyToAll ? convertBidFromUsd(input.bid_ceiling ?? 2.5, mktId, rates) : input.bid_ceiling;
                const mktName    = getMarketplaceName(mktId);

                const applyResult = await rulePresetService.bulkApplyPreset(String(client.id), {
                  preset_key:       input.preset_key,
                  marketplace_id:   mktId,
                  marketplace_name: applyToAll ? mktName : (input.marketplace_name ?? mktName),
                  campaigns,
                  target_acos:      input.target_acos,
                  break_even:       input.break_even,
                  bid_floor:        bidFloor,
                  bid_ceiling:      bidCeiling,
                  activate:         true,
                  run_now:          false,
                });

                // Stamp each created strategy row with the agency ID so we can identify
                // agency-broadcast strategies independently of per-user-created ones.
                if (applyResult?.ids?.length) {
                  try {
                    const clientPool = getTenantPool(client.db_name);
                    const placeholders = applyResult.ids.map(() => '?').join(', ');
                    await clientPool.execute(
                      `UPDATE master_rule_data
                         SET description = JSON_SET(description, '$.broadcast_by_agency_id', ?)
                       WHERE id IN (${placeholders})
                         AND JSON_VALID(description) = 1`,
                      [Number(agencyId), ...applyResult.ids],
                    );
                  } catch {
                    // non-critical — broadcast still succeeded
                  }
                }
              });

              totalCampaigns += campaigns.length;
              anyApplied = true;
            }
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
            logger.info(`broadcastAiStrategy: applied for client ${client.id} (${client.name})`, {
              preset_key: input.preset_key, campaigns: totalCampaigns,
            });
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'ai_strategy', broadcastKey: input.preset_key,
              clientId: client.id, status: 'applied', campaigns: totalCampaigns,
            });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
            logger.info(`broadcastAiStrategy: no matching campaigns for client ${client.id} (${client.name})`, {
              preset_key: input.preset_key, campaign_type: campaignTypes,
            });
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'ai_strategy', broadcastKey: input.preset_key,
              clientId: client.id, status: 'no_campaigns', campaigns: 0,
            });
          }
        } catch (err) {
          failed++;
          const message = err instanceof Error ? err.message : 'Unknown error';
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: message,
          });
          logger.error(`broadcastAiStrategy: failed for client ${client.id} (${client.name})`, {
            preset_key: input.preset_key, error: message,
          });
          await agencyBroadcastStatusRepository.recordOutcome({
            agencyId: Number(agencyId), broadcastType: 'ai_strategy', broadcastKey: input.preset_key,
            clientId: client.id, status: 'failed', errorMessage: message,
          });
        }
    });

    logger.info(`broadcastAiStrategy: summary for agency ${agencyId}`, {
      preset_key: input.preset_key, applied, no_campaigns, failed, total: clients.length,
    });

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async broadcastRule(
    agencyId: string,
    input: Omit<MasterRuleInput, 'campaign_list'> & { campaign_type: string | string[] },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    // Always apply to ALL marketplaces — agency broadcast is global by design
    const marketplaceMode = 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];
    // Fetched once for this whole broadcast — never per client or per marketplace.
    const rates = await getExchangeRates(USD_EXCHANGE_RATES);

    // Normalise campaign_type to an array so we can loop over ad types
    const campaignTypes = Array.isArray(input.campaign_type)
      ? input.campaign_type
      : [input.campaign_type];

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const marketplaceIds = await this.getClientMarketplaceIds(client.db_name);

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            for (const campType of campaignTypes) {
              const campaigns = await this.getCampaigns(client.db_name, mktId, campType);
              if (campaigns.length === 0) continue;

              const { campaign_type: _ct, ...ruleInput } = input;
              const convertedSubRules = Array.isArray(ruleInput.sub_rules)
                ? convertSubRuleBids(ruleInput.sub_rules, mktId, rates)
                : ruleInput.sub_rules;

              // A multi-ad-type broadcast shares one sub_rules array across every selected ad
              // type, but SB only accepts keyword-scoped bid actions and SD only accepts
              // target-scoped ones. Route each ad type only the sub-rules valid for it instead
              // of sending the whole array and letting createRule reject the entire ad type.
              const compatibleSubRules = Array.isArray(convertedSubRules)
                ? convertedSubRules.filter((sr) => isSubRuleCompatibleWithAdType(sr, campType))
                : convertedSubRules;
              if (Array.isArray(compatibleSubRules) && compatibleSubRules.length === 0) {
                logger.info(`broadcastRule: no sub-rules compatible with ${campType} for "${input.name}" — client ${client.id} (${client.name}), marketplace ${mktId}`);
                continue;
              }

              // Delete-then-create is not atomic, and several independent triggers can write
              // rules to this same client concurrently (see keyed-mutex.util.ts). Serialize per
              // client DB so two writers can't both delete, then both insert, leaving duplicates.
              await withLock(client.db_name, async () => {
                // Dedup: hard-delete only this ad type's existing row for this name/marketplace —
                // never another ad type's row (see deleteStaleRuleForAdType for why that matters).
                const clientPool = getTenantPool(client.db_name);
                await deleteStaleRuleForAdType(clientPool, input.name, mktId, campType);

                const campaign_list = Object.fromEntries(
                  campaigns.map((c) => [c.campaign_id, c.campaign_name || c.campaign_id]),
                );
                const ruleResult = await advertisingService.createRule(String(client.id), {
                  ...ruleInput,
                  sub_rules: compatibleSubRules,
                  advertising_type: campType as MasterRuleInput['advertising_type'],
                  marketplace_id: mktId,
                  campaign_list,
                });
                if (ruleResult?.id) {
                  try {
                    await clientPool.execute(
                      `UPDATE master_rule_data
                         SET description = JSON_SET(
                           CASE WHEN JSON_VALID(description) = 1 THEN description ELSE '{}' END,
                           '$.broadcast_by_agency_id', ?
                         )
                       WHERE id = ?`,
                      [Number(agencyId), ruleResult.id],
                    );
                  } catch {
                    // non-critical
                  }
                }
              });

              totalCampaigns += campaigns.length;
              anyApplied = true;
            }
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
            logger.info(`broadcastRule: applied "${input.name}" for client ${client.id} (${client.name})`, {
              campaigns: totalCampaigns, campaign_type: campaignTypes,
            });
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'rule', broadcastKey: input.name,
              clientId: client.id, status: 'applied', campaigns: totalCampaigns,
            });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
            logger.info(`broadcastRule: no matching campaigns for "${input.name}" — client ${client.id} (${client.name})`, {
              campaign_type: campaignTypes,
            });
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'rule', broadcastKey: input.name,
              clientId: client.id, status: 'no_campaigns', campaigns: 0,
            });
          }
        } catch (err) {
          failed++;
          const message = err instanceof Error ? err.message : 'Unknown error';
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: message,
          });
          logger.error(`broadcastRule: failed to apply "${input.name}" for client ${client.id} (${client.name})`, {
            campaign_type: campaignTypes, error: message,
          });
          await agencyBroadcastStatusRepository.recordOutcome({
            agencyId: Number(agencyId), broadcastType: 'rule', broadcastKey: input.name,
            clientId: client.id, status: 'failed', errorMessage: message,
          });
        }
    });

    logger.info(`broadcastRule: summary for agency ${agencyId}`, {
      rule_name: input.name, applied, no_campaigns, failed, total: clients.length,
    });

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  async getAiStrategyClientDetails(agencyId: string, presetKey: string) {
    await this.assertAgency(agencyId);
    const clients = await this.getClients(agencyId);

    // Every branch below always returns a value (never throws past this callback), so
    // mapWithConcurrency's result array already contains exactly what the old
    // `.filter(fulfilled).map(value)` step was selecting — 100% of entries, every time.
    const results = await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT id, name, rule_status, marketplace_id, marketplace_name, campaign_list
             FROM master_rule_data
             WHERE rule_mode = 'AI_STRATEGY'
               AND deleted_at IS NULL
               AND CASE WHEN JSON_VALID(description) = 1
                         THEN JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key'))
                         ELSE NULL
                    END = ?
             ORDER BY id DESC`,
            [presetKey],
          );

          const strategies = (rows as any[]).map((r) => {
            let campaigns: Record<string, string> = {};
            try { campaigns = JSON.parse(r.campaign_list); } catch { /* empty */ }
            return {
              id: r.id,
              name: r.name,
              rule_status: r.rule_status as string,
              marketplace_id: r.marketplace_id as string,
              marketplace_name: (r.marketplace_name as string) || getMarketplaceName(r.marketplace_id ?? ''),
              campaign_count: Object.keys(campaigns).length,
            };
          });

          return {
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: strategies.length > 0 ? ('applied' as const) : ('not_applied' as const),
            strategies,
            error: null as string | null,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unknown error';
          logger.warn(`getAiStrategyClientDetails: failed to read client ${client.id} (${client.db_name})`, {
            preset_key: presetKey, error: message,
          });
          return {
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'error' as const,
            strategies: [] as any[],
            error: message,
          };
        }
    });

    return {
      preset_key: presetKey,
      clients: results,
    };
  },

  /** Returns one entry per preset_key that this agency has broadcast to any client.
   * Aggregates campaign_count and client_count across all client tenant DBs. */
  async getAppliedStrategies(agencyId: string): Promise<Array<{
    id: number;
    preset_key: string;
    name: string;
    rule_status: string;
    target_acos: number | null;
    break_even: number | null;
    bid_floor: number | null;
    bid_ceiling: number | null;
    description: string;
    campaign_count: number;
    client_count: number;
  }>> {
    const clients = await this.getClients(agencyId);

    const byPreset = new Map<string, {
      id: number;
      preset_key: string;
      target_acos: number | null;
      break_even: number | null;
      bid_floor: number | null;
      bid_ceiling: number | null;
      description: string;
      campaign_count: number;
      client_set: Set<number>;
      active_count: number;
    }>();

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT id, rule_status, description, campaign_list
             FROM master_rule_data
             WHERE rule_mode = 'AI_STRATEGY'
               AND deleted_at IS NULL
               AND JSON_VALID(description) = 1
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
            [Number(agencyId)],
          );

          for (const row of rows as Array<{ id: number; rule_status: string; description: string; campaign_list: string }>) {
            let meta: Record<string, unknown> = {};
            try { meta = JSON.parse(row.description) as Record<string, unknown>; } catch { /* ok */ }

            const presetKey = String(meta['preset_key'] ?? '');
            if (!presetKey) continue;

            let campaignCount = 0;
            try {
              const cl = JSON.parse(String(row.campaign_list ?? '{}')) as Record<string, unknown>;
              campaignCount = Object.keys(cl).length;
            } catch { /* ok */ }

            if (!byPreset.has(presetKey)) {
              byPreset.set(presetKey, {
                id: row.id,
                preset_key: presetKey,
                target_acos: (meta['target_acos'] as number | null) ?? null,
                break_even: (meta['break_even'] as number | null) ?? null,
                bid_floor: (meta['bid_floor'] as number | null) ?? null,
                bid_ceiling: (meta['bid_ceiling'] as number | null) ?? null,
                description: row.description,
                campaign_count: 0,
                client_set: new Set<number>(),
                active_count: 0,
              });
            }

            const entry = byPreset.get(presetKey)!;
            entry.campaign_count += campaignCount;
            entry.client_set.add(client.id);
            if (row.rule_status === 'ACTIVE') entry.active_count++;
          }
        } catch (err) {
          logger.warn(`getAppliedStrategies: skipped client ${client.id} (${client.db_name})`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
    });

    return Array.from(byPreset.values()).map((e) => {
      const preset = getPresetByKey(e.preset_key);
      const { client_set, active_count, ...rest } = e;
      return {
        ...rest,
        name: preset?.name ?? e.preset_key,
        rule_status: active_count > 0 ? 'ACTIVE' : 'INACTIVE',
        client_count: client_set.size,
      };
    });
  },

  async broadcastDayParting(
    agencyId: string,
    input: {
      name: string;
      campaign_type: string;
      marketplace_id: string; // 'ALL' = every marketplace the client has
      days_data: object;
      timing_data: object;
      dayparting_configuration: Array<{ day_name: string; time_value: string; cell_value: number }>;
    },
  ): Promise<BroadcastSummary> {
    const clients = await this.getClients(agencyId);
    const applyToAll = input.marketplace_id === 'ALL';
    let applied = 0, failed = 0, no_campaigns = 0;
    const results: BroadcastClientResult[] = [];

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const marketplaceIds = applyToAll
            ? await this.getClientMarketplaceIds(client.db_name)
            : [input.marketplace_id];

          let totalCampaigns = 0;
          let anyApplied = false;

          for (const mktId of marketplaceIds) {
            const campaigns = await this.getCampaigns(client.db_name, mktId, input.campaign_type);
            if (campaigns.length === 0) continue;

            // Serialize per client DB so concurrent writers can't interleave (see
            // keyed-mutex.util.ts), and replace this agency's previous copy rather than
            // stacking another one — re-broadcasting the same config would otherwise add a
            // duplicate schedule every time.
            await withLock(client.db_name, async () => {
              await deleteStaleDaypartingForIdentity(
                client.db_name, Number(agencyId), input.name, mktId, input.campaign_type,
              ).catch(() => { /* best-effort — never block the apply */ });

              const daypartingResult = await advertisingService.createDayparting(String(client.id), {
                ...input,
                marketplace_id: mktId,
                campaign_list: campaigns.map((c) => ({
                  campaign_id:   c.campaign_id,
                  campaign_name: c.campaign_name,
                })),
              });

              if (daypartingResult?.id) {
                try {
                  const clientPool = getTenantPool(client.db_name);
                  await clientPool.execute(
                    `UPDATE day_parting_data SET broadcast_by_agency_id = ? WHERE id = ?`,
                    [Number(agencyId), daypartingResult.id],
                  );
                } catch {
                  // non-critical — broadcast still succeeded
                }
              }
            });

            totalCampaigns += campaigns.length;
            anyApplied = true;
          }

          if (anyApplied) {
            applied++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'applied', campaigns: totalCampaigns });
            logger.info(`broadcastDayParting: applied "${input.name}" for client ${client.id} (${client.name})`, {
              campaigns: totalCampaigns,
            });
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'day_parting', broadcastKey: input.name,
              clientId: client.id, status: 'applied', campaigns: totalCampaigns,
            });
          } else {
            no_campaigns++;
            results.push({ clientId: client.id, clientName: client.name, email: client.email, status: 'no_campaigns', campaigns: 0 });
            logger.info(`broadcastDayParting: no matching campaigns for "${input.name}" — client ${client.id} (${client.name})`);
            await agencyBroadcastStatusRepository.recordOutcome({
              agencyId: Number(agencyId), broadcastType: 'day_parting', broadcastKey: input.name,
              clientId: client.id, status: 'no_campaigns', campaigns: 0,
            });
          }
        } catch (err) {
          failed++;
          const message = err instanceof Error ? err.message : 'Unknown error';
          results.push({
            clientId: client.id,
            clientName: client.name,
            email: client.email,
            status: 'failed',
            error: message,
          });
          logger.error(`broadcastDayParting: failed to apply "${input.name}" for client ${client.id} (${client.name})`, {
            error: message,
          });
          await agencyBroadcastStatusRepository.recordOutcome({
            agencyId: Number(agencyId), broadcastType: 'day_parting', broadcastKey: input.name,
            clientId: client.id, status: 'failed', errorMessage: message,
          });
        }
    });

    logger.info(`broadcastDayParting: summary for agency ${agencyId}`, {
      name: input.name, applied, no_campaigns, failed, total: clients.length,
    });

    return { applied, failed, no_campaigns, total: clients.length, results };
  },

  /** Returns one entry per rule name this agency has broadcast, aggregated across all client DBs. */
  async getAppliedRules(agencyId: string): Promise<Array<{
    name: string;
    rule_type: string;
    rule_status: string;
    client_count: number;
    marketplace_count: number;
    campaign_count: number;
  }>> {
    const clients = await this.getClients(agencyId);

    const byName = new Map<string, {
      rule_type: string;
      client_set: Set<number>;
      marketplace_set: Set<string>;
      campaign_count: number;
      active_count: number;
    }>();

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT name, rule_type, rule_status, marketplace_id, campaign_list
             FROM master_rule_data
             WHERE rule_mode != 'AI_STRATEGY'
               AND deleted_at IS NULL
               AND JSON_VALID(description) = 1
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
            [Number(agencyId)],
          );
          for (const row of rows as Array<{ name: string; rule_type: string; rule_status: string; marketplace_id: string; campaign_list: string }>) {
            if (!row.name) continue;
            let campaignCount = 0;
            try { campaignCount = Object.keys(JSON.parse(String(row.campaign_list ?? '{}'))).length; } catch { /* ok */ }
            if (!byName.has(row.name)) {
              byName.set(row.name, { rule_type: row.rule_type || 'bid', client_set: new Set<number>(), marketplace_set: new Set<string>(), campaign_count: 0, active_count: 0 });
            }
            const entry = byName.get(row.name)!;
            entry.client_set.add(client.id);
            if (row.marketplace_id) entry.marketplace_set.add(row.marketplace_id);
            entry.campaign_count += campaignCount;
            if (row.rule_status === 'ACTIVE') entry.active_count++;
          }
        } catch (err) {
          logger.warn(`getAppliedRules: skipped client ${client.id} (${client.db_name})`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
    });

    return Array.from(byName.entries()).map(([name, e]) => ({
      name,
      rule_type: e.rule_type,
      rule_status: e.active_count > 0 ? 'ACTIVE' : 'INACTIVE',
      client_count: e.client_set.size,
      marketplace_count: e.marketplace_set.size,
      campaign_count: e.campaign_count,
    }));
  },

  /** Returns one entry per day-parting config name this agency has broadcast, aggregated across all client DBs. */
  async getAppliedDaypartings(agencyId: string): Promise<Array<{
    name: string;
    campaign_type: string;
    client_count: number;
  }>> {
    const clients = await this.getClients(agencyId);
    const byName = new Map<string, { campaign_type: string; client_set: Set<number> }>();

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT name, campaign_type FROM day_parting_data WHERE broadcast_by_agency_id = ?`,
            [Number(agencyId)],
          );
          for (const row of rows as Array<{ name: string; campaign_type: string }>) {
            if (!row.name) continue;
            if (!byName.has(row.name)) {
              byName.set(row.name, { campaign_type: row.campaign_type || 'SPONSORED_PRODUCTS', client_set: new Set<number>() });
            }
            byName.get(row.name)!.client_set.add(client.id);
          }
        } catch (err) {
          logger.warn(`getAppliedDaypartings: skipped client ${client.id} (${client.db_name})`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
    });

    return Array.from(byName.entries()).map(([name, e]) => ({
      name,
      campaign_type: e.campaign_type,
      client_count: e.client_set.size,
    }));
  },

  /**
   * Fetch full master_rule + sub_rules for a broadcast rule from the first available client DB.
   *
   * A rule broadcast with multiple ad types selected (e.g. SP + SB) creates one separate
   * `master_rule_data` row per ad type (see broadcastRule below) — all sharing the same
   * `name` and the same sub_rules definition, differing only in ad type + campaign scope.
   * `ad_type_variants` surfaces every one of those rows (ad type + campaign count) so the
   * View/Edit UI never silently hides a variant. `master_rule`/`sub_rules` stay as a single
   * representative variant (the first found) since the schedule/criteria/action are identical
   * across variants by construction.
   */
  async getRuleDetails(agencyId: string, ruleName: string) {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);

    for (const client of clients) {
      if (!client.db_name) continue;
      try {
        const pool = getTenantPool(client.db_name);
        const [masterRows] = await pool.execute<any[]>(
          `SELECT * FROM master_rule_data
           WHERE name = ?
             AND rule_mode != 'AI_STRATEGY'
             AND deleted_at IS NULL
             AND JSON_VALID(description) = 1
             AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?
           ORDER BY id ASC`,
          [ruleName, agencyIdNum],
        );
        if (!masterRows.length) continue;

        const variants = masterRows as Record<string, unknown>[];
        const representative = variants[0]!;

        // Each ad-type variant only stores the sub-rules compatible with it (SB: keyword-scoped
        // only, SD: target-scoped only, SP: everything — see isSubRuleCompatibleWithAdType), so
        // reading only the representative's own rule_management rows would silently drop
        // whichever sub-rules live under a DIFFERENT variant. Union across every variant instead,
        // deduped by rule_name (a sub-rule's identity), to reconstruct the full original set.
        const subRuleMap = new Map<string, Record<string, unknown>>();
        for (const variant of variants) {
          const [subRows] = await pool.execute<any[]>(
            `SELECT * FROM rule_management WHERE master_rule_id = ? ORDER BY id ASC`,
            [variant['id'] as number],
          );
          for (const row of subRows as Record<string, unknown>[]) {
            const key = String(row['rule_name'] ?? row['id']);
            if (!subRuleMap.has(key)) subRuleMap.set(key, row);
          }
        }

        const ad_type_variants = variants.map((v) => {
          let campaignCount = 0;
          try { campaignCount = Object.keys(JSON.parse(String(v['campaign_list'] ?? '{}'))).length; } catch { /* ok */ }
          return {
            advertising_type: parseStrategyAdType(v['description'] as string | null),
            master_rule_id: v['id'] as number,
            campaign_count: campaignCount,
          };
        });

        return { master_rule: representative, sub_rules: Array.from(subRuleMap.values()), ad_type_variants };
      } catch (err) {
        logger.warn(`getRuleDetails: failed reading client ${client.id} (${client.db_name}), trying next`, {
          rule_name: ruleName, error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return null;
  },

  /** Per-client status for a broadcast rule by name. */
  async getRuleClientDetails(agencyId: string, ruleName: string) {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);

    // Fetch once (not per client): which ad types this rule targets, so a "not applied"
    // client can be live-probed for matching campaigns — the dominant reason a broadcast
    // rule never lands on a given client, and one that doesn't need the status table at all.
    const ruleDetails = await this.getRuleDetails(agencyId, ruleName).catch(() => null);
    const ruleAdTypes = ruleDetails?.ad_type_variants?.length
      ? ruleDetails.ad_type_variants.map((v) => v.advertising_type)
      : ['SPONSORED_PRODUCTS'];

    // Every branch below always returns a value (never throws past this callback), so
    // mapWithConcurrency's result array already contains exactly what the old
    // `.filter(fulfilled).map(value)` step was selecting — 100% of entries, every time.
    const results = await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        try {
          const pool = getTenantPool(client.db_name);
          const [rows] = await pool.execute<any[]>(
            `SELECT id, rule_status, marketplace_id, marketplace_name, campaign_list, description
             FROM master_rule_data
             WHERE name = ?
               AND rule_mode != 'AI_STRATEGY'
               AND deleted_at IS NULL
               AND JSON_VALID(description) = 1
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?
             ORDER BY id DESC`,
            [ruleName, agencyIdNum],
          );
          const rules = (rows as any[]).map((r) => {
            let campaigns: Record<string, string> = {};
            try { campaigns = JSON.parse(r.campaign_list); } catch { /* empty */ }
            return {
              id: r.id as number,
              rule_status: r.rule_status as string,
              marketplace_id: r.marketplace_id as string,
              marketplace_name: (r.marketplace_name as string) || getMarketplaceName(r.marketplace_id ?? ''),
              campaign_count: Object.keys(campaigns).length,
              advertising_type: parseStrategyAdType(r.description as string | null),
            };
          });

          if (rules.length > 0) {
            return {
              clientId: client.id, clientName: client.name, email: client.email,
              status: 'applied' as const, rules, error: null as string | null, reason: null as string | null,
            };
          }

          const reason = await this.explainNotApplied(agencyIdNum, 'rule', ruleName, client.id, client.db_name, ruleAdTypes);
          return {
            clientId: client.id, clientName: client.name, email: client.email,
            status: 'not_applied' as const, rules: [] as any[], error: null as string | null, reason,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Unknown error';
          logger.warn(`getRuleClientDetails: failed to read client ${client.id} (${client.db_name})`, {
            rule_name: ruleName, error: message,
          });
          return {
            clientId: client.id, clientName: client.name, email: client.email,
            status: 'error' as const,
            rules: [] as any[],
            error: message,
            reason: null as string | null,
          };
        }
    });
    return {
      rule_name: ruleName,
      clients: results,
    };
  },

  /** Set rule_status on every instance of a broadcast rule across all client DBs. */
  async updateAgencyRuleStatus(
    agencyId: string,
    ruleName: string,
    status: 'ACTIVE' | 'INACTIVE',
  ): Promise<{ updated: number; failed: number; total: number }> {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);
    let updated = 0, failed = 0;

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        if (!client.db_name) return;
        try {
          const clientPool = getTenantPool(client.db_name);
          await clientPool.execute(
            `UPDATE master_rule_data
               SET rule_status = ?
             WHERE name = ?
               AND rule_mode != 'AI_STRATEGY'
               AND JSON_VALID(description) = 1
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
            [status, ruleName, agencyIdNum],
          );
          updated += 1;
          logger.info(`updateAgencyRuleStatus: set "${ruleName}" to ${status} for client ${client.id} (${client.db_name})`);
        } catch (err) {
          logger.warn(`updateAgencyRuleStatus: failed for client ${client.db_name} — ${(err as Error).message}`);
          failed += 1;
        }
    });

    logger.info(`updateAgencyRuleStatus: summary for agency ${agencyId}`, {
      rule_name: ruleName, status, updated, failed, total: clients.length,
    });

    return { updated, failed, total: clients.length };
  },

  /** Hard-delete a broadcast rule (by name) from every client DB under this agency. */
  async deleteAgencyRule(agencyId: string, ruleName: string): Promise<{ deleted: number; failed: number; total: number }> {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);
    let deleted = 0, failed = 0;
    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        if (!client.db_name) return;
        try {
          const clientPool = getTenantPool(client.db_name);
          await clientPool.execute(
            `DELETE rm FROM rule_management rm
               INNER JOIN master_rule_data mrd ON rm.master_rule_id = mrd.id
             WHERE mrd.name = ?
               AND mrd.rule_mode != 'AI_STRATEGY'
               AND JSON_VALID(mrd.description) = 1
               AND JSON_EXTRACT(mrd.description, '$.broadcast_by_agency_id') = ?`,
            [ruleName, agencyIdNum],
          );
          await clientPool.execute(
            `DELETE FROM master_rule_data
             WHERE name = ?
               AND rule_mode != 'AI_STRATEGY'
               AND JSON_VALID(description) = 1
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
            [ruleName, agencyIdNum],
          );
          deleted += 1;
          logger.info(`deleteAgencyRule: deleted "${ruleName}" from client ${client.id} (${client.db_name})`);
        } catch (err) {
          logger.warn(`deleteAgencyRule: failed for client ${client.db_name} — ${(err as Error).message}`);
          failed += 1;
        }
    });
    logger.info(`deleteAgencyRule: summary for agency ${agencyId}`, {
      rule_name: ruleName, deleted, failed, total: clients.length,
    });
    return { deleted, failed, total: clients.length };
  },

  /** Hard-delete an AI strategy (by preset_key) from every client DB under this agency.
   *  Only deletes rows stamped with this agency's broadcast_by_agency_id — never touches
   *  strategies the client independently applied themselves. */
  async deleteAgencyStrategy(agencyId: string, presetKey: string): Promise<{ deleted: number; failed: number; total: number }> {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);
    let deleted = 0;
    let failed = 0;

    await mapWithConcurrency(clients, BROADCAST_CONCURRENCY, async (client) => {
        if (!client.db_name) return;
        try {
          const clientPool = getTenantPool(client.db_name);
          // Delete sub-rules for matching master rows first
          await clientPool.execute(
            `DELETE rm FROM rule_management rm
               INNER JOIN master_rule_data mrd ON rm.master_rule_id = mrd.id
             WHERE mrd.rule_mode = 'AI_STRATEGY'
               AND JSON_VALID(mrd.description) = 1
               AND JSON_UNQUOTE(JSON_EXTRACT(mrd.description, '$.preset_key')) = ?
               AND JSON_EXTRACT(mrd.description, '$.broadcast_by_agency_id') = ?`,
            [presetKey, agencyIdNum],
          );
          // Then delete master rows
          await clientPool.execute(
            `DELETE FROM master_rule_data
             WHERE rule_mode = 'AI_STRATEGY'
               AND JSON_VALID(description) = 1
               AND JSON_UNQUOTE(JSON_EXTRACT(description, '$.preset_key')) = ?
               AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?`,
            [presetKey, agencyIdNum],
          );
          deleted += 1;
          logger.info(`deleteAgencyStrategy: deleted "${presetKey}" from client ${client.id} (${client.db_name})`);
        } catch (err) {
          logger.warn(`deleteAgencyStrategy: failed for client ${client.db_name} — ${(err as Error).message}`);
          failed += 1;
        }
    });

    logger.info(`deleteAgencyStrategy: summary for agency ${agencyId}`, {
      preset_key: presetKey, deleted, failed, total: clients.length,
    });

    return { deleted, failed, total: clients.length };
  },

  // ── Auto-apply existing broadcasts to a newly added client ──────────────────────────────

  /**
   * Like getRuleDetails, but with sub_rules JSON-parsed (via parseSubRule) so they can be fed
   * straight into advertisingService.createRule when replaying the rule onto a new client.
   */
  async getRuleDefinitionForReplay(agencyId: string, ruleName: string): Promise<{
    master: Record<string, unknown>;
    subRules: Array<ReturnType<typeof parseSubRule>>;
    adTypes: string[];
  } | null> {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);

    for (const client of clients) {
      if (!client.db_name) continue;
      try {
        const pool = getTenantPool(client.db_name);
        const [masterRows] = await pool.execute<any[]>(
          `SELECT * FROM master_rule_data
           WHERE name = ?
             AND rule_mode != 'AI_STRATEGY'
             AND deleted_at IS NULL
             AND JSON_VALID(description) = 1
             AND JSON_EXTRACT(description, '$.broadcast_by_agency_id') = ?
           ORDER BY id ASC`,
          [ruleName, agencyIdNum],
        );
        if (!masterRows.length) continue;

        const variants = masterRows as Record<string, unknown>[];
        const representative = variants[0]!;

        // Same reason as getRuleDetails: each ad-type variant only stores its own compatible
        // subset of sub-rules, so replaying just the representative's rule_management rows
        // would silently drop whichever sub-rules live under a different variant (e.g. an
        // SD-only target-scoped sub-rule would never reach the new client if the representative
        // happened to be the SB row). Union across every variant, deduped by rule_name.
        const subRuleMap = new Map<string, ReturnType<typeof parseSubRule>>();
        for (const variant of variants) {
          const [subRows] = await pool.execute<any[]>(
            `SELECT * FROM rule_management WHERE master_rule_id = ? ORDER BY id ASC`,
            [variant['id'] as number],
          );
          for (const raw of subRows as Record<string, unknown>[]) {
            const parsed = parseSubRule(raw);
            const key = String(raw['rule_name'] ?? raw['id']);
            if (!subRuleMap.has(key)) subRuleMap.set(key, parsed);
          }
        }

        return {
          master: representative,
          subRules: Array.from(subRuleMap.values()),
          adTypes: variants.map((v) => parseStrategyAdType(v['description'] as string | null)),
        };
      } catch {
        // try next client
      }
    }
    return null;
  },

  /**
   * Applies one already-broadcast rule (from getRuleDefinitionForReplay) to ONE client.
   * Mirrors broadcastRule's per-client apply logic exactly, just scoped to a single client
   * instead of looping over every client under the agency — used to replay an agency's
   * existing rules onto a client that was added after those rules were originally broadcast.
   */
  async applyRuleToClient(
    agencyId: string,
    client: { id: number; name: string; email: string; db_name: string },
    ruleName: string,
    definition: { master: Record<string, unknown>; subRules: Array<ReturnType<typeof parseSubRule>>; adTypes: string[] },
    rates: Record<string, number>,
  ): Promise<boolean> {
    const agencyIdNum = Number(agencyId);
    const master = definition.master;
    const campaignTypes = definition.adTypes.length ? definition.adTypes : ['SPONSORED_PRODUCTS'];

    try {
      const marketplaceIds = await this.getClientMarketplaceIds(client.db_name);
      let totalCampaigns = 0;
      let anyApplied = false;

      for (const mktId of marketplaceIds) {
        for (const campType of campaignTypes) {
          const campaigns = await this.getCampaigns(client.db_name, mktId, campType);
          if (campaigns.length === 0) continue;

          const convertedSubRules = convertSubRuleBids(definition.subRules, mktId, rates);

          // Same routing as broadcastRule: this rule's sub_rules were originally shared across
          // every ad type it was broadcast with, but SB/SD each only accept a subset of scopes.
          const compatibleSubRules = convertedSubRules.filter((sr) => isSubRuleCompatibleWithAdType(sr, campType));
          if (compatibleSubRules.length === 0) {
            logger.info(`applyRuleToClient: no sub-rules compatible with ${campType} for "${ruleName}" — client ${client.id} (${client.name}), marketplace ${mktId}`);
            continue;
          }

          // Delete-then-create is not atomic. This function is reached from the two automatic
          // replay triggers (a new client's DB migration completing, and that client's first
          // campaign sync landing), which can overlap with each other and with a manual
          // broadcast — so serialize per client DB (see keyed-mutex.util.ts).
          await withLock(client.db_name, async () => {
            const clientPool = getTenantPool(client.db_name);
            await deleteStaleRuleForAdType(clientPool, ruleName, mktId, campType);

            const campaign_list = Object.fromEntries(
              campaigns.map((c) => [c.campaign_id, c.campaign_name || c.campaign_id]),
            );

            const ruleResult = await advertisingService.createRule(String(client.id), {
              name: ruleName,
              rule_type: master['rule_type'] as MasterRuleInput['rule_type'],
              rule_status: (master['rule_status'] as MasterRuleInput['rule_status']) ?? 'ACTIVE',
              rule_mode: master['rule_mode'] as string | undefined,
              schedule_type: master['schedule_type'] as MasterRuleInput['schedule_type'],
              schedule_day: master['schedule_day'] as number | undefined,
              schedule_day_name: master['schedule_day_name'] as string | undefined,
              schedule_week_days: safeJsonArray(master['schedule_week_days']),
              asin_included: safeJsonArray(master['asin_included']),
              advertising_type: campType as MasterRuleInput['advertising_type'],
              marketplace_id: mktId,
              marketplace_name: getMarketplaceName(mktId),
              campaign_list,
              sub_rules: compatibleSubRules,
            });

            if (ruleResult?.id) {
              try {
                await clientPool.execute(
                  `UPDATE master_rule_data
                     SET description = JSON_SET(
                       CASE WHEN JSON_VALID(description) = 1 THEN description ELSE '{}' END,
                       '$.broadcast_by_agency_id', ?
                     )
                   WHERE id = ?`,
                  [agencyIdNum, ruleResult.id],
                );
              } catch {
                // non-critical
              }
            }
          });

          totalCampaigns += campaigns.length;
          anyApplied = true;
        }
      }

      if (anyApplied) {
        logger.info(`applyAgencyRulesToClient: rule "${ruleName}" applied for new client ${client.id} (${client.name})`, {
          campaigns: totalCampaigns,
        });
        await agencyBroadcastStatusRepository.recordOutcome({
          agencyId: agencyIdNum, broadcastType: 'rule', broadcastKey: ruleName,
          clientId: client.id, status: 'applied', campaigns: totalCampaigns,
        });
        return true;
      }
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'rule', broadcastKey: ruleName,
        clientId: client.id, status: 'no_campaigns', campaigns: 0,
      });
      return false;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      logger.error(`applyAgencyRulesToClient: rule "${ruleName}" failed for new client ${client.id} (${client.name})`, {
        error: message,
      });
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'rule', broadcastKey: ruleName,
        clientId: client.id, status: 'failed', errorMessage: message,
      });
      return false;
    }
  },

  /** Applies one already-broadcast AI strategy preset to ONE client. Mirrors broadcastAiStrategy's
   * per-client apply logic, scoped to a single client. */
  async applyStrategyToClient(
    agencyId: string,
    client: { id: number; name: string; email: string; db_name: string },
    strategy: { preset_key: string; target_acos: number | null; break_even: number | null; bid_floor: number | null; bid_ceiling: number | null },
    rates: Record<string, number>,
  ): Promise<boolean> {
    const agencyIdNum = Number(agencyId);
    const preset = getPresetByKey(strategy.preset_key);
    const campaignType = preset?.adType ?? 'SPONSORED_PRODUCTS';

    try {
      const marketplaceIds = await this.getClientMarketplaceIds(client.db_name);
      let totalCampaigns = 0;
      let anyApplied = false;

      for (const mktId of marketplaceIds) {
        const campaigns = await this.getCampaigns(client.db_name, mktId, campaignType);
        if (campaigns.length === 0) continue;

        // Serialize per client DB against the other concurrent writers (see keyed-mutex.util.ts),
        // and replace this agency's previous copy rather than stacking another one — this
        // function is reached from two automatic replay triggers, so without the delete every
        // replay would add a duplicate strategy.
        await withLock(client.db_name, async () => {
          await deleteStaleStrategyForPreset(
            getTenantPool(client.db_name), agencyIdNum, strategy.preset_key, mktId,
          ).catch(() => { /* best-effort — never block the apply */ });

          const bidFloor = convertBidFromUsd(strategy.bid_floor ?? 0.2, mktId, rates);
          const bidCeiling = convertBidFromUsd(strategy.bid_ceiling ?? 2.5, mktId, rates);

          const applyResult = await rulePresetService.bulkApplyPreset(String(client.id), {
            preset_key:       strategy.preset_key,
            marketplace_id:   mktId,
            marketplace_name: getMarketplaceName(mktId),
            campaigns,
            target_acos:      strategy.target_acos ?? 30,
            break_even:       strategy.break_even ?? undefined,
            bid_floor:        bidFloor,
            bid_ceiling:      bidCeiling,
            activate:         true,
            run_now:          false,
          });

          if (applyResult?.ids?.length) {
            try {
              const clientPool = getTenantPool(client.db_name);
              const placeholders = applyResult.ids.map(() => '?').join(', ');
              await clientPool.execute(
                `UPDATE master_rule_data
                   SET description = JSON_SET(description, '$.broadcast_by_agency_id', ?)
                 WHERE id IN (${placeholders})
                   AND JSON_VALID(description) = 1`,
                [agencyIdNum, ...applyResult.ids],
              );
            } catch {
              // non-critical
            }
          }
        });

        totalCampaigns += campaigns.length;
        anyApplied = true;
      }

      if (anyApplied) {
        logger.info(`applyAgencyRulesToClient: strategy "${strategy.preset_key}" applied for new client ${client.id} (${client.name})`, {
          campaigns: totalCampaigns,
        });
        await agencyBroadcastStatusRepository.recordOutcome({
          agencyId: agencyIdNum, broadcastType: 'ai_strategy', broadcastKey: strategy.preset_key,
          clientId: client.id, status: 'applied', campaigns: totalCampaigns,
        });
        return true;
      }
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'ai_strategy', broadcastKey: strategy.preset_key,
        clientId: client.id, status: 'no_campaigns', campaigns: 0,
      });
      return false;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      logger.error(`applyAgencyRulesToClient: strategy "${strategy.preset_key}" failed for new client ${client.id} (${client.name})`, {
        error: message,
      });
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'ai_strategy', broadcastKey: strategy.preset_key,
        clientId: client.id, status: 'failed', errorMessage: message,
      });
      return false;
    }
  },

  /** Fetches one already-broadcast day-parting config's full definition, ready to replay. */
  async getDaypartingDefinitionForReplay(agencyId: string, name: string): Promise<{
    campaign_type: string;
    days_data: Record<string, unknown>;
    timing_data: Record<string, unknown>;
    dayparting_configuration: Array<{ day_name: string; time_value: string; cell_value: number }>;
  } | null> {
    const clients = await this.getClients(agencyId);
    const agencyIdNum = Number(agencyId);

    for (const client of clients) {
      if (!client.db_name) continue;
      try {
        const pool = getTenantPool(client.db_name);
        const [rows] = await pool.execute<any[]>(
          `SELECT id, campaign_type, days_data, timing_data FROM day_parting_data
           WHERE name = ? AND broadcast_by_agency_id = ? ORDER BY id ASC LIMIT 1`,
          [name, agencyIdNum],
        );
        if (!rows.length) continue;
        const row = rows[0] as Record<string, unknown>;
        const [cfgRows] = await pool.execute<any[]>(
          `SELECT day_name, time_value, cell_value FROM day_parting_configuration WHERE day_parting_id = ?`,
          [row['id'] as number],
        );
        return {
          campaign_type: String(row['campaign_type'] ?? 'SPONSORED_PRODUCTS'),
          days_data: safeJsonObject(row['days_data']),
          timing_data: safeJsonObject(row['timing_data']),
          dayparting_configuration: (cfgRows as Array<{ day_name: string; time_value: string; cell_value: number }>).map((c) => ({
            day_name: c.day_name, time_value: c.time_value, cell_value: Number(c.cell_value),
          })),
        };
      } catch {
        // try next client
      }
    }
    return null;
  },

  /** Applies one already-broadcast day-parting config to ONE client. Mirrors broadcastDayParting's
   * per-client apply logic, scoped to a single client. */
  async applyDaypartingToClient(
    agencyId: string,
    client: { id: number; name: string; email: string; db_name: string },
    name: string,
    definition: { campaign_type: string; days_data: Record<string, unknown>; timing_data: Record<string, unknown>; dayparting_configuration: Array<{ day_name: string; time_value: string; cell_value: number }> },
  ): Promise<boolean> {
    const agencyIdNum = Number(agencyId);

    try {
      const marketplaceIds = await this.getClientMarketplaceIds(client.db_name);
      let totalCampaigns = 0;
      let anyApplied = false;

      for (const mktId of marketplaceIds) {
        const campaigns = await this.getCampaigns(client.db_name, mktId, definition.campaign_type);
        if (campaigns.length === 0) continue;

        // Serialize per client DB against the other concurrent writers (see keyed-mutex.util.ts),
        // and replace this agency's previous copy rather than stacking another one — this
        // function is reached from two automatic replay triggers, so without the delete every
        // replay would add a duplicate schedule.
        await withLock(client.db_name, async () => {
          await deleteStaleDaypartingForIdentity(
            client.db_name, agencyIdNum, name, mktId, definition.campaign_type,
          ).catch(() => { /* best-effort — never block the apply */ });

          const result = await advertisingService.createDayparting(String(client.id), {
            name,
            campaign_type: definition.campaign_type,
            marketplace_id: mktId,
            days_data: definition.days_data,
            timing_data: definition.timing_data,
            dayparting_configuration: definition.dayparting_configuration,
            campaign_list: campaigns.map((c) => ({ campaign_id: c.campaign_id, campaign_name: c.campaign_name })),
          });

          if (result?.id) {
            try {
              const clientPool = getTenantPool(client.db_name);
              await clientPool.execute(
                `UPDATE day_parting_data SET broadcast_by_agency_id = ? WHERE id = ?`,
                [agencyIdNum, result.id],
              );
            } catch {
              // non-critical
            }
          }
        });

        totalCampaigns += campaigns.length;
        anyApplied = true;
      }

      if (anyApplied) {
        await agencyBroadcastStatusRepository.recordOutcome({
          agencyId: agencyIdNum, broadcastType: 'day_parting', broadcastKey: name,
          clientId: client.id, status: 'applied', campaigns: totalCampaigns,
        });
        return true;
      }
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'day_parting', broadcastKey: name,
        clientId: client.id, status: 'no_campaigns', campaigns: 0,
      });
      return false;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      await agencyBroadcastStatusRepository.recordOutcome({
        agencyId: agencyIdNum, broadcastType: 'day_parting', broadcastKey: name,
        clientId: client.id, status: 'failed', errorMessage: message,
      });
      return false;
    }
  },

  /**
   * Replays every rule, AI strategy, and day-parting config this agency has already broadcast
   * onto ONE specific client. Used (a) right after a newly added client's tenant DB migration
   * finishes, and (b) again the first time that client's campaigns actually sync — since a
   * brand-new client has no connected Advertising API / campaigns yet, the first call will
   * mostly record `no_campaigns`, and the second call is what actually makes it take effect.
   * Best-effort per item — one rule/strategy/config failing never blocks the others.
   */
  async applyAgencyRulesToClient(agencyId: string, clientId: number): Promise<{
    rules: number; strategies: number; dayPartings: number;
  }> {
    const clientRow = await userManagementRepository.findById(String(clientId));
    if (!clientRow?.db_name) return { rules: 0, strategies: 0, dayPartings: 0 };
    const client = { id: Number(clientId), name: clientRow.name ?? '', email: clientRow.email ?? '', db_name: clientRow.db_name };

    const [ruleNames, strategies, dayPartings] = await Promise.all([
      this.getAppliedRules(agencyId),
      this.getAppliedStrategies(agencyId),
      this.getAppliedDaypartings(agencyId),
    ]);

    let rulesApplied = 0, strategiesApplied = 0, dayPartingsApplied = 0;

    // Fetched once for this whole client, only if there's actually a rule/strategy to
    // convert bids for — day-parting needs no currency conversion at all.
    const rates = ruleNames.length > 0 || strategies.length > 0
      ? await getExchangeRates(USD_EXCHANGE_RATES)
      : USD_EXCHANGE_RATES;

    for (const r of ruleNames) {
      const definition = await this.getRuleDefinitionForReplay(agencyId, r.name).catch(() => null);
      if (!definition) continue;
      if (await this.applyRuleToClient(agencyId, client, r.name, definition, rates)) rulesApplied++;
    }

    for (const s of strategies) {
      if (await this.applyStrategyToClient(agencyId, client, s, rates)) strategiesApplied++;
    }

    for (const dp of dayPartings) {
      const definition = await this.getDaypartingDefinitionForReplay(agencyId, dp.name).catch(() => null);
      if (!definition) continue;
      if (await this.applyDaypartingToClient(agencyId, client, dp.name, definition)) dayPartingsApplied++;
    }

    logger.info(`applyAgencyRulesToClient: agency ${agencyId} -> client ${clientId}`, {
      rules_applied: rulesApplied, rules_total: ruleNames.length,
      strategies_applied: strategiesApplied, strategies_total: strategies.length,
      day_partings_applied: dayPartingsApplied, day_partings_total: dayPartings.length,
    });

    return { rules: rulesApplied, strategies: strategiesApplied, dayPartings: dayPartingsApplied };
  },
};

export { agencyBroadcastService };

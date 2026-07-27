import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { logger } from '../utils/logger.js';

export interface StructuralInsight {
  available: true;
  kind: 'no_bid_keywords' | 'no_budget_campaigns' | 'no_bid_sd_targets';
  headline: string;
  detail: string;
  ctaLabel: string;
  ctaPath: string;
}

export type StructuralInsightResult = StructuralInsight | { available: false };

/**
 * Computes a single "aha moment" structural finding from LIVE Ads API data
 * (campaign/keyword/target structure), independent of the slow external report
 * pipeline (spend/sales data can take 1-2h+ to land; this is meant to be ready
 * within minutes of connecting). Deliberately NOT built on ai-optimization.service's
 * getStrategicInsights(), which depends on report tables.
 *
 * Errors on any individual API call are swallowed (that rule simply contributes 0) —
 * a partial/failed computation should still be able to return the best signal found,
 * or a graceful "no insight yet" rather than blowing up the caller.
 */
export async function computeStructuralInsight(dbName: string, marketplaceId: string): Promise<StructuralInsightResult> {
  const profiles = await getConnectedProfiles(dbName, marketplaceId);
  if (!profiles.length) return { available: false };

  let noBidKeywords = 0;
  let noBudgetCampaigns = 0;
  let noBidSdTargets = 0;

  for (const profileId of profiles) {
    const client = new AmazonAdvertisingClient(dbName, marketplaceId, profileId);
    noBidKeywords += await countNoBidSpKeywords(client);
    noBidKeywords += await countNoBidSbKeywords(client);
    noBudgetCampaigns += await countNoBudgetCampaigns(client);
    noBidSdTargets += await countNoBidSdTargets(client);
  }

  const candidates: Array<{ kind: StructuralInsight['kind']; count: number }> = [
    { kind: 'no_bid_keywords', count: noBidKeywords },
    { kind: 'no_budget_campaigns', count: noBudgetCampaigns },
    { kind: 'no_bid_sd_targets', count: noBidSdTargets },
  ];

  const best = candidates.reduce((a, b) => (b.count > a.count ? b : a));
  if (best.count === 0) return { available: false };

  return buildInsight(best.kind, best.count);
}

async function getConnectedProfiles(dbName: string, marketplaceId: string): Promise<string[]> {
  const pool = getTenantPool(dbName);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
     FROM user_credentials
     WHERE status=1 AND credential_type='Advertising-API' AND marketplace_id=?`,
    [marketplaceId],
  );
  return [...new Set(rows.map((r) => String(r['profile_id'] ?? '')).filter(Boolean))];
}

async function countNoBidSpKeywords(client: AmazonAdvertisingClient): Promise<number> {
  try {
    const resp = await client.post<{ keywords?: Array<{ bid?: number }> }>(
      '/sp/keywords/list',
      { count: 500 },
      'application/vnd.spKeyword.v3+json',
    );
    return (resp.keywords ?? []).filter((kw) => kw.bid == null).length;
  } catch (err) {
    logger.warn(`structural-insight: countNoBidSpKeywords failed: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

async function countNoBidSbKeywords(client: AmazonAdvertisingClient): Promise<number> {
  try {
    const resp = await client.get<Array<{ bid?: number }>>(
      '/sb/keywords?startIndex=0&count=100&stateFilter=enabled,paused',
      undefined,
      'application/vnd.sbkeyword.v3+json',
    );
    return (Array.isArray(resp) ? resp : []).filter((kw) => kw.bid == null).length;
  } catch (err) {
    logger.warn(`structural-insight: countNoBidSbKeywords failed: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

async function countNoBudgetCampaigns(client: AmazonAdvertisingClient): Promise<number> {
  let count = 0;
  try {
    const sp = await client.post<{ campaigns?: Array<{ budget?: unknown }> }>(
      '/sp/campaigns/list',
      { count: 100 },
      'application/vnd.spCampaign.v3+json',
    );
    count += (sp.campaigns ?? []).filter((c) => !hasBudget(c.budget)).length;
  } catch (err) {
    logger.warn(`structural-insight: countNoBudgetCampaigns (SP) failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const sd = await client.get<Array<{ budget?: unknown }>>('/sd/campaigns?startIndex=0&count=100&stateFilter=enabled,paused');
    count += (Array.isArray(sd) ? sd : []).filter((c) => !hasBudget(c.budget)).length;
  } catch (err) {
    logger.warn(`structural-insight: countNoBudgetCampaigns (SD) failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return count;
}

function hasBudget(budget: unknown): boolean {
  if (budget == null) return false;
  if (typeof budget === 'number') return budget > 0;
  if (typeof budget === 'object') {
    const b = (budget as { budget?: number }).budget;
    return typeof b === 'number' && b > 0;
  }
  return false;
}

async function countNoBidSdTargets(client: AmazonAdvertisingClient): Promise<number> {
  try {
    const resp = await client.get<Array<{ bid?: number }>>('/sd/targets?startIndex=0&count=100&stateFilter=enabled,paused');
    return (Array.isArray(resp) ? resp : []).filter((tg) => tg.bid == null).length;
  } catch (err) {
    logger.warn(`structural-insight: countNoBidSdTargets failed: ${err instanceof Error ? err.message : String(err)}`);
    return 0;
  }
}

function buildInsight(kind: StructuralInsight['kind'], count: number): StructuralInsight {
  switch (kind) {
    case 'no_bid_keywords':
      return {
        available: true,
        kind,
        headline: `${count} keyword${count === 1 ? '' : 's'} have no bid set`,
        detail: 'Keywords without a bid won\'t enter the auction — they can\'t deliver impressions or sales until a bid is set.',
        ctaLabel: 'Review keyword bids',
        ctaPath: '/recommendation-alerts',
      };
    case 'no_budget_campaigns':
      return {
        available: true,
        kind,
        headline: `${count} campaign${count === 1 ? '' : 's'} have no budget cap`,
        detail: 'Campaigns without a budget can spend without a daily ceiling — worth double-checking these are intentional.',
        ctaLabel: 'Review campaigns',
        ctaPath: '/recommendation-alerts',
      };
    case 'no_bid_sd_targets':
      return {
        available: true,
        kind,
        headline: `${count} Sponsored Display target${count === 1 ? '' : 's'} have no bid set`,
        detail: 'These targets are inactive in the auction until a bid is assigned.',
        ctaLabel: 'Review targets',
        ctaPath: '/recommendation-alerts',
      };
  }
}

/**
 * Outside changes: bids, budgets and placements changed on Amazon by someone other than Bid
 * Bison (the Amazon console, Amazon's own budget rules, another tool such as "[ProductAI]").
 * Found on That Mouse (UK), Oct 2026: about 150 bids set to the client's 25p cap and placements
 * set to 0% were changed back overnight, with nothing in Bid Bison's History.
 *
 * Runs inside bid-sync (bids) and campaign-sync (budgets, SP placements), which read the live
 * values anyway. For each value that moved since Bid Bison last confirmed it and that Bid Bison
 * did not set itself (utils/outside-change.util.ts):
 *   1. History rows, source `outside`. Amazon's change history (POST /history, SP/SB) gives the
 *      exact times and old/new values, asked only for the few campaigns that moved (Amazon
 *      takes at most 10 per request); otherwise one row at the time it was found.
 *   2. A check against the account limits (max bid, max placement %, max daily budget).
 *   3. With "bring values down to the limits" on: budgets and placements put back to the limit
 *      (bids are already lowered by maxBidService.enforceAfterSync after the bid sync).
 *   4. A line in Autopilot's diary, so it no longer carries on as if nothing changed.
 * Everything is best-effort: a failure is logged and never breaks the sync it rides on.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { changeEventService, adTypeOf, type ChangeEventInput } from './change-event.service.js';
import { maxBidRepository } from '../repositories/max-bid.repository.js';
import { sdBidControlRepository } from '../repositories/sd-bid-control.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { subscriptionPauseGate } from './subscription-pause-gate.service.js';
import {
  drifted, explainedByUs, limitBroken, outsideRows, OURS_LOOKBACK_SECONDS, PLACEMENT_PREDICATE,
  type AccountLimits, type AmazonEvent, type Observed, type OurChange, type OutsideRow,
} from '../utils/outside-change.util.js';
import { logger } from '../utils/logger.js';
import { nowSec } from '../utils/time.util.js';

/** Campaigns asked about in Amazon's change history per sync (10 per request). */
export const MAX_TIMED_CAMPAIGNS = 30;
/** Budgets/placements put back to the limit per sync (each is one Amazon call). */
export const MAX_RESTORES_PER_SYNC = 50;
const OUTSIDE_NAME = 'Amazon console or another tool';
const IN_CHUNK = 1000;

type Ctx = { userId: string; dbName: string; marketplaceId: string; client?: Pick<AmazonAdvertisingClient, 'changeHistory'> | null };

export interface OutsideSummary {
  /** Values that differed from Bid Bison's last confirmed ones and that Bid Bison did not set. */
  found: number;
  /** History rows written. */
  recorded: number;
  /** Of those, rows with Amazon's own time and old value. */
  timed: number;
  /** Live values now above an account limit. */
  over_limit: Array<{ entity_id: string; field: string; value: number; limit: number; campaign_name: string | null }>;
  restored: number;
}

const EMPTY: OutsideSummary = { found: 0, recorded: 0, timed: 0, over_limit: [], restored: 0 };
const chunks = <T>(a: T[], n: number): T[][] => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const isKeyword = (matchType: unknown): boolean => ['EXACT', 'PHRASE', 'BROAD'].includes(String(matchType ?? '').toUpperCase());

/** Bid Bison's own changes to these things, from History. */
async function ourChanges(dbName: string, marketplaceId: string, rows: Observed[]): Promise<OurChange[]> {
  const ids = [...new Set(rows.map((r) => r.entity_id))];
  if (!ids.length) return [];
  const since = Math.min(...rows.map((r) => r.confirmed_at ?? nowSec())) - OURS_LOOKBACK_SECONDS;
  const out: OurChange[] = [];
  for (const part of chunks(ids, IN_CHUNK)) {
    const [res] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT entity_id, field, new_value, created_at FROM change_events
        WHERE marketplace_id = ? AND source <> 'outside' AND created_at >= ? AND entity_id IN (?)`,
      [marketplaceId, since, part],
    );
    for (const r of res as RowDataPacket[]) {
      out.push({ entity_id: String(r['entity_id']), field: String(r['field']), new_value: r['new_value'] == null || !Number.isFinite(Number(r['new_value'])) ? null : Number(r['new_value']), created_at: Number(r['created_at']) });
    }
  }
  return out;
}

/** Campaigns that have, or had, a day-parting schedule: their hourly moves are Bid Bison's. */
async function daypartedCampaigns(dbName: string, marketplaceId: string): Promise<Set<string>> {
  const pool = getTenantPool(dbName);
  const out = new Set<string>();
  const read = async (sql: string) => {
    const [r] = await pool.query<RowDataPacket[]>(sql, [marketplaceId]).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    for (const x of r as RowDataPacket[]) if (x['campaign_id']) out.add(String(x['campaign_id']));
  };
  await read(`SELECT DISTINCT campaign_id FROM day_parting_campaign WHERE marketplace_id = ?`);
  await read(`SELECT DISTINCT campaign_id FROM adv_day_parting WHERE marketplace_id = ? AND deleted_at IS NULL`);
  return out;
}

/** Outside rows already in History (so overlapping windows never write one twice). */
async function alreadyRecorded(dbName: string, marketplaceId: string, rows: OutsideRow[]): Promise<Set<string>> {
  const ids = [...new Set(rows.map((r) => r.observed.entity_id))];
  const out = new Set<string>();
  if (!ids.length) return out;
  const since = Math.min(...rows.map((r) => r.at)) - OURS_LOOKBACK_SECONDS;
  for (const part of chunks(ids, IN_CHUNK)) {
    const [res] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT entity_id, field, new_value, created_at FROM change_events
        WHERE marketplace_id = ? AND source = 'outside' AND created_at >= ? AND entity_id IN (?)`,
      [marketplaceId, since, part],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    for (const r of res as RowDataPacket[]) {
      out.add(`${r['entity_id']}|${r['field']}|${Number(r['new_value'])}|${r['created_at']}`);
      out.add(`${r['entity_id']}|${r['field']}|${Number(r['new_value'])}|untimed`);
    }
  }
  return out;
}

const keyOf = (r: OutsideRow): string => `${r.observed.entity_id}|${r.observed.field}|${Math.round(r.new_value * 100) / 100}|${r.timed ? r.at : 'untimed'}`;

function historyRow(r: OutsideRow, marketplaceId: string): ChangeEventInput {
  const o = r.observed;
  return {
    marketplace_id: marketplaceId, ad_type: o.ad_type, entity_type: o.entity_type, entity_id: o.entity_id,
    entity_label: o.entity_type === 'campaign' ? o.campaign_name : (o.label ?? null), match_type: o.match_type ?? null,
    campaign_id: o.campaign_id, campaign_name: o.campaign_name, ad_group_id: o.ad_group_id ?? null, ad_group_name: o.ad_group_name ?? null,
    field: o.field, old_value: r.old_value, new_value: r.new_value,
    source: 'outside', source_name: OUTSIDE_NAME, created_at: r.at,
  };
}

/** The changes the sync found, written to History, checked against the limits. */
async function process(ctx: Ctx, observed: Observed[], kind: 'bids' | 'campaigns'): Promise<OutsideSummary> {
  const moved = drifted(observed);
  if (!moved.length) return EMPTY;
  const ours = await ourChanges(ctx.dbName, ctx.marketplaceId, moved);
  const outside = moved.filter((o) => !explainedByUs(o, ours));
  if (!outside.length) return EMPTY;

  const now = nowSec();
  const dayparted = await daypartedCampaigns(ctx.dbName, ctx.marketplaceId);
  // Amazon's change history, only for the campaigns that moved (SP/SB, not under day-parting).
  const timedCampaigns = [...new Set(outside
    .filter((o) => o.ad_type !== 'SD' && (o.field === 'bid' || o.field === 'budget') && o.campaign_id && !dayparted.has(o.campaign_id))
    .map((o) => o.campaign_id!))].slice(0, MAX_TIMED_CAMPAIGNS);
  let events: AmazonEvent[] | null = null;
  if (ctx.client && timedCampaigns.length) {
    const since = Math.min(...outside.map((o) => o.confirmed_at ?? now)) - 60;
    events = await ctx.client.changeHistory(timedCampaigns, since * 1000, Date.now())
      .then((list) => list.map((e) => ({
        entityType: String(e['entityType'] ?? ''), entityId: String(e['entityId'] ?? ''), changeType: String(e['changeType'] ?? ''),
        previousValue: str(e['previousValue']), newValue: str(e['newValue']), timestamp: Number(e['timestamp'] ?? 0),
      })))
      .catch((err: Error) => { logger.warn(`outside-change: change history unavailable userId=${ctx.userId}: ${err.message}`); return null; });
  }
  const timedSet = new Set(timedCampaigns);
  const rows = outside.flatMap((o) => outsideRows(
    o, o.campaign_id && timedSet.has(o.campaign_id) ? events : null, ours,
    (o.confirmed_at ?? now) - 60, now, !!o.campaign_id && dayparted.has(o.campaign_id),
  ));
  const seen = await alreadyRecorded(ctx.dbName, ctx.marketplaceId, rows);
  const fresh = rows.filter((r) => !seen.has(keyOf(r)));
  if (fresh.length) await changeEventService.record(ctx.dbName, fresh.map((r) => historyRow(r, ctx.marketplaceId)));

  // The limits, against what Amazon shows now.
  let limits: AccountLimits | null = null;
  try { limits = await maxBidRepository.getLimits(ctx.dbName, ctx.marketplaceId); } catch { /* no limits readable: no warning */ }
  const vcpm = kind === 'bids' && outside.some((o) => o.ad_type !== 'SP')
    ? await maxBidRepository.vcpmCampaignIds(ctx.dbName, ctx.marketplaceId).catch(() => null) : new Set<string>();
  const overLimit = limits ? outside.flatMap((o) => {
    // An SB/SD bid whose cost type cannot be read is treated as vCPM: never warned about.
    const isVcpm = o.ad_type !== 'SP' && (!vcpm || (!!o.campaign_id && vcpm.has(o.campaign_id)));
    const cap = limitBroken(o.field, o.ad_type, o.live, limits!, isVcpm);
    return cap == null ? [] : [{ entity_id: o.entity_id, field: o.field, value: o.live, limit: cap, campaign_name: o.campaign_name }];
  }) : [];

  const summary: OutsideSummary = { found: outside.length, recorded: fresh.length, timed: fresh.filter((r) => r.timed).length, over_limit: overLimit, restored: 0 };
  if (fresh.length) await noteForAutopilot(ctx, fresh, overLimit.length);
  logger.info(`outside-change: ${kind} userId=${ctx.userId} mkt=${ctx.marketplaceId} found=${summary.found} recorded=${summary.recorded} timed=${summary.timed} over_limit=${overLimit.length}`);
  return summary;
}

/** One line in Autopilot's diary when it is set up, so it does not carry on as if nothing happened. */
async function noteForAutopilot(ctx: Ctx, rows: OutsideRow[], overLimit: number): Promise<void> {
  try {
    const settings = await autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null);
    if (!settings || !['auto', 'suggest'].includes(String(settings.mode))) return;
    const campaigns = new Set(rows.map((r) => r.observed.campaign_id).filter(Boolean)).size;
    const kinds = [...new Set(rows.map((r) => (r.observed.field.startsWith('placement') ? 'placements' : r.observed.field === 'budget' ? 'budgets' : 'bids')))];
    await autopilotRepository.addEvent(ctx.dbName, {
      marketplace_id: ctx.marketplaceId, kind: 'outside_changes',
      message: `${rows.length} change(s) to ${kinds.join(', ')} on ${campaigns} campaign(s) were made outside Bid Bison (Amazon console or another tool)${overLimit ? `; ${overLimit} are above your account limits` : ''}. Autopilot now works from the values on Amazon. See History for each one.`,
      detail: { changes: rows.length, campaigns, kinds, over_limit: overLimit },
    });
  } catch (err) {
    logger.warn(`outside-change: autopilot note failed userId=${ctx.userId}: ${(err as Error).message}`);
  }
}

export interface BidSnapshotRow {
  bid: number; confirmed_at: number; campaign_id: string | null; campaign_name: string | null;
  ad_group_id: string | null; ad_group_name: string | null; label: string | null; match_type: string | null; campaign_type: string | null;
}
export interface CampaignSnapshotRow {
  name: string | null; ad_type: string | null; budget: number | null; budget_at: number | null;
  top: number; rest: number; product: number; placements_at: number | null;
}

export const outsideChangeService = {
  /** The bids Bid Bison last confirmed from Amazon (read before bid-sync overwrites them). */
  async bidSnapshot(dbName: string, marketplaceId: string): Promise<Map<string, BidSnapshotRow>> {
    const out = new Map<string, BidSnapshotRow>();
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, keyword_bid, bid_synced_at, campaign_id, campaign_name, ad_group_id, ad_group_name,
              COALESCE(NULLIF(keyword, ''), targeting) AS label, match_type, campaign_type
         FROM all_targeting_list
        WHERE marketplace_id = ? AND bid_synced_at IS NOT NULL AND keyword_bid IS NOT NULL AND keyword_bid > 0`,
      [marketplaceId],
    );
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['keyword_id']), {
        bid: Number(r['keyword_bid']), confirmed_at: Number(r['bid_synced_at']), campaign_id: str(r['campaign_id']), campaign_name: str(r['campaign_name']),
        ad_group_id: str(r['ad_group_id']), ad_group_name: str(r['ad_group_name']), label: str(r['label']), match_type: str(r['match_type']), campaign_type: str(r['campaign_type']),
      });
    }
    return out;
  },

  /** After bid-sync read the live bids: the ones changed outside Bid Bison. Never throws. */
  async afterBidSync(ctx: Ctx, snapshot: Map<string, BidSnapshotRow>, live: Array<{ keywordId: string; bid: number }>): Promise<OutsideSummary> {
    try {
      const observed: Observed[] = [];
      // SD ad groups whose bids Amazon sets (cost control rule): the target's stored bid is
      // not what Amazon charges and nobody changed it, so it is never compared. Fails open.
      const amazonSet = [...snapshot.values()].some((s) => adTypeOf(s.campaign_type) === 'SD')
        ? await sdBidControlRepository.controlledAdGroups(ctx.dbName, ctx.marketplaceId) : new Map<string, number | null>();
      for (const l of live) {
        const s = snapshot.get(String(l.keywordId));
        if (!s) continue;
        if (adTypeOf(s.campaign_type) === 'SD' && s.ad_group_id && amazonSet.has(s.ad_group_id)) continue;
        observed.push({
          entity_type: isKeyword(s.match_type) ? 'keyword' : 'target', entity_id: String(l.keywordId), field: 'bid',
          live: Number(l.bid), stored: s.bid, confirmed_at: s.confirmed_at, ad_type: adTypeOf(s.campaign_type),
          campaign_id: s.campaign_id, campaign_name: s.campaign_name, ad_group_id: s.ad_group_id, ad_group_name: s.ad_group_name,
          label: s.label, match_type: s.match_type,
        });
      }
      return await process(ctx, observed, 'bids');
    } catch (err) {
      logger.warn(`outside-change: bid check failed userId=${ctx.userId} mkt=${ctx.marketplaceId}: ${(err as Error).message}`);
      return EMPTY;
    }
  },

  /** Budgets and placements Bid Bison last confirmed (read before campaign-sync overwrites them). */
  async campaignSnapshot(dbName: string, marketplaceId: string): Promise<Map<string, CampaignSnapshotRow>> {
    const out = new Map<string, CampaignSnapshotRow>();
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, ad_type, budget_amount, updated_at,
              top_of_search_placement, rest_of_search_placement, product_pages_placement, placements_synced_at
         FROM all_campaign_list WHERE marketplace_id = ?`,
      [marketplaceId],
    );
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['campaign_id']), {
        name: str(r['campaign_name']), ad_type: str(r['ad_type']),
        budget: r['budget_amount'] == null ? null : Number(r['budget_amount']), budget_at: r['updated_at'] == null ? null : Number(r['updated_at']),
        top: Number(r['top_of_search_placement'] ?? 0), rest: Number(r['rest_of_search_placement'] ?? 0), product: Number(r['product_pages_placement'] ?? 0),
        placements_at: r['placements_synced_at'] == null ? null : Number(r['placements_synced_at']),
      });
    }
    return out;
  },

  /** After campaign-sync read the live campaigns: budgets and SP placements changed outside Bid Bison. Never throws. */
  async afterCampaignSync(
    ctx: Ctx, snapshot: Map<string, CampaignSnapshotRow>,
    live: Array<{ campaign_id: string; budget: number | null; placements: { top: number; rest: number; product: number } | null }>,
  ): Promise<OutsideSummary> {
    try {
      const observed: Observed[] = [];
      for (const l of live) {
        const s = snapshot.get(l.campaign_id);
        if (!s) continue;
        const base = { entity_type: 'campaign' as const, entity_id: l.campaign_id, ad_type: adTypeOf(s.ad_type), campaign_id: l.campaign_id, campaign_name: s.name };
        if (l.budget != null) observed.push({ ...base, field: 'budget', live: l.budget, stored: s.budget, confirmed_at: s.budget_at });
        if (l.placements && s.placements_at != null) {
          observed.push({ ...base, field: 'placement_top', live: l.placements.top, stored: s.top, confirmed_at: s.placements_at });
          observed.push({ ...base, field: 'placement_rest', live: l.placements.rest, stored: s.rest, confirmed_at: s.placements_at });
          observed.push({ ...base, field: 'placement_product', live: l.placements.product, stored: s.product, confirmed_at: s.placements_at });
        }
      }
      return await process(ctx, observed, 'campaigns');
    } catch (err) {
      logger.warn(`outside-change: campaign check failed userId=${ctx.userId} mkt=${ctx.marketplaceId}: ${(err as Error).message}`);
      return EMPTY;
    }
  },

  /**
   * "Bring values down to the limits" for budgets and placements (bids: maxBidService), after
   * campaign-sync stored the live values. Skipped while the subscription is paused. Never throws.
   */
  async enforceCampaignLimits(userId: string, dbName: string, marketplaceId: string): Promise<number> {
    try {
      const limits = await maxBidRepository.getLimits(dbName, marketplaceId);
      if (!limits.lower_existing) return 0;
      const over = await maxBidRepository.campaignsOverLimits(dbName, marketplaceId, limits, MAX_RESTORES_PER_SYNC);
      if (!over.length) return 0;
      if (await subscriptionPauseGate.shouldSkip(userId, 'max-bid')) return 0;
      const { advertisingService } = await import('./advertising.service.js');
      let done = 0;
      for (const o of over) {
        const res = o.field === 'budget'
          ? await advertisingService.updateCampaign(userId, { campaign_id: o.campaign_id, marketplace_id: marketplaceId, budget: o.limit } as never, { source: 'max_bid' })
          : await advertisingService.updateCampaignPlacement(userId, { campaign_id: o.campaign_id, marketplace_id: marketplaceId, placement: PLACEMENT_PREDICATE[o.field], percentage: o.limit } as never, { source: 'max_bid' });
        const r = res as unknown as { affected_count?: number };
        if (Number(r.affected_count ?? 0) > 0) done++;
      }
      logger.info(`outside-change: put ${done}/${over.length} budgets/placements back to the limits userId=${userId} mkt=${marketplaceId}`);
      return done;
    } catch (err) {
      logger.warn(`outside-change: limit enforcement failed userId=${userId} mkt=${marketplaceId}: ${(err as Error).message}`);
      return 0;
    }
  },

  /** For the Keyword Report bar: outside changes in the last `days`, and what is above a limit now. */
  async recentSummary(dbName: string, marketplaceId: string, days = 7): Promise<{ count: number; latest_at: number | null; by_field: Record<string, number> }> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT field, COUNT(*) AS n, MAX(created_at) AS latest FROM change_events
        WHERE marketplace_id = ? AND source = 'outside' AND created_at >= ? GROUP BY field`,
      [marketplaceId, nowSec() - days * 86_400],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    const by: Record<string, number> = {};
    let latest: number | null = null;
    for (const r of rows as RowDataPacket[]) {
      by[String(r['field'])] = Number(r['n']);
      latest = Math.max(latest ?? 0, Number(r['latest'] ?? 0)) || latest;
    }
    return { count: Object.values(by).reduce((a, b) => a + b, 0), latest_at: latest, by_field: by };
  },
};

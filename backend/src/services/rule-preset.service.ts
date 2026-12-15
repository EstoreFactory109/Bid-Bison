/**
 * rule-preset.service.ts — "AI Strategies" feature (additive).
 *
 * Expands a ready-made preset (see config/rule-presets.ts) into ONE master rule plus
 * several `bid` sub-rules using the EXISTING advertising repository. It reuses the
 * existing rule-evaluation engine and queue verbatim — it adds no evaluation logic and
 * does not touch the custom-rule code paths.
 *
 * How preset rules are distinguished from custom rules (no schema change required):
 *   - master_rule_data.rule_mode = 'AI_STRATEGY'
 *   - master_rule_data.description = JSON metadata { ai_strategy, preset_key, target_acos, ... }
 * Existing custom rules never set rule_mode='AI_STRATEGY', so they are unaffected and the
 * two are cleanly separable for our own endpoints.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { ruleEvaluationQueue } from '../lib/queue.js';
import {
  getPresetByKey,
  listPresetsForClient,
  PRESET_DEFAULT_BID_FLOOR,
  PRESET_DEFAULT_BID_CEILING,
  type RulePreset,
  type PresetCriterion,
} from '../config/rule-presets.js';
import { logger } from '../utils/logger.js';
import { lifecycleActivationService } from './lifecycle-activation.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { changeEventService, type ChangeEventInput } from './change-event.service.js';
import { strategyInsightsService } from './strategy-insights.service.js';
import { noEmDash } from '../utils/plain-text.util.js';
import { strategyNameFor, strategyRenameFor, uniqueStrategyBase, uniqueStrategyName } from '../utils/strategy-name.util.js';
import { round2 } from '../utils/number.util.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';
import { bidRuleCampaigns, isScheduledBidRule, setsBids, subRuleCampaigns, withoutCampaigns } from '../utils/bid-lever.util.js';

const STRATEGY_RULE_MODE = 'AI_STRATEGY';

/**
 * What sets a campaign's bids: an AI strategy (Autopilot's included) or a Rule Book bid rule
 * the seller wrote. One lever, one owner (ad expert review, Nov 2026): two AI strategies on one
 * campaign, or an AI strategy and a Rule Book bid rule, work against each other. Two Rule Book
 * rules may share a campaign (the seller wrote both), and rules for the other levers (search
 * terms, budgets, stock) run beside anything.
 */
export type BidOwnerKind = 'strategy' | 'rule';

/** One campaign whose bids something else already sets. */
export interface StrategyConflict {
  campaign_id: string;
  campaign_name: string;
  strategy_id: number;
  strategy_name: string;
  /** Autopilot runs that strategy: Bid Bison never takes a campaign out of it. */
  autopilot: boolean;
  /** What `strategy_id` is: an AI strategy or a Rule Book bid rule (the page words it). */
  kind: BidOwnerKind;
}

/**
 * Refused because the campaigns already have their bids set by a switched-on AI strategy or
 * Rule Book bid rule. `conflicts` goes to the page in the 409 body, so it can ask which one
 * should set each campaign's bids.
 */
export class StrategyConflictError extends Error {
  constructor(message: string, readonly conflicts: StrategyConflict[] = [], readonly code = 'STRATEGY_CONFLICT') {
    super(message);
  }
}

/**
 * Which of these campaigns already belong to another ACTIVE bid owner, and which one. Two
 * strategies on one campaign fight (one raises the bid the other lowers): an account was
 * found with five different presets switched on over the same 923 campaigns (audit, Nov 2026).
 * Pure, for the tests.
 */
export function strategyOverlaps(
  campaignIds: string[],
  active: Array<{ id: number; name: string; campaign_list: unknown }>,
  exceptMasterId?: number,
): Array<{ campaign_id: string; strategy_id: number; strategy_name: string }> {
  const want = new Set(campaignIds.map(String));
  const out: Array<{ campaign_id: string; strategy_id: number; strategy_name: string }> = [];
  for (const m of active) {
    if (exceptMasterId != null && m.id === exceptMasterId) continue;
    for (const id of Object.keys(campaignMapOf(m.campaign_list))) if (want.has(id)) out.push({ campaign_id: id, strategy_id: m.id, strategy_name: m.name });
  }
  return out;
}

/** A strategy's {campaignId: name} list; unreadable = empty (no overlap known). */
function campaignMapOf(raw: unknown): Record<string, string> {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, string>) } : {};
  } catch { return {}; }
}

/**
 * A switched-on bid owner. For a Rule Book rule (`kind: 'rule'`), `campaign_list` is the
 * campaigns its BID sub-rules run on (bidRuleCampaigns), `subs` its sub-rules and
 * `stored_campaign_list` the master's own column.
 */
export interface ActiveStrategy {
  id: number; name: string; campaign_list: unknown; description?: unknown; autopilot: boolean;
  kind?: BidOwnerKind;
  rule_type?: unknown;
  subs?: Array<Record<string, unknown>>;
  stored_campaign_list?: unknown;
}

/** Every switched-on AI strategy of a marketplace, marked when Autopilot owns it. */
async function activeStrategies(dbName: string, marketplaceId: string): Promise<ActiveStrategy[]> {
  const [[rows], owned] = await Promise.all([
    getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id, name, campaign_list, description FROM master_rule_data
        WHERE marketplace_id = ? AND rule_mode = ? AND rule_status = 'ACTIVE' AND deleted_at IS NULL`,
      [marketplaceId, STRATEGY_RULE_MODE],
    ),
    autopilotRepository.listOwnMasterIds(dbName, marketplaceId).catch(() => new Set<number>()),
  ]);
  return (rows as RowDataPacket[]).map((r) => ({
    id: Number(r['id']), name: noEmDash(String(r['name'] ?? '')) ?? '', campaign_list: r['campaign_list'],
    description: r['description'], autopilot: owned.has(Number(r['id'])), kind: 'strategy' as const,
  }));
}

/**
 * Every switched-on, scheduled Rule Book rule of a marketplace that sets bids on at least one
 * campaign. Rules Autopilot wrote (its harvesting and stock rules) are never bid rules, and are
 * left out all the same.
 */
async function activeBidRules(dbName: string, marketplaceId: string): Promise<ActiveStrategy[]> {
  const pool = getTenantPool(dbName);
  const [[rows], owned] = await Promise.all([
    pool.query<RowDataPacket[]>(
      `SELECT id, name, description, rule_type, rule_status, rule_mode, campaign_list FROM master_rule_data
        WHERE marketplace_id = ? AND rule_status = 'ACTIVE' AND deleted_at IS NULL
          AND COALESCE(rule_mode, '') NOT IN (?, 'manual') AND COALESCE(rule_type, '') IN ('bid', '')`,
      [marketplaceId, STRATEGY_RULE_MODE],
    ),
    autopilotRepository.listOwnMasterIds(dbName, marketplaceId).catch(() => new Set<number>()),
  ]);
  const masters = (rows as RowDataPacket[]).filter((r) => isScheduledBidRule(r as Record<string, unknown>) && !owned.has(Number(r['id'])));
  if (!masters.length) return [];
  const ids = masters.map((r) => Number(r['id']));
  const [subRows] = await pool.query<RowDataPacket[]>(
    `SELECT id, master_rule_id, rule_type, bid_change_type, campaign_list, filtered_by FROM rule_management
      WHERE master_rule_id IN (${ids.map(() => '?').join(',')}) AND deleted_at IS NULL
        AND (rule_status = 'ACTIVE' OR rule_status IS NULL)`,
    ids,
  );
  const subsOf = new Map<number, Array<Record<string, unknown>>>();
  for (const s of subRows as RowDataPacket[]) {
    const id = Number(s['master_rule_id']);
    subsOf.set(id, [...(subsOf.get(id) ?? []), s as Record<string, unknown>]);
  }
  return masters
    .map((r) => {
      const subs = subsOf.get(Number(r['id'])) ?? [];
      return {
        id: Number(r['id']), name: noEmDash(String(r['name'] ?? '')) ?? '',
        campaign_list: bidRuleCampaigns(subs, r['rule_type']), description: r['description'],
        autopilot: false, kind: 'rule' as const, rule_type: r['rule_type'], subs, stored_campaign_list: r['campaign_list'],
      };
    })
    .filter((m) => Object.keys(m.campaign_list).length > 0);
}

/**
 * Everything that sets bids in a marketplace: AI strategies, then Rule Book bid rules. A
 * failure reading the rules is logged and treated as none (the AI-vs-AI check still runs).
 */
async function bidOwners(dbName: string, marketplaceId: string): Promise<ActiveStrategy[]> {
  const [strategies, rules] = await Promise.all([
    activeStrategies(dbName, marketplaceId),
    activeBidRules(dbName, marketplaceId).catch((err: unknown) => {
      logger.warn(`rule-preset: Rule Book bid rules not read marketplace=${marketplaceId} db=${dbName}: ${err instanceof Error ? err.message : String(err)}`);
      return [] as ActiveStrategy[];
    }),
  ]);
  return [...strategies, ...rules];
}

/**
 * Who may NOT share a campaign with an owner of this kind: an AI strategy shares with
 * nothing; a Rule Book rule shares with other Rule Book rules (the seller wrote both). Pure.
 */
export function rivalsOf(owners: ActiveStrategy[], kind: BidOwnerKind): ActiveStrategy[] {
  return kind === 'rule' ? owners.filter((o) => (o.kind ?? 'strategy') !== 'rule') : owners;
}

/** Campaign id -> name of the Rule Book bid rule that sets its bids (Autopilot keeps out of these). */
export async function activeBidRuleCampaigns(dbName: string, marketplaceId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const r of await activeBidRules(dbName, marketplaceId)) {
    for (const id of Object.keys(campaignMapOf(r.campaign_list))) if (!out.has(id)) out.set(id, r.name);
  }
  return out;
}

const conflictOf = (h: { campaign_id: string; strategy_id: number; strategy_name: string }, byId: Map<number, ActiveStrategy>): StrategyConflict => ({
  campaign_id: h.campaign_id,
  campaign_name: campaignMapOf(byId.get(h.strategy_id)?.campaign_list)[h.campaign_id] || h.campaign_id,
  strategy_id: h.strategy_id,
  strategy_name: h.strategy_name,
  autopilot: !!byId.get(h.strategy_id)?.autopilot,
  kind: byId.get(h.strategy_id)?.kind ?? 'strategy',
});

/** `the AI strategy "X"` / `the Rule Book rule "Y"`, for messages. */
const ownerLabel = (kind: BidOwnerKind, name: string): string =>
  `${kind === 'rule' ? 'the Rule Book rule' : 'the AI strategy'} "${noEmDash(name)}"`;

/**
 * Campaigns whose bids two or more switched-on owners set, each with every owner holding it:
 * two AI strategies, or an AI strategy and a Rule Book bid rule. Campaigns shared only by Rule
 * Book rules are not listed. Pure (built on strategyOverlaps), for the tests.
 */
export function overlapGroups(active: ActiveStrategy[]): Array<{
  campaign_id: string; campaign_name: string;
  strategies: Array<{ id: number; name: string; autopilot: boolean; kind: BidOwnerKind }>;
}> {
  const all = [...new Set(active.flatMap((m) => Object.keys(campaignMapOf(m.campaign_list))))];
  const byId = new Map(active.map((m) => [m.id, m]));
  const byCampaign = new Map<string, StrategyConflict[]>();
  for (const h of strategyOverlaps(all, active)) {
    byCampaign.set(h.campaign_id, [...(byCampaign.get(h.campaign_id) ?? []), conflictOf(h, byId)]);
  }
  return [...byCampaign.values()]
    .filter((list) => list.length > 1 && list.some((c) => c.kind === 'strategy'))
    .map((list) => ({
      campaign_id: list[0]!.campaign_id,
      campaign_name: list.find((c) => c.campaign_name !== c.campaign_id)?.campaign_name ?? list[0]!.campaign_id,
      strategies: list.map((c) => ({ id: c.strategy_id, name: c.strategy_name, autopilot: c.autopilot, kind: c.kind })),
    }))
    .sort((a, b) => a.campaign_name.localeCompare(b.campaign_name));
}

/**
 * Every campaign some switched-on owner sets bids on, with those owners (AI strategies, Autopilot's
 * included, and Rule Book bid rules). Campaign pickers use it to show "in X" and to leave these
 * out of "Select all"; the save is still checked by assertNoActiveOverlap. Pure.
 */
export function campaignOwners(active: ActiveStrategy[]): Record<string, Array<{ id: number; name: string; autopilot: boolean; kind: BidOwnerKind }>> {
  const out: Record<string, Array<{ id: number; name: string; autopilot: boolean; kind: BidOwnerKind }>> = {};
  for (const m of active) {
    for (const id of Object.keys(campaignMapOf(m.campaign_list))) {
      (out[id] ??= []).push({ id: m.id, name: m.name, autopilot: m.autopilot, kind: m.kind ?? 'strategy' });
    }
  }
  return out;
}

/**
 * Throws StrategyConflictError (carrying every conflict) when something else already sets the
 * bids of these campaigns. `kind` is what is being saved: an AI strategy (checked against AI
 * strategies and Rule Book bid rules) or a Rule Book bid rule (checked against AI strategies).
 */
export async function assertNoActiveOverlap(
  dbName: string, marketplaceId: string, campaignIds: string[], exceptMasterId?: number, kind: BidOwnerKind = 'strategy',
): Promise<void> {
  const active = rivalsOf(await bidOwners(dbName, marketplaceId), kind);
  const hits = strategyOverlaps(campaignIds, active, exceptMasterId);
  if (!hits.length) return;
  const byId = new Map(active.map((m) => [m.id, m]));
  const conflicts = hits.map((h) => conflictOf(h, byId));
  const n = new Set(hits.map((h) => h.campaign_id)).size;
  if (kind === 'strategy' && conflicts.every((c) => c.kind === 'strategy')) {
    const names = [...new Set(hits.map((h) => `"${noEmDash(h.strategy_name)}"`))].slice(0, 3).join(', ');
    throw new StrategyConflictError(
      `${n} of these campaign(s) are already run by the AI strategy ${names}. Two strategies on one campaign work against each other: choose which strategy should run each campaign, or leave those campaigns out.`,
      conflicts,
    );
  }
  const names = [...new Map(conflicts.map((c) => [c.strategy_id, ownerLabel(c.kind, c.strategy_name)])).values()].slice(0, 3).join(', ');
  throw new StrategyConflictError(
    `${n} of these campaign(s) already have their bids set by ${names}. Two things setting bids on one campaign work against each other: choose which one should control each campaign's bids, or leave those campaigns out.`,
    conflicts,
  );
}

/** History's ad type for a master's `description` JSON (`{ ad_type }`); Sponsored Products when unknown. */
function changeAdTypeOf(description: unknown): 'SP' | 'SB' | 'SD' {
  let adType = 'SPONSORED_PRODUCTS';
  try { adType = String((JSON.parse(String(description ?? '{}')) as { ad_type?: unknown }).ad_type ?? adType); } catch { /* ignore */ }
  return adType.includes('BRAND') ? 'SB' : adType.includes('DISPLAY') ? 'SD' : 'SP';
}

/**
 * Takes campaigns out of an AI strategy's list (master and sub-rules), renaming "<preset> ·
 * N campaigns" to the new count. Returns the new list and name; switching off is the caller's call.
 */
export async function removeFromStrategy(
  dbName: string,
  m: { id: number; name: string; campaign_list: unknown; description?: unknown },
  ids: string[],
): Promise<{ next: Record<string, string>; name: string }> {
  const list = campaignMapOf(m.campaign_list);
  const next = { ...list };
  for (const id of ids) delete next[id];
  const json = JSON.stringify(next);
  let meta: Partial<StrategyMeta> = {};
  try { meta = JSON.parse(String(m.description ?? '{}')) as Partial<StrategyMeta>; } catch { /* ignore */ }
  // "<preset> · N campaigns" follows the new count; a name the seller chose is kept.
  const rename = strategyRenameFor(m.name, meta.preset_name, Object.keys(next).length);
  await advertisingRepository.updateMasterRule(dbName, m.id, { campaign_list: json, ...(rename ? { name: rename } : {}) });
  await advertisingRepository.updateSubRulesCampaignList(dbName, m.id, json);
  return { next, name: rename ?? m.name };
}

/**
 * Takes campaigns out of a Rule Book rule's BID sub-rules (the form's pick and the stored list)
 * and out of the master's own list. Its other sub-rules (pause/enable) keep them. True when the
 * rule is left with no campaign in any sub-rule: the caller switches it off.
 */
async function removeFromRule(dbName: string, m: ActiveStrategy, ids: string[]): Promise<boolean> {
  const { updates, emptied } = ruleAfterRemoval(m, ids);
  for (const u of updates) {
    await advertisingRepository.updateSubRuleCampaigns(dbName, u.id, u.filtered_by, u.campaign_list);
  }
  const stored = campaignMapOf(m.stored_campaign_list);
  if (ids.some((id) => id in stored)) {
    for (const id of ids) delete stored[id];
    await advertisingRepository.updateMasterRule(dbName, m.id, { campaign_list: JSON.stringify(stored) });
  }
  return emptied;
}

/**
 * A Rule Book rule with these campaigns taken out of its BID sub-rules: the sub-rule writes
 * to make, and whether no sub-rule is left with a campaign (the rule is then switched off).
 * Pure, so a dry run says exactly what removeFromRule will do.
 */
export function ruleAfterRemoval(m: Pick<ActiveStrategy, 'subs' | 'rule_type'>, ids: string[]): {
  updates: Array<{ id: number; filtered_by: string; campaign_list: string }>;
  emptied: boolean;
} {
  const updates: Array<{ id: number; filtered_by: string; campaign_list: string }> = [];
  const after: Array<Record<string, unknown>> = [];
  for (const s of m.subs ?? []) {
    const w = setsBids(s, m.rule_type) ? withoutCampaigns(s, ids) : null;
    if (!w) { after.push(s); continue; }
    updates.push({ id: Number(s['id']), filtered_by: w.filtered_by, campaign_list: w.campaign_list });
    after.push({ ...s, filtered_by: w.filtered_by, campaign_list: w.campaign_list });
  }
  return { updates, emptied: after.every((s) => !Object.keys(subRuleCampaigns(s)).length) };
}

/** At most this many campaigns in one "Keep all in X" request. */
export const KEEP_ALL_MAX_CAMPAIGNS = 2000;

/** What "Keep all in X" does with the campaigns the page showed. */
export interface KeepAllPlan {
  keep: ActiveStrategy | null;
  /** Campaigns that leave every rival, so only `keep` sets their bids. */
  move: string[];
  /** Left alone: a rival is Autopilot's, and Bid Bison never takes a campaign out of Autopilot. */
  autopilot: string[];
  /** Left alone: `keep` no longer runs them (the page was out of date). */
  not_in_keep: string[];
  /** Left alone: `keep` already runs them alone. */
  no_overlap: string[];
  /** Each rival they leave, how many of them, and whether it is left empty (then switched off). */
  from: Array<{ id: number; name: string; kind: BidOwnerKind; campaigns: number; switched_off: boolean }>;
}

/**
 * "Keep all in X", worked out on the current state of every switched-on bid owner, before
 * anything is written. Only campaigns `keep` still runs AND something else still sets bids
 * on are moved; a campaign one of whose rivals is Autopilot's is left alone (as one-by-one
 * "Keep in X" refuses it). The same rules as takeCampaignsOver, which does the writing. Pure.
 */
export function planKeepAll(active: ActiveStrategy[], keepId: number, campaignIds: string[]): KeepAllPlan {
  const keep = active.find((m) => m.id === keepId) ?? null;
  const ids = [...new Set(campaignIds.map(String))];
  const empty: KeepAllPlan = { keep, move: [], autopilot: [], not_in_keep: [], no_overlap: [], from: [] };
  if (!keep) return { ...empty, not_in_keep: ids };
  const held = campaignMapOf(keep.campaign_list);
  const inKeep = ids.filter((id) => id in held);
  const rivals = rivalsOf(active, keep.kind ?? 'strategy');
  const hits = strategyOverlaps(inKeep, rivals, keep.id);
  const byId = new Map(rivals.map((m) => [m.id, m]));
  const autopilot = new Set(hits.filter((h) => byId.get(h.strategy_id)?.autopilot).map((h) => h.campaign_id));
  const overlapping = new Set(hits.map((h) => h.campaign_id));
  const move = inKeep.filter((id) => overlapping.has(id) && !autopilot.has(id));
  const moving = new Set(move);

  const byOwner = new Map<number, string[]>();
  for (const h of hits) {
    if (moving.has(h.campaign_id)) byOwner.set(h.strategy_id, [...(byOwner.get(h.strategy_id) ?? []), h.campaign_id]);
  }
  const from = [...byOwner].map(([ownerId, out]) => {
    const m = byId.get(ownerId)!;
    const kind = m.kind ?? 'strategy';
    const switchedOff = kind === 'rule'
      ? ruleAfterRemoval(m, out).emptied
      : Object.keys(campaignMapOf(m.campaign_list)).every((id) => out.includes(id));
    return { id: m.id, name: m.name, kind, campaigns: out.length, switched_off: switchedOff };
  });
  return {
    keep, move, from,
    autopilot: inKeep.filter((id) => autopilot.has(id)),
    not_in_keep: ids.filter((id) => !(id in held)),
    no_overlap: inKeep.filter((id) => !overlapping.has(id)),
  };
}

/**
 * Takes these campaigns out of every rival bid owner (rivalsOf `keep.kind`), so only `keep`
 * sets their bids. Refuses, changing nothing, when one of those is Autopilot's: its next plan
 * would put the campaign back, so the page offers to keep the campaign in Autopilot instead.
 * An owner left with no campaigns is switched off. Each removal is a History row (field
 * `campaign_removed`) that History does not undo: putting the campaign back would give it two
 * owners again.
 */
export async function takeCampaignsOver(
  dbName: string,
  marketplaceId: string,
  campaignIds: string[],
  keep: { id?: number; label: string; kind?: BidOwnerKind },
): Promise<{ removed: number; switched_off: number[] }> {
  const active = rivalsOf(await bidOwners(dbName, marketplaceId), keep.kind ?? 'strategy');
  const hits = strategyOverlaps(campaignIds, active, keep.id);
  const byId = new Map(active.map((m) => [m.id, m]));
  const blocked = hits.filter((h) => byId.get(h.strategy_id)?.autopilot);
  if (blocked.length) {
    throw new StrategyConflictError(
      `Autopilot runs ${new Set(blocked.map((h) => h.campaign_id)).size} of these campaign(s) in "${noEmDash(blocked[0]!.strategy_name)}". ` +
      'Bid Bison does not take campaigns out of Autopilot, because its next plan would put them back. Keep them in Autopilot instead, or leave their products out of Autopilot on the Autopilot page.',
      blocked.map((h) => conflictOf(h, byId)),
      'AUTOPILOT_OWNED',
    );
  }
  const byOwner = new Map<number, string[]>();
  for (const h of hits) byOwner.set(h.strategy_id, [...(byOwner.get(h.strategy_id) ?? []), h.campaign_id]);

  const switchedOff: number[] = [];
  const history: ChangeEventInput[] = [];
  for (const [ownerId, ids] of byOwner) {
    const m = byId.get(ownerId)!;
    const names = campaignMapOf(m.campaign_list);
    const isRule = m.kind === 'rule';
    let label = m.name;
    let emptied: boolean;
    if (isRule) {
      emptied = await removeFromRule(dbName, m, ids);
    } else {
      const out = await removeFromStrategy(dbName, m, ids);
      label = out.name;
      emptied = !Object.keys(out.next).length;
    }
    if (emptied) {
      await advertisingRepository.updateRuleStatus(dbName, ownerId, 'INACTIVE');
      switchedOff.push(ownerId);
    }
    for (const id of ids) {
      history.push({
        marketplace_id: marketplaceId,
        ad_type: changeAdTypeOf(m.description),
        entity_type: isRule ? 'rule' : 'strategy', entity_id: String(ownerId), entity_label: label,
        campaign_id: id, campaign_name: names[id] || id,
        field: 'campaign_removed', old_value: m.name, new_value: keep.label,
        source: 'you', source_id: ownerId,
      });
    }
  }
  if (history.length) await changeEventService.record(dbName, history);
  if (hits.length) logger.info(`rule-preset: ${hits.length} campaign slot(s) moved to "${keep.label}" (${keep.kind ?? 'strategy'}) marketplace=${marketplaceId} switched_off=${switchedOff.join(',') || '-'}`);
  return { removed: hits.length, switched_off: switchedOff };
}

/**
 * Before switching a bid owner on: campaigns the seller chose to move here (`takeOver`) are
 * taken out of the owners that set their bids now; any other overlap is refused (409).
 * The check runs first, so a refusal changes nothing.
 */
export async function settleStrategyOverlaps(
  dbName: string, marketplaceId: string, campaignIds: string[], takeOver: string[] | undefined, label: string,
  exceptMasterId?: number, kind: BidOwnerKind = 'strategy',
): Promise<void> {
  const moving = new Set((takeOver ?? []).map(String).filter((id) => campaignIds.includes(id)));
  await assertNoActiveOverlap(dbName, marketplaceId, campaignIds.filter((id) => !moving.has(id)), exceptMasterId, kind);
  if (moving.size) await takeCampaignsOver(dbName, marketplaceId, [...moving], { id: exceptMasterId, label, kind });
}

/**
 * A Rule Book rule about to be saved or switched on: when it is a scheduled, switched-on bid
 * rule, its bid campaigns must not be in a switched-on AI strategy (409, or taken out of the
 * strategy for `takeOver`). Anything else (search-term, budget, stock, a manual rule, a rule
 * saved off) passes. `subs` are the sub-rules as they will be stored (form shape is fine);
 * `onlyCampaignIds` limits the check to campaigns being added.
 */
export async function settleRuleBookBidOverlaps(
  dbName: string,
  rule: { id?: number; name: string; marketplace_id: string; rule_type?: unknown; rule_status?: unknown; rule_mode?: unknown; subs: Array<Record<string, unknown>> },
  takeOver: string[] | undefined,
  onlyCampaignIds?: string[],
): Promise<void> {
  if (!rule.marketplace_id || !isScheduledBidRule(rule)) return;
  let ids = Object.keys(bidRuleCampaigns(rule.subs, rule.rule_type));
  if (onlyCampaignIds) ids = ids.filter((id) => onlyCampaignIds.includes(id));
  if (!ids.length) return;
  await settleStrategyOverlaps(dbName, rule.marketplace_id, ids, takeOver, noEmDash(rule.name) ?? '', rule.id, 'rule');
}

export interface ApplyPresetInput {
  preset_key: string;
  marketplace_id: string;
  marketplace_name?: string;
  campaign_id: string;
  campaign_name?: string;
  target_acos: number;       // T (required)
  break_even?: number;       // BE (required only for needsBreakEven presets)
  bid_floor?: number;
  bid_ceiling?: number;
  strategy_name?: string;    // optional friendly name
  activate?: boolean;        // default false → created INACTIVE for preview-first flow
  /** Campaigns to move here from the strategy that runs them now (the seller chose this one). */
  take_over_campaign_ids?: string[];
  run_now?: boolean;         // when activated, run immediately (default true) vs. defer to daily cron
}

export interface BulkApplyPresetInput {
  preset_key: string;
  marketplace_id: string;
  marketplace_name?: string;
  campaigns: Array<{ campaign_id: string; campaign_name?: string }>;
  target_acos: number;
  break_even?: number;
  bid_floor?: number;
  bid_ceiling?: number;
  activate?: boolean;
  run_now?: boolean;         // when activated, run immediately (default true) vs. defer to daily cron
  /** Campaigns to move here from the strategy that runs them now (the seller chose this one). */
  take_over_campaign_ids?: string[];
}

interface StrategyMeta {
  ai_strategy: true;
  preset_key: string;
  preset_name: string;
  ad_type: string;
  lookback_days: number;
  run_every_days: number;
  target_acos: number;
  break_even: number | null;
  bid_floor: number;
  bid_ceiling: number;
}

async function requireDb(userId: string): Promise<{ dbName: string }> {
  return { dbName: await requireTenantDbName(userId) };
}

/** Resolve a preset criterion's value: multiply by T or BE when flagged, else literal. */
function resolveCriterionValue(c: PresetCriterion, targetAcos: number, breakEven: number | null): number {
  if (c.ofTarget) return round2(c.value * targetAcos);
  if (c.ofBreakEven) return round2(c.value * (breakEven ?? targetAcos));
  return c.value;
}

/**
 * Split a {campaignId: name} map into chunks whose serialized JSON stays under maxBytes.
 * campaign_list is a TEXT column (~64KB); one strategy must never exceed it or MySQL
 * silently truncates the JSON. Size-based (not count-based) so long names can't overflow.
 * Returns [{}] would never happen — always ≥1 chunk for a non-empty map.
 */
export function chunkCampaignMap(map: Record<string, string>, maxBytes = 50_000): Array<Record<string, string>> {
  const ids = Object.keys(map);
  const chunks: Array<Record<string, string>> = [];
  let cur: Record<string, string> = {};
  for (const id of ids) {
    // Tentatively add, then check the serialized size; roll back to a new chunk if over.
    // Measure BYTES (not UTF-16 chars) — the TEXT column limit is bytes, and multi-byte
    // campaign names (JP/CN) can exceed it well before the char count does.
    cur[id] = map[id]!;
    if (Buffer.byteLength(JSON.stringify(cur), 'utf8') > maxBytes && Object.keys(cur).length > 1) {
      delete cur[id];
      chunks.push(cur);
      cur = { [id]: map[id]! };
    }
  }
  if (Object.keys(cur).length) chunks.push(cur);
  return chunks;
}

/**
 * Bid limits the seller left empty, in the marketplace's OWN currency: the same default as
 * Autopilot's "Let the AI set them" (`defaultBidLimits`: Amazon's minimum as the floor, the
 * account's own click costs for the ceiling). The preset defaults (0.20 / 2.50) are dollar
 * figures: applied as they were, an Indian account got a ceiling of Rs 2.50 while its clicks
 * cost Rs 11, and an AI cut took a bid from Rs 8 to Rs 2.50 (Meena Khanna, Nov 2026).
 * autopilot.service imports this file, so it is loaded when called. On any error the limits
 * stay empty and resolvePresetParams falls back to the preset defaults as before (logged).
 */
export async function withDefaultBidLimits<T extends { bid_floor?: number; bid_ceiling?: number; target_acos?: number }>(
  dbName: string, marketplaceId: string, p: T,
): Promise<T> {
  const given = (v: number | undefined): v is number => Number.isFinite(v ?? NaN) && Number(v) > 0;
  if (given(p.bid_floor) && given(p.bid_ceiling)) return p;
  try {
    const { autopilotService, defaultBidLimits } = await import('./autopilot.service.js');
    const stats = await autopilotService.bidStats(dbName, marketplaceId).catch(() => null);
    const d = defaultBidLimits(stats, getBidLimits(marketplaceId), p.target_acos ?? null);
    const floor = given(p.bid_floor) ? p.bid_floor : d.bid_floor;
    const ceiling = given(p.bid_ceiling) ? p.bid_ceiling : Math.max(d.bid_ceiling, floor * 2);
    return { ...p, bid_floor: floor, bid_ceiling: ceiling };
  } catch (err) {
    logger.warn(`rule-preset: default bid limits not worked out for ${marketplaceId}, preset defaults used: ${err instanceof Error ? err.message : String(err)}`);
    return p;
  }
}

/** Validate + resolve the shared numeric params for a preset apply (single or bulk). */
function resolvePresetParams(
  preset: RulePreset,
  p: { target_acos: number; break_even?: number; bid_floor?: number; bid_ceiling?: number },
): { targetAcos: number; breakEven: number | null; bidFloor: number; bidCeiling: number } {
  if (!Number.isFinite(p.target_acos) || p.target_acos <= 0) {
    throw new Error('A valid Target ACoS is required to start the automation.');
  }
  if (preset.needsBreakEven && (!Number.isFinite(p.break_even ?? NaN) || (p.break_even ?? 0) <= 0)) {
    throw new Error('This strategy requires a valid Break-even ACoS.');
  }
  const targetAcos = p.target_acos;
  const breakEven = preset.needsBreakEven ? Number(p.break_even) : null;
  const bidFloor = Number.isFinite(p.bid_floor ?? NaN) ? Number(p.bid_floor) : PRESET_DEFAULT_BID_FLOOR;
  const bidCeiling = Number.isFinite(p.bid_ceiling ?? NaN) ? Number(p.bid_ceiling) : PRESET_DEFAULT_BID_CEILING;
  if (bidCeiling <= bidFloor) throw new Error('Bid ceiling must be greater than bid floor.');
  return { targetAcos, breakEven, bidFloor, bidCeiling };
}

/**
 * Writes one bid sub-rule per preset tier. Shared by creating a strategy and by changing an
 * existing one's preset, so the two can never build different rules from the same preset.
 */
async function writeTierRules(
  dbName: string,
  masterId: number,
  preset: RulePreset,
  campaignListJson: string,
  p: { marketplace_id: string; marketplace_name?: string; targetAcos: number; breakEven: number | null; bidFloor: number; bidCeiling: number },
): Promise<void> {
  for (const tier of preset.tiers) {
    const criteria = tier.criteria.map((c) => ({
      attribute: c.attribute,
      operator: c.operator,
      value: resolveCriterionValue(c, p.targetAcos, p.breakEven),
    }));
    const bidValue = tier.action.toFloor ? p.bidFloor : tier.action.value;

    await advertisingRepository.createSubRule(dbName, {
      master_rule_id: masterId,
      rule_name: `${preset.name} - ${tier.code} ${tier.label}`.slice(0, 200),
      rule_type: 'bid',
      marketplace_id: p.marketplace_id,
      marketplace_name: p.marketplace_name,
      rule_status: 'ACTIVE',
      campaign_list: campaignListJson,
      asin_included: JSON.stringify([]),
      criteria: JSON.stringify(criteria),
      bid_change_type: tier.action.type,
      bid_value: bidValue,
      bid_value_type: tier.action.valueType,
      min_bid: p.bidFloor,
      max_bid: p.bidCeiling,
    });
  }
}

// Strategy names (utils/strategy-name.util.ts), re-exported for the callers that import them here.
export { strategyNameFor, strategyRenameFor };

/**
 * The other AI strategy names of the marketplace that the AI Strategies page lists (switched-off
 * strategies a later Autopilot plan replaced are hidden there, as in listActiveStrategies): a new
 * name must differ from all of them. Leaving the replaced ones out keeps Autopilot's weekly plans
 * from counting up ("... 2", "... 3", ...) for ever.
 */
async function strategyNamesOf(dbName: string, marketplaceId: string, exceptId?: number): Promise<string[]> {
  const [[rows], replaced] = await Promise.all([
    getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id, name, rule_status FROM master_rule_data
       WHERE marketplace_id = ? AND rule_mode = ? AND deleted_at IS NULL`,
      [marketplaceId, STRATEGY_RULE_MODE],
    ),
    autopilotRepository.replacedMasterIds(dbName).catch(() => new Set<number>()),
  ]);
  return (rows as RowDataPacket[])
    .filter((r) => Number(r['id']) !== exceptId)
    .filter((r) => !(replaced.has(Number(r['id'])) && String(r['rule_status'] ?? '') !== 'ACTIVE'))
    .map((r) => String(r['name'] ?? ''));
}

/** strategyNamesOf, or none when it cannot be read: a name that may repeat never blocks an apply. */
async function strategyNamesOrNone(dbName: string, marketplaceId: string, exceptId?: number): Promise<string[]> {
  return strategyNamesOf(dbName, marketplaceId, exceptId).catch((err: Error) => {
    logger.warn(`rule-preset: could not read strategy names marketplace=${marketplaceId}: ${err.message}`);
    return [];
  });
}

/**
 * Build ONE AI-strategy master + its per-tier bid sub-rules for the given campaignList
 * (a {campaignId: name} map that may hold ONE or MANY campaigns). The rule engine already
 * fans out over Object.keys(campaign_list) → campaign_id IN (...), so a single strategy can
 * legitimately cover many campaigns. Shared by applyPreset (1 campaign) and bulkApplyPreset (N).
 */
async function createStrategyFromPreset(
  dbName: string,
  userId: string,
  preset: RulePreset,
  campaignList: Record<string, string>,
  p: {
    marketplace_id: string;
    marketplace_name?: string;
    targetAcos: number;
    breakEven: number | null;
    bidFloor: number;
    bidCeiling: number;
    strategyName: string;
    activate?: boolean;
    run_now?: boolean;
  },
): Promise<{ id: number; preset_key: string; status: string; tiers_created: number; campaigns: number; message: string }> {
  // A floor under the marketplace's minimum bid gives bids Amazon refuses every run.
  const minBid = getBidLimits(p.marketplace_id).minBid;
  if (minBid != null && p.bidFloor < minBid) p = { ...p, bidFloor: minBid };

  const meta: StrategyMeta = {
    ai_strategy: true,
    preset_key: preset.key,
    preset_name: preset.name,
    ad_type: preset.adType ?? 'SPONSORED_PRODUCTS',
    lookback_days: preset.lookbackDays,
    run_every_days: preset.runEveryDays,
    target_acos: p.targetAcos,
    break_even: p.breakEven,
    bid_floor: p.bidFloor,
    bid_ceiling: p.bidCeiling,
  };
  const campaignListJson = JSON.stringify(campaignList);
  const campaignCount = Object.keys(campaignList).length;

  // ── master rule (marked as an AI strategy; INACTIVE until activated) ──
  const masterId = await advertisingRepository.createMasterRule(dbName, {
    name: p.strategyName.slice(0, 100),
    description: JSON.stringify(meta),
    rule_type: 'bid',
    rule_status: p.activate ? 'ACTIVE' : 'INACTIVE',
    rule_mode: STRATEGY_RULE_MODE,
    marketplace_id: p.marketplace_id,
    marketplace_name: p.marketplace_name,
    campaign_list: campaignListJson,
    asin_included: JSON.stringify([]),
  });

  // ── one bid sub-rule per tier (always ACTIVE so targeted dry-run evaluates them),
  //    each carrying the SAME multi-campaign campaign_list ──
  // The master and its tiers are not one transaction: a tier that fails to write used to
  // leave an "active" strategy with no rules, which changes nothing for ever (account audit,
  // Nov 2026). Remove the master again so the seller sees the error and can retry.
  try {
    await writeTierRules(dbName, masterId, preset, campaignListJson, p);
  } catch (err) {
    await advertisingRepository.deleteMasterRule(dbName, masterId).catch((e: Error) =>
      logger.error(`rule-preset: master=${masterId} has no rules and could not be removed: ${e.message}`));
    throw err;
  }

  logger.info(
    `rule-preset: applied preset=${preset.key} master=${masterId} campaigns=${campaignCount} ` +
    `activate=${Boolean(p.activate)} userId=${userId}`,
  );

  // When activated immediately, enqueue a single live evaluation now (covers all campaigns
  // in the list) instead of waiting for the daily cron. Defer with run_now:false.
  if (p.activate && p.run_now !== false) {
    const jobId = `preset_activate_${userId}_${masterId}_${Date.now()}`;
    await ruleEvaluationQueue.add(
      'user-trigger',
      { userId: String(userId), dbName, marketplaceId: p.marketplace_id, masterRuleId: masterId, mode: 'live' as const },
      { jobId },
    ).catch((err) =>
      logger.warn(`rule-preset: failed to enqueue live run for master=${masterId}: ${err.message}`),
    );
    logger.info(`rule-preset: enqueued live evaluation master=${masterId} userId=${userId}`);
  }

  return {
    id: masterId,
    preset_key: preset.key,
    status: p.activate ? 'ACTIVE' : 'INACTIVE',
    tiers_created: preset.tiers.length,
    campaigns: campaignCount,
    message: p.activate
      ? (p.run_now !== false
          ? 'AI Strategy activated and queued for immediate execution.'
          : 'AI Strategy activated. It will run at the next scheduled evaluation.')
      : 'AI Strategy created. Run a preview, then activate it.',
  };
}

export const rulePresetService = {
  /** Catalog for the dashboard cards. */
  listPresets() {
    return listPresetsForClient();
  },

  /**
   * Create a strategy for a single campaign. The master is created INACTIVE by default so
   * the user can preview (dry-run) before activating; sub-rules are ACTIVE so a targeted
   * dry-run evaluates them. Pass activate=true to start it immediately.
   */
  async applyPreset(userId: string, input: ApplyPresetInput) {
    const { dbName } = await requireDb(userId);

    const preset = getPresetByKey(input.preset_key);
    if (!preset) throw new Error(`Unknown preset: ${input.preset_key}`);

    if (!input.campaign_id) throw new Error('campaign_id is required.');
    const { targetAcos, breakEven, bidFloor, bidCeiling } = resolvePresetParams(preset, await withDefaultBidLimits(dbName, input.marketplace_id, input));
    if (input.activate) await settleStrategyOverlaps(dbName, input.marketplace_id, [String(input.campaign_id)], input.take_over_campaign_ids, preset.name);

    const campaignList = { [input.campaign_id]: input.campaign_name ?? input.campaign_id };
    const strategyName = uniqueStrategyBase(
      input.strategy_name?.trim() || `${preset.name} · ${input.campaign_name ?? input.campaign_id}`,
      await strategyNamesOrNone(dbName, input.marketplace_id),
    );

    const result = await createStrategyFromPreset(dbName, userId, preset, campaignList, {
      marketplace_id: input.marketplace_id,
      marketplace_name: input.marketplace_name,
      targetAcos, breakEven, bidFloor, bidCeiling,
      strategyName,
      activate: input.activate,
      run_now: input.run_now,
    });
    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);
    return result;
  },

  /**
   * Enqueue a one-off DRY-RUN of a strategy so the user can preview which keywords would
   * change. Reuses the existing rule-evaluation worker (mode='dry_run'); results land in
   * adv_applied_rule_logs (status='dry_run') and can be read via the existing
   * get-applied-rule-logs endpoint filtered by master_rule_id.
   */
  async previewStrategy(
    userId: string, masterRuleId: number, marketplaceId: string,
    // `jobId` lets the caller ask later whether the preview is still queued; `urgent` puts it
    // ahead of the sweeps waiting in the same queue (a seller is looking at the screen).
    opts: { jobId?: string; urgent?: boolean } = {},
  ) {
    const { dbName } = await requireDb(userId);
    if (!masterRuleId) throw new Error('Strategy id is required.');
    if (!marketplaceId) throw new Error('marketplace_id is required.');

    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');

    const job = await ruleEvaluationQueue.add(
      'evaluate-rules',
      { userId, dbName, marketplaceId, masterRuleId, mode: 'dry_run' as const },
      {
        removeOnComplete: true, removeOnFail: true,
        ...(opts.jobId ? { jobId: opts.jobId } : {}),
        ...(opts.urgent ? { lifo: true } : {}),
      },
    );

    return {
      job_id: job.id ?? null,
      master_rule_id: masterRuleId,
      message: 'Preview started. Fetch results from get-applied-rule-logs filtered by this strategy.',
    };
  },

  /** List the active/inactive AI strategies for a marketplace (preset masters only).
   * Pass marketplaceId='ALL' or omit to return strategies across all marketplaces. */
  /**
   * `hideReplaced` (the AI Strategies page): leaves out switched-off strategies that a later
   * Autopilot plan replaced. Autopilot itself and B Mate read the full list.
   */
  async listActiveStrategies(userId: string, marketplaceId?: string, opts: { hideReplaced?: boolean } = {}) {
    const { dbName } = await requireDb(userId);
    const mktFilter = marketplaceId && marketplaceId !== 'ALL' ? marketplaceId : undefined;
    const [rows, replaced] = await Promise.all([
      advertisingRepository.listMasterRules(
        dbName,
        { marketplace_id: mktFilter, rule_mode: STRATEGY_RULE_MODE },
        500,
        0,
      ),
      opts.hideReplaced
        ? autopilotRepository.replacedMasterIds(dbName).catch(() => new Set<number>())
        : Promise.resolve(new Set<number>()),
    ]);

    const records = (rows.rows as Record<string, unknown>[])
      .filter((r) => !(replaced.has(Number(r['id'])) && String(r['rule_status'] ?? '') !== 'ACTIVE'))
      .map((r) => {
        let meta: Partial<StrategyMeta> = {};
        try { meta = JSON.parse(String(r['description'] ?? '{}')) as Partial<StrategyMeta>; } catch { /* ignore */ }
        return {
          id: r['id'],
          name: noEmDash(r['name'] == null ? null : String(r['name'])),
          rule_status: r['rule_status'],
          marketplace_id: r['marketplace_id'],
          campaign_list: safeParse(r['campaign_list'], {}),
          preset_key: meta.preset_key ?? null,
          preset_name: noEmDash(meta.preset_name ?? null),
          ad_type: meta.ad_type ?? 'SPONSORED_PRODUCTS',
          target_acos: meta.target_acos ?? null,
          break_even: meta.break_even ?? null,
          bid_floor: meta.bid_floor ?? null,
          bid_ceiling: meta.bid_ceiling ?? null,
          created_at: r['created_at'],
          updated_at: r['updated_at'],
          last_run_at: r['last_run_at'] ?? null,
        };
      });

    return { records, total: rows.total - ((rows.rows as unknown[]).length - records.length) };
  },

  /** Activate or deactivate a strategy (reuses the existing repository method). */
  /**
   * `internal`: Autopilot switching its own strategies (it supersedes the previous plan's
   * first), which must not be refused by the overlap check meant for the seller's own clicks.
   */
  async setStrategyStatus(
    userId: string, masterRuleId: number, status: 'ACTIVE' | 'INACTIVE',
    opts: { internal?: boolean; take_over_campaign_ids?: string[] } = {},
  ) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    // Only AI-Strategy masters may be touched here — never an existing custom rule.
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    if (status === 'ACTIVE' && !opts.internal) {
      const m = master as Record<string, unknown>;
      await settleStrategyOverlaps(dbName, String(m['marketplace_id'] ?? ''), Object.keys(campaignMapOf(m['campaign_list'])),
        opts.take_over_campaign_ids, noEmDash(String(m['name'] ?? '')) ?? '', masterRuleId);
    }
    await advertisingRepository.updateRuleStatus(dbName, masterRuleId, status);
    // Lifecycle emails: automation may have completed "card on file + automation on".
    if (status === 'ACTIVE') void lifecycleActivationService.activationChanged(userId);
    return { id: masterRuleId, rule_status: status, message: `Strategy ${status === 'ACTIVE' ? 'activated' : 'paused'}.` };
  },

  /**
   * Switches an applied strategy to a different preset, keeping everything else: the same
   * campaigns, the same on/off state, and the SAME id — so its logs, its History and its
   * "what changed" numbers stay one continuous story rather than starting again.
   *
   * Only within one ad type: a Sponsored Brands preset cannot drive Sponsored Products
   * campaigns. A strategy Autopilot runs is refused — Autopilot would replace it on its next
   * plan, and the seller's choice would silently vanish.
   */
  async changeStrategy(
    userId: string,
    masterRuleId: number,
    input: { marketplace_id: string; preset_key: string; target_acos?: number; break_even?: number; bid_floor?: number; bid_ceiling?: number },
    // History's undo switches a strategy back through here and records the change itself.
    opts: { recordHistory?: boolean } = {},
  ) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    const m = master as Record<string, unknown>;
    const marketplaceId = String(m['marketplace_id'] ?? input.marketplace_id);

    const owned = await autopilotRepository.listOwnMasterIds(dbName, marketplaceId).catch(() => new Set<number>());
    if (owned.has(masterRuleId)) {
      throw new Error('Autopilot manages this strategy. Change it on the Autopilot page instead.');
    }

    let meta: Partial<StrategyMeta> = {};
    try { meta = JSON.parse(String(m['description'] ?? '{}')) as Partial<StrategyMeta>; } catch { /* ignore */ }

    const preset = getPresetByKey(input.preset_key);
    if (!preset) throw new Error(`Unknown preset: ${input.preset_key}`);
    const currentAdType = meta.ad_type ?? 'SPONSORED_PRODUCTS';
    if ((preset.adType ?? 'SPONSORED_PRODUCTS') !== currentAdType) {
      throw new Error('That strategy is for a different kind of campaign. Pick one made for these campaigns.');
    }
    if (meta.preset_key === preset.key
        && input.target_acos == null && input.break_even == null && input.bid_floor == null && input.bid_ceiling == null) {
      throw new Error('This is already the strategy in use.');
    }

    const { targetAcos, breakEven, bidFloor, bidCeiling } = resolvePresetParams(preset, await withDefaultBidLimits(dbName, input.marketplace_id, {
      target_acos: Number(input.target_acos ?? meta.target_acos),
      break_even: input.break_even ?? meta.break_even ?? undefined,
      bid_floor: input.bid_floor ?? meta.bid_floor,
      bid_ceiling: input.bid_ceiling ?? meta.bid_ceiling,
    }));

    const campaignList = safeParse<Record<string, string>>(m['campaign_list'], {});
    const campaignListJson = JSON.stringify(campaignList);
    const newMeta: StrategyMeta = {
      ai_strategy: true,
      preset_key: preset.key,
      preset_name: preset.name,
      ad_type: preset.adType ?? 'SPONSORED_PRODUCTS',
      lookback_days: preset.lookbackDays,
      run_every_days: preset.runEveryDays,
      target_acos: targetAcos,
      break_even: breakEven,
      bid_floor: bidFloor,
      bid_ceiling: bidCeiling,
    };
    const name = uniqueStrategyName(preset.name, Object.keys(campaignList).length, await strategyNamesOrNone(dbName, marketplaceId, masterRuleId));

    await advertisingRepository.updateMasterRule(dbName, masterRuleId, {
      name: name.slice(0, 100),
      description: JSON.stringify(newMeta),
    });
    // New tiers first, old ones removed only once the new ones are written: deleting first
    // left the strategy empty whenever a write failed.
    const keepUpTo = await advertisingRepository.maxSubRuleId(dbName, masterRuleId);
    try {
      await writeTierRules(dbName, masterRuleId, preset, campaignListJson, {
        marketplace_id: marketplaceId,
        marketplace_name: m['marketplace_name'] == null ? undefined : String(m['marketplace_name']),
        targetAcos, breakEven, bidFloor, bidCeiling,
      });
    } catch (err) {
      await advertisingRepository.deleteSubRulesAbove(dbName, masterRuleId, keepUpTo).catch(() => undefined);
      throw err;
    }
    await advertisingRepository.deleteSubRulesUpTo(dbName, masterRuleId, keepUpTo);
    // The sub-rules were just recreated ACTIVE; a paused strategy must stay paused.
    if (String(m['rule_status'] ?? '') !== 'ACTIVE') {
      await advertisingRepository.updateRuleStatus(dbName, masterRuleId, 'INACTIVE');
    }

    const oldName = meta.preset_name ?? String(m['name'] ?? '');
    if (opts.recordHistory !== false) await changeEventService.record(dbName, [{
      marketplace_id: marketplaceId,
      ad_type: currentAdType.includes('BRAND') ? 'SB' : currentAdType.includes('DISPLAY') ? 'SD' : 'SP',
      entity_type: 'strategy', entity_id: String(masterRuleId), entity_label: name,
      field: 'strategy', old_value: oldName, new_value: preset.name,
      source: 'you', source_id: masterRuleId,
    }]);
    logger.info(`rule-preset: changed strategy master=${masterRuleId} ${meta.preset_key ?? '?'} → ${preset.key} userId=${userId}`);

    return {
      id: masterRuleId,
      name,
      preset_key: preset.key,
      preset_name: preset.name,
      rule_status: String(m['rule_status'] ?? ''),
      message: `Switched to "${preset.name}". Your campaigns stay the same; the new way of moving bids starts with the next run.`,
    };
  },

  /**
   * Campaigns whose bids two switched-on owners set: two AI strategies, or an AI strategy and
   * a Rule Book bid rule (AI Strategies and Rule Book pages, "Campaigns in two strategies").
   */
  async listOverlaps(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const records = overlapGroups(await bidOwners(dbName, marketplaceId));
    return { records, total: records.length };
  },

  /** Who sets the bids of each campaign now (campaign pickers: "in X", left out of "Select all"). */
  async listCampaignOwners(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    return { records: campaignOwners(await bidOwners(dbName, marketplaceId)) };
  },

  /**
   * "Keep in <strategy or rule>": the campaign is taken out of every rival that sets its bids
   * (keeping an AI strategy: every other strategy and Rule Book bid rule; keeping a Rule Book
   * rule: the AI strategies). Never out of Autopilot's (refused with code AUTOPILOT_OWNED; the
   * page offers keeping it in Autopilot instead). Recorded in History, not undoable there.
   */
  async resolveOverlap(userId: string, input: { marketplace_id: string; campaign_id: string; keep_master_id: number }) {
    const { dbName } = await requireDb(userId);
    const active = await bidOwners(dbName, input.marketplace_id);
    const keep = active.find((m) => m.id === Number(input.keep_master_id));
    if (!keep || !(String(input.campaign_id) in campaignMapOf(keep.campaign_list))) {
      throw new Error('That strategy is not switched on for this campaign any more. Refresh the page and try again.');
    }
    const kind = keep.kind ?? 'strategy';
    const out = await takeCampaignsOver(dbName, input.marketplace_id, [String(input.campaign_id)], { id: keep.id, label: keep.name, kind });
    const sole = kind === 'rule' ? `"${keep.name}" sets this campaign's bids now, not an AI strategy.` : `Only "${keep.name}" runs this campaign now.`;
    return {
      ...out,
      message: out.removed
        ? `Done. ${sole}${out.switched_off.length ? ' A strategy or rule left with no campaigns was switched off.' : ''}`
        : kind === 'rule' ? `No AI strategy sets this campaign's bids any more.` : `Only "${keep.name}" runs this campaign already.`,
    };
  },

  /**
   * "Keep all in X": the campaigns the page listed for one group of owners leave every other
   * strategy or rule, so only X sets their bids. Changes only which strategy runs them: nothing
   * is sent to Amazon and no bid moves now; from the next AI check only X decides their bids.
   * `dry_run` returns the same plan and writes nothing (the page shows it before confirming).
   */
  async resolveOverlapAll(userId: string, input: {
    marketplace_id: string; keep_master_id: number; campaign_ids: string[]; dry_run: boolean;
  }) {
    const { dbName } = await requireDb(userId);
    const plan = planKeepAll(await bidOwners(dbName, input.marketplace_id), Number(input.keep_master_id), input.campaign_ids);
    if (!plan.keep) {
      throw new Error('That strategy is not switched on any more. Refresh the page and try again.');
    }
    const keep = plan.keep;
    const kind = keep.kind ?? 'strategy';
    const summary = {
      keep: { id: keep.id, name: keep.name, kind },
      campaigns: plan.move.length,
      // The campaigns the preview would move: the confirm sends exactly these, so the real run
      // never moves a campaign the dialog did not count (it is re-planned on them, never more).
      campaign_ids: plan.move,
      from: plan.from,
      skipped: { autopilot: plan.autopilot.length, not_in_keep: plan.not_in_keep.length, no_overlap: plan.no_overlap.length },
    };
    if (input.dry_run || !plan.move.length) {
      return { ...summary, dry_run: input.dry_run, removed: 0, switched_off: [] as number[], message: plan.move.length ? '' : `Only "${keep.name}" runs these campaigns already.` };
    }
    const out = await takeCampaignsOver(dbName, input.marketplace_id, plan.move, { id: keep.id, label: keep.name, kind });
    const off = out.switched_off.length ? ` ${out.switched_off.length === 1 ? 'One strategy or rule was' : `${out.switched_off.length} strategies or rules were`} left with no campaigns and switched off.` : '';
    return {
      ...summary, dry_run: false, ...out,
      message: `Done. Only "${keep.name}" ${kind === 'rule' ? 'sets the bids of' : 'runs'} ${plan.move.length} campaign${plan.move.length === 1 ? '' : 's'} now.${off}`,
    };
  },

  /** "How is this strategy doing?" — KPIs, before/after, what it changed, its products. */
  async getInsights(userId: string, masterRuleId: number) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    const m = master as Record<string, unknown>;
    let meta: Partial<StrategyMeta> = {};
    try { meta = JSON.parse(String(m['description'] ?? '{}')) as Partial<StrategyMeta>; } catch { /* ignore */ }
    const created = Number(m['created_at'] ?? 0);
    return strategyInsightsService.forStrategy(dbName, {
      id: masterRuleId,
      marketplace_id: String(m['marketplace_id'] ?? ''),
      campaign_list: safeParse<Record<string, string>>(m['campaign_list'], {}),
      // Seconds; a few legacy writers stored milliseconds.
      created_at: created > 1e11 ? Math.floor(created / 1000) : created,
      target_acos: meta.target_acos ?? null,
    });
  },

  /** Hard-delete a strategy and all its sub-rules from the DB. */
  async deleteStrategy(userId: string, masterRuleId: number) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    // Only AI-Strategy masters may be deleted here — never an existing custom rule.
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    await advertisingRepository.deleteMasterRule(dbName, masterRuleId);
    return { id: masterRuleId, message: 'Strategy deleted.' };
  },

  /**
   * Apply a preset to MANY campaigns as ONE consolidated strategy: a single master_rule_data
   * whose campaign_list holds all campaigns (the engine fans out via campaign_id IN (...)).
   * Previously this looped applyPreset per campaign, creating one strategy per campaign.
   */
  async bulkApplyPreset(userId: string, input: BulkApplyPresetInput) {
    const { dbName } = await requireDb(userId);

    const preset = getPresetByKey(input.preset_key);
    if (!preset) throw new Error(`Unknown preset: ${input.preset_key}`);
    if (!Array.isArray(input.campaigns) || input.campaigns.length === 0) {
      throw new Error('At least one campaign is required.');
    }

    const { targetAcos, breakEven, bidFloor, bidCeiling } = resolvePresetParams(preset, await withDefaultBidLimits(dbName, input.marketplace_id, input));

    // Build the multi-campaign map (dedupe by campaign_id; ignore blanks).
    const campaignList: Record<string, string> = {};
    for (const c of input.campaigns) {
      if (c?.campaign_id) campaignList[String(c.campaign_id)] = c.campaign_name ?? String(c.campaign_id);
    }
    const n = Object.keys(campaignList).length;
    if (!n) throw new Error('No valid campaign ids provided.');
    if (input.activate) await settleStrategyOverlaps(dbName, input.marketplace_id, Object.keys(campaignList), input.take_over_campaign_ids, preset.name);

    // Split into chunks that fit the TEXT campaign_list column (~64KB). Normal applies are
    // one chunk → one strategy; only very large selections produce multiple strategies.
    const chunks = chunkCampaignMap(campaignList);
    // One base for every part, unique on the marketplace: "<preset>", else "<preset> 2", ...
    const base = uniqueStrategyBase(preset.name, await strategyNamesOrNone(dbName, input.marketplace_id));
    const ids: number[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const part = chunks[i]!;
      const partN = Object.keys(part).length;
      const name = chunks.length === 1
        ? strategyNameFor(base, partN)
        : `${base} · ${partN} campaigns (part ${i + 1}/${chunks.length})`;
      const result = await createStrategyFromPreset(dbName, userId, preset, part, {
        marketplace_id: input.marketplace_id,
        marketplace_name: input.marketplace_name,
        targetAcos, breakEven, bidFloor, bidCeiling,
        strategyName: name,
        activate: input.activate,
        run_now: input.run_now,
      });
      ids.push(result.id);
    }

    // Lifecycle emails: automation may have completed "card on file + automation on".
    void lifecycleActivationService.activationChanged(userId);

    // Backward-compatible shape (ids[] + master_id) plus the campaign + strategy counts.
    return {
      applied: ids.length,
      failed: 0,
      master_id: ids[0],
      ids,
      campaigns: n,
      strategies: ids.length,
      status: input.activate ? 'ACTIVE' : 'INACTIVE',
      errors: [] as Array<{ campaign_id: string; error: string }>,
      message: `AI Strategy applied to ${n} campaign${n === 1 ? '' : 's'}`
        + (ids.length > 1 ? ` across ${ids.length} strategies.` : '.'),
    };
  },
};

/** True only when the master row exists AND was created by the AI Strategies feature. */
function isAiStrategyMaster(master: unknown): boolean {
  if (!master || typeof master !== 'object') return false;
  return String((master as Record<string, unknown>)['rule_mode'] ?? '') === STRATEGY_RULE_MODE;
}

function safeParse<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}

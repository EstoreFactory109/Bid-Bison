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

import { userRepository } from '../repositories/user.repository.js';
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

const STRATEGY_RULE_MODE = 'AI_STRATEGY';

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
  const user = await userRepository.findById(userId);
  if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
  return { dbName: user.db_name };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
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
  for (const tier of preset.tiers) {
    const criteria = tier.criteria.map((c) => ({
      attribute: c.attribute,
      operator: c.operator,
      value: resolveCriterionValue(c, p.targetAcos, p.breakEven),
    }));
    const bidValue = tier.action.toFloor ? p.bidFloor : tier.action.value;

    await advertisingRepository.createSubRule(dbName, {
      master_rule_id: masterId,
      rule_name: `${preset.name} — ${tier.code} ${tier.label}`.slice(0, 200),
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
    const { targetAcos, breakEven, bidFloor, bidCeiling } = resolvePresetParams(preset, input);

    const campaignList = { [input.campaign_id]: input.campaign_name ?? input.campaign_id };
    const strategyName =
      input.strategy_name?.trim() ||
      `${preset.name} · ${input.campaign_name ?? input.campaign_id}`;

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
  async previewStrategy(userId: string, masterRuleId: number, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    if (!masterRuleId) throw new Error('Strategy id is required.');
    if (!marketplaceId) throw new Error('marketplace_id is required.');

    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');

    const job = await ruleEvaluationQueue.add(
      'evaluate-rules',
      { userId, dbName, marketplaceId, masterRuleId, mode: 'dry_run' as const },
      { removeOnComplete: true, removeOnFail: true },
    );

    return {
      job_id: job.id ?? null,
      master_rule_id: masterRuleId,
      message: 'Preview started. Fetch results from get-applied-rule-logs filtered by this strategy.',
    };
  },

  /** List the active/inactive AI strategies for a marketplace (preset masters only).
   * Pass marketplaceId='ALL' or omit to return strategies across all marketplaces. */
  async listActiveStrategies(userId: string, marketplaceId?: string) {
    const { dbName } = await requireDb(userId);
    const mktFilter = marketplaceId && marketplaceId !== 'ALL' ? marketplaceId : undefined;
    const rows = await advertisingRepository.listMasterRules(
      dbName,
      { marketplace_id: mktFilter, rule_mode: STRATEGY_RULE_MODE },
      500,
      0,
    );

    const records = (rows.rows as Record<string, unknown>[])
      .map((r) => {
        let meta: Partial<StrategyMeta> = {};
        try { meta = JSON.parse(String(r['description'] ?? '{}')) as Partial<StrategyMeta>; } catch { /* ignore */ }
        return {
          id: r['id'],
          name: r['name'],
          rule_status: r['rule_status'],
          marketplace_id: r['marketplace_id'],
          campaign_list: safeParse(r['campaign_list'], {}),
          preset_key: meta.preset_key ?? null,
          ad_type: meta.ad_type ?? 'SPONSORED_PRODUCTS',
          target_acos: meta.target_acos ?? null,
          break_even: meta.break_even ?? null,
          bid_floor: meta.bid_floor ?? null,
          bid_ceiling: meta.bid_ceiling ?? null,
          created_at: r['created_at'],
          updated_at: r['updated_at'],
        };
      });

    return { records, total: rows.total };
  },

  /** Activate or deactivate a strategy (reuses the existing repository method). */
  async setStrategyStatus(userId: string, masterRuleId: number, status: 'ACTIVE' | 'INACTIVE') {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    // Only AI-Strategy masters may be touched here — never an existing custom rule.
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    await advertisingRepository.updateRuleStatus(dbName, masterRuleId, status);
    // Lifecycle emails: automation may have completed "card on file + automation on".
    if (status === 'ACTIVE') void lifecycleActivationService.activationChanged(userId);
    return { id: masterRuleId, rule_status: status, message: `Strategy ${status === 'ACTIVE' ? 'activated' : 'paused'}.` };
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

    const { targetAcos, breakEven, bidFloor, bidCeiling } = resolvePresetParams(preset, input);

    // Build the multi-campaign map (dedupe by campaign_id; ignore blanks).
    const campaignList: Record<string, string> = {};
    for (const c of input.campaigns) {
      if (c?.campaign_id) campaignList[String(c.campaign_id)] = c.campaign_name ?? String(c.campaign_id);
    }
    const n = Object.keys(campaignList).length;
    if (!n) throw new Error('No valid campaign ids provided.');

    // Split into chunks that fit the TEXT campaign_list column (~64KB). Normal applies are
    // one chunk → one strategy; only very large selections produce multiple strategies.
    const chunks = chunkCampaignMap(campaignList);
    const ids: number[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const part = chunks[i]!;
      const partN = Object.keys(part).length;
      const name = chunks.length === 1
        ? `${preset.name} · ${partN} campaign${partN === 1 ? '' : 's'}`
        : `${preset.name} · ${partN} campaigns (part ${i + 1}/${chunks.length})`;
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

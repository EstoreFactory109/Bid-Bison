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

    if (!Number.isFinite(input.target_acos) || input.target_acos <= 0) {
      throw new Error('A valid Target ACoS is required to start the automation.');
    }
    if (preset.needsBreakEven && (!Number.isFinite(input.break_even ?? NaN) || (input.break_even ?? 0) <= 0)) {
      throw new Error('This strategy requires a valid Break-even ACoS.');
    }
    if (!input.campaign_id) throw new Error('campaign_id is required.');

    const targetAcos = input.target_acos;
    const breakEven = preset.needsBreakEven ? Number(input.break_even) : null;
    const bidFloor = Number.isFinite(input.bid_floor ?? NaN) ? Number(input.bid_floor) : PRESET_DEFAULT_BID_FLOOR;
    const bidCeiling = Number.isFinite(input.bid_ceiling ?? NaN) ? Number(input.bid_ceiling) : PRESET_DEFAULT_BID_CEILING;
    if (bidCeiling <= bidFloor) throw new Error('Bid ceiling must be greater than bid floor.');

    const campaignList = { [input.campaign_id]: input.campaign_name ?? input.campaign_id };

    const meta: StrategyMeta = {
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

    const strategyName =
      input.strategy_name?.trim() ||
      `${preset.name} · ${input.campaign_name ?? input.campaign_id}`;

    // ── master rule (marked as an AI strategy; INACTIVE until activated) ──
    const masterId = await advertisingRepository.createMasterRule(dbName, {
      name: strategyName.slice(0, 100),
      description: JSON.stringify(meta),
      rule_type: 'bid',
      rule_status: input.activate ? 'ACTIVE' : 'INACTIVE',
      rule_mode: STRATEGY_RULE_MODE,
      marketplace_id: input.marketplace_id,
      marketplace_name: input.marketplace_name,
      campaign_list: JSON.stringify(campaignList),
      asin_included: JSON.stringify([]),
    });

    // ── one bid sub-rule per tier (always ACTIVE so targeted dry-run evaluates them) ──
    for (const tier of preset.tiers) {
      const criteria = tier.criteria.map((c) => ({
        attribute: c.attribute,
        operator: c.operator,
        value: resolveCriterionValue(c, targetAcos, breakEven),
      }));

      const bidValue = tier.action.toFloor ? bidFloor : tier.action.value;

      await advertisingRepository.createSubRule(dbName, {
        master_rule_id: masterId,
        rule_name: `${preset.name} — ${tier.code} ${tier.label}`.slice(0, 200),
        rule_type: 'bid',
        marketplace_id: input.marketplace_id,
        marketplace_name: input.marketplace_name,
        rule_status: 'ACTIVE',
        campaign_list: JSON.stringify(campaignList),
        asin_included: JSON.stringify([]),
        criteria: JSON.stringify(criteria),
        bid_change_type: tier.action.type,
        bid_value: bidValue,
        bid_value_type: tier.action.valueType,
        min_bid: bidFloor,
        max_bid: bidCeiling,
      });
    }

    logger.info(
      `rule-preset: applied preset=${preset.key} master=${masterId} campaign=${input.campaign_id} ` +
      `activate=${Boolean(input.activate)} userId=${userId}`,
    );

    // When activated immediately, enqueue a live evaluation right now instead of
    // waiting for the daily 7 AM cron. Callers can defer to the cron with run_now:false.
    if (input.activate && input.run_now !== false) {
      const jobId = `preset_activate_${userId}_${masterId}_${Date.now()}`;
      await ruleEvaluationQueue.add(
        'user-trigger',
        {
          userId: String(userId),
          dbName,
          marketplaceId: input.marketplace_id,
          masterRuleId: masterId,
          mode: 'live' as const,
        },
        { jobId },
      ).catch((err) =>
        logger.warn(`rule-preset: failed to enqueue live run for master=${masterId}: ${err.message}`),
      );
      logger.info(`rule-preset: enqueued live evaluation master=${masterId} userId=${userId}`);
    }

    return {
      id: masterId,
      preset_key: preset.key,
      status: input.activate ? 'ACTIVE' : 'INACTIVE',
      tiers_created: preset.tiers.length,
      message: input.activate
        ? (input.run_now !== false
            ? 'AI Strategy activated and queued for immediate execution.'
            : 'AI Strategy activated. It will run at the next scheduled evaluation.')
        : 'AI Strategy created. Run a preview, then activate it.',
    };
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

  /** List the active/inactive AI strategies for a marketplace (preset masters only). */
  async listActiveStrategies(userId: string, marketplaceId: string) {
    const { dbName } = await requireDb(userId);
    const rows = await advertisingRepository.listMasterRules(
      dbName,
      { marketplace_id: marketplaceId },
      200,
      0,
    );

    const records = (rows.rows as Record<string, unknown>[])
      .filter((r) => String(r['rule_mode'] ?? '') === STRATEGY_RULE_MODE)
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

    return { records };
  },

  /** Activate or deactivate a strategy (reuses the existing repository method). */
  async setStrategyStatus(userId: string, masterRuleId: number, status: 'ACTIVE' | 'INACTIVE') {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    // Only AI-Strategy masters may be touched here — never an existing custom rule.
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    await advertisingRepository.updateRuleStatus(dbName, masterRuleId, status);
    return { id: masterRuleId, rule_status: status, message: `Strategy ${status === 'ACTIVE' ? 'activated' : 'paused'}.` };
  },

  /** Delete a strategy (soft delete; reuses the existing repository method). */
  async deleteStrategy(userId: string, masterRuleId: number) {
    const { dbName } = await requireDb(userId);
    const { master } = await advertisingRepository.getMasterRuleById(dbName, masterRuleId);
    // Only AI-Strategy masters may be deleted here — never an existing custom rule.
    if (!isAiStrategyMaster(master)) throw new Error('Strategy not found');
    await advertisingRepository.deleteMasterRule(dbName, masterRuleId);
    return { id: masterRuleId, message: 'Strategy deleted.' };
  },

  async bulkApplyPreset(userId: string, input: BulkApplyPresetInput) {
    const applied: Array<{ campaign_id: string; master_id: number }> = [];
    const failed: Array<{ campaign_id: string; error: string }> = [];

    for (const camp of input.campaigns) {
      try {
        const result = await rulePresetService.applyPreset(userId, {
          preset_key:      input.preset_key,
          marketplace_id:  input.marketplace_id,
          marketplace_name: input.marketplace_name,
          campaign_id:     camp.campaign_id,
          campaign_name:   camp.campaign_name,
          target_acos:     input.target_acos,
          break_even:      input.break_even,
          bid_floor:       input.bid_floor,
          bid_ceiling:     input.bid_ceiling,
          activate:        input.activate,
          run_now:         input.run_now,
        });
        applied.push({ campaign_id: camp.campaign_id, master_id: result.id });
      } catch (err) {
        failed.push({ campaign_id: camp.campaign_id, error: err instanceof Error ? err.message : 'Failed' });
      }
    }

    const msg = failed.length
      ? `Applied to ${applied.length} campaign(s). ${failed.length} failed.`
      : `Applied to ${applied.length} campaign(s).`;

    return { applied: applied.length, failed: failed.length, ids: applied.map(r => r.master_id), errors: failed, message: msg };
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

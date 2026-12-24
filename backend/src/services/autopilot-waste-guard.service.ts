/**
 * Autopilot "Ask me first", before the seller approves a plan: wasted spend still comes down.
 *
 * Until Dec 2026 an unapproved plan meant Autopilot did nothing at all, and an account could
 * run weeks at twice its target ACoS while the plan waited. Now, every time a plan is staged
 * in suggest mode, the plan's campaigns that no live Autopilot strategy runs get one
 * "Cut Wasted Spend (Autopilot)" strategy per ad type (WASTE_GUARD_PRESETS: only the no-sale
 * cut, the same tier the full strategies carry). It is an ordinary AI strategy, so it runs in
 * the 48-hour AI check with every guard (cautious steps, learning period, comparison group,
 * the seller's own changes, locked keywords, rollback of a cut that hurt). It raises nothing.
 *
 * Owned by Autopilot through autopilot_settings.waste_guard_ids (listOwnMasterIds), so pausing
 * or switching Autopilot off stops it, the weekly summary counts its changes, and activating
 * a plan removes it (the plan's strategies carry the same cut).
 */
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { rulePresetService, StrategyConflictError } from './rule-preset.service.js';
import { wasteGuardPresetFor } from '../config/rule-presets.js';
import { logger } from '../utils/logger.js';
import type { AutopilotPlan, AutopilotSettings, AutopilotSnapshot } from '../types/autopilot.types.js';

export const autopilotWasteGuardService = {
  /** Deletes the guard's strategies and forgets them. Best-effort per strategy. */
  async remove(userId: string, dbName: string, marketplaceId: string): Promise<number> {
    const ids = await autopilotRepository.wasteGuardIds(dbName, marketplaceId);
    if (!ids.length) return 0;
    let removed = 0;
    for (const id of ids) {
      await rulePresetService.deleteStrategy(userId, id)
        .then(() => { removed += 1; })
        .catch((err: Error) => logger.warn(`autopilot-waste-guard: delete failed master=${id}: ${err.message}`));
    }
    await autopilotRepository.setWasteGuardIds(dbName, marketplaceId, []);
    return removed;
  },

  /**
   * Rebuilds the guard for a newly staged plan (suggest mode only): the plan's campaigns that
   * no ACTIVE Autopilot strategy runs, grouped by ad type. Returns the campaigns covered.
   */
  async sync(
    userId: string, dbName: string, marketplaceId: string,
    settings: AutopilotSettings, plan: AutopilotPlan, snapshot: AutopilotSnapshot | null,
  ): Promise<number> {
    await this.remove(userId, dbName, marketplaceId);
    if (settings.mode !== 'suggest' || settings.paused_at != null) return 0;
    // Proves the column is there before anything is created: a strategy whose id cannot be
    // stored would belong to no one and never be removed.
    await autopilotRepository.setWasteGuardIds(dbName, marketplaceId, []);

    // Campaigns an approved plan's strategy already runs keep it: that strategy has the same cut.
    const [strategies, owned] = await Promise.all([
      rulePresetService.listActiveStrategies(userId, marketplaceId),
      autopilotRepository.listOwnMasterIds(dbName, marketplaceId),
    ]);
    const covered = new Set<string>();
    for (const s of strategies.records as Array<Record<string, unknown>>) {
      if (String(s['rule_status'] ?? '') !== 'ACTIVE' || !owned.has(Number(s['id']))) continue;
      for (const id of Object.keys((s['campaign_list'] ?? {}) as Record<string, unknown>)) covered.add(id);
    }

    const byId = new Map((snapshot?.campaigns ?? []).map((c) => [c.campaignId, c]));
    const groups = new Map<string, Array<{ campaign_id: string; campaign_name: string }>>();
    for (const id of new Set(plan.assignments.map((a) => a.campaignId))) {
      if (covered.has(id)) continue;
      const c = byId.get(id);
      const key = wasteGuardPresetFor(c?.adType).key;
      const list = groups.get(key) ?? [];
      list.push({ campaign_id: id, campaign_name: c?.campaignName ?? id });
      groups.set(key, list);
    }

    const target = snapshot?.goal?.effectiveTargetAcos ?? settings.target_acos ?? 0;
    const ids: number[] = [];
    let campaigns = 0;
    for (const [presetKey, all] of groups) {
      let list = all;
      // A campaign another strategy or a Rule Book bid rule of the seller's took since the plan was
      // made is left to it (one bid owner per campaign); the rest still get the guard.
      for (let attempt = 0; attempt < 2 && list.length; attempt += 1) try {
        const result = await rulePresetService.bulkApplyPreset(userId, {
          preset_key: presetKey,
          marketplace_id: marketplaceId,
          campaigns: list,
          target_acos: target,
          ...(settings.bid_floor != null ? { bid_floor: settings.bid_floor } : {}),
          ...(settings.bid_ceiling != null ? { bid_ceiling: settings.bid_ceiling } : {}),
          activate: true,
          // The next 48-hour AI check picks it up, like any strategy.
          run_now: false,
        });
        ids.push(...(result.ids ?? []));
        campaigns += list.length;
        break;
      } catch (err) {
        if (attempt === 0 && err instanceof StrategyConflictError && err.conflicts.length) {
          const taken = new Set(err.conflicts.map((c) => c.campaign_id));
          list = list.filter((c) => !taken.has(c.campaign_id));
          continue;
        }
        logger.warn(`autopilot-waste-guard: ${presetKey} not created userId=${userId} mkt=${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
    await autopilotRepository.setWasteGuardIds(dbName, marketplaceId, ids);
    if (campaigns) logger.info(`autopilot-waste-guard: on for ${campaigns} campaign(s) userId=${userId} mkt=${marketplaceId} masters=${ids.join(',')}`);
    return campaigns;
  },
};

/**
 * Prompt v2 Phase 2: carries out the planner's budget moves and placement changes when a plan
 * is applied, and creates a proposed campaign when a person approves it. Everything here was
 * checked by utils/autopilot-levers.util.ts before it was stored.
 *
 * Amazon is changed only with AUTOPILOT_LEVERS_LIVE=true. Without it this is practice: the
 * diary says what would have changed and nothing is sent (the budget pacer's practice mode
 * works the same way). New campaigns never run on their own: each waits for one click.
 */
import { advertisingService } from './advertising.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { loadSkusByAsin } from '../repositories/product-sku.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { subscriptionPauseGate } from './subscription-pause-gate.service.js';
import { PLACEMENT_PREDICATE } from '../utils/placement-cpc.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { nowSec } from '../utils/time.util.js';
import { logger } from '../utils/logger.js';
import type { AutopilotPlan, PlacementName, PlanNewCampaign } from '../types/autopilot.types.js';

/** Real changes on Amazon only when this is "true"; anything else is practice mode. */
export const leversLive = (): boolean => process.env['AUTOPILOT_LEVERS_LIVE'] === 'true';

const PLACEMENT_KEY: Record<PlacementName, keyof typeof PLACEMENT_PREDICATE> = { TOP: 'top', REST: 'rest', PRODUCT_PAGE: 'product' };
const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Prefix of every campaign Autopilot creates, so a person can find them. */
export const AUTOPILOT_CAMPAIGN_PREFIX = 'BB Autopilot';

export interface LeverOutcome { budgets: { ok: number; failed: number }; placements: { ok: number; failed: number }; live: boolean }

export const autopilotLeversService = {
  /**
   * Budget moves and placement changes of an applied plan. Best-effort: a refused item is
   * logged and counted, never fails the plan (its strategies are already running).
   */
  async applyPlanLevers(userId: string, dbName: string, marketplaceId: string, planId: number, plan: AutopilotPlan): Promise<LeverOutcome> {
    const live = leversLive();
    const out: LeverOutcome = { budgets: { ok: 0, failed: 0 }, placements: { ok: 0, failed: 0 }, live };
    const budgets = plan.budget_changes ?? [];
    const placements = plan.placement_changes ?? [];
    const proposals = (plan.new_campaigns ?? []).filter((n) => !n.created_campaign_id);
    if (!budgets.length && !placements.length && !proposals.length) return out;

    if (live && await subscriptionPauseGate.isPaused(userId)) {
      logger.info(`autopilot-levers: plan=${planId} not applied, subscription paused userId=${userId}`);
      return { ...out, live: false };
    }

    if (budgets.length) {
      if (live) {
        for (const b of budgets) {
          try {
            const res = await advertisingService.updateCampaign(userId, { marketplace_id: marketplaceId, campaign_id: b.campaignId, budget: b.newDailyBudget }, { source: 'autopilot' });
            // Only what Amazon accepted counts.
            if (res.affected_count > 0 && res.failed_count === 0) out.budgets.ok += 1; else out.budgets.failed += 1;
          } catch (err) {
            out.budgets.failed += 1;
            logger.warn(`autopilot-levers: budget change refused plan=${planId} campaign=${b.campaignId}: ${errText(err)}`);
          }
        }
      }
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'budget_moves', plan_id: planId, detail: { budgets, live },
        message: live
          ? `Autopilot changed the daily budget of ${out.budgets.ok} campaign(s)${out.budgets.failed ? `; Amazon refused ${out.budgets.failed}` : ''}.`
          : `Practice mode: Autopilot would change the daily budget of ${budgets.length} campaign(s). Nothing was sent to Amazon.`,
      });
    }

    if (placements.length) {
      if (live) {
        try {
          const res = await advertisingService.bulkUpdateCampaignPlacements(userId, {
            marketplace_id: marketplaceId,
            updates: placements.map((p) => ({ campaign_id: p.campaignId, placement: PLACEMENT_PREDICATE[PLACEMENT_KEY[p.placement]], percentage: p.newModifier })),
          }, { source: 'autopilot', sourceName: 'Autopilot plan' });
          out.placements.ok = res.affected_count;
          out.placements.failed = res.failed_count;
        } catch (err) {
          out.placements.failed = placements.length;
          logger.warn(`autopilot-levers: placement changes refused plan=${planId}: ${errText(err)}`);
        }
      }
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'placement_moves', plan_id: planId, detail: { placements, live },
        message: live
          ? `Autopilot changed placement modifiers on ${out.placements.ok} campaign(s)${out.placements.failed ? `; ${out.placements.failed} not changed` : ''}.`
          : `Practice mode: Autopilot would change placement modifiers on ${placements.length} campaign(s). Nothing was sent to Amazon.`,
      });
    }

    if (proposals.length) {
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId, kind: 'campaigns_proposed', plan_id: planId, detail: { proposals },
        message: `Autopilot proposes ${proposals.length} new campaign(s). Each waits for your OK in the plan.`,
      });
    }
    logger.info(`autopilot-levers: plan=${planId} live=${live} budgets=${out.budgets.ok}/${budgets.length} placements=${out.placements.ok}/${placements.length} proposals=${proposals.length}`);
    return out;
  },

  /** The request for one proposed campaign (pure apart from the SKU lookup). */
  campaignBody(p: PlanNewCampaign, marketplaceId: string, sku: string, bid: number) {
    const name = `${AUTOPILOT_CAMPAIGN_PREFIX} | ${p.asin} | ${p.type === 'AUTO' ? 'Auto' : p.type === 'EXACT' ? 'Exact' : 'Product targets'}`;
    return {
      marketplace_id: marketplaceId,
      campaign_data: { name, campaign_ad_type: 'SP', targeting_type: p.type === 'AUTO' ? 'AUTO' : 'MANUAL', daily_budget: p.dailyBudget, state: 'ENABLED' },
      ad_groups_data: [{
        name: `${name} - Ad Group`,
        default_bid: bid,
        product_ads: [{ asin: p.asin, sku }],
        keyword_targeting: p.type === 'EXACT' ? p.seeds.map((k) => ({ keyword: k, match_type: 'EXACT', bid })) : [],
        product_targeting: p.type === 'PRODUCT_TARGET' ? p.seeds.map((a) => ({ expression_type: 'asinSameAs', expression_value: a, bid })) : [],
      }],
    };
  },

  /**
   * Creates proposal `index` of a plan, after a person's click. Refused in practice mode, while
   * the subscription is paused, on a plan that is not staged or applied, and twice.
   */
  async createProposedCampaign(userId: string, dbName: string, planId: number, index: number, startBid: number | null) {
    if (!leversLive()) throw new Error('New campaigns are in practice mode: nothing is created on Amazon yet.');
    if (await subscriptionPauseGate.isPaused(userId)) throw new Error('Your subscription is paused, so nothing is changed on Amazon.');
    const row = await autopilotRepository.getPlanById(dbName, planId);
    if (!row?.validated_plan) throw new Error('Plan not found.');
    if (row.status !== 'staged' && row.status !== 'applied') throw new Error(`The plan is ${row.status}; its proposals can no longer be created.`);
    const plan = JSON.parse(row.validated_plan) as AutopilotPlan;
    const p = plan.new_campaigns?.[index];
    if (!p) throw new Error('That proposal is not in the plan.');
    if (p.created_campaign_id) throw new Error('That campaign was already created.');

    const settings = await autopilotRepository.getSettings(dbName, row.marketplace_id);
    const skus = await loadSkusByAsin(getTenantPool(dbName), row.marketplace_id, [p.asin]);
    const sku = skus.get(p.asin);
    if (!sku) throw new Error(`No SKU is known for ${p.asin}, so Amazon cannot advertise it.`);
    // Start bid: the account's own cost per click, inside the seller's limits; the account max
    // bid is applied again at send by the Ads client.
    const limits = getBidLimits(row.marketplace_id);
    const floor = settings?.bid_floor ?? limits.minBid ?? 0.02;
    const ceiling = settings?.bid_ceiling ?? Math.max(floor * 5, 1);
    const bid = r2(Math.min(ceiling, Math.max(floor, startBid ?? floor)));

    const res = await advertisingService.createCampaign(userId, this.campaignBody(p, row.marketplace_id, sku, bid) as never) as unknown as { campaign_id?: string | null };
    const campaignId = res?.campaign_id ? String(res.campaign_id) : null;
    if (!campaignId) throw new Error('Amazon did not return a campaign id; nothing was recorded.');

    // Read again and mark this one, so a parallel click on another proposal is not lost.
    const fresh = await autopilotRepository.getPlanById(dbName, planId);
    const freshPlan = JSON.parse(fresh?.validated_plan ?? row.validated_plan) as AutopilotPlan;
    if (freshPlan.new_campaigns?.[index]) freshPlan.new_campaigns[index] = { ...freshPlan.new_campaigns[index]!, created_campaign_id: campaignId, created_at: nowSec() };
    await autopilotRepository.updatePlan(dbName, planId, { validated_plan: JSON.stringify(freshPlan) })
      .catch((err: unknown) => logger.error(`autopilot-levers: created campaign=${campaignId} but could not mark plan=${planId}: ${errText(err)}`));
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: row.marketplace_id, kind: 'campaign_created', plan_id: planId, detail: { proposal: p, campaignId },
      message: `Autopilot created a ${p.type === 'AUTO' ? 'automatic' : p.type === 'EXACT' ? 'exact keyword' : 'product targeting'} campaign for ${p.asin} at ${p.dailyBudget} a day, after your OK.`,
    });
    return { campaign_id: campaignId };
  },
};

/**
 * dayparting-autopilot.service.ts — learns each SP campaign's hourly efficiency from Amazon
 * Marketing Stream data and turns it into an ordinary day-parting schedule.
 *
 * The one rule: the autopilot only WRITES GRIDS. It creates the same day_parting_data rows a
 * seller builds on the Day-Parting screen (marked source='autopilot'); the existing hourly
 * dayparting-execution worker is still the only thing that changes a bid.
 *
 * Plan lifecycle (dayparting_autopilot_plans):
 *   generate → 'staged' (grids stored in the plan only — NOTHING written to day-parting tables,
 *              because adv_day_parting holds one row per campaign and writing a staged grid
 *              would overwrite the one currently executing)
 *   activate → previous autopilot schedules deleted (their bids restored), new schedules
 *              created and switched ON → 'applied'
 *   discard / revert / pause / switch-off → autopilot schedules deleted, bids restored
 */
import { BREAKER_GRACE_AFTER_RESUME_DAYS, BREAKER_MIN_CAMPAIGN_AGE_DAYS, breakerLevel } from '../utils/autopilot-guard.util.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import {
  daypartingAutopilotRepository, type DaypartingPlanCampaign, type DaypartingPlanRow,
} from '../repositories/dayparting-autopilot.repository.js';
import { aiProvider } from '../lib/ai-provider.js';
import { isUserAllowedNow } from '../utils/autopilot-access.util.js';
import { isAmsAllowedForUser } from '../config/ams.config.js';
import { TIMEZONE_BY_MARKETPLACE } from '../utils/marketplace.data.js';
import {
  applyPreset, buildCampaignProfile, clampAndRound, DAYPARTING_MAX_BOOST, fallbackDaypartingPreset, gridToConfiguration,
  hourOfDayEfficiency, isNeutral, limitChurn, profileEvidence, type CampaignProfile, type HourlyPoint,
} from '../utils/dayparting-profile.util.js';
import {
  buildDaypartingMessages, validateDaypartingChoices, type DpRejection, type PresetChoice,
} from '../utils/dayparting-autopilot-prompt.util.js';
import type { DaypartingPresetKey } from '../config/dayparting-presets.js';
import { logger } from '../utils/logger.js';
import { requireTenantDbName as requireDb } from '../repositories/tenant-lookup.repository.js';

export const REQUIRED_DATA_DAYS = 14;
export const LOOKBACK_DAYS = 28;
export const MIN_REPLAN_SECONDS = 6 * 86_400;

type Trigger = 'weekly' | 'manual' | 'enabled';

/**
 * Same rule as the strategy planner's breaker (utils/autopilot-guard.util.ts breakerLevel): last
 * 7 days vs the 7 before, spend up, ACoS worse and above the target. Computed from the stream
 * data the plan is built on. Only the severe level (spend up 100%+) pauses here; the milder one
 * stops the AI's bid raises, which the daily safety check sets from the report data.
 */
const pointMs = (p: HourlyPoint): number =>
  Date.parse(p.timeWindowStart.includes('T') ? p.timeWindowStart : `${p.timeWindowStart.replace(' ', 'T')}Z`);

/**
 * The points of campaigns that already had stream data more than
 * BREAKER_MIN_CAMPAIGN_AGE_DAYS ago: a newly launched campaign is planned growth and is left
 * out of the breaker, as in the strategy planner (breakerKpis).
 */
export function establishedPoints(byCampaign: Iterable<HourlyPoint[]>, nowMs: number): HourlyPoint[] {
  const cutoff = nowMs - BREAKER_MIN_CAMPAIGN_AGE_DAYS * 86_400_000;
  const out: HourlyPoint[] = [];
  for (const pts of byCampaign) if (pts.some((p) => pointMs(p) < cutoff)) out.push(...pts);
  return out;
}

export function daypartingBreaker(points: HourlyPoint[], nowMs: number, targetAcos?: number | null): { trip: boolean; reason: string } {
  const sum = (from: number, to: number) => {
    let cost = 0; let sales = 0;
    for (const p of points) {
      const t = pointMs(p);
      if (t >= from && t < to) { cost += p.cost; sales += p.sales; }
    }
    return { spend: cost, acos: sales > 0 ? (cost / sales) * 100 : Infinity };
  };
  const day = 86_400_000;
  const v = breakerLevel(sum(nowMs - 7 * day, nowMs), sum(nowMs - 14 * day, nowMs - 7 * day), targetAcos);
  if (v.level !== 'pause') return { trip: false, reason: v.level === 'raises' ? `below the pause level: ${v.reason}` : v.reason };
  return { trip: true, reason: `Spend rose ${(v.spendChangePct ?? 0).toFixed(1)}% while ACoS worsened${targetAcos ? ` above the ${targetAcos}% target` : ''}.` };
}

/** The grid each campaign is currently running under the latest applied plan. */
function previousGrids(applied: DaypartingPlanRow | undefined): Map<string, number[][]> {
  return new Map((applied?.plan?.campaigns ?? []).map((c) => [c.campaignId, c.grid]));
}

export const daypartingAutopilotService = {
  async status(userId: string, marketplaceId: string) {
    const dbName = await requireDb(userId);
    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    const campaigns = await daypartingAutopilotRepository.listEnabledSpCampaigns(dbName, marketplaceId).catch(() => []);
    const dataDays = await daypartingAutopilotRepository.amsDataDays(dbName, campaigns.map((c) => c.campaignId));
    const [latest] = (await daypartingAutopilotRepository.list(dbName, marketplaceId, 1, 0).catch(() => ({ rows: [] }))).rows;
    return {
      dayparting_enabled: settings?.dayparting_enabled ?? false,
      stream_enabled: isAmsAllowedForUser(userId),
      data_days: dataDays,
      required_days: REQUIRED_DATA_DAYS,
      ready: dataDays >= REQUIRED_DATA_DAYS,
      latest_plan: latest ?? null,
    };
  },

  async generatePlan(
    userId: string,
    dbName: string,
    marketplaceId: string,
    trigger: Trigger,
  ): Promise<{ planId: number | null; status: string; campaigns: number; rejections: DpRejection[] }> {
    if (!(await appSettingsRepository.getAutopilotEnabled())) throw new Error('Autopilot is not enabled on this platform.');
    if (!isUserAllowedNow(userId)) throw new Error('Autopilot is not enabled for this account.');
    if ((await requireDb(userId)) !== dbName) throw new Error(`Refusing to plan: database mismatch for user ${userId}.`);

    const settings = await autopilotRepository.getSettings(dbName, marketplaceId);
    if (!settings || settings.mode === 'off' || settings.paused_at != null) throw new Error('Autopilot is not active for this marketplace.');
    if (!settings.dayparting_enabled) throw new Error('Day-parting autopilot is not active for this marketplace.');
    // The ceiling caps every boost, and it is also how the executor recognises an autopilot
    // schedule (budget pacing). No ceiling, no day-parting autopilot.
    if (settings.bid_ceiling == null) throw new Error('A bid ceiling is required before day-parting autopilot can run.');

    if (trigger === 'weekly' && settings.dayparting_last_planned_at
      && Date.now() / 1000 - settings.dayparting_last_planned_at < MIN_REPLAN_SECONDS) {
      return { planId: null, status: 'skipped_recent', campaigns: 0, rejections: [] };
    }

    const excluded = new Set(settings.excluded_campaigns);
    const manual = await daypartingAutopilotRepository.listManuallyScheduledCampaignIds(dbName, marketplaceId);
    const all = await daypartingAutopilotRepository.listEnabledSpCampaigns(dbName, marketplaceId);
    const rejections: DpRejection[] = [];
    const eligible = all.filter((c) => {
      if (excluded.has(c.campaignId)) return false;
      if (manual.has(c.campaignId)) {
        rejections.push({ code: 'manually_scheduled', campaignId: c.campaignId, detail: 'has a day-parting schedule the seller made' });
        return false;
      }
      return true;
    });

    const dataDays = await daypartingAutopilotRepository.amsDataDays(dbName, eligible.map((c) => c.campaignId));
    if (dataDays < REQUIRED_DATA_DAYS) {
      throw new Error(`Not enough hourly data yet: ${dataDays} of ${REQUIRED_DATA_DAYS} days collected.`);
    }

    const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? 'UTC';
    const hourly = await daypartingAutopilotRepository.hourlyByCampaign(dbName, eligible.map((c) => c.campaignId), LOOKBACK_DAYS);
    const profiles = new Map<string, CampaignProfile>();
    for (const c of eligible) profiles.set(c.campaignId, buildCampaignProfile(hourly.get(c.campaignId) ?? [], tz));

    // Highest spend first, capped — the guard's max_actions_per_run applies here too.
    const ranked = eligible
      .filter((c) => profiles.get(c.campaignId)!.measurable)
      .sort((a, b) => profiles.get(b.campaignId)!.totals.cost - profiles.get(a.campaignId)!.totals.cost);
    for (const c of ranked.slice(settings.max_actions_per_run)) {
      rejections.push({ code: 'over_action_cap', campaignId: c.campaignId, detail: `beyond max_actions_per_run=${settings.max_actions_per_run}` });
    }
    const candidates = ranked.slice(0, settings.max_actions_per_run);

    const fallbackFor = (id: string): DaypartingPresetKey => fallbackDaypartingPreset(profiles.get(id)!, settings.target_acos);

    // ── preset choice: AI, else rule-based ──
    let source: 'ai' | 'rule_based' = 'rule_based';
    let model: string | null = null;
    let inTok: number | null = null;
    let outTok: number | null = null;
    let aiError: string | null = null;
    let choices: PresetChoice[] = candidates.map((c) => ({ campaignId: c.campaignId, preset: fallbackFor(c.campaignId), reason: 'rule-based' }));

    if (candidates.length && aiProvider.isEnabled()) {
      const { systemPrompt, messages, jsonSchema } = buildDaypartingMessages(candidates.map((c) => {
        const p = profiles.get(c.campaignId)!;
        return {
          campaignId: c.campaignId, campaignName: c.campaignName, acos: p.totals.acos,
          clicks: p.totals.clicks, spend: p.totals.cost, sales: p.totals.sales, hourEfficiency: hourOfDayEfficiency(p),
        };
      }), settings.target_acos);
      try {
        const result = await aiProvider.complete(messages, { systemPrompt, jsonSchema, maxTokens: 8_000, temperature: 0, effort: 'medium' });
        model = result.model; inTok = result.usage?.inputTokens ?? null; outTok = result.usage?.outputTokens ?? null;
        const v = validateDaypartingChoices(
          result.content,
          candidates.map((c) => ({ campaignId: c.campaignId, acos: profiles.get(c.campaignId)!.totals.acos, fallback: fallbackFor(c.campaignId) })),
          settings.target_acos,
        );
        rejections.push(...v.rejections);
        if (v.usable) { choices = v.choices; source = 'ai'; } else { aiError = 'AI reply unusable, used rule-based presets.'; }
      } catch (err) {
        aiError = `AI call failed (${(err as Error).message}), used rule-based presets.`;
      }
    } else if (candidates.length) {
      aiError = 'AI provider not configured, used rule-based presets.';
    }

    // ── grids ──
    const [applied] = await daypartingAutopilotRepository.findByStatus(dbName, marketplaceId, ['applied']);
    const prev = previousGrids(applied);
    const names = new Map(all.map((c) => [c.campaignId, c.campaignName]));
    const planCampaigns: DaypartingPlanCampaign[] = [];
    for (const ch of choices) {
      const p = profiles.get(ch.campaignId)!;
      const previous = prev.get(ch.campaignId) ?? null;
      let grid = clampAndRound(applyPreset(p.rawGrid, ch.preset), settings.dayparting_min_mult, Math.min(settings.dayparting_max_mult, DAYPARTING_MAX_BOOST));
      grid = limitChurn(grid, previous);
      if (isNeutral(grid)) continue;
      planCampaigns.push({
        campaignId: ch.campaignId, campaignName: names.get(ch.campaignId) ?? ch.campaignId,
        preset: ch.preset, reason: ch.reason, grid, previousGrid: previous,
        stats: { clicks: p.totals.clicks, cost: p.totals.cost, sales: p.totals.sales, acos: p.totals.acos, pooled: p.pooled },
        evidence: profileEvidence(p),
      });
    }

    const planId = await daypartingAutopilotRepository.insertPlan(dbName, {
      marketplace_id: marketplaceId, status: 'pending', source, trigger,
      plan: { campaigns: planCampaigns }, rejections, model, input_tokens: inTok, output_tokens: outTok, error: aiError,
    });
    // Older plans still awaiting review are replaced by this one.
    for (const old of await daypartingAutopilotRepository.findByStatus(dbName, marketplaceId, ['pending', 'staged'])) {
      if (old.id !== planId) await daypartingAutopilotRepository.update(dbName, old.id, { status: 'superseded' });
    }
    await daypartingAutopilotRepository.touchLastPlanned(dbName, marketplaceId);

    logger.info(`dayparting-autopilot: plan=${planId} source=${source} campaigns=${planCampaigns.length} rejections=${rejections.length} userId=${userId} mkt=${marketplaceId}`);

    if (!planCampaigns.length) return { planId, status: 'pending', campaigns: 0, rejections };

    if (settings.mode === 'auto') {
      const breaker = daypartingBreaker(establishedPoints(hourly.values(), Date.now()), Date.now(), settings.target_acos);
      // Not right after the seller resumed Autopilot (same grace as the strategy planner).
      const resumed = breaker.trip
        ? await autopilotRepository.lastEventOfKind(dbName, marketplaceId, ['resumed']).catch(() => null)
        : null;
      const inGrace = !!resumed && Date.now() / 1000 - resumed.created_at < BREAKER_GRACE_AFTER_RESUME_DAYS * 86_400;
      if (breaker.trip && inGrace) {
        logger.info(`dayparting-autopilot: circuit breaker would trip but the seller resumed recently, carrying on plan=${planId} userId=${userId} - ${breaker.reason}`);
      } else if (breaker.trip) {
        await daypartingAutopilotRepository.update(dbName, planId, { status: 'failed', error: `Circuit breaker: ${breaker.reason}` });
        await autopilotRepository.pauseAutopilot(dbName, marketplaceId, `Day-parting circuit breaker: ${breaker.reason}`);
        // Manage Users shows the pause now, not at the next 6-hour sweep. Imported lazily:
        // autopilot.service imports this service.
        void import('./autopilot.service.js').then(({ autopilotService }) => autopilotService.syncAdminFlag(userId, dbName)).catch(() => {});
        await this.removeAll(dbName, marketplaceId);
        logger.warn(`dayparting-autopilot: circuit breaker tripped plan=${planId} userId=${userId} - ${breaker.reason}`);
        return { planId, status: 'failed', campaigns: planCampaigns.length, rejections };
      }
    }

    await daypartingAutopilotRepository.update(dbName, planId, { status: 'staged', staged_at: Math.floor(Date.now() / 1000) });
    if (settings.mode === 'auto') {
      const r = await this.activatePlan(userId, planId, dbName);
      return { planId, status: r.status, campaigns: planCampaigns.length, rejections };
    }
    return { planId, status: 'staged', campaigns: planCampaigns.length, rejections };
  },

  async activatePlan(userId: string, planId: number, dbNameHint?: string): Promise<{ id: number; status: string; schedules: number }> {
    const dbName = dbNameHint ?? await requireDb(userId);
    const plan = await daypartingAutopilotRepository.getById(dbName, planId);
    if (!plan) throw new Error('Plan not found');
    if (plan.status !== 'staged') throw new Error(`Plan is ${plan.status}; only a staged plan can be activated.`);

    const settings = await autopilotRepository.getSettings(dbName, plan.marketplace_id);
    if (!settings || settings.mode === 'off' || settings.paused_at != null || !settings.dayparting_enabled) {
      throw new Error('Day-parting autopilot is not active for this marketplace.');
    }
    if (settings.bid_ceiling == null) throw new Error('A bid ceiling is required before day-parting autopilot can run.');

    // Replace, don't stack: remove every schedule the autopilot owns here first (bids restored).
    await this.deleteOwnedSchedules(dbName, plan.marketplace_id);
    for (const old of await daypartingAutopilotRepository.findByStatus(dbName, plan.marketplace_id, ['applied'])) {
      await daypartingAutopilotRepository.update(dbName, old.id, { status: 'superseded' });
    }

    const scheduleIds: number[] = [];
    for (const c of plan.plan?.campaigns ?? []) {
      try {
        const id = await advertisingRepository.createDayparting(dbName, {
          name: `Autopilot · ${c.campaignName}`.slice(0, 255),
          campaign_type: 'SPONSORED_PRODUCTS',
          marketplace_id: plan.marketplace_id,
          days_data: JSON.stringify({ Mon: 1, Tue: 1, Wed: 1, Thu: 1, Fri: 1, Sat: 1, Sun: 1 }),
          timing_data: JSON.stringify(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [`${String(h).padStart(2, '0')}:00`, 1]))),
          campaign_list: [{ campaign_id: c.campaignId, campaign_name: c.campaignName, marketplace_id: plan.marketplace_id }],
          dayparting_configuration: gridToConfiguration(c.grid),
          source: 'autopilot',
          autopilot_plan_id: planId,
          bid_ceiling: settings.bid_ceiling,
          bid_floor: settings.bid_floor,
        });
        await advertisingRepository.toggleDaypartingStatus(dbName, id, '1');
        scheduleIds.push(id);
      } catch (err) {
        logger.warn(`dayparting-autopilot: schedule for campaign=${c.campaignId} plan=${planId} failed: ${(err as Error).message}`);
      }
    }

    const status = scheduleIds.length ? 'applied' : 'failed';
    await daypartingAutopilotRepository.update(dbName, planId, {
      status, schedule_ids: scheduleIds, applied_at: Math.floor(Date.now() / 1000),
      ...(scheduleIds.length ? {} : { error: 'No schedule could be created.' }),
    });
    logger.info(`dayparting-autopilot: plan=${planId} ${status} schedules=${scheduleIds.length} userId=${userId}`);
    return { id: planId, status, schedules: scheduleIds.length };
  },

  async discardPlan(userId: string, planId: number): Promise<{ id: number }> {
    const dbName = await requireDb(userId);
    const plan = await daypartingAutopilotRepository.getById(dbName, planId);
    if (!plan) throw new Error('Plan not found');
    if (plan.status !== 'staged' && plan.status !== 'pending') throw new Error(`Plan is ${plan.status}; nothing to discard.`);
    await daypartingAutopilotRepository.update(dbName, planId, { status: 'discarded' });
    return { id: planId };
  },

  /** Undoes an applied plan: its schedules are deleted and every bid they moved is restored. */
  async revertPlan(userId: string, planId: number): Promise<{ id: number; removed: number }> {
    const dbName = await requireDb(userId);
    const plan = await daypartingAutopilotRepository.getById(dbName, planId);
    if (!plan) throw new Error('Plan not found');
    if (plan.status !== 'applied') throw new Error(`Plan is ${plan.status}; only an applied plan can be reverted.`);
    for (const id of plan.schedule_ids) await advertisingRepository.deleteDayparting(dbName, id);
    await daypartingAutopilotRepository.update(dbName, planId, { status: 'reverted' });
    return { id: planId, removed: plan.schedule_ids.length };
  },

  async deleteOwnedSchedules(dbName: string, marketplaceId: string): Promise<number> {
    const ids = await daypartingAutopilotRepository.listOwnedScheduleIds(dbName, marketplaceId);
    for (const id of ids) await advertisingRepository.deleteDayparting(dbName, id);
    return ids.length;
  },

  /**
   * Stops the day-parting autopilot in a marketplace: every schedule it owns is deleted (bids
   * restored) and open plans are closed. Used by pause, switching Autopilot off, switching
   * day-parting off, and the circuit breaker. Never throws.
   */
  async removeAll(dbName: string, marketplaceId: string): Promise<number> {
    try {
      const removed = await this.deleteOwnedSchedules(dbName, marketplaceId);
      for (const p of await daypartingAutopilotRepository.findByStatus(dbName, marketplaceId, ['applied', 'staged', 'pending'])) {
        await daypartingAutopilotRepository.update(dbName, p.id, { status: p.status === 'applied' ? 'reverted' : 'discarded' });
      }
      if (removed) logger.info(`dayparting-autopilot: removed ${removed} schedule(s) db=${dbName} mkt=${marketplaceId}`);
      return removed;
    } catch (err) {
      logger.warn(`dayparting-autopilot: removeAll failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      return 0;
    }
  },

  async listPlans(userId: string, marketplaceId: string | null, limit: number, offset: number) {
    const dbName = await requireDb(userId);
    return daypartingAutopilotRepository.list(dbName, marketplaceId, limit, offset);
  },

  async getPlan(userId: string, planId: number) {
    const dbName = await requireDb(userId);
    return daypartingAutopilotRepository.getById(dbName, planId);
  },
};

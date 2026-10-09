/**
 * dayparting-monitor.service.ts — read-only checks on the Marketing Stream feed and the
 * day-parting autopilot, for the pilot. Nothing here changes a bid or a setting.
 *
 *   monitor()   one account × marketplace: feed health vs Amazon's daily report, and how
 *               the applied plan's boosted / cut hours did before vs after it went live
 *   overview()  every subscribed account on one screen, for the admin panel
 */
import { userRepository } from '../repositories/user.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { daypartingAutopilotRepository } from '../repositories/dayparting-autopilot.repository.js';
import { amsSubscriptionRepository } from '../repositories/ams-subscription.repository.js';
import { TIMEZONE_BY_MARKETPLACE, getMarketplaceById } from '../utils/marketplace.data.js';
import { dailyHealth, outcomeByClass, type HealthRow, type Outcome } from '../utils/dayparting-monitor.util.js';
import { isAmsAllowedForUser } from '../config/ams.config.js';
import { REQUIRED_DATA_DAYS } from './dayparting-autopilot.service.js';

const HEALTH_DAYS = 28;
const OUTCOME_WINDOW_DAYS = 14;

async function requireDb(userId: string): Promise<string> {
  const user = await userRepository.findById(userId);
  if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
  return user.db_name;
}

export interface CampaignOutcome {
  campaignId: string;
  campaignName: string;
  preset: string;
  boostedHours: number;
  cutHours: number;
  outcome: Outcome;
}

export const daypartingMonitorService = {
  async monitor(userId: string, marketplaceId: string): Promise<{
    timezone: string;
    health: HealthRow[];
    plan: { id: number; status: string; appliedAt: number; campaigns: CampaignOutcome[] } | null;
  }> {
    const dbName = await requireDb(userId);
    const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? 'UTC';
    const now = Date.now();

    const [points, report] = await Promise.all([
      daypartingAutopilotRepository.amsHourlyForMarketplace(dbName, marketplaceId, HEALTH_DAYS + 1),
      daypartingAutopilotRepository.spReportDaily(dbName, marketplaceId, HEALTH_DAYS),
    ]);
    const health = dailyHealth(points, report, tz, HEALTH_DAYS, now);

    const applied = await daypartingAutopilotRepository.latestAppliedPlan(dbName, marketplaceId);
    if (!applied?.applied_at || !applied.plan) return { timezone: tz, health, plan: null };

    const appliedMs = applied.applied_at * 1000;
    const daysBack = Math.ceil((now - (appliedMs - OUTCOME_WINDOW_DAYS * 86_400_000)) / 86_400_000) + 1;
    const ids = applied.plan.campaigns.map((c) => c.campaignId);
    const hourly = await daypartingAutopilotRepository.hourlyByCampaign(dbName, ids, daysBack);

    const campaigns: CampaignOutcome[] = applied.plan.campaigns.map((c) => ({
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      preset: c.preset,
      boostedHours: c.grid.flat().filter((m) => m > 1).length,
      cutHours: c.grid.flat().filter((m) => m < 1).length,
      outcome: outcomeByClass(hourly.get(c.campaignId) ?? [], c.grid, tz, appliedMs, now, OUTCOME_WINDOW_DAYS),
    }));

    return { timezone: tz, health, plan: { id: applied.id, status: applied.status, appliedAt: applied.applied_at, campaigns } };
  },

  /** One row per subscribed account × marketplace. Read-only; a tenant that errors shows the error. */
  async overview(): Promise<Array<Record<string, unknown>>> {
    const subs = (await amsSubscriptionRepository.list()).filter((s) => s.status !== 'ARCHIVED');
    const groups = new Map<string, typeof subs>();
    for (const s of subs) {
      const key = `${s.user_id}|${s.marketplace_id}`;
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }

    const out: Array<Record<string, unknown>> = [];
    for (const rows of groups.values()) {
      const first = rows[0]!;
      const user = await userRepository.findById(String(first.user_id)).catch(() => null);
      const row: Record<string, unknown> = {
        user_id: first.user_id,
        user_name: user?.name ?? null,
        user_email: user?.email ?? null,
        marketplace_id: first.marketplace_id,
        marketplace: getMarketplaceById(first.marketplace_id)?.name ?? first.marketplace_id,
        allowed: isAmsAllowedForUser(first.user_id),
        datasets: rows.map((r) => ({ dataset: r.dataset_id, status: r.status, last_message_at: r.last_message_at, last_error: r.last_error })),
        last_message_at: Math.max(0, ...rows.map((r) => r.last_message_at ?? 0)) || null,
        required_days: REQUIRED_DATA_DAYS,
      };
      try {
        const [coverage, settings, latest, liveSchedules] = await Promise.all([
          daypartingAutopilotRepository.amsCoverage(first.db_name, first.marketplace_id),
          autopilotRepository.getSettings(first.db_name, first.marketplace_id).catch(() => null),
          daypartingAutopilotRepository.list(first.db_name, first.marketplace_id, 1, 0).then((r) => r.rows[0] ?? null).catch(() => null),
          daypartingAutopilotRepository.countLiveOwnedSchedules(first.db_name, first.marketplace_id),
        ]);
        Object.assign(row, {
          data_days: coverage.days,
          latest_hour: coverage.latestHour,
          rows_24h: coverage.rows24h,
          autopilot_mode: settings?.mode ?? 'off',
          autopilot_paused: settings?.paused_at != null,
          dayparting_enabled: settings?.dayparting_enabled ?? false,
          bid_ceiling: settings?.bid_ceiling ?? null,
          latest_plan: latest ? {
            id: latest.id, status: latest.status, source: latest.source, created_at: latest.created_at,
            campaigns: latest.plan?.campaigns?.length ?? 0, error: latest.error,
          } : null,
          live_schedules: liveSchedules,
        });
      } catch (err) {
        row['error'] = (err as Error).message;
      }
      out.push(row);
    }
    return out;
  },
};

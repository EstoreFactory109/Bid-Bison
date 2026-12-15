/**
 * placement-tuner.service.ts — the AI tunes the Top of Search placement boost of SP campaigns
 * covered by an active AI bid strategy (AI Strategies and Autopilot), once per AI check.
 *
 * The rules are in utils/placement-tuner.util.ts (decideTopOfSearch). This file loads the data,
 * sends the changes through the app's own placement path (advertisingService
 * .bulkUpdateCampaignPlacements: held at the account placement limit, only what Amazon accepted
 * counts, History rows with the strategy as source, the stored placement columns updated) and
 * tells the check which campaigns changed, so their bids wait for the next check
 * (AiCheck.placementChanged / aiPlacementHold).
 *
 * Runs once per check, before any AI bid rule, from the rule-evaluation sweep. Preview (not
 * live) logs what it would do and writes nothing. Every failure is logged and ignored: the bid
 * engine then runs exactly as it did before.
 */

import type { AiCheck } from './ai-check.service.js';
import { campaignIdsOf, placementRepository } from '../repositories/placement.repository.js';
import { maxBidRepository } from '../repositories/max-bid.repository.js';
import { PLACEMENT_PREDICATE } from '../utils/placement-cpc.util.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { MIN_DAYS_BETWEEN, PLACEMENT_WINDOW_DAYS, decideTopOfSearch, type TunerDecision } from '../utils/placement-tuner.util.js';
import { AI_DATA_LAG_DAYS } from '../utils/ai-check.util.js';
import { parseStrategyAdType } from '../utils/ad-type.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { nowSec, shiftYmdUtc, todayYmd } from '../utils/time.util.js';
import { logger } from '../utils/logger.js';

/** The History name of the AI's placement changes (source 'rule', source_id = the strategy). */
export const PLACEMENT_TUNER_SOURCE_NAME = 'AI placement tuning';

export interface TunerJob {
  userId: string | number;
  dbName: string;
  marketplaceId: string;
  live: boolean;
}

/** The settled 14-day window the tuner reads: ends yesterday minus the SP data lag. */
export function placementWindow(today = todayYmd()): { start: string; end: string } {
  const end = shiftYmdUtc(today, -(1 + AI_DATA_LAG_DAYS.SP));
  return { start: shiftYmdUtc(end, -(PLACEMENT_WINDOW_DAYS - 1)), end };
}

/**
 * SP campaigns of the active AI bid strategies among `masters` (rows of master_rule_data with
 * rule_mode, rule_type, description, campaign_list), each with the strategy that covers it (the
 * lowest master id when two do, so History names one).
 */
export function tunableCampaigns(masters: Array<Record<string, unknown>>): Map<string, number> {
  const out = new Map<string, number>();
  const sorted = [...masters].sort((a, b) => Number(a['id']) - Number(b['id']));
  for (const m of sorted) {
    if (String(m['rule_mode'] ?? '') !== 'AI_STRATEGY') continue;
    if (String(m['rule_type'] ?? '') !== 'bid') continue;
    if (parseStrategyAdType(m['description']) !== 'SPONSORED_PRODUCTS') continue;
    for (const id of campaignIdsOf(m['campaign_list'])) if (!out.has(id)) out.set(id, Number(m['id']));
  }
  return out;
}

export const placementTunerService = {
  async run(job: TunerJob, check: AiCheck, masters: Array<Record<string, unknown>>): Promise<void> {
    try {
      await runTuner(job, check, masters);
    } catch (err) {
      logger.warn(`placement-tuner: skipped for userId=${job.userId} marketplace=${job.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  },
};

/**
 * The Autopilot strategies whose campaigns the tuner may change, or null when placement changes
 * are not switched on (no Autopilot settings, the switch off, or either could not be read).
 */
async function tunerAllowedMasters(job: TunerJob): Promise<Set<number> | null> {
  try {
    const settings = await autopilotRepository.getSettings(job.dbName, job.marketplaceId);
    if (!settings?.allow_placement_changes) return null;
    const owned = await autopilotRepository.listOwnMasterIds(job.dbName, job.marketplaceId);
    return owned.size ? owned : null;
  } catch (err) {
    logger.warn(`placement-tuner: permission not read for userId=${job.userId} marketplace=${job.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function runTuner(job: TunerJob, check: AiCheck, masters: Array<Record<string, unknown>>): Promise<void> {
  // Learning period: the AI only watches, so placements are left as they are.
  if (check.watchUntil) return;
  // Placements change only with the seller's permission (That Mouse, Dec 2026: Top of Search
  // was moved every check while "Change placement modifiers" was off). The switch is Autopilot's
  // (Change settings > More than bids), so only campaigns Autopilot runs are tuned. Fails closed.
  const allowed = await tunerAllowedMasters(job);
  if (!allowed) {
    logger.info(`placement-tuner: off (placement changes not switched on) userId=${job.userId} marketplace=${job.marketplaceId}`);
    return;
  }
  const owner = tunableCampaigns(masters.filter((m) => allowed.has(Number(m['id']))));
  if (!owner.size) return;
  const ids = [...owner.keys()];
  const { start, end } = placementWindow();
  const [meta, placements, stats, lastChanges, limits] = await Promise.all([
    placementRepository.campaignMeta(job.dbName, job.marketplaceId, ids),
    placementRepository.placementsOf(job.dbName, job.marketplaceId),
    placementRepository.statsByPlacement(job.dbName, job.marketplaceId, start, end, ids),
    placementRepository.lastTopChanges(job.dbName, job.marketplaceId, ids, nowSec() - MIN_DAYS_BETWEEN * 86_400),
    maxBidRepository.getLimits(job.dbName, job.marketplaceId).catch(() => null),
  ]);
  const cur = currencySymbolFor(job.marketplaceId);
  // The safety check or the monthly budget stopped AI raises: a bigger Top of Search boost is
  // more spend too, so only lowering runs (review, Nov 2026). Fails open like the bid raises.
  const raisesStopped = await autopilotRepository.raisesStopped(getTenantPool(job.dbName), job.marketplaceId).catch(() => false);

  const planned: Array<{ campaignId: string; masterId: number; d: TunerDecision }> = [];
  for (const id of ids) {
    const m = meta.get(id);
    if (!m || m.state !== 'ENABLED') continue;
    const last = lastChanges.get(id);
    const d = decideTopOfSearch({
      placements: placements.get(id) ?? null,
      top: stats.get(id)?.top ?? null,
      rest: stats.get(id)?.rest ?? null,
      daysSinceLastChange: last ? (nowSec() - last) / 86_400 : null,
      accountMaxPct: limits?.max_placement_pct ?? null,
      cur,
    });
    if (raisesStopped && d.action === 'raise') continue;
    if (d.action !== 'none' && d.to != null && d.from != null) planned.push({ campaignId: id, masterId: owner.get(id)!, d });
  }
  logger.info(`placement-tuner: ${planned.length} of ${ids.length} campaigns to change (window ${start}..${end}, live=${job.live}) userId=${job.userId} marketplace=${job.marketplaceId}`);
  if (!planned.length) return;

  if (!job.live) {
    for (const p of planned) logger.info(`placement-tuner: preview campaign=${p.campaignId} ${p.d.reason}`);
    return;
  }

  // Loaded here, not at the top: the rule-evaluation worker imports this file.
  const { advertisingService } = await import('./advertising.service.js');
  // One call per strategy, so each History row names the strategy that made the change.
  const byMaster = new Map<number, typeof planned>();
  for (const p of planned) byMaster.set(p.masterId, [...(byMaster.get(p.masterId) ?? []), p]);
  for (const [masterId, list] of byMaster) {
    try {
      const res = await advertisingService.bulkUpdateCampaignPlacements(
        String(job.userId),
        { marketplace_id: job.marketplaceId, updates: list.map((p) => ({ campaign_id: p.campaignId, placement: PLACEMENT_PREDICATE.top, percentage: p.d.to! })) },
        { source: 'rule', sourceId: masterId, sourceName: PLACEMENT_TUNER_SOURCE_NAME },
      );
      const actions = ((res as unknown as { actions?: Array<{ entity_id: string; status: string; error?: string | null }> }).actions) ?? [];
      const applied = new Set(actions.filter((a) => a.status === 'applied').map((a) => String(a.entity_id)));
      for (const p of list) {
        if (applied.has(p.campaignId)) {
          check.notePlacementChange(p.campaignId, { direction: p.d.action as 'raise' | 'lower', from: p.d.from!, to: p.d.to!, campaignName: meta.get(p.campaignId)?.name ?? null });
          logger.info(`placement-tuner: campaign=${p.campaignId} master=${masterId} ${p.d.reason}`);
        } else {
          const why = actions.find((a) => String(a.entity_id) === p.campaignId)?.error ?? 'Amazon did not confirm the change';
          logger.warn(`placement-tuner: campaign=${p.campaignId} master=${masterId} not changed: ${why}`);
        }
      }
    } catch (err) {
      logger.warn(`placement-tuner: update failed for master=${masterId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

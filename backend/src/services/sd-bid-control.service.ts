import type { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { sdBidControlRepository } from '../repositories/sd-bid-control.repository.js';
import type { CampaignSyncJobData } from '../types/advertising.types.js';
import { logger } from '../utils/logger.js';
import { isOptimizationRuleRefusal, parseOptimizationRules, type BidControlRead } from '../utils/sd-bid-control.util.js';

/**
 * Sponsored Display ad groups whose bids Amazon sets (an optimization rule, "cost control",
 * is on). Detection rides campaign-sync (`checkSdBidControl`); the flag is also set when
 * Amazon refuses a bid for that reason (`sdBidControlRepository.markControlled`).
 */

/** SD ad groups whose optimization rules are read per sync (oldest check first). */
export const MAX_BID_CONTROL_CHECKS = 30;
/** Stop reading after this many errors in a row (endpoint unavailable for the profile). */
const MAX_BID_CONTROL_ERRORS = 3;
let unknownShapeLogged = false;

/**
 * Reads the optimization rules of up to MAX_BID_CONTROL_CHECKS SD ad groups (never checked
 * first, then checked longest ago) and stores whether Amazon sets their bids. Best-effort and
 * read-only: a read error keeps the previous value, an unrecognised answer never sets the flag.
 */
export async function checkSdBidControl(
  client: Pick<AmazonAdvertisingClient, 'getSdAdGroupOptimizationRules'>,
  data: Pick<CampaignSyncJobData, 'dbName' | 'marketplaceId' | 'userId'>,
  adGroupIds: string[],
): Promise<{ checked: number; controlled: number }> {
  const out = { checked: 0, controlled: 0 };
  try {
    const due = await sdBidControlRepository.dueForCheck(data.dbName, data.marketplaceId, adGroupIds, MAX_BID_CONTROL_CHECKS);
    let errorsInRow = 0;
    for (const id of due) {
      let read: BidControlRead | null = null;
      try {
        read = parseOptimizationRules(await client.getSdAdGroupOptimizationRules(id));
        errorsInRow = 0;
      } catch (err) {
        errorsInRow++;
        logger.warn(`campaign-sync: SD optimization rules unreadable adGroup=${id} userId=${data.userId}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (read?.kind === 'unknown' && !unknownShapeLogged) {
        unknownShapeLogged = true;
        logger.warn(`campaign-sync: SD optimization rules answer in an unknown shape (adGroup=${id} userId=${data.userId}), not flagged`);
      }
      await sdBidControlRepository.saveCheck(data.dbName, data.marketplaceId, id, read)
        .catch((err: Error) => logger.warn(`campaign-sync: SD bid-control save failed adGroup=${id}: ${err.message}`));
      out.checked++;
      if (read?.kind === 'controls') out.controlled++;
      if (errorsInRow >= MAX_BID_CONTROL_ERRORS) break;
    }
    if (out.controlled) logger.info(`campaign-sync: ${out.controlled} of ${out.checked} SD ad group(s) checked have Amazon cost control on userId=${data.userId} marketplace=${data.marketplaceId}`);
  } catch (err) {
    logger.warn(`campaign-sync: SD bid-control check failed userId=${data.userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out;
}

/** Test hook. */
export function resetSdBidControlLog(): void {
  unknownShapeLogged = false;
}

/**
 * After an SD bid update: flags the ad groups Amazon refused because an optimization rule is
 * on. Returns how many ad groups were flagged. Never throws.
 */
export async function flagFromRefusals(
  dbName: string,
  marketplaceId: string,
  refused: Array<{ reason: unknown; adGroupId?: string | null; campaignId?: string | null }>,
): Promise<number> {
  const hit = refused
    .filter((r) => r.adGroupId && isOptimizationRuleRefusal(r.reason))
    .map((r) => ({ adGroupId: String(r.adGroupId), campaignId: r.campaignId ?? null }));
  if (!hit.length) return 0;
  await sdBidControlRepository.markControlled(dbName, marketplaceId, hit);
  return new Set(hit.map((h) => h.adGroupId)).size;
}

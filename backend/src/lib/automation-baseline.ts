import type { Pool } from 'mysql2/promise';
import { logger } from '../utils/logger.js';

/**
 * Captures what an entity was worth before automation first changed it.
 *
 * One function, used by every writer, because the guarantee this provides is only worth
 * anything if it holds everywhere: the FIRST value recorded for an entity is the only one
 * it ever has. That is enforced by the database — `INSERT IGNORE` against
 * `udx_automation_baseline_entity` — rather than by a read-then-write in application code,
 * which two workers running in the same minute would both pass.
 *
 * Call it with the pre-change value, and only for changes that really happened. A dry run
 * changed nothing; recording a baseline for one would pin "original" to a value the seller
 * still has, and the first real change after it would then be unrecorded and unundoable.
 *
 * Failures are logged and swallowed. An entity with no baseline is simply skipped by undo —
 * the honest outcome. Letting this throw would abort a rule run over bookkeeping, and
 * guessing a baseline later would be worse than admitting there isn't one.
 *
 * UNITS: bid and budget are the MARKETPLACE'S currency. Nothing here converts anything.
 */

/**
 * The kind of change, not just the kind of object — `campaign_budget` and `campaign_state`
 * are deliberately separate rather than one `campaign`.
 *
 * They form part of the unique key, and one campaign can legitimately have both a budget
 * baseline and a state baseline captured weeks apart. Collapsing them to a single key would
 * make the second capture an INSERT IGNORE no-op, so whichever rule touched the campaign
 * first would silently decide what the other one could restore.
 */
export type BaselineEntityType =
  | 'keyword'
  | 'target'
  | 'campaign_budget'
  | 'portfolio_budget'
  | 'campaign_state'
  | 'keyword_state'
  | 'target_state';

export interface BaselineRow {
  entity_type: BaselineEntityType;
  entity_id: string;
  original_bid?: number | null;
  original_budget?: number | null;
  original_state?: string | null;
  campaign_id?: string | null;
  campaign_name?: string | null;
  ad_group_id?: string | null;
  entity_text?: string | null;
  match_type?: string | null;
  advertising_type?: string | null;
  feature?: string | null;
}

const COLUMNS = 14;

/**
 * Writes baselines for a batch of entities, skipping any that already have one.
 *
 * Batched into one statement per call: the bid worker touches thousands of keywords in a
 * run, and a round trip each would add more time to the run than the Amazon calls do.
 */
export async function recordBaselines(
  pool: Pool,
  marketplaceId: string,
  rows: BaselineRow[],
): Promise<void> {
  const usable = rows.filter(
    (r) =>
      r.entity_id &&
      // A row with nothing to restore is not a baseline. Without this an entity whose
      // first change had an unknown prior value would take the unique key and block the
      // real baseline from ever being written.
      (r.original_bid != null || r.original_budget != null || r.original_state != null),
  );
  if (!usable.length) return;

  const placeholders = usable.map(() => `(${Array(COLUMNS).fill('?').join(',')})`).join(',');
  const params: unknown[] = [];
  const now = Math.floor(Date.now() / 1000);
  for (const r of usable) {
    params.push(
      marketplaceId,
      r.entity_type,
      String(r.entity_id),
      r.original_bid ?? null,
      r.original_budget ?? null,
      r.original_state ?? null,
      r.campaign_id ?? null,
      r.campaign_name ?? null,
      r.ad_group_id ?? null,
      r.entity_text ?? null,
      r.match_type ?? null,
      r.advertising_type ?? null,
      r.feature ?? null,
      now,
    );
  }

  try {
    await pool.query(
      `INSERT IGNORE INTO automation_baseline
         (marketplace_id, entity_type, entity_id,
          original_bid, original_budget, original_state,
          campaign_id, campaign_name, ad_group_id, entity_text, match_type,
          advertising_type, feature, first_seen_at)
       VALUES ${placeholders}`,
      params,
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // ER_NO_SUCH_TABLE on a tenant the backfill has not reached yet is expected once, at
    // most, and self-heals on the next boot. Everything else means undo will be unable to
    // restore these entities, which is worth seeing.
    if (/ER_NO_SUCH_TABLE|doesn't exist/i.test(msg)) {
      logger.warn(`automation-baseline: table missing, skipped ${usable.length} row(s)`);
      return;
    }
    logger.warn(`automation-baseline: insert failed for ${usable.length} row(s): ${msg}`);
  }
}

/** Convenience for the single-entity callers, which are the harvesting and stock paths. */
export async function recordBaseline(
  pool: Pool,
  marketplaceId: string,
  row: BaselineRow,
): Promise<void> {
  await recordBaselines(pool, marketplaceId, [row]);
}

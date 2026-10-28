/**
 * change-history.repository.ts
 *
 * SQL for the change-history screen: the weekly rollup, the summaries it reads back, and
 * the entity lists Undo works from.
 *
 * Its own file rather than an addition to advertising.repository.ts (4,600 lines) or
 * autopilot.repository.ts, which is scoped to the two Autopilot tables and says so.
 *
 * WHY A ROLLUP AT ALL. `adv_applied_rule_logs` is purged at sixty days and
 * `day_parting_history_logs` reaches seven figures on a live account, so neither can answer
 * "what has this tool done for me this quarter" — which is the question the screen exists
 * for. The rollup turns a week of logs into one small row per rule and keeps it forever.
 *
 * The aggregates are REBUILT, never incremented: `rollupWeek` recomputes a week from
 * whatever logs remain and upserts the row. A late write, a corrected status, or a second
 * run of the same night all converge on the same answer, and once the logs expire the row
 * simply stops moving.
 *
 * UNITS: bids and budgets are the MARKETPLACE'S currency, never converted. Percentages are
 * percentages (30 = 30%).
 */

import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';

export type HistoryFeature = 'bid' | 'dayparting' | 'harvesting' | 'stock';

export const HISTORY_FEATURES: readonly HistoryFeature[] = ['bid', 'dayparting', 'harvesting', 'stock'];

export interface SummaryRow {
  id: number;
  marketplace_id: string;
  feature: HistoryFeature;
  week_start: string;
  scope_id: number;
  scope_name: string | null;
  changes_applied: number;
  changes_failed: number;
  entities_touched: number;
  bid_increases: number;
  bid_decreases: number;
  avg_bid_change_pct: number | null;
  budget_changes: number;
  keywords_added: number;
  keywords_negated: number;
  entities_paused: number;
  entities_enabled: number;
  first_change_at: number | null;
  last_change_at: number | null;
  undone_at: number | null;
  undone_entities: number;
}

/**
 * One entity Undo would act on, with the value it would be set back to.
 *
 * `original_*` comes from `automation_baseline` — the write-once record of what the entity
 * was before automation first touched it — NOT from the log row's `old_bid`, which is only
 * the step before. A null original means no baseline was ever captured for this entity, and
 * the caller must skip it rather than invent one.
 */
export interface UndoCandidate {
  entity_type: string;
  entity_id: string;
  entity_text: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id: string | null;
  match_type: string | null;
  advertising_type: string | null;
  current_bid: number | null;
  current_budget: number | null;
  original_bid: number | null;
  original_budget: number | null;
  original_state: string | null;
}

const nowSec = (): number => Math.floor(Date.now() / 1000);

/**
 * A DATE column as YYYY-MM-DD. mysql2 hands DATE back as a JS Date (local midnight), and
 * String(date).slice(0, 10) of that is "Mon Oct 13", which every caller then failed to parse.
 */
export function ymdOfDbDate(v: unknown): string {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const pad = (n: number): string => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  return v == null ? '' : String(v).slice(0, 10);
}

/** Monday of the week containing `ymd`, as YYYY-MM-DD. UTC, like the logs' own `date`. */
export function weekStartOf(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  // getUTCDay: 0 = Sunday. Shifting Sunday by 6 is what keeps Monday the first day rather
  // than throwing a Sunday forward into the week that has not begun yet.
  const shift = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - shift);
  return d.toISOString().slice(0, 10);
}

/** The Sunday closing the week that starts at `weekStart`. */
export function weekEndOf(weekStart: string): string {
  const d = new Date(`${weekStart}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
}

/**
 * Which log rows belong to which feature.
 *
 * All four features write to `adv_applied_rule_logs` except day-parting, and three of them
 * are told apart by shape rather than by a column naming them — there is no such column, and
 * adding one now would not retrofit the rows already written.
 *
 *   harvesting  rule_type = 'search_term', minus the rows a seller created by hand
 *               (remark = 'manual'), which are their actions and not the tool's.
 *   stock       the inventory guard is the only rule that acts on a product, so it is the
 *               only one that fills `asin`.
 *   bid         everything else: bid and budget rules, and keyword/campaign state rules.
 *
 * Kept in one place so the rollup and the undo lookup cannot drift into disagreeing about
 * which rows belong to a tab — which would show a seller a count they could not then undo.
 */
const FEATURE_PREDICATE: Record<Exclude<HistoryFeature, 'dayparting'>, string> = {
  harvesting: `l.rule_type = 'search_term' AND (l.remark IS NULL OR l.remark <> 'manual')`,
  stock:      `l.rule_type <> 'search_term' AND l.asin IS NOT NULL AND l.asin <> ''`,
  bid:        `l.rule_type <> 'search_term' AND (l.asin IS NULL OR l.asin = '')`,
};

export const changeHistoryRepository = {
  /**
   * Recomputes every summary row for one marketplace-week, across all four features.
   *
   * Returns how many summary rows it wrote. Safe to call repeatedly — the unique key on
   * (marketplace, feature, week, scope) turns a re-run into an update.
   */
  async rollupWeek(dbName: string, marketplaceId: string, weekStart: string): Promise<number> {
    const pool = getTenantPool(dbName);
    const weekEnd = weekEndOf(weekStart);
    let written = 0;

    for (const feature of ['bid', 'harvesting', 'stock'] as const) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT l.master_rule_id                                   AS scope_id,
                MAX(m.name)                                        AS scope_name,
                SUM(l.status IN ('success','reverted'))            AS changes_applied,
                SUM(l.status = 'failed')                           AS changes_failed,
                COUNT(DISTINCT COALESCE(NULLIF(l.keyword_id,''),
                                        NULLIF(l.target_id,''),
                                        NULLIF(l.asin,''),
                                        l.campaign_id))            AS entities_touched,
                SUM(l.status IN ('success','reverted')
                    AND l.old_bid IS NOT NULL AND l.new_bid > l.old_bid)  AS bid_increases,
                SUM(l.status IN ('success','reverted')
                    AND l.old_bid IS NOT NULL AND l.new_bid < l.old_bid)  AS bid_decreases,
                AVG(CASE WHEN l.status IN ('success','reverted')
                          AND l.old_bid > 0 AND l.new_bid IS NOT NULL
                         THEN ((l.new_bid - l.old_bid) / l.old_bid) * 100 END) AS avg_bid_change_pct,
                SUM(l.status IN ('success','reverted') AND l.old_budget IS NOT NULL) AS budget_changes,
                SUM(l.status IN ('success','reverted')
                    AND l.display_change_text NOT LIKE 'Negate %')  AS keywords_added,
                SUM(l.status IN ('success','reverted')
                    AND l.display_change_text LIKE 'Negate %')      AS keywords_negated,
                SUM(l.status IN ('success','reverted')
                    AND l.display_change_text LIKE '%PAUSED%')      AS entities_paused,
                SUM(l.status IN ('success','reverted')
                    AND l.display_change_text LIKE '%ENABLED%')     AS entities_enabled,
                MIN(l.created_at)                                   AS first_change_at,
                MAX(l.created_at)                                   AS last_change_at
           FROM adv_applied_rule_logs l
           LEFT JOIN master_rule_data m ON m.id = l.master_rule_id
          WHERE l.marketplace_id = ?
            AND l.date BETWEEN ? AND ?
            AND l.status <> 'dry_run'
            AND ${FEATURE_PREDICATE[feature]}
          GROUP BY l.master_rule_id`,
        [marketplaceId, weekStart, weekEnd],
      ).catch((err) => {
        logger.warn(`change-history: rollup ${feature} ${weekStart} failed: ${(err as Error).message}`);
        return [[] as RowDataPacket[], null] as [RowDataPacket[], null];
      });

      for (const r of rows) {
        // The added/negated split only means anything on the harvesting tab. On the others
        // the same expression counts every row that is not a negation — which is all of
        // them — so it is zeroed rather than printed as a keyword count that is really a
        // bid-change count wearing the wrong label.
        const isHarvest = feature === 'harvesting';
        written += await upsertSummary(dbName, {
          marketplace_id: marketplaceId,
          feature,
          week_start: weekStart,
          scope_id: Number(r['scope_id'] ?? 0),
          scope_name: r['scope_name'] == null ? null : String(r['scope_name']),
          changes_applied: Number(r['changes_applied'] ?? 0),
          changes_failed: Number(r['changes_failed'] ?? 0),
          entities_touched: Number(r['entities_touched'] ?? 0),
          bid_increases: Number(r['bid_increases'] ?? 0),
          bid_decreases: Number(r['bid_decreases'] ?? 0),
          avg_bid_change_pct: r['avg_bid_change_pct'] == null ? null : Number(r['avg_bid_change_pct']),
          budget_changes: Number(r['budget_changes'] ?? 0),
          keywords_added: isHarvest ? Number(r['keywords_added'] ?? 0) : 0,
          keywords_negated: isHarvest ? Number(r['keywords_negated'] ?? 0) : 0,
          entities_paused: Number(r['entities_paused'] ?? 0),
          entities_enabled: Number(r['entities_enabled'] ?? 0),
          first_change_at: r['first_change_at'] == null ? null : Number(r['first_change_at']),
          last_change_at: r['last_change_at'] == null ? null : Number(r['last_change_at']),
        });
      }
    }

    // Day-parting keeps its own log table and its own id space.
    const [dpRows] = await pool.query<RowDataPacket[]>(
      `SELECT h.day_parting_id                     AS scope_id,
              MAX(h.campaign_name)                 AS scope_name,
              COUNT(*)                             AS changes_applied,
              COUNT(DISTINCT h.keyword_id)         AS entities_touched,
              SUM(h.new_bid > h.old_bid)           AS bid_increases,
              SUM(h.new_bid < h.old_bid)           AS bid_decreases,
              AVG(CASE WHEN h.old_bid > 0
                       THEN ((h.new_bid - h.old_bid) / h.old_bid) * 100 END) AS avg_bid_change_pct,
              MIN(h.created_at)                    AS first_change_at,
              MAX(h.created_at)                    AS last_change_at
         FROM day_parting_history_logs h
        WHERE h.marketplace_id = ?
          AND h.date BETWEEN ? AND ?
        GROUP BY h.day_parting_id`,
      [marketplaceId, weekStart, weekEnd],
    ).catch((err) => {
      logger.warn(`change-history: rollup dayparting ${weekStart} failed: ${(err as Error).message}`);
      return [[] as RowDataPacket[], null] as [RowDataPacket[], null];
    });

    for (const r of dpRows) {
      written += await upsertSummary(dbName, {
        marketplace_id: marketplaceId,
        feature: 'dayparting',
        week_start: weekStart,
        scope_id: Number(r['scope_id'] ?? 0),
        scope_name: r['scope_name'] == null ? null : String(r['scope_name']),
        changes_applied: Number(r['changes_applied'] ?? 0),
        changes_failed: 0,
        entities_touched: Number(r['entities_touched'] ?? 0),
        bid_increases: Number(r['bid_increases'] ?? 0),
        bid_decreases: Number(r['bid_decreases'] ?? 0),
        avg_bid_change_pct: r['avg_bid_change_pct'] == null ? null : Number(r['avg_bid_change_pct']),
        budget_changes: 0,
        keywords_added: 0,
        keywords_negated: 0,
        entities_paused: 0,
        entities_enabled: 0,
        first_change_at: r['first_change_at'] == null ? null : Number(r['first_change_at']),
        last_change_at: r['last_change_at'] == null ? null : Number(r['last_change_at']),
      });
    }

    return written;
  },

  /**
   * One page of history for a feature.
   *
   * Paged by WEEK, not by row: the screen shows one week at a time and a week may hold
   * several rules. Paging by row would split a week across two pages and show a seller two
   * of their three strategies with nothing to say the third exists.
   */
  async listSummaries(
    dbName: string,
    marketplaceId: string,
    feature: HistoryFeature,
    limit: number,
    offset: number,
  ): Promise<{ rows: SummaryRow[]; weeks: number }> {
    const pool = getTenantPool(dbName);
    const weeks = await this.countWeeks(dbName, marketplaceId, feature);

    const [weekRows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT week_start FROM automation_change_summary
        WHERE marketplace_id = ? AND feature = ?
        ORDER BY week_start DESC
        LIMIT ? OFFSET ?`,
      [marketplaceId, feature, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    const weekList = weekRows.map((r) => ymdOfDbDate(r['week_start']));
    if (!weekList.length) return { rows: [], weeks };

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM automation_change_summary
        WHERE marketplace_id = ? AND feature = ?
          AND week_start IN (${weekList.map(() => '?').join(',')})
        ORDER BY week_start DESC, changes_applied DESC`,
      [marketplaceId, feature, ...weekList],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    return { rows: rows.map(toSummary), weeks };
  },

  async countWeeks(dbName: string, marketplaceId: string, feature: HistoryFeature): Promise<number> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(DISTINCT week_start) AS n FROM automation_change_summary
        WHERE marketplace_id = ? AND feature = ?`,
      [marketplaceId, feature],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return Number(rows?.[0]?.['n'] ?? 0);
  },

  async getSummaryById(dbName: string, id: number): Promise<SummaryRow | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM automation_change_summary WHERE id = ? LIMIT 1`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const first = rows?.[0];
    return first ? toSummary(first) : null;
  },

  /**
   * The entities one summary's week changed, each paired with the value it would go back to.
   *
   * LEFT JOIN, not INNER: an entity with no baseline still has to appear, so the caller can
   * count it as "cannot be undone" and say so. Dropping it would quietly shorten the list
   * and leave the seller believing everything had been restored.
   */
  async listUndoCandidates(
    dbName: string,
    marketplaceId: string,
    feature: HistoryFeature,
    weekStart: string,
    scopeId: number,
    limit = 20_000,
  ): Promise<UndoCandidate[]> {
    const pool = getTenantPool(dbName);
    const weekEnd = weekEndOf(weekStart);

    if (feature === 'dayparting') {
      // Day-parting's baseline lives in day_parting_bid_state, written once on first touch
      // for exactly this reason. Reading it here keeps ONE original per keyword rather than
      // two tables' worth that could disagree about the same bid.
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT 'keyword'               AS entity_type,
                s.keyword_id            AS entity_id,
                MAX(h.keyword_text)     AS entity_text,
                MAX(h.campaign_id)      AS campaign_id,
                MAX(h.campaign_name)    AS campaign_name,
                MAX(h.ad_group_id)      AS ad_group_id,
                MAX(h.match_type)       AS match_type,
                MAX(h.advertising_type) AS advertising_type,
                MAX(s.applied_bid)      AS current_bid,
                NULL                    AS current_budget,
                MAX(s.original_bid)     AS original_bid,
                NULL                    AS original_budget,
                NULL                    AS original_state
           FROM day_parting_history_logs h
           JOIN day_parting_bid_state s
             ON s.keyword_id = h.keyword_id
            AND s.marketplace_id = h.marketplace_id
            AND s.day_parting_id = h.day_parting_id
          WHERE h.marketplace_id = ? AND h.day_parting_id = ?
            AND h.date BETWEEN ? AND ?
          GROUP BY s.keyword_id
          LIMIT ?`,
        [marketplaceId, scopeId, weekStart, weekEnd, limit],
      ).catch((err) => {
        logger.warn(`change-history: dayparting undo candidates failed: ${(err as Error).message}`);
        return [[] as RowDataPacket[], null] as [RowDataPacket[], null];
      });
      return rows.map(toCandidate);
    }

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT b.entity_type,
              COALESCE(NULLIF(l.keyword_id,''), NULLIF(l.target_id,''), l.campaign_id) AS entity_id,
              MAX(COALESCE(NULLIF(l.keyword_text,''), l.target_text)) AS entity_text,
              MAX(l.campaign_id)      AS campaign_id,
              MAX(l.campaign_name)    AS campaign_name,
              MAX(l.ad_group_id)      AS ad_group_id,
              MAX(l.match_type)       AS match_type,
              MAX(l.advertising_type) AS advertising_type,
              -- The most recent value automation wrote, which is what the seller has now.
              SUBSTRING_INDEX(GROUP_CONCAT(l.new_bid    ORDER BY l.created_at DESC), ',', 1) AS current_bid,
              SUBSTRING_INDEX(GROUP_CONCAT(l.new_budget ORDER BY l.created_at DESC), ',', 1) AS current_budget,
              MAX(b.original_bid)     AS original_bid,
              MAX(b.original_budget)  AS original_budget,
              MAX(b.original_state)   AS original_state
         FROM adv_applied_rule_logs l
         LEFT JOIN automation_baseline b
           ON b.marketplace_id = l.marketplace_id
          AND b.entity_id = COALESCE(NULLIF(l.keyword_id,''), NULLIF(l.target_id,''), l.campaign_id)
          -- The id alone is not unique: a campaign can hold a budget baseline AND a state
          -- baseline, written weeks apart by different rules. Matching on the id by itself
          -- would let a budget change pick up a state baseline and restore neither.
          -- The log row's own shape says which kind it was, a state change is the row with
          -- no old_bid and no old_budget.
          AND (
            (l.old_budget IS NOT NULL AND b.entity_type IN ('campaign_budget','portfolio_budget'))
         OR (l.old_bid    IS NOT NULL AND b.entity_type IN ('keyword','target'))
         OR (l.old_bid IS NULL AND l.old_budget IS NULL
             AND b.entity_type IN ('campaign_state','keyword_state','target_state'))
          )
        WHERE l.marketplace_id = ?
          AND l.master_rule_id = ?
          AND l.date BETWEEN ? AND ?
          AND l.status = 'success'
          AND ${FEATURE_PREDICATE[feature]}
        -- By type as well as id, for the same reason: one campaign with both a budget and
        -- a state change in the same week is two things to restore, not one.
        GROUP BY b.entity_type, entity_id
        LIMIT ?`,
      [marketplaceId, scopeId, weekStart, weekEnd, limit],
    ).catch((err) => {
      logger.warn(`change-history: undo candidates failed: ${(err as Error).message}`);
      return [[] as RowDataPacket[], null] as [RowDataPacket[], null];
    });

    return rows.map(toCandidate);
  },

  /**
   * Flips the week's log rows to 'reverted' and stamps the summary.
   *
   * The rows are kept, exactly as the manual negative-delete path already does: a history
   * that erases what it undid cannot be audited, and "847 changes, since undone" is a more
   * useful thing for a seller to read than silence.
   */
  async markUndone(
    dbName: string,
    summaryId: number,
    marketplaceId: string,
    feature: HistoryFeature,
    weekStart: string,
    scopeId: number,
    undoneEntities: number,
    /**
     * The entities Amazon actually accepted the restore for.
     *
     * Only these rows are marked reverted. Flipping the whole week would put "reverted" on an
     * entity Amazon refused — the bid is still the one automation set, and the audit trail
     * would say otherwise. A seller checking later would find a row claiming to be undone
     * next to a bid that is not, and nothing to tell them which to believe.
     *
     * Empty means nothing landed, and no log row is touched.
     */
    restoredEntityIds: string[] = [],
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const weekEnd = weekEndOf(weekStart);

    if (feature !== 'dayparting' && restoredEntityIds.length) {
      // Chunked: a busy week can carry thousands of entities, and one IN list that long is
      // rejected outright by the server's packet limit.
      for (let i = 0; i < restoredEntityIds.length; i += 500) {
        const chunk = restoredEntityIds.slice(i, i + 500);
        await pool.query(
          `UPDATE adv_applied_rule_logs l
              SET l.status = 'reverted', l.updated_at = UNIX_TIMESTAMP()*1000
            WHERE l.marketplace_id = ? AND l.master_rule_id = ?
              AND l.date BETWEEN ? AND ? AND l.status = 'success'
              AND COALESCE(NULLIF(l.keyword_id,''), NULLIF(l.target_id,''), l.campaign_id)
                  IN (${chunk.map(() => '?').join(',')})
              AND ${FEATURE_PREDICATE[feature]}`,
          [marketplaceId, scopeId, weekStart, weekEnd, ...chunk],
        ).catch((err) => {
          // Bookkeeping must never fail an undo that has already reached Amazon.
          logger.warn(`change-history: could not mark logs reverted: ${(err as Error).message}`);
        });
      }
    }

    await pool.query(
      `UPDATE automation_change_summary
          SET undone_at = ?, undone_entities = ?, updated_at = ?
        WHERE id = ?`,
      [nowSec(), undoneEntities, nowSec(), summaryId],
    ).catch(() => null);
  },

  /**
   * The earliest week automation changed anything here — the line the before/after
   * comparison is drawn around.
   *
   * Read from the summaries rather than from a settings timestamp: switching Autopilot on is
   * not the same event as it first doing something, and on an account that enabled it a
   * fortnight before its first plan that gap would be counted as "after".
   */
  async firstChangeWeek(dbName: string, marketplaceId: string): Promise<string | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT MIN(week_start) AS w FROM automation_change_summary
        WHERE marketplace_id = ? AND changes_applied > 0`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const w = rows?.[0]?.['w'];
    return w ? ymdOfDbDate(w) || null : null;
  },

  /** Every week with at least one log row in the window, so the rollup knows what to rebuild. */
  async weeksNeedingRollup(dbName: string, marketplaceId: string, sinceDays: number): Promise<string[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT d FROM (
         SELECT date AS d FROM adv_applied_rule_logs
          WHERE marketplace_id = ? AND date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
          UNION
         SELECT date AS d FROM day_parting_history_logs
          WHERE marketplace_id = ? AND date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
       ) x WHERE d IS NOT NULL`,
      [marketplaceId, sinceDays, marketplaceId, sinceDays],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    const weeks = new Set<string>();
    for (const r of rows) {
      const d = ymdOfDbDate(r['d']);
      if (d) weeks.add(weekStartOf(d));
    }
    return [...weeks].sort();
  },
};

type SummaryInput = Omit<SummaryRow, 'id' | 'undone_at' | 'undone_entities'>;

async function upsertSummary(dbName: string, s: SummaryInput): Promise<number> {
  const pool = getTenantPool(dbName);
  const ts = nowSec();
  try {
    await pool.query<ResultSetHeader>(
      `INSERT INTO automation_change_summary
         (marketplace_id, feature, week_start, scope_id, scope_name,
          changes_applied, changes_failed, entities_touched,
          bid_increases, bid_decreases, avg_bid_change_pct, budget_changes,
          keywords_added, keywords_negated, entities_paused, entities_enabled,
          first_change_at, last_change_at, created_at, updated_at)
       VALUES (?,?,?,?,?, ?,?,?, ?,?,?,?, ?,?,?,?, ?,?,?,?)
       ON DUPLICATE KEY UPDATE
         scope_name = VALUES(scope_name),
         changes_applied = VALUES(changes_applied),
         changes_failed = VALUES(changes_failed),
         entities_touched = VALUES(entities_touched),
         bid_increases = VALUES(bid_increases),
         bid_decreases = VALUES(bid_decreases),
         avg_bid_change_pct = VALUES(avg_bid_change_pct),
         budget_changes = VALUES(budget_changes),
         keywords_added = VALUES(keywords_added),
         keywords_negated = VALUES(keywords_negated),
         entities_paused = VALUES(entities_paused),
         entities_enabled = VALUES(entities_enabled),
         first_change_at = VALUES(first_change_at),
         last_change_at = VALUES(last_change_at),
         updated_at = VALUES(updated_at)`,
      [
        s.marketplace_id, s.feature, s.week_start, s.scope_id, s.scope_name,
        s.changes_applied, s.changes_failed, s.entities_touched,
        s.bid_increases, s.bid_decreases, s.avg_bid_change_pct, s.budget_changes,
        s.keywords_added, s.keywords_negated, s.entities_paused, s.entities_enabled,
        s.first_change_at, s.last_change_at, ts, ts,
      ],
    );
    return 1;
  } catch (err) {
    logger.warn(`change-history: summary upsert failed (${s.feature} ${s.week_start}): ${(err as Error).message}`);
    return 0;
  }
}

function toSummary(r: RowDataPacket): SummaryRow {
  return {
    id: Number(r['id']),
    marketplace_id: String(r['marketplace_id']),
    feature: String(r['feature']) as HistoryFeature,
    week_start: ymdOfDbDate(r['week_start']),
    scope_id: Number(r['scope_id'] ?? 0),
    scope_name: r['scope_name'] == null ? null : String(r['scope_name']),
    changes_applied: Number(r['changes_applied'] ?? 0),
    changes_failed: Number(r['changes_failed'] ?? 0),
    entities_touched: Number(r['entities_touched'] ?? 0),
    bid_increases: Number(r['bid_increases'] ?? 0),
    bid_decreases: Number(r['bid_decreases'] ?? 0),
    avg_bid_change_pct: r['avg_bid_change_pct'] == null ? null : Number(r['avg_bid_change_pct']),
    budget_changes: Number(r['budget_changes'] ?? 0),
    keywords_added: Number(r['keywords_added'] ?? 0),
    keywords_negated: Number(r['keywords_negated'] ?? 0),
    entities_paused: Number(r['entities_paused'] ?? 0),
    entities_enabled: Number(r['entities_enabled'] ?? 0),
    first_change_at: r['first_change_at'] == null ? null : Number(r['first_change_at']),
    last_change_at: r['last_change_at'] == null ? null : Number(r['last_change_at']),
    undone_at: r['undone_at'] == null ? null : Number(r['undone_at']),
    undone_entities: Number(r['undone_entities'] ?? 0),
  };
}

function toCandidate(r: RowDataPacket): UndoCandidate {
  const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v));
  return {
    entity_type: String(r['entity_type'] ?? ''),
    entity_id: String(r['entity_id'] ?? ''),
    entity_text: r['entity_text'] == null ? null : String(r['entity_text']),
    campaign_id: r['campaign_id'] == null ? null : String(r['campaign_id']),
    campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
    ad_group_id: r['ad_group_id'] == null ? null : String(r['ad_group_id']),
    match_type: r['match_type'] == null ? null : String(r['match_type']),
    advertising_type: r['advertising_type'] == null ? null : String(r['advertising_type']),
    current_bid: num(r['current_bid']),
    current_budget: num(r['current_budget']),
    original_bid: num(r['original_bid']),
    original_budget: num(r['original_budget']),
    original_state: r['original_state'] == null ? null : String(r['original_state']),
  };
}

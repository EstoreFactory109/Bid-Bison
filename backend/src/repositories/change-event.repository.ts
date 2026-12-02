/**
 * change-event.repository.ts
 *
 * Reads for the History page (`change_events`), plus the "what was it before?" lookups that
 * the manual-edit paths take just before they send a change to Amazon.
 *
 * The snapshots read the locally SYNCED tables, not Amazon. That is the same value the seller
 * was looking at when they pressed the button, which is the value "before" means to them.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { noEmDash } from '../utils/plain-text.util.js';
import { finiteOrNull as num } from '../utils/number.util.js';
import { historyKindSql, searchKinds, type HistoryKind } from '../utils/history-kind.util.js';

export interface ChangeEventRow {
  id: number;
  marketplace_id: string;
  ad_type: string | null;
  entity_type: string;
  entity_id: string | null;
  entity_label: string | null;
  match_type: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id: string | null;
  ad_group_name: string | null;
  field: string;
  old_value: string | null;
  new_value: string | null;
  source: string;
  source_id: number | null;
  source_name: string | null;
  status: string;
  undo_of_id: number | null;
  undone_by_id: number | null;
  undone_at: number | null;
  created_at: number;
}

/** `outside`: changes found on Amazon that Bid Bison did not make. */
export type HistoryWho = 'all' | 'you' | 'auto' | 'autopilot' | 'outside';

export interface HistoryListQuery {
  marketplaceId: string;
  who: HistoryWho;
  /** Unix seconds; rows older than this are left out. Null = all time. */
  since: number | null;
  /** Unix seconds; rows at or after this are left out. Null = up to now. */
  until: number | null;
  search: string;
  page: number;
  pageSize: number;
  /** Autopilot's own rule ids, for who = 'autopilot'. */
  autopilotRuleIds?: number[];
  /** Only the changes one rule / strategy made. */
  ruleId?: number | null;
  /** Newest first (default) or oldest first. */
  order?: HistoryOrder;
  /** Only one type of change (utils/history-kind.util.ts). */
  kind?: HistoryKind | null;
}

export type HistoryOrder = 'newest' | 'oldest';

/** SQL direction for a History order. Pure, for the tests. */
export const orderSql = (o?: HistoryOrder): 'ASC' | 'DESC' => (o === 'oldest' ? 'ASC' : 'DESC');

/** Snapshot of one keyword / target as the app last saw it. */
export interface TargetSnapshot {
  label: string | null;
  match_type: string | null;
  bid: number | null;
  state: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  ad_group_id: string | null;
  ad_group_name: string | null;
  ad_type: string | null;
  is_target: boolean;
  synced_at: number | null;
}

export interface CampaignSnapshot {
  name: string | null;
  ad_type: string | null;
  state: string | null;
  budget: number | null;
  synced_at: number | null;
}

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const marks = (n: number): string => new Array(n).fill('?').join(',');

/** `updated_at` columns in these tables are seconds in some writers and ms in others. */
const toSeconds = (v: unknown): number | null => {
  const n = num(v);
  if (n == null) return null;
  return n > 10_000_000_000 ? Math.floor(n / 1000) : n;
};

function mapRow(r: RowDataPacket): ChangeEventRow {
  return {
    id: Number(r['id']),
    marketplace_id: String(r['marketplace_id']),
    ad_type: str(r['ad_type']),
    entity_type: String(r['entity_type']),
    entity_id: str(r['entity_id']),
    entity_label: str(r['entity_label']),
    match_type: str(r['match_type']),
    campaign_id: str(r['campaign_id']),
    campaign_name: str(r['campaign_name']),
    ad_group_id: str(r['ad_group_id']),
    ad_group_name: str(r['ad_group_name']),
    field: String(r['field']),
    old_value: str(r['old_value']),
    new_value: str(r['new_value']),
    source: String(r['source']),
    source_id: num(r['source_id']),
    source_name: str(r['source_name']),
    status: String(r['status'] ?? 'done'),
    undo_of_id: num(r['undo_of_id']),
    undone_by_id: num(r['undone_by_id']),
    undone_at: num(r['undone_at']),
    created_at: Number(r['created_at']),
  };
}

/**
 * One History card = one thing (entity type + id) and one KIND of change. "Added" and
 * "on/off" are the same switch, so they share a card; a row with no entity id (an old
 * imported record) is a card of its own.
 */
const GROUP_KEY_SQL =
  `entity_type, COALESCE(entity_id, CONCAT('#', id)), CASE WHEN field IN ('created','state') THEN 'state' ELSE field END`;

/**
 * `id` is a signed INT, so it is always below 2^31. `created_at * 2^31 + id` therefore orders
 * exactly like (created_at, id), and MAX of it is the row a `ORDER BY created_at DESC, id DESC`
 * would put first; `% 2^31` gives the id back. Fits a signed BIGINT until created_at reaches
 * 2^32 (year 2106). `created_at` is not monotonic in `id` (imported rows and outside changes
 * carry an earlier time than their insert), which is why MAX(id) alone would not do.
 */
const ID_SPAN = 2147483648;
const NEWEST_KEY_SQL = `created_at * ${ID_SPAN} + id`;

/**
 * The changes of the things on a page: `entity_type IN (...) AND entity_id IN (...)`, or null
 * when no row has an id. Naming the types lets MySQL range-scan `idx-change_events-entity`
 * (~860 rows for a page of 50) instead of reading the whole marketplace through
 * `idx-change_events-mkt_created` (94k rows on account 192). The cross product can match a
 * type/id pair that is not on the page; callers group by entity_type and look rows up by
 * timelineKey, so such extra groups are never read.
 */
function thingsFilter(
  rows: Array<Pick<ChangeEventRow, 'entity_type' | 'entity_id'>>,
): { sql: string; params: string[] } | null {
  const withId = rows.filter((r): r is typeof r & { entity_id: string } => !!r.entity_id);
  if (!withId.length) return null;
  const types = [...new Set(withId.map((r) => r.entity_type))];
  const ids = [...new Set(withId.map((r) => r.entity_id))];
  return {
    sql: `entity_type IN (${marks(types.length)}) AND entity_id IN (${marks(ids.length)})`,
    params: [...types, ...ids],
  };
}

/** The WHERE clause every History list shares. */
function filtersFor(q: HistoryListQuery): { where: string[]; params: unknown[] } {
  const where: string[] = ['marketplace_id = ?'];
  const params: unknown[] = [q.marketplaceId];
  if (q.who === 'you') where.push(`source = 'you'`);
  else if (q.who === 'auto') where.push(`source NOT IN ('you', 'outside')`);
  else if (q.who === 'outside') where.push(`source = 'outside'`);
  else if (q.who === 'autopilot') {
    const ids = q.autopilotRuleIds ?? [];
    where.push(ids.length
      ? `(source = 'autopilot' OR (source IN ('rule','harvest') AND source_id IN (${ids.map(() => '?').join(',')})))`
      : `source = 'autopilot'`);
    params.push(...ids);
  }
  if (q.since != null) { where.push('created_at >= ?'); params.push(q.since); }
  if (q.until != null) { where.push('created_at < ?'); params.push(q.until); }
  if (q.ruleId != null) { where.push('source_id = ?'); params.push(q.ruleId); }
  if (q.kind) where.push(historyKindSql(q.kind));
  if (q.search) {
    // A word naming a type of change ("blocked", "budget") also finds changes of that type.
    const kinds = searchKinds(q.search).map((k) => ` OR ${historyKindSql(k)}`).join('');
    where.push(`(entity_label LIKE ? OR campaign_name LIKE ? OR ad_group_name LIKE ?${kinds})`);
    const like = `%${q.search.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    params.push(like, like, like);
  }
  return { where, params };
}

export const changeEventRepository = {
  /**
   * One page of History, newest first. Asks for one extra row to learn whether there is a
   * next page without a COUNT(*) over a table that grows forever.
   */
  /**
   * The History page: ONE card per thing and kind of change — the newest change of a
   * keyword's bid, of its on/off switch, of a campaign's budget — newest first. Older changes
   * of the same thing are fetched with `groupRows` when the seller opens them.
   *
   * The filters pick which cards appear (a card shows when its thing changed inside them);
   * the card itself is always that thing's newest matching change.
   */
  async listGroups(dbName: string, q: HistoryListQuery): Promise<{ rows: ChangeEventRow[]; hasMore: boolean }> {
    const pool = getTenantPool(dbName);
    const { where, params } = filtersFor(q);
    const offset = Math.max(0, (q.page - 1) * q.pageSize);
    // Each card's newest row is picked by MAX of (created_at, id) packed into one number
    // (NEWEST_KEY_SQL), and only the page's ids are read back in full. The window function
    // this replaced sorted every matching row of the marketplace with all its columns
    // (94k rows, ~7-14 s on account 192, Nov 2026); the GROUP BY reads only the key columns.
    const dir = orderSql(q.order);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT e.* FROM (
         SELECT MAX(${NEWEST_KEY_SQL}) AS k
           FROM change_events
          WHERE ${where.join(' AND ')}
          GROUP BY ${GROUP_KEY_SQL}
          ORDER BY k ${dir}
          LIMIT ? OFFSET ?
       ) g
       JOIN change_events e ON e.id = g.k % ${ID_SPAN}
       ORDER BY g.k ${dir}`,
      [...params, q.pageSize + 1, offset],
    );
    const mapped = (rows as RowDataPacket[]).map(mapRow);
    return { rows: mapped.slice(0, q.pageSize), hasMore: mapped.length > q.pageSize };
  },

  /** How many changes each group on a page has, all time. Keyed by timelineKey. */
  async groupCounts(
    dbName: string, marketplaceId: string, rows: Array<Pick<ChangeEventRow, 'entity_type' | 'entity_id'>>,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const things = thingsFilter(rows);
    if (!things) return out;
    const pool = getTenantPool(dbName);
    const [res] = await pool.query<RowDataPacket[]>(
      `SELECT entity_type, entity_id,
              CASE WHEN field IN ('created','state') THEN 'state' ELSE field END AS f,
              COUNT(*) AS n
         FROM change_events
        WHERE marketplace_id = ? AND ${things.sql}
        GROUP BY entity_type, entity_id, f`,
      [marketplaceId, ...things.params],
    );
    for (const r of res as RowDataPacket[]) {
      out.set(timelineKey(String(r['entity_type']), String(r['entity_id']), String(r['f'])), Number(r['n']));
    }
    return out;
  },

  /** Every change of one thing and kind, newest first — "View older changes". */
  async groupRows(
    dbName: string, marketplaceId: string, entityType: string, entityId: string, field: string, limit = 200,
  ): Promise<ChangeEventRow[]> {
    const pool = getTenantPool(dbName);
    const fields = field === 'created' || field === 'state' ? ['created', 'state'] : [field];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM change_events
        WHERE marketplace_id = ? AND entity_type = ? AND entity_id = ? AND field IN (${marks(fields.length)})
        ORDER BY created_at DESC, id DESC
        LIMIT ?`,
      [marketplaceId, entityType, entityId, ...fields, limit],
    );
    return (rows as RowDataPacket[]).map(mapRow);
  },

  async list(dbName: string, q: HistoryListQuery): Promise<{ rows: ChangeEventRow[]; hasMore: boolean }> {
    const pool = getTenantPool(dbName);
    const { where, params } = filtersFor(q);
    const offset = Math.max(0, (q.page - 1) * q.pageSize);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM change_events
        WHERE ${where.join(' AND ')}
        ORDER BY created_at ${orderSql(q.order)}, id ${orderSql(q.order)}
        LIMIT ? OFFSET ?`,
      [...params, q.pageSize + 1, offset],
    );
    const mapped = (rows as RowDataPacket[]).map(mapRow);
    return { rows: mapped.slice(0, q.pageSize), hasMore: mapped.length > q.pageSize };
  },

  async getById(dbName: string, id: number): Promise<ChangeEventRow | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM change_events WHERE id = ? LIMIT 1', [id]);
    const r = (rows as RowDataPacket[])[0];
    return r ? mapRow(r) : null;
  },

  /**
   * For each (entity, field) on a page, the id of its newest change. A row can only be undone
   * while it is still the newest change to that thing — undoing an older one would quietly
   * overwrite everything that happened since.
   *
   * `created` and `state` are one timeline: pausing a keyword that Bid Bison added is a newer
   * change to the same switch that undoing the add would flip.
   */
  async latestIds(
    dbName: string,
    marketplaceId: string,
    rows: Array<Pick<ChangeEventRow, 'entity_type' | 'entity_id' | 'field'>>,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const things = thingsFilter(rows);
    if (!things) return out;
    const pool = getTenantPool(dbName);
    const [res] = await pool.query<RowDataPacket[]>(
      `SELECT entity_type, entity_id,
              CASE WHEN field IN ('created','state') THEN 'state' ELSE field END AS f,
              MAX(id) AS latest
         FROM change_events
        WHERE marketplace_id = ? AND ${things.sql}
        GROUP BY entity_type, entity_id, f`,
      [marketplaceId, ...things.params],
    );
    for (const r of res as RowDataPacket[]) {
      out.set(timelineKey(String(r['entity_type']), String(r['entity_id']), String(r['f'])), Number(r['latest']));
    }
    return out;
  },

  async markUndone(dbName: string, id: number, undoneById: number | null): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE change_events SET status = 'undone', undone_by_id = ?, undone_at = UNIX_TIMESTAMP()
        WHERE id = ? AND status = 'done'`,
      [undoneById, id],
    );
  },

  /** Names for rules referenced on a page, so a row can say which rule did it. */
  async ruleNames(dbName: string, ids: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    const uniq = [...new Set(ids.filter((n) => Number.isFinite(n) && n > 0))];
    if (!uniq.length) return out;
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name FROM master_rule_data WHERE id IN (${marks(uniq.length)})`,
      uniq,
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) if (r['name']) out.set(Number(r['id']), noEmDash(String(r['name'])));
    return out;
  },

  /** Campaign names for rows written without one (manual edits record ids only). */
  async campaignNames(dbName: string, marketplaceId: string, ids: string[]): Promise<Map<string, string>> {
    const snaps = await this.campaigns(dbName, marketplaceId, ids);
    const out = new Map<string, string>();
    for (const [id, s] of snaps) if (s.name) out.set(id, s.name);
    return out;
  },

  // ─── "before" snapshots ────────────────────────────────────────────────────

  async targets(dbName: string, marketplaceId: string, ids: string[]): Promise<Map<string, TargetSnapshot>> {
    const out = new Map<string, TargetSnapshot>();
    const uniq = [...new Set(ids.filter(Boolean).map(String))];
    if (!uniq.length) return out;
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, keyword, targeting, match_type, targeting_type, keyword_bid, ad_keyword_status,
              campaign_id, campaign_name, ad_group_id, ad_group_name, campaign_type, updated_at
         FROM all_targeting_list
        WHERE marketplace_id = ? AND keyword_id IN (${marks(uniq.length)})
        ORDER BY updated_at ASC`,
      [marketplaceId, ...uniq],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    // Ascending, so the most recently synced row for an id is the one that stays.
    for (const r of rows as RowDataPacket[]) {
      const matchType = str(r['match_type']);
      const isTarget = /TARGETING_EXPRESSION/i.test(`${matchType ?? ''} ${r['targeting_type'] ?? ''}`);
      out.set(String(r['keyword_id']), {
        label: str(r['keyword']) ?? str(r['targeting']),
        match_type: matchType,
        bid: num(r['keyword_bid']),
        state: str(r['ad_keyword_status'])?.toUpperCase() ?? null,
        campaign_id: str(r['campaign_id']),
        campaign_name: str(r['campaign_name']),
        ad_group_id: str(r['ad_group_id']),
        ad_group_name: str(r['ad_group_name']),
        ad_type: str(r['campaign_type']),
        is_target: isTarget,
        synced_at: toSeconds(r['updated_at']),
      });
    }
    return out;
  },

  async campaigns(dbName: string, marketplaceId: string, ids: string[]): Promise<Map<string, CampaignSnapshot>> {
    const out = new Map<string, CampaignSnapshot>();
    const uniq = [...new Set(ids.filter(Boolean).map(String))];
    if (!uniq.length) return out;
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, ad_type, state, budget_amount, updated_at
         FROM all_campaign_list
        WHERE marketplace_id = ? AND campaign_id IN (${marks(uniq.length)})
        ORDER BY updated_at ASC`,
      [marketplaceId, ...uniq],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['campaign_id']), {
        name: str(r['campaign_name']),
        ad_type: str(r['ad_type']),
        state: str(r['state'])?.toUpperCase() ?? null,
        budget: num(r['budget_amount']),
        synced_at: toSeconds(r['updated_at']),
      });
    }
    return out;
  },

  async adGroup(dbName: string, marketplaceId: string, adGroupId: string): Promise<{
    name: string | null; state: string | null; default_bid: number | null; ad_type: string | null;
  } | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT ad_group_name, ad_group_state, default_bid, advertising_type
         FROM advertising_campaign_ad_groups
        WHERE marketplace_id = ? AND ad_group_id = ?
        ORDER BY updated_at DESC LIMIT 1`,
      [marketplaceId, adGroupId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const r = (rows as RowDataPacket[])[0];
    if (!r) return null;
    return {
      name: str(r['ad_group_name']),
      state: str(r['ad_group_state'])?.toUpperCase() ?? null,
      default_bid: num(r['default_bid']),
      ad_type: str(r['advertising_type']),
    };
  },

  async portfolio(dbName: string, marketplaceId: string, portfolioId: string): Promise<{
    name: string | null; budget: number | null;
  } | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT name, amount FROM campaign_portfolios
        WHERE marketplace_id = ? AND portfolio_id = ?
        ORDER BY updated_at DESC LIMIT 1`,
      [marketplaceId, portfolioId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const r = (rows as RowDataPacket[])[0];
    return r ? { name: str(r['name']), budget: num(r['amount']) } : null;
  },

  /**
   * The very first value this thing had that we know of, for "put it back how it was at the
   * start". Two sources, and the older one wins:
   *   - the earliest History row for it (its `old_value`);
   *   - `automation_baseline`, written before History existed, the first time automation
   *     touched it.
   */
  async firstValue(
    dbName: string,
    marketplaceId: string,
    entityType: string,
    entityId: string,
    field: 'bid' | 'budget',
  ): Promise<{ value: string; at: number } | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT old_value, created_at FROM change_events
        WHERE marketplace_id = ? AND entity_type = ? AND entity_id = ? AND field = ? AND old_value IS NOT NULL
        ORDER BY created_at ASC, id ASC LIMIT 1`,
      [marketplaceId, entityType, entityId, field],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const fromHistory = (rows as RowDataPacket[])[0];
    let best: { value: string; at: number } | null = fromHistory
      ? { value: String(fromHistory['old_value']), at: Number(fromHistory['created_at']) }
      : null;

    const baseType = field === 'budget'
      ? (entityType === 'portfolio' ? 'portfolio_budget' : 'campaign_budget')
      : entityType;
    const col = field === 'budget' ? 'original_budget' : 'original_bid';
    const [base] = await pool.query<RowDataPacket[]>(
      `SELECT ${col} AS v, first_seen_at FROM automation_baseline
        WHERE marketplace_id = ? AND entity_type = ? AND entity_id = ? AND ${col} IS NOT NULL LIMIT 1`,
      [marketplaceId, baseType, entityId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const b = (base as RowDataPacket[])[0];
    if (b && b['v'] != null) {
      const at = toSeconds(b['first_seen_at']) ?? 0;
      if (!best || at < best.at) best = { value: String(Math.round(Number(b['v']) * 100) / 100), at };
    }
    return best;
  },

  /** The local row id ("k-12" / "t-7") Manage negatives uses for a negative's Amazon id. */
  async negativeRowId(
    dbName: string,
    marketplaceId: string,
    entityType: 'negative_keyword' | 'negative_target',
    amazonId: string,
  ): Promise<string | null> {
    const pool = getTenantPool(dbName);
    const [table, col, prefix] = entityType === 'negative_keyword'
      ? ['advertising_negative_keywords', 'keyword_id', 'k']
      : ['advertising_negative_product_targeting', 'target_id', 't'];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id FROM ${table} WHERE marketplace_id = ? AND ${col} = ? AND deleted_at IS NULL LIMIT 1`,
      [marketplaceId, amazonId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    const r = (rows as RowDataPacket[])[0];
    return r ? `${prefix}-${r['id']}` : null;
  },
};

/** Key for one switch/value timeline of one thing. See `latestIds`. */
export function timelineKey(entityType: string, entityId: string, field: string): string {
  const f = field === 'created' ? 'state' : field;
  return `${entityType}|${entityId}|${f}`;
}

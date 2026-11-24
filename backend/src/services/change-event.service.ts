/**
 * change-event.service.ts
 *
 * The one writer for `change_events` — the History page's record of every change made to a
 * seller's ads, by them or by us. See the table's own comment for what a row means.
 *
 * Callers hand over changes Amazon ACCEPTED, and nothing else. Recording is best-effort and
 * never throws: a change that went through on Amazon must not be reported as failed because
 * its history row could not be written. A failure is logged loudly instead.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';

export type ChangeAdType = 'SP' | 'SB' | 'SD';
export type ChangeEntityType =
  | 'keyword' | 'target' | 'negative_keyword' | 'negative_target'
  | 'campaign' | 'ad_group' | 'portfolio' | 'product_ad' | 'schedule' | 'strategy'
  /** A Rule Book rule (so far only `campaign_removed`: one strategy per lever). */
  | 'rule';
export type ChangeField = 'bid' | 'budget' | 'state' | 'created' | 'removed' | 'schedule' | 'strategy' | 'name'
  /** A campaign taken out of an AI strategy or Rule Book bid rule so one owner alone sets its bids (not undoable). */
  | 'campaign_removed'
  | 'placement_top' | 'placement_rest' | 'placement_product'
  /** SP "Adjust reach on and off Amazon": 'increase' / 'limit'. */
  | 'reach';
/**
 * `outside`: found on Amazon, not made by Bid Bison (the Amazon console or another tool);
 * written by services/outside-change.service.ts.
 */
export type ChangeSource = 'you' | 'rule' | 'autopilot' | 'stock_guard' | 'harvest' | 'dayparting' | 'max_bid' | 'old_record' | 'bmate' | 'outside';

/**
 * Who is behind a change made through the app's own services. B Mate runs the same service
 * methods the pages use, and those write source 'you', so a B Mate change looked like the
 * seller's own edit. Inside `withChangeSource` every 'you' row is written as `bmate`, with
 * the B Mate action id (main-DB `bmate_actions`, admin-only) as source_id. The admin's
 * identity stays in that table; the seller's History only says "Bid Bison team".
 */
const sourceStore = new AsyncLocalStorage<{ source: 'bmate'; sourceId: number }>();

export function withChangeSource<T>(ctx: { source: 'bmate'; sourceId: number }, fn: () => Promise<T>): Promise<T> {
  return sourceStore.run(ctx, fn);
}

/** The row as it should be written in the current context. Pure apart from the store, for the tests. */
export function attributed(e: ChangeEventInput): ChangeEventInput {
  const ctx = sourceStore.getStore();
  if (!ctx || e.source !== 'you') return e;
  return { ...e, source: ctx.source, source_id: ctx.sourceId, source_name: 'B Mate' };
}

export interface ChangeEventInput {
  marketplace_id: string;
  ad_type?: ChangeAdType | null;
  entity_type: ChangeEntityType;
  entity_id?: string | null;
  entity_label?: string | null;
  match_type?: string | null;
  campaign_id?: string | null;
  campaign_name?: string | null;
  ad_group_id?: string | null;
  ad_group_name?: string | null;
  field: ChangeField;
  old_value?: string | number | null;
  new_value?: string | number | null;
  source: ChangeSource;
  source_id?: number | null;
  source_name?: string | null;
  undo_of_id?: number | null;
  /** Unix seconds. Defaults to now. */
  created_at?: number;
}

const COLUMNS = [
  'marketplace_id', 'ad_type', 'entity_type', 'entity_id', 'entity_label', 'match_type',
  'campaign_id', 'campaign_name', 'ad_group_id', 'ad_group_name',
  'field', 'old_value', 'new_value', 'source', 'source_id', 'source_name',
  'status', 'undo_of_id', 'created_at',
] as const;

/** Rows per INSERT. Keeps one statement well under max_allowed_packet. */
const INSERT_CHUNK = 500;

/**
 * Every ad-type spelling this codebase uses — `SPONSORED_BRANDS`, `sb`, `SB`, `sponsoredBrands`
 * — folded to the three the History page knows. Unknown or empty is Sponsored Products,
 * which is what every pre-SB/SD row in the older tables is.
 */
export function adTypeOf(raw: string | null | undefined): ChangeAdType {
  const s = String(raw ?? '').toUpperCase();
  if (s.includes('BRAND') || s === 'SB') return 'SB';
  if (s.includes('DISPLAY') || s === 'SD') return 'SD';
  return 'SP';
}

/** Numbers are stored rounded to the cent, as text, so "0.5" and "0.50" compare equal. */
export function valueText(v: string | number | null | undefined): string | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 100) / 100) : null;
  return String(v).slice(0, 255);
}

const clip = (v: string | null | undefined, n: number): string | null =>
  v == null || v === '' ? null : String(v).slice(0, n);

/** True when a change actually changed something. A bid "changed" from 0.5 to 0.50 did not. */
function isRealChange(e: ChangeEventInput): boolean {
  if (e.field === 'created' || e.field === 'removed' || e.field === 'schedule') return true;
  const o = valueText(e.old_value);
  const n = valueText(e.new_value);
  if (n == null) return false;
  if (o == null) return true;
  return o.toUpperCase() !== n.toUpperCase();
}

export const changeEventService = {
  /**
   * Writes changes to the History. Returns the id of the first row written (rows from one
   * call get consecutive ids), or null when nothing was written.
   */
  async record(target: Pool | string, events: ChangeEventInput[]): Promise<number | null> {
    const rows = events.filter(isRealChange).map(attributed);
    if (!rows.length) return null;
    const pool = typeof target === 'string' ? getTenantPool(target) : target;
    const now = Math.floor(Date.now() / 1000);
    let firstId: number | null = null;

    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
      const chunk = rows.slice(i, i + INSERT_CHUNK);
      const params: unknown[] = [];
      for (const e of chunk) {
        params.push(
          e.marketplace_id, e.ad_type ?? null, e.entity_type, clip(e.entity_id, 64),
          clip(e.entity_label, 255), clip(e.match_type, 50),
          clip(e.campaign_id, 50), clip(e.campaign_name, 255),
          clip(e.ad_group_id, 50), clip(e.ad_group_name, 255),
          e.field, valueText(e.old_value), valueText(e.new_value),
          e.source, e.source_id ?? null, clip(e.source_name, 255),
          'done', e.undo_of_id ?? null, e.created_at ?? now,
        );
      }
      const placeholders = chunk.map(() => `(${COLUMNS.map(() => '?').join(',')})`).join(',');
      try {
        const [res] = await pool.query(
          `INSERT INTO change_events (${COLUMNS.join(',')}) VALUES ${placeholders}`,
          params,
        );
        const insertId = Number((res as { insertId?: number }).insertId ?? 0);
        if (firstId == null && insertId) firstId = insertId;
      } catch (err) {
        logger.error(
          `change-events: could not record ${chunk.length} change(s) for ${chunk[0]?.marketplace_id}, `
          + `they happened on Amazon but will be missing from History: ${(err as Error).message}`,
        );
      }
    }
    return firstId;
  },

  /** Same as `record`, fired without waiting — for request paths that must not slow down. */
  recordInBackground(target: Pool | string, events: ChangeEventInput[]): void {
    void this.record(target, events).catch(() => null);
  },
};

/**
 * Pulls the ids Amazon accepted out of a bulk-update response. Every bulk method in the
 * client returns per-item `{ code, keywordId | targetId | campaignId | adGroupId | adId }`.
 * `normalizeUpdateResponse` puts most ids in `campaignId`, so every id field is read.
 */
export function acceptedIds(resp: unknown): Set<string> {
  const ok = new Set<string>();
  if (!Array.isArray(resp)) return ok;
  for (const r of resp as Array<Record<string, unknown>>) {
    if (String(r?.['code'] ?? '').toUpperCase() !== 'SUCCESS') continue;
    // Every id field is taken, not the first one found: the client coalesces the entity id
    // into `campaignId` for some shapes and keeps it in its own field for others. Amazon ids
    // are unique across entity kinds, so a campaign id in the set never matches a keyword.
    for (const k of ['keywordId', 'targetId', 'campaignId', 'adGroupId', 'adId', 'portfolioId']) {
      const id = r[k];
      if (id != null && id !== '') ok.add(String(id));
    }
  }
  return ok;
}

/**
 * Copies the automation log (`adv_applied_rule_logs`, which is purged after sixty days) into
 * History, so the page does not start empty on the day it ships.
 *
 * INCREMENTAL, not once-ever. Until this code is deployed everywhere, automation keeps
 * writing to the old log only; a once-ever copy (as this used to be) froze History at the
 * moment of the first copy and silently lost every change made between then and the deploy.
 * Each run now copies only log rows newer than the newest copied row, and never at or past
 * the first change recorded live (a row with an entity id) — from that point the live writer
 * owns History, and copying the same change from the old log would show it twice.
 *
 * Copied rows carry the Amazon id wherever the log has it reliably — the keyword or target of
 * a bid or on/off change, the campaign of a budget or on/off change — so a change Bid Bison
 * made can be undone like any other (Undo still re-checks the live value first). Rows with no
 * reliable id stay look-only: harvested keywords and negatives (the log never stored the new
 * item's Amazon id) and stock-guard pauses (Bid Bison reverses those itself).
 *
 * Runs on every boot as part of the tenant backfill; the NOT EXISTS guard makes every run
 * after the first a single indexed lookup.
 */
/**
 * The Amazon id of the thing a log row changed, where the log has it reliably; NULL otherwise
 * (which keeps that History row look-only). See backfillChangeEventsFromLogs.
 */
const LOG_ENTITY_ID_SQL = `(CASE
  WHEN l.rule_type = 'search_term' THEN NULL
  WHEN l.asin IS NOT NULL AND l.asin <> '' THEN NULL
  WHEN l.new_budget IS NOT NULL THEN NULLIF(l.campaign_id, '')
  WHEN l.keyword_id IS NOT NULL AND l.keyword_id <> '' THEN l.keyword_id
  WHEN l.target_id IS NOT NULL AND l.target_id <> '' THEN l.target_id
  WHEN l.display_change_text LIKE 'Pause%' OR l.display_change_text LIKE 'Re-enable%' OR l.display_change_text LIKE 'Enable%'
    THEN NULLIF(l.campaign_id, '')
  ELSE NULL
END)`;

/**
 * Gives rows imported before the import carried ids (all of them were look-only) their Amazon
 * id, so the changes Bid Bison made can be undone.
 *
 *  - Campaign budget / on-off rows already hold their campaign id: copied straight across,
 *    which also covers rows older than the log's sixty-day retention.
 *  - Keyword / target rows are matched back to the log row they were copied from, on every
 *    value the import wrote (when, where, what, from, to). Rows whose log row has since been
 *    purged cannot be matched and stay look-only.
 *
 * Idempotent: only touches imported rows still missing an id.
 */
export async function upgradeImportedChangeEvents(
  conn: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
): Promise<void> {
  await conn.query(
    `UPDATE change_events
        SET entity_id = campaign_id
      WHERE imported = 1 AND entity_id IS NULL AND entity_type = 'campaign' AND field IN ('budget', 'state')
        AND source IN ('rule', 'you') AND campaign_id IS NOT NULL AND campaign_id <> ''`,
  );

  await conn.query(
    `UPDATE change_events ce
       JOIN (
         SELECT l.marketplace_id, COALESCE(NULLIF(l.keyword_id, ''), NULLIF(l.target_id, '')) AS eid,
                l.campaign_id, l.ad_group_id,
                LEFT(COALESCE(NULLIF(l.keyword_text,''), NULLIF(l.target_text,''), l.campaign_name), 255) AS label,
                CASE WHEN l.new_bid IS NOT NULL THEN 'bid' ELSE 'state' END AS field,
                CASE WHEN l.new_bid IS NOT NULL THEN ROUND(l.old_bid, 2)
                     WHEN l.display_change_text LIKE 'Pause%' THEN 'ENABLED' ELSE 'PAUSED' END AS old_value,
                CASE WHEN l.new_bid IS NOT NULL THEN ROUND(l.new_bid, 2)
                     WHEN l.display_change_text LIKE 'Pause%' THEN 'PAUSED' ELSE 'ENABLED' END AS new_value,
                CASE
                  WHEN l.created_at BETWEEN 1000000000000 AND 9999999999999 THEN FLOOR(l.created_at / 1000)
                  WHEN l.created_at BETWEEN 1000000000 AND 9999999999 THEN l.created_at
                  ELSE UNIX_TIMESTAMP(l.date)
                END AS created_at
           FROM adv_applied_rule_logs l
          WHERE l.status = 'success' AND l.rule_type <> 'search_term'
            AND (l.asin IS NULL OR l.asin = '') AND l.new_budget IS NULL
            AND ((l.keyword_id IS NOT NULL AND l.keyword_id <> '') OR (l.target_id IS NOT NULL AND l.target_id <> ''))
       ) x
         ON  ce.marketplace_id = x.marketplace_id
         AND ce.created_at     = x.created_at
         AND ce.field          = x.field
         AND ce.campaign_id   <=> x.campaign_id
         AND ce.ad_group_id   <=> x.ad_group_id
         AND ce.entity_label  <=> x.label
         AND ce.old_value      = x.old_value
         AND ce.new_value      = x.new_value
        SET ce.entity_id = x.eid
      WHERE ce.imported = 1 AND ce.entity_id IS NULL AND ce.entity_type IN ('keyword', 'target')
        AND ce.source IN ('rule', 'you')`,
  );
}

export async function backfillChangeEventsFromLogs(
  conn: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
): Promise<void> {
  // Rows imported before the `imported` flag existed: they are exactly the ones with no id
  // that predate the first change recorded live (the live writer did not exist before then).
  const [firstLive] = await conn.query(
    `SELECT MIN(created_at) AS t FROM change_events
      WHERE imported = 0 AND entity_id IS NOT NULL AND undo_of_id IS NULL`,
  ) as [Array<{ t: number | string | null }>];
  const legacyCutoff = firstLive?.[0]?.t != null ? Number(firstLive[0].t) : null;
  await conn.query(
    `UPDATE change_events SET imported = 1
      WHERE imported = 0 AND entity_id IS NULL AND undo_of_id IS NULL${legacyCutoff != null ? ' AND created_at < ?' : ''}`,
    legacyCutoff != null ? [legacyCutoff] : [],
  );

  const [bounds] = await conn.query(
    `SELECT (SELECT MAX(created_at) FROM change_events WHERE imported = 1) AS copied_up_to,
            (SELECT MIN(created_at) FROM change_events WHERE imported = 0 AND undo_of_id IS NULL) AS live_from`,
  ) as [Array<{ copied_up_to: number | string | null; live_from: number | string | null }>];
  const copiedUpTo = bounds?.[0]?.copied_up_to != null ? Number(bounds[0].copied_up_to) : null;
  const liveFrom   = bounds?.[0]?.live_from    != null ? Number(bounds[0].live_from)    : null;
  // Everything before the live writer took over is already copied.
  if (copiedUpTo != null && liveFrom != null && copiedUpTo >= liveFrom) return;

  const windowSql =
    (copiedUpTo != null ? ' AND x.created_at > ?' : '') +
    (liveFrom   != null ? ' AND x.created_at < ?' : '');
  const windowParams = [
    ...(copiedUpTo != null ? [copiedUpTo] : []),
    ...(liveFrom   != null ? [liveFrom]   : []),
  ];

  await conn.query(
    `INSERT INTO change_events
       (marketplace_id, ad_type, entity_type, entity_id, entity_label, match_type,
        campaign_id, campaign_name, ad_group_id, ad_group_name,
        field, old_value, new_value, source, source_id, status, created_at, imported)
     SELECT x.*, 1 FROM (
       SELECT
         l.marketplace_id,
         CASE WHEN UPPER(COALESCE(l.advertising_type,'')) LIKE '%BRAND%' THEN 'SB'
              WHEN UPPER(COALESCE(l.advertising_type,'')) LIKE '%DISPLAY%' THEN 'SD' ELSE 'SP' END AS ad_type,
         CASE
           WHEN l.rule_type = 'search_term' AND (l.display_change_text LIKE 'Negate%' OR l.display_change_text LIKE 'Manual: negate%')
             THEN 'negative_keyword'
           WHEN l.rule_type = 'search_term' THEN 'keyword'
           WHEN l.asin IS NOT NULL AND l.asin <> '' THEN 'product_ad'
           WHEN l.new_budget IS NOT NULL THEN 'campaign'
           WHEN l.keyword_id IS NOT NULL AND l.keyword_id <> ''
             THEN CASE WHEN UPPER(COALESCE(l.match_type,'')) LIKE 'TARGETING_EXPRESSION%' THEN 'target' ELSE 'keyword' END
           WHEN l.target_id IS NOT NULL AND l.target_id <> '' THEN 'target'
           ELSE 'campaign'
         END AS entity_type,
         ${LOG_ENTITY_ID_SQL} AS entity_id,
         LEFT(COALESCE(NULLIF(l.keyword_text,''), NULLIF(l.target_text,''), NULLIF(l.asin,''), l.campaign_name), 255) AS entity_label,
         l.match_type, l.campaign_id, LEFT(l.campaign_name, 255), l.ad_group_id, LEFT(l.ad_group_name, 255),
         CASE
           WHEN l.rule_type = 'search_term' THEN 'created'
           WHEN l.new_budget IS NOT NULL THEN 'budget'
           WHEN l.new_bid IS NOT NULL AND (l.asin IS NULL OR l.asin = '') THEN 'bid'
           WHEN l.display_change_text LIKE 'Pause%' OR l.display_change_text LIKE 'Re-enable%'
             OR l.display_change_text LIKE 'Enable%' THEN 'state'
           ELSE NULL
         END AS field,
         CASE WHEN l.rule_type = 'search_term' THEN NULL
              WHEN l.new_budget IS NOT NULL THEN ROUND(l.old_budget, 2)
              WHEN l.new_bid IS NOT NULL THEN ROUND(l.old_bid, 2)
              WHEN l.display_change_text LIKE 'Pause%' THEN 'ENABLED' ELSE 'PAUSED' END AS old_value,
         CASE WHEN l.rule_type = 'search_term' THEN NULL
              WHEN l.new_budget IS NOT NULL THEN ROUND(l.new_budget, 2)
              WHEN l.new_bid IS NOT NULL THEN ROUND(l.new_bid, 2)
              WHEN l.display_change_text LIKE 'Pause%' THEN 'PAUSED' ELSE 'ENABLED' END AS new_value,
         CASE
           WHEN l.remark = 'manual' THEN 'you'
           WHEN l.rule_type = 'search_term' THEN 'harvest'
           WHEN l.asin IS NOT NULL AND l.asin <> '' THEN 'stock_guard'
           ELSE 'rule'
         END AS source,
         NULLIF(COALESCE(NULLIF(l.master_rule_id, 0), l.rule_id), 0) AS source_id,
         'done' AS status,
         CASE
           WHEN l.created_at BETWEEN 1000000000000 AND 9999999999999 THEN FLOOR(l.created_at / 1000)
           WHEN l.created_at BETWEEN 1000000000 AND 9999999999 THEN l.created_at
           ELSE UNIX_TIMESTAMP(l.date)
         END AS created_at
       FROM adv_applied_rule_logs l
       WHERE l.status = 'success' AND l.marketplace_id IS NOT NULL AND l.marketplace_id <> ''
     ) x
     WHERE x.field IS NOT NULL AND x.created_at IS NOT NULL${windowSql}`,
    windowParams,
  );

  // Rows imported before the import carried ids get theirs now.
  await upgradeImportedChangeEvents(conn);
}

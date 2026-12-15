/**
 * negative-origin.util.ts — who added a negative on the Manage negatives page, and why.
 *
 * The negative tables are filled by negative-sync from Amazon, which says nothing about who
 * created a negative. Bid Bison's own record of it is History (`change_events`, field
 * `created`, entity `negative_keyword` / `negative_target`, entity_id = Amazon's id); the
 * numbers that made a harvest rule block a term sit in its "Negate ..." row of
 * `adv_applied_rule_logs` (negateLogSql). A negative with no History row was made in the
 * Amazon console, by another tool, or before Bid Bison kept History.
 *
 * Autopilot works through ordinary rules, so its rows are stored as source `rule` / `harvest`
 * and told apart by whether Autopilot owns the rule (autopilotRepository.listOwnMasterIds),
 * exactly as the History page does. Pure, for the tests.
 */

import { addDays, ymd } from './time.util.js';
import { movedTermBlockSql } from './harvest-log.util.js';

/** The "Added by" filter of the page. `autopilot_review` = Autopilot's one- and two-word blocks. */
export type NegativeAddedBy = 'autopilot' | 'autopilot_review' | 'rule' | 'you' | 'team' | 'unknown';

const ADDED_BY: readonly NegativeAddedBy[] = ['autopilot', 'autopilot_review', 'rule', 'you', 'team', 'unknown'];

/** The filter value from the query string; null (no filter) for anything else. */
export function parseAddedBy(v: unknown): NegativeAddedBy | null {
  const s = String(v ?? '').trim().toLowerCase();
  return (ADDED_BY as readonly string[]).includes(s) ? (s as NegativeAddedBy) : null;
}

/** The harvest rule judges search terms on the 30 days ending the day before it runs. */
export const HARVEST_LOOKBACK_DAYS = 30;

/** A term of at most this many words that Autopilot blocked is flagged "Review". */
export const REVIEW_MAX_WORDS = 2;

/** True for a short head term ("pokemon", "pokemon cards"): broad enough to cost real sales. */
export function isReviewTerm(text: unknown): boolean {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= REVIEW_MAX_WORDS;
}

/** SQL twin of isReviewTerm for `expr` (a keyword's text). */
export function reviewTermSql(expr: string): string {
  return `(CHAR_LENGTH(TRIM(${expr})) - CHAR_LENGTH(REPLACE(TRIM(${expr}), ' ', '')) <= ${REVIEW_MAX_WORDS - 1})`;
}

const marks = (n: number): string => Array(n).fill('?').join(',');

/** SQL (on change_events alias `ce`) that is true for a row Autopilot made. */
function autopilotSql(owned: number[]): { sql: string; params: unknown[] } {
  return owned.length
    ? { sql: `(ce.source = 'autopilot' OR (ce.source IN ('rule','harvest') AND ce.source_id IN (${marks(owned.length)})))`, params: [...owned] }
    : { sql: `ce.source = 'autopilot'`, params: [] };
}

/**
 * SQL that is true when the negative (`entityType`: SQL giving 'negative_keyword' /
 * 'negative_target'; `amazonId`: SQL giving its Amazon id) was added by `filter`. `isKeyword`
 * and `value` are the row's SQL for "is a keyword" and its text (for the Review filter).
 * Uses change_events' (entity_type, entity_id, field) index: one lookup per negative.
 */
export function addedBySql(
  filter: NegativeAddedBy,
  cols: { entityType: string; amazonId: string; isKeyword: string; value: string },
  marketplaceId: string,
  owned: number[],
): { sql: string; params: unknown[] } {
  const exists = (cond: { sql: string; params: unknown[] }, not = false) => ({
    sql: `${not ? 'NOT ' : ''}EXISTS (SELECT 1 FROM change_events ce
      WHERE ce.entity_type = ${cols.entityType} AND ce.entity_id = ${cols.amazonId}
        AND ce.field = 'created' AND ce.marketplace_id = ? AND ${cond.sql})`,
    params: [marketplaceId, ...cond.params],
  });
  switch (filter) {
    case 'autopilot': return exists(autopilotSql(owned));
    case 'autopilot_review': {
      // A term moved to a manual campaign was selling and still runs there: not for review.
      const ap = autopilotSql(owned);
      const e = exists({ sql: `${ap.sql} AND NOT ${movedTermBlockSql('ce')}`, params: ap.params });
      return { sql: `(${cols.isKeyword} AND ${reviewTermSql(cols.value)} AND ${e.sql})`, params: e.params };
    }
    case 'rule': {
      const notOwned = owned.length ? ` AND (ce.source_id IS NULL OR ce.source_id NOT IN (${marks(owned.length)}))` : '';
      return exists({ sql: `ce.source IN ('rule','harvest')${notOwned}`, params: [...owned] });
    }
    case 'you': return exists({ sql: `ce.source = 'you'`, params: [] });
    case 'team': return exists({ sql: `ce.source = 'bmate'`, params: [] });
    case 'unknown': return exists({ sql: '1 = 1', params: [] }, true);
  }
}

/** A History row that created a negative (the columns this module reads). */
export interface NegativeCreatedEvent {
  id: number;
  entity_type: string;
  entity_id: string;
  entity_label: string | null;
  source: string;
  source_id: number | null;
  source_name: string | null;
  /** Unix seconds. */
  created_at: number;
}

/** A harvest "Negate ..." log row (adv_applied_rule_logs). `created_at` in milliseconds. */
export interface NegateLogRow {
  master_rule_id: number | null;
  rule_id: number | null;
  keyword_text: string | null;
  display_change_text: string | null;
  campaign_name: string | null;
  created_at: number;
}

/** What made a rule block the term, as the rule saw it. */
export interface NegativeTrigger {
  clicks: number | null;
  spend: number | null;
  sales: number | null;
  /** The days the rule looked at, YYYY-MM-DD. */
  from: string;
  to: string;
  /** The campaign the term spent in. */
  campaign_name: string | null;
}

export interface NegativeOrigin {
  /** History's source, `autopilot` when Autopilot owns the rule; null = no record. */
  source: string | null;
  source_name: string | null;
  /** Unix seconds the negative was added; null = no record. */
  added_at: number | null;
  trigger: NegativeTrigger | null;
  /** Selling term moved to a manual campaign and blocked here so the two do not compete. */
  moved_to: { campaign_name: string | null } | null;
  /** Autopilot blocked a one- or two-word keyword: worth a look. */
  review: boolean;
}

/** `clicks=12 spend=£5.10 sales=£0` from a Negate log line; null for a figure not found. */
export function parseNegateMetrics(text: string | null | undefined): { clicks: number | null; spend: number | null; sales: number | null } {
  const t = String(text ?? '');
  const pick = (key: string): number | null => {
    const m = new RegExp(`${key}=[^\\d\\s)-]*(-?\\d+(?:\\.\\d+)?)`).exec(t);
    return m ? Number(m[1]) : null;
  };
  return { clicks: pick('clicks'), spend: pick('spend'), sales: pick('sales') };
}

/** The days a harvest run at `atMs` judged terms on: 30 days ending the day before (UTC). */
export function harvestWindow(atMs: number): { from: string; to: string } {
  const to = addDays(ymd(new Date(atMs)), -1);
  return { from: addDays(to, -(HARVEST_LOOKBACK_DAYS - 1)), to };
}

/** How far (seconds) a run's log row can be from its History row. */
const LOG_PAIR_SECONDS = 600;

/**
 * The Negate log row behind a History row: same rule, same exact term (case folded, accents
 * kept: "pokémon" is not "pokemon"), closest in time within LOG_PAIR_SECONDS. Null when none.
 */
export function triggerFor(e: NegativeCreatedEvent, logs: NegateLogRow[]): NegativeTrigger | null {
  if (e.source_id == null) return null;
  const term = String(e.entity_label ?? '').trim().toLowerCase();
  let best: NegateLogRow | null = null;
  let bestGap = Infinity;
  for (const l of logs) {
    if (Number(l.master_rule_id) !== e.source_id && Number(l.rule_id) !== e.source_id) continue;
    if (String(l.keyword_text ?? '').trim().toLowerCase() !== term) continue;
    const gap = Math.abs(l.created_at / 1000 - e.created_at);
    if (gap <= LOG_PAIR_SECONDS && gap < bestGap) { best = l; bestGap = gap; }
  }
  if (!best) return null;
  return { ...parseNegateMetrics(best.display_change_text), ...harvestWindow(best.created_at), campaign_name: best.campaign_name };
}

/** The "Added by" of one negative from its History row (or none). */
export function originOf(
  row: { entity: string; value: string | null },
  e: NegativeCreatedEvent | undefined,
  ctx: { owned: Set<number>; ruleNames: Map<number, string>; logs: NegateLogRow[]; movedTo: Map<number, { campaign_name: string | null }> },
): NegativeOrigin {
  if (!e) return { source: null, source_name: null, added_at: null, trigger: null, moved_to: null, review: false };
  const byAutopilot = e.source === 'autopilot'
    || ((e.source === 'rule' || e.source === 'harvest') && e.source_id != null && ctx.owned.has(e.source_id));
  const movedTo = ctx.movedTo.get(e.id) ?? null;
  return {
    source: byAutopilot ? 'autopilot' : e.source,
    source_name: e.source_name ?? (e.source_id != null ? ctx.ruleNames.get(e.source_id) ?? null : null),
    added_at: Number(e.created_at) || null,
    trigger: triggerFor(e, ctx.logs),
    moved_to: movedTo,
    // A moved term was selling and still runs in its manual campaign: nothing to review.
    review: byAutopilot && !movedTo && row.entity === 'keyword' && isReviewTerm(row.value),
  };
}

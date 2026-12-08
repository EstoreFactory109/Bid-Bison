/**
 * change-day-counts.util.ts — one day of Bid Bison's automated changes (History rows),
 * counted by kind, for the Autopilot diary ("Bid Bison raised 44 bids, ...") and the AI
 * timeline ("Moved 3 selling search terms ..."). One definition, so the two never disagree.
 *
 * A blocked search term is either WASTE (it spent without selling there) or the second half of
 * a MOVE (Autopilot added the selling term to a manual campaign and blocked it in the
 * automatic one): movedTermBlockSql tells them apart. Pure; SQL built here, run by the services.
 */
import { movedIntoSql, movedTermBlockSql } from './harvest-log.util.js';
import { LOW_IMPRESSION_SOURCE_NAME } from './low-impression.util.js';

/** Automated History rows: everything Bid Bison did, not the seller. `alias` = the table alias. */
export const autoSources = (alias = ''): string =>
  `${alias ? `${alias}.` : ''}source IN ('rule','autopilot','harvest','stock_guard')`;

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One day of Bid Bison's changes, counted by kind. */
export interface DayCounts {
  /** Bids raised / lowered by AI strategies (Autopilot included): what the AI check reports. */
  up: number; down: number;
  /**
   * Bids the AI raised because the keyword gets too few impressions (low-impression raises, run
   * with the check but not in its raised count). That Mouse 3 Dec 2026: 18 check raises + 67 of
   * these were shown as "raised 85 bids" against the check's 18.
   */
  low_imp_up: number;
  /** Bids raised / lowered by Rule Book rules (not the AI check). */
  rule_up: number; rule_down: number;
  budgets: number;
  /** Keywords / product targets added, not counting the ones a move added (`moved` says those). */
  added: number;
  /** Search terms blocked as waste (not moved). */
  blocked: number;
  /** Selling search terms moved from an automatic campaign to a manual one. */
  moved: number;
  /** Paused, by what: campaigns, ad groups, keywords (incl. product targets), product ads. */
  paused: { campaigns: number; ad_groups: number; keywords: number; product_ads: number; other: number };
  resumed: number;
}

/**
 * The per-day counts as SQL select columns over change_events alias `a` (with SUM), read back
 * by dayCountsOf. Shared by the Autopilot diary and the AI timeline so both count alike.
 */
/**
 * A bid change made by an AI strategy, which is what an AI check counts: Autopilot's own rows,
 * or a rule row whose master is an AI strategy (`aiMasterIds`). Every other `rule` bid row is a
 * Rule Book rule. They used to be summed together, so the timeline said 85 raised against the
 * check's 18 (That Mouse, 3 Dec 2026).
 */
export function aiBidSql(a: string, aiMasterIds: readonly number[]): string {
  const ids = aiMasterIds.filter((n) => Number.isInteger(n) && n > 0);
  // COALESCE: a NULL source_id would make the whole test NULL, and NOT NULL drops the row from every count.
  return ids.length
    ? `(${a}.source = 'autopilot' OR (${a}.source = 'rule' AND COALESCE(${a}.source_id, 0) IN (${ids.join(',')})))`
    : `${a}.source = 'autopilot'`;
}

/** A low-impression raise (its History source_name). NULL-safe, so NOT of it is never NULL. */
export const lowImpressionSql = (a: string): string =>
  `COALESCE(${a}.source_name, '') = '${LOW_IMPRESSION_SOURCE_NAME}'`;

export function dayCountsSql(a: string, aiMasterIds: readonly number[] = []): string {
  const neg = `${a}.field = 'created' AND ${a}.entity_type LIKE 'negative%'`;
  const paused = (types: string) => `SUM(${a}.field = 'state' AND ${a}.new_value = 'PAUSED' AND ${a}.entity_type IN (${types}))`;
  const ai = aiBidSql(a, aiMasterIds);
  const low = lowImpressionSql(a);
  const rise = `${a}.field = 'bid' AND CAST(${a}.new_value AS DECIMAL(12,2)) > CAST(${a}.old_value AS DECIMAL(12,2))`;
  const fall = `${a}.field = 'bid' AND CAST(${a}.new_value AS DECIMAL(12,2)) < CAST(${a}.old_value AS DECIMAL(12,2))`;
  return `SUM(${rise} AND ${ai} AND NOT ${low}) AS up,
              SUM(${fall} AND ${ai}) AS down,
              SUM(${rise} AND ${low}) AS low_imp_up,
              SUM(${rise} AND NOT ${ai} AND NOT ${low}) AS rule_up,
              SUM(${fall} AND NOT ${ai}) AS rule_down,
              SUM(${a}.field = 'budget') AS budgets,
              SUM(${a}.field = 'created' AND ${a}.entity_type IN ('keyword','target') AND NOT ${movedIntoSql(a)}) AS added,
              MAX(CASE WHEN ${a}.field = 'created' AND ${a}.entity_type IN ('keyword','target') AND NOT ${movedIntoSql(a)} THEN ${a}.created_at END) AS added_at,
              SUM(${neg} AND NOT ${movedTermBlockSql(a)}) AS blocked,
              MAX(CASE WHEN ${neg} AND NOT ${movedTermBlockSql(a)} THEN ${a}.created_at END) AS blocked_at,
              SUM(${neg} AND ${movedTermBlockSql(a)}) AS moved,
              MAX(CASE WHEN ${neg} AND ${movedTermBlockSql(a)} THEN ${a}.created_at END) AS moved_at,
              ${paused(`'campaign'`)} AS paused_campaigns,
              ${paused(`'ad_group'`)} AS paused_ad_groups,
              ${paused(`'keyword','target'`)} AS paused_keywords,
              ${paused(`'product_ad'`)} AS paused_product_ads,
              SUM(${a}.field = 'state' AND ${a}.new_value = 'PAUSED') AS paused_all,
              SUM(${a}.field = 'state' AND ${a}.new_value = 'ENABLED') AS resumed`;
}

/** A dayCountsSql row as numbers. Pure. */
export function dayCountsOf(r: Record<string, unknown>): DayCounts {
  const n = (k: string): number => Number(r[k] ?? 0) || 0;
  const campaigns = n('paused_campaigns'), adGroups = n('paused_ad_groups'), keywords = n('paused_keywords'), productAds = n('paused_product_ads');
  return {
    up: n('up'), down: n('down'), low_imp_up: n('low_imp_up'), rule_up: n('rule_up'), rule_down: n('rule_down'), budgets: n('budgets'),
    // A move adds the keyword(s) AND blocks the term: one action, said once, as a move. Its
    // keyword rows (one per match type) are left out of `added` in the SQL (movedIntoSql).
    added: n('added'),
    blocked: n('blocked'), moved: n('moved'),
    paused: {
      campaigns, ad_groups: adGroups, keywords, product_ads: productAds,
      other: Math.max(0, n('paused_all') - campaigns - adGroups - keywords - productAds),
    },
    resumed: n('resumed'),
  };
}

/** The AI timeline's line for moved terms. Pure. */
export function movedTermsLine(n: number): string {
  return `Moved ${plural(n, 'selling search term', 'selling search terms')} from automatic campaigns to manual campaigns ` +
    `(added as ${n === 1 ? 'a keyword' : 'keywords'} there and blocked in the automatic campaign, so the two do not compete).`;
}


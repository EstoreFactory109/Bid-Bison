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

/** Automated History rows: everything Bid Bison did, not the seller. `alias` = the table alias. */
export const autoSources = (alias = ''): string =>
  `${alias ? `${alias}.` : ''}source IN ('rule','autopilot','harvest','stock_guard')`;

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One day of Bid Bison's changes, counted by kind. */
export interface DayCounts {
  up: number; down: number; budgets: number;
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
export function dayCountsSql(a: string): string {
  const neg = `${a}.field = 'created' AND ${a}.entity_type LIKE 'negative%'`;
  const paused = (types: string) => `SUM(${a}.field = 'state' AND ${a}.new_value = 'PAUSED' AND ${a}.entity_type IN (${types}))`;
  return `SUM(${a}.field = 'bid' AND CAST(${a}.new_value AS DECIMAL(12,2)) > CAST(${a}.old_value AS DECIMAL(12,2))) AS up,
              SUM(${a}.field = 'bid' AND CAST(${a}.new_value AS DECIMAL(12,2)) < CAST(${a}.old_value AS DECIMAL(12,2))) AS down,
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
    up: n('up'), down: n('down'), budgets: n('budgets'),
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


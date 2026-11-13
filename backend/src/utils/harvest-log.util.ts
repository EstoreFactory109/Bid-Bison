/**
 * harvest-log.util.ts — how a search-term row in `adv_applied_rule_logs` says whether it
 * BLOCKED a term (negative keyword / negative product target) or HARVESTED it (keyword /
 * product target).
 *
 * The log has no kind column: the writers tell the two apart by the sentence they record.
 * Automatic negations begin "Negate " (keywords and ASINs: `Negate "x"`, `Negate ASIN "x"`),
 * manual ones from the Keyword Harvesting page "Manual: negate ". Everything else is a
 * harvest. Kept to this one predicate so no two readers can both claim, or both miss, the
 * same row. Leaf module: imports nothing.
 */

/**
 * SQL that is true for a blocking row. `alias` is the table alias of adv_applied_rule_logs
 * (empty for an unaliased query). Never NULL, so `NOT (...)` is the harvest predicate.
 */
export function negateLogSql(alias = ''): string {
  const col = `COALESCE(${alias ? `${alias}.` : ''}display_change_text, '')`;
  return `(${col} LIKE 'Negate %' OR ${col} LIKE 'Manual: negate %')`;
}

/**
 * Autopilot diary kind written by a harvest run whose winning search terms sold only in
 * automatic campaigns, so nothing could be added (Amazon takes no keyword or manual product
 * target in an auto ad group).
 */
export const HARVEST_NO_DESTINATION_KIND = 'harvest_no_destination';

/** The seller-facing line for that event. No em dash: the seller reads it. */
export function noDestinationMessage(terms: number): string {
  return `${terms} search term${terms === 1 ? '' : 's'} sold well in automatic campaigns, ` +
    'but there is no manual campaign for those products to add them to.';
}

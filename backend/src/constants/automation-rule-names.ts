/**
 * The names rules that Bid Bison wrote for itself carry in the seller's rule lists.
 *
 * Harvesting rules and stock rules created by Autopilot sit in the same tables, and on the
 * same pages, as the ones a seller builds by hand. Without a mark on them the seller finds a
 * rule they do not remember writing, with thresholds they did not choose, and has no way to
 * tell whether it is theirs, a colleague's, or ours — so they either leave it alone out of
 * caution or delete it out of suspicion. The suffix answers that in the list, where the
 * question is actually asked.
 *
 * These names are also the LOOKUP KEY. Autopilot finds its own rule by name rather than by an
 * id on the settings row, because a stored id survives a tenant restore or a manual delete
 * and then silently creates a second rule doing the same job; a name mismatch is at least
 * visible on the page the seller is looking at.
 *
 * That is why every name here is a LIST. Accounts created before the suffix existed still
 * carry the old name, and a lookup that only knew the new one would decide they had no rule
 * and write a second. `upsertHarvestRule` renames a legacy row in place when it finds one, so
 * the old names drain away on their own rather than needing a migration — but nothing may
 * assume that has happened yet.
 *
 * KEEP IN SYNC with the client, which matches the same suffix to badge a row.
 */

/**
 * In a search-term rule's `move_to_negative_targeting_ids`: block a wasteful term in the
 * campaign where it wasted the money, not in every listed campaign. Autopilot uses it: a term
 * that never sells in one campaign may sell in another. KEEP IN SYNC with the Rule Book form.
 */
export const NEGATE_IN_SOURCE_CAMPAIGN = '__source__';

/** Appended to every rule this product writes on the seller's behalf. */
export const AI_RULE_SUFFIX = '(by Bid Bison AI)';

export const HARVEST_RULE_NAME = `Keyword harvesting ${AI_RULE_SUFFIX}`;
export const STOCK_RULE_NAME = `Stock guard ${AI_RULE_SUFFIX}`;

/** Current name first — it is the one new rows are written with. */
export const HARVEST_RULE_NAMES: readonly string[] = [
  HARVEST_RULE_NAME,
  'Autopilot, keyword harvesting',
];

export const STOCK_RULE_NAMES: readonly string[] = [
  STOCK_RULE_NAME,
  'Stock guard, pause ads when a product runs low',
];

/** `name IN (?, ?)` fragment plus its params, for the lookups above. */
export function nameInClause(names: readonly string[]): { sql: string; params: string[] } {
  return { sql: `name IN (${names.map(() => '?').join(', ')})`, params: [...names] };
}

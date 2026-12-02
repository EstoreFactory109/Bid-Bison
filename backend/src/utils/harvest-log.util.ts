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
 *
 * It also holds the History (change_events) twin for Autopilot's harvest: a selling term
 * MOVED from an automatic campaign to a manual one is blocked in the automatic ad group too
 * (`movedTermBlockSql`), and that block is not wasted spend.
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

/**
 * SQL for a search term's exact text: case folded, ACCENTS KEPT. MySQL's default collation is
 * accent-insensitive, so `LOWER(a) = LOWER(b)` and `GROUP BY search_term` treat "pokémon cards"
 * and "pokemon cards" as one term, while Amazon reports (and matches) them as two. That Mouse,
 * Dec 2026: a term was judged on both spellings' numbers and its History note summed both.
 * Compare and group with this; never SELECT it (mysql2 returns a binary value as a Buffer).
 */
export function exactTermSql(expr: string): string {
  return `CAST(LOWER(${expr}) AS BINARY)`;
}

/** How far apart (seconds) a move's keyword row and its block row can be: one History batch. */
export const MOVED_PAIR_SECONDS = 300;

/**
 * SQL that is true for a change_events row (alias `a`) that blocked a search term in the
 * automatic ad group it was MOVED out of: Autopilot's harvest added it as a keyword (ASIN: a
 * product target) in a manual campaign and, in the same run, blocked it as a negative where it
 * came from, so the two campaigns do not compete. Such a term was selling, so it is neither
 * "wasted spend stopped" nor "kept spending without selling".
 *
 * Told apart by the pair itself (no marker column, so rows written before this read the same):
 * a created keyword / target with the same text, the same writer (source + rule), in ANOTHER
 * campaign, within MOVED_PAIR_SECONDS. Only evaluated for blocked-term rows.
 * Known limit: a term blocked as waste in one campaign in the same run that moved it out of
 * another reads as moved.
 */
export function movedTermBlockSql(a: string): string {
  return `(${a}.entity_type IN ('negative_keyword','negative_target') AND ${a}.field = 'created' AND EXISTS (
    SELECT 1 FROM change_events mv WHERE ${movedPairSql(a, 'mv')}))`;
}

/**
 * SQL that is true for a change_events row (alias `a`) that is the keyword / product target a
 * MOVED term went into (the other side of movedTermBlockSql). A move adds one row per match
 * type (EXACT and PHRASE = two) but blocks once, so "keywords found" leaves these rows out
 * instead of subtracting the number of moves (review, Dec 2026).
 */
export function movedIntoSql(a: string): string {
  return `(${a}.field = 'created' AND ${a}.entity_type IN ('keyword','target') AND EXISTS (
    SELECT 1 FROM change_events ng
     WHERE ng.field = 'created' AND ng.entity_type IN ('negative_keyword','negative_target')
       AND ${movedPairSql('ng', a)}))`;
}

/**
 * The pairing behind movedTermBlockSql: `mv` is the keyword / product target the blocked term
 * (`a`) was moved into. Also joined directly, to name the manual campaign it went to.
 */
export function movedPairSql(a: string, mv: string): string {
  return `${mv}.marketplace_id = ${a}.marketplace_id
       AND ${mv}.created_at BETWEEN ${a}.created_at - ${MOVED_PAIR_SECONDS} AND ${a}.created_at + ${MOVED_PAIR_SECONDS}
       AND ${mv}.field = 'created'
       AND ${mv}.entity_type = (CASE ${a}.entity_type WHEN 'negative_keyword' THEN 'keyword' ELSE 'target' END)
       AND ${mv}.source = ${a}.source AND ${mv}.source_id <=> ${a}.source_id
       AND NOT (${mv}.campaign_id <=> ${a}.campaign_id)
       AND ${exactTermSql(`${mv}.entity_label`)} = ${exactTermSql(`${a}.entity_label`)}`;
}

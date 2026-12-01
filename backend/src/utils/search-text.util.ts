/**
 * Helpers for free-text searches typed by a person (admin user list, email logs).
 *
 * A search matches the whole phrase, spaces included. Separators are also ignored on
 * both sides (`squashSeparators` here; the SQL side removes the same `SEARCH_SEPARATORS`),
 * so "sleep mate" finds "Sleep-Mate" and "that mouse" finds "ThatMouse".
 */

/** Characters ignored when comparing a search with a stored value. */
export const SEARCH_SEPARATORS = [' ', '-', '_'] as const;

/** Trims and collapses runs of whitespace. Empty string when nothing is left. */
export function normaliseSearch(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim();
}

/** The term with every separator removed ("Sleep-Mate" -> "SleepMate"). */
export function squashSeparators(term: string): string {
  let out = term;
  for (const s of SEARCH_SEPARATORS) out = out.split(s).join('');
  return out;
}

/** Longest value of users.brand_names. */
export const BRAND_NAMES_MAX_LENGTH = 1000;

/**
 * The stored search copy of an account's brand names: trimmed, distinct (case-insensitive),
 * " | " joined, cut at whole names to fit the column. Null when there are none.
 */
export function joinBrandNames(names: Array<string | null | undefined>): string | null {
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (const raw of names) {
    const name = normaliseSearch(raw);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    const added = (kept.length ? 3 : 0) + name.length;
    if (length + added > BRAND_NAMES_MAX_LENGTH) break;
    seen.add(key);
    kept.push(name);
    length += added;
  }
  return kept.length ? kept.join(' | ') : null;
}

/** LIKE pattern that contains `term` anywhere, with LIKE wildcards in it escaped. */
export function likeContains(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}


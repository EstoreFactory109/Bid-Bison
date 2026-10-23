/**
 * No em or en dashes in anything a seller reads (CLAUDE.md code style).
 *
 * Code no longer writes them, but older DATA still carries them: strategy names created
 * before the presets were re-punctuated ("Reduce ACoS — Tighten the Belt · 100 campaigns")
 * and the History rows that recorded those names. Responses pass Bid Bison's own names
 * through this on the way out. A seller's own campaign and keyword names are theirs and are
 * left exactly as Amazon has them.
 */
export function noEmDash<T extends string | null | undefined>(s: T): T {
  if (typeof s !== 'string') return s;
  return s.replace(/\s*[—–]\s*/g, ' - ') as T;
}

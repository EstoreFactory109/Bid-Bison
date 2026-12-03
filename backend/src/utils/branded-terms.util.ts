/**
 * Branded vs non-branded search terms (Aakaar list #15). A term is branded when it holds one of
 * the seller's brand names as whole words (in order: "master tops jeep" for "Master Tops"), or
 * the brand written as one word or split ("mastertops", "master top" for "MasterTop"), or when it
 * is one of the seller's own ASINs
 * (a product target on their own listing). Pure, for the tests.
 */
import { isAsinTerm, wordsOf } from './ngram.util.js';

/** Brand names under 3 letters (written as one word) match too much by accident: not used alone. */
const MIN_BRAND_CHARS = 3;

/** A matcher for one seller's brands and own ASINs. */
export function brandMatcher(brands: readonly string[], ownAsins: ReadonlySet<string> = new Set()): (term: string) => boolean {
  const phrases = [...new Set(brands.map((b) => wordsOf(b).join(' ')).filter((p) => p.replace(/ /g, '').length >= MIN_BRAND_CHARS))];
  const joined = [...new Set(phrases.map((p) => p.replace(/ /g, '')))];
  const asins = new Set([...ownAsins].map((a) => a.toLowerCase()));
  return (term: string): boolean => {
    if (isAsinTerm(term)) return asins.has(term.trim().toLowerCase());
    const words = wordsOf(term);
    const spaced = ` ${words.join(' ')} `;
    if (phrases.some((p) => spaced.includes(` ${p} `))) return true;
    // The brand run together ("mastertops" for "Master Tops"), or split ("master top" for
    // "MasterTop"): any 1 to 3 neighbouring words written together equal the brand.
    for (let i = 0; i < words.length; i++) {
      let run = '';
      for (let n = 0; n < 3 && i + n < words.length; n++) {
        run += words[i + n];
        if (joined.includes(run)) return true;
      }
    }
    return false;
  };
}

/** The usable brand names out of free text: trimmed, de-duplicated (case ignored), split on commas. */
export function brandList(...sources: ReadonlyArray<string | null | undefined>): string[] {
  const out = new Map<string, string>();
  for (const s of sources) {
    for (const part of String(s ?? '').split(',')) {
      const b = part.trim();
      if (b) out.set(b.toLowerCase(), b);
    }
  }
  return [...out.values()];
}

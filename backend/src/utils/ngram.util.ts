/**
 * N-gram analysis of search terms (Aakaar list #14): which words and word pairs carry the spend
 * and the sales across every search term. A word that costs money in many terms and never
 * sells is a negative phrase candidate even when no single term spent much. Pure, for the tests.
 */

/** Short words that carry no meaning alone: left out of single words, kept inside pairs/triples. */
const STOP_WORDS = new Set([
  'a', 'an', 'and', 'the', 'for', 'of', 'to', 'in', 'on', 'with', 'by', 'at', 'or', 'from', 'is', 'it', 'as', 'my', 'your', 'de', 'la', 'le', 'et', 'und', 'der', 'die', 'das', 'y', 'el',
]);

/** One search term's totals for the period. */
export interface TermStats {
  term: string;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  impressions: number;
}

/** One word, pair or triple, summed over every term it appears in. */
export interface NgramStats {
  gram: string;
  /** Words in it: 1, 2 or 3. */
  size: number;
  /** Search terms it appears in. */
  terms: number;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  impressions: number;
}

/** Words of a search term: lower case, letters and digits of any script, ASINs left whole. */
export function wordsOf(term: string): string[] {
  return term.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The distinct n-grams of one term (a word repeated in a term counts once). */
export function ngramsOf(term: string, size: number): string[] {
  const words = wordsOf(term);
  const out = new Set<string>();
  for (let i = 0; i + size <= words.length; i++) {
    const g = words.slice(i, i + size);
    if (size === 1 && STOP_WORDS.has(g[0]!)) continue;
    // A pair or triple made only of stop words says nothing ("for the").
    if (g.every((w) => STOP_WORDS.has(w))) continue;
    out.add(g.join(' '));
  }
  return [...out];
}

/** An ASIN typed as a search term (product targeting): not words, never split. */
export function isAsinTerm(term: string): boolean {
  return /^b0[a-z0-9]{8}$/i.test(term.trim());
}

/**
 * Sums every term's figures into each of its n-grams (sizes 1 to 3 by default). A term adds to
 * a gram once, however often the gram appears in it. ASIN terms are left out (they are product
 * targets, not words).
 */
export function aggregateNgrams(rows: readonly TermStats[], sizes: readonly number[] = [1, 2, 3]): NgramStats[] {
  const map = new Map<string, NgramStats>();
  for (const r of rows) {
    if (isAsinTerm(r.term)) continue;
    for (const size of sizes) {
      for (const gram of ngramsOf(r.term, size)) {
        const key = `${size}|${gram}`;
        const s = map.get(key) ?? { gram, size, terms: 0, spend: 0, sales: 0, orders: 0, clicks: 0, impressions: 0 };
        s.terms++;
        s.spend += r.spend; s.sales += r.sales; s.orders += r.orders; s.clicks += r.clicks; s.impressions += r.impressions;
        map.set(key, s);
      }
    }
  }
  return [...map.values()];
}

/**
 * A gram worth blocking as a negative phrase: no order at all, in at least `minTerms` different
 * terms (one term alone is already covered by the search-term view), with at least `minClicks`
 * clicks and `minSpend` spent across them.
 */
export function isWastedGram(g: NgramStats, opts: { minTerms?: number; minClicks?: number; minSpend?: number } = {}): boolean {
  return g.orders === 0 && g.terms >= (opts.minTerms ?? 2) && g.clicks >= (opts.minClicks ?? 10) && g.spend >= (opts.minSpend ?? 0);
}

/**
 * The distinct search terms that contain at least one of the given grams, with their summed
 * spend and clicks. A term counts once however many of the grams it holds (the grams' own
 * spend overlaps: a term adds to each of its words). ASIN terms are left out, as in the grams.
 */
export function termsWithAnyGram(
  rows: readonly TermStats[], grams: ReadonlyArray<{ gram: string; size: number }>,
): { terms: number; spend: number; clicks: number } {
  const bySize = new Map<number, Set<string>>();
  for (const g of grams) {
    const set = bySize.get(g.size) ?? new Set<string>();
    set.add(g.gram); bySize.set(g.size, set);
  }
  let terms = 0, spend = 0, clicks = 0;
  for (const r of rows) {
    if (isAsinTerm(r.term)) continue;
    let hit = false;
    for (const [size, set] of bySize) {
      if (ngramsOf(r.term, size).some((x) => set.has(x))) { hit = true; break; }
    }
    if (hit) { terms++; spend += r.spend; clicks += r.clicks; }
  }
  return { terms, spend, clicks };
}

/**
 * Would this negative keyword block this search term? Exact: the same words in the same order.
 * Phrase: the negative's words appear one after the other inside the term (Amazon's rule).
 */
export function termMatchesNegative(term: string, negative: string, matchType: 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE'): boolean {
  const t = wordsOf(term), n = wordsOf(negative);
  if (!n.length || !t.length) return false;
  if (matchType === 'NEGATIVE_EXACT') return t.length === n.length && t.every((w, i) => w === n[i]);
  for (let i = 0; i + n.length <= t.length; i++) {
    if (n.every((w, j) => t[i + j] === w)) return true;
  }
  return false;
}

/**
 * Keyword research for a new Sponsored Products campaign (B Mate `keyword_ideas`): the rules
 * that turn thousands of candidate keywords into a short list. Code does the heavy work
 * (merge, exclude, score, cut to a shortlist); the AI only judges relevance on the shortlist
 * (services/keyword-research.service.ts). Every number shown comes from here, never from the
 * AI. Pure, for the tests.
 *
 * Sources:
 *  - Amazon's keyword recommendations for the ASINs (v4: rank and a suggested bid per match type);
 *  - the account's own search terms in ad groups that advertise these products (proof of sales);
 *  - later, Google Keyword Planner search volume (`google`), when it is connected.
 */

export type MatchType = 'EXACT' | 'PHRASE' | 'BROAD';
export const MATCH_TYPES: MatchType[] = ['EXACT', 'PHRASE', 'BROAD'];

/** Amazon: at most 10 words in a keyword. */
export const MAX_KEYWORD_WORDS = 10;
/** Kept for the AI step (and for "show more"). */
export const SHORTLIST_SIZE = 150;
/** Picks offered per product group. */
export const MAX_PICKS = 40;
/** A search term with this many clicks and no order has already been paid for and failed. */
export const WASTED_CLICKS = 15;
/** Products per group (one Amazon call each; also one ad group each). */
export const MAX_GROUP_SIZE = 50;

export interface AmazonRec { keyword: string; rank: number; bid_info: Partial<Record<MatchType, { suggested_bid: number | null }>> }
export interface SearchTermStat { term: string; clicks: number; spend: number; orders: number; sales: number }
export interface GoogleStat { volume: number | null; trend_pct: number | null }

export interface Candidate {
  keyword: string;
  key: string;
  amazon_rank: number | null;
  amazon_bids: Partial<Record<MatchType, number | null>>;
  search_term: SearchTermStat | null;
  google: GoogleStat | null;
  /** Only Google suggested it (a keyword idea): no Amazon rank, no sale here yet. */
  google_idea?: boolean;
  score: number;
}

/** Google-only ideas allowed into the shortlist, so they never crowd out Amazon's and proven ones. */
export const MAX_GOOGLE_IDEAS_IN_SHORTLIST = 40;

export type ExcludeReason = 'already_running' | 'negative' | 'not_for_buyers' | 'wasted_before' | 'asin' | 'too_long';

/** Lower case, single spaces, no punctuation at the ends. */
export function normalizeKeyword(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}'&\-. ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[-.' ]+|[-.' ]+$/g, '');
}

const STOP = new Set([
  'a', 'an', 'and', 'the', 'for', 'with', 'of', 'in', 'on', 'to', 'by', 'at', 'from', 'or', 'as', 'is', 'it', 'its', 'your', 'you', 'our',
  'fits', 'fit', 'compatible', 'any', 'all', 'premium', 'quality', 'heavy', 'duty',
  'pack', 'set', 'pcs', 'piece', 'pieces', 'count', 'ct', 'new', 'inch', 'inches', 'cm', 'mm', 'ml', 'oz', 'lb', 'lbs', 'kg', 'size', 'color', 'colour',
  'und', 'mit', 'für', 'der', 'die', 'das', 'de', 'la', 'le', 'les', 'et', 'pour', 'avec', 'con', 'para', 'el', 'y', 'per', 'il', 'di', 'e',
]);

/** The meaningful words of a title or keyword. */
export function tokens(text: string): string[] {
  return normalizeKeyword(text).split(/[\s\-.]+/).filter((t) => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));
}

/** Searches people make to read, not to buy: no place in an ad campaign. */
const NOT_FOR_BUYERS = /\b(how to|how do|what is|what are|why|review|reviews|reddit|youtube|vs|versus|meaning|definition|diy|tutorial|manual|instructions|free|near me|jobs?|wiki|pdf)\b/;

export const isAsinTerm = (k: string): boolean => /^b0[a-z0-9]{8}$/i.test(k.trim());

/** Why a candidate is left out, or null when it stays. */
export function excludeReason(c: Pick<Candidate, 'key' | 'search_term'>, existing: Set<string>, negatives: Set<string>): ExcludeReason | null {
  if (isAsinTerm(c.key)) return 'asin';
  if (c.key.split(' ').length > MAX_KEYWORD_WORDS || c.key.length > 80) return 'too_long';
  if (existing.has(c.key)) return 'already_running';
  if (negatives.has(c.key)) return 'negative';
  if (NOT_FOR_BUYERS.test(c.key)) return 'not_for_buyers';
  const st = c.search_term;
  if (st && st.orders === 0 && st.clicks >= WASTED_CLICKS) return 'wasted_before';
  return null;
}

/** One candidate per keyword from every source. */
export function mergeCandidates(
  amazon: AmazonRec[], terms: SearchTermStat[], google: Map<string, GoogleStat> = new Map(),
  ideas: Array<{ keyword: string } & GoogleStat> = [],
): Candidate[] {
  const out = new Map<string, Candidate>();
  const get = (text: string): Candidate | null => {
    const key = normalizeKeyword(text);
    if (!key) return null;
    let c = out.get(key);
    if (!c) {
      c = { keyword: key, key, amazon_rank: null, amazon_bids: {}, search_term: null, google: google.get(key) ?? null, score: 0 };
      out.set(key, c);
    }
    return c;
  };
  for (const a of amazon) {
    const c = get(a.keyword);
    if (!c) continue;
    c.amazon_rank = c.amazon_rank == null ? a.rank : Math.min(c.amazon_rank, a.rank);
    for (const m of MATCH_TYPES) {
      const b = a.bid_info?.[m]?.suggested_bid;
      if (b != null && Number.isFinite(b)) c.amazon_bids[m] = b;
    }
  }
  for (const t of terms) {
    const c = get(t.term);
    if (!c) continue;
    const prev = c.search_term;
    c.search_term = prev
      ? { term: c.key, clicks: prev.clicks + t.clicks, spend: prev.spend + t.spend, orders: prev.orders + t.orders, sales: prev.sales + t.sales }
      : { ...t, term: c.key };
  }
  for (const i of ideas) {
    const key = normalizeKeyword(i.keyword);
    if (!key) continue;
    const known = out.get(key);
    if (known) { known.google ??= { volume: i.volume, trend_pct: i.trend_pct }; continue; }
    const c = get(key)!;
    c.google = { volume: i.volume, trend_pct: i.trend_pct };
    c.google_idea = true;
  }
  return [...out.values()];
}

/**
 * Higher is better. Proven sales in this account count most, then Amazon's rank, then how
 * much the keyword is about these products (title words), then Google demand when known.
 */
export function scoreCandidate(c: Candidate, titleWords: Set<string>, amazonCount: number): number {
  let s = 0;
  const st = c.search_term;
  const words = tokens(c.key);
  const overlap = words.length ? words.filter((w) => titleWords.has(w)).length / words.length : 0;
  // One order is a hint, several are proof: 1 = 25, 2 = 35, 3 = 45, 5+ = 65 (Amazon's #1 is 40).
  // An ad group often holds several products, so a sale there may have been another one's:
  // a term that shares under half its words with these products' titles counts half.
  if (st && st.orders > 0) s += (15 + 10 * Math.min(st.orders, 5) + (st.sales > 0 && st.spend / st.sales <= 0.3 ? 5 : 0)) * (overlap >= 0.5 ? 1 : 0.5);
  else if (st && st.clicks >= 5) s -= 5;
  if (c.amazon_rank != null) s += 40 * (1 - Math.min(c.amazon_rank - 1, Math.max(amazonCount, 1)) / Math.max(amazonCount, 1));
  s += 15 * overlap;
  if (!overlap && !(st && st.orders > 0)) s -= 10;
  // A Google idea has no Amazon or sales evidence: only one clearly about these products counts.
  if (c.google_idea && overlap < 0.5) s -= 20;
  if (c.google?.volume != null && c.google.volume > 0) s += Math.min(Math.log10(c.google.volume) * 4, 20);
  if (c.google?.trend_pct != null) s += Math.max(-5, Math.min(5, c.google.trend_pct / 10));
  return Math.round(s * 10) / 10;
}

/** Excluded, scored and cut: the shortlist and what was left out (counts per reason). */
export function shortlist(
  candidates: Candidate[], titles: string[], existing: Set<string>, negatives: Set<string>, size = SHORTLIST_SIZE,
): { kept: Candidate[]; excluded: Partial<Record<ExcludeReason, number>>; total: number } {
  const titleWords = new Set(titles.flatMap(tokens));
  const amazonCount = candidates.filter((c) => c.amazon_rank != null).length;
  const excluded: Partial<Record<ExcludeReason, number>> = {};
  const kept: Candidate[] = [];
  for (const c of candidates) {
    const why = excludeReason(c, existing, negatives);
    if (why) { excluded[why] = (excluded[why] ?? 0) + 1; continue; }
    kept.push({ ...c, score: scoreCandidate(c, titleWords, amazonCount) });
  }
  kept.sort((a, b) => b.score - a.score || (a.amazon_rank ?? 1e9) - (b.amazon_rank ?? 1e9) || a.key.localeCompare(b.key));
  let ideas = 0;
  const capped = kept.filter((c) => !c.google_idea || ++ideas <= MAX_GOOGLE_IDEAS_IN_SHORTLIST);
  return { kept: capped.slice(0, size), excluded, total: candidates.length };
}

/** Without the AI: proven terms EXACT, Amazon's top PHRASE, the rest BROAD. */
export function defaultMatchType(c: Candidate): MatchType {
  if ((c.search_term?.orders ?? 0) >= 2) return 'EXACT';
  if (c.amazon_rank != null && c.amazon_rank <= 30) return 'PHRASE';
  return 'BROAD';
}

/**
 * The bid for a keyword in a match type: Amazon's suggestion for that match type, else its
 * suggestion for any match type, else what the term itself cost per click, else the account's
 * usual CPC. Held between the marketplace minimum and `maxBid` when set.
 */
export function bidFor(c: Candidate, match: MatchType, fallback: number, minBid: number, maxBid: number | null = null): number {
  const st = c.search_term;
  const ownCpc = st && st.clicks > 0 ? st.spend / st.clicks : null;
  const raw = c.amazon_bids[match] ?? MATCH_TYPES.map((m) => c.amazon_bids[m]).find((b) => b != null) ?? ownCpc ?? fallback;
  let bid = Math.max(minBid, Math.round(Number(raw) * 100) / 100);
  if (maxBid != null && maxBid > 0) bid = Math.min(bid, maxBid);
  return Math.round(bid * 100) / 100;
}

export interface KeywordPick {
  keyword: string;
  match_type: MatchType;
  suggested_bid: number;
  source: 'amazon' | 'your_search_terms' | 'both' | 'google';
  amazon_rank: number | null;
  orders: number | null;
  sales: number | null;
  google_volume: number | null;
  google_trend_pct: number | null;
  why: string;
  /** The bid is more than HIGH_BID_FACTOR x the account's usual cost per click. */
  above_usual?: boolean;
}

/** A suggested bid above this many times the account's usual CPC is pointed out. */
export const HIGH_BID_FACTOR = 3;

/** Marks picks whose bid is far above the account's usual cost per click. */
export function markHighBids(picks: KeywordPick[], usualCpc: number, factor = HIGH_BID_FACTOR): KeywordPick[] {
  return picks.map((p) => (usualCpc > 0 && p.suggested_bid > usualCpc * factor ? { ...p, above_usual: true } : p));
}

const sourceOf = (c: Candidate): KeywordPick['source'] =>
  c.search_term && c.search_term.orders > 0 ? (c.amazon_rank != null ? 'both' : 'your_search_terms')
    : c.amazon_rank == null && c.google_idea ? 'google' : 'amazon';

function plainWhy(c: Candidate): string {
  const parts: string[] = [];
  if (c.search_term && c.search_term.orders > 0) parts.push(`${c.search_term.orders} order(s) from this search in your campaigns`);
  if (c.amazon_rank != null) parts.push(`Amazon's suggestion #${c.amazon_rank}`);
  if (c.google_idea && c.amazon_rank == null && !(c.search_term && c.search_term.orders > 0)) parts.push('Idea from Google');
  if (c.google?.volume) parts.push(`about ${c.google.volume.toLocaleString('en-US')} Google searches a month`);
  if (c.google?.trend_pct != null && c.google.trend_pct >= 20) parts.push('rising on Google');
  return parts.join(', ') || 'Matches the product';
}

export function toPick(c: Candidate, match: MatchType, bid: number, why?: string): KeywordPick {
  return {
    keyword: c.keyword, match_type: match, suggested_bid: bid, source: sourceOf(c),
    amazon_rank: c.amazon_rank, orders: c.search_term?.orders ?? null, sales: c.search_term ? Math.round(c.search_term.sales * 100) / 100 : null,
    google_volume: c.google?.volume ?? null, google_trend_pct: c.google?.trend_pct ?? null, why: (why ?? '').trim() || plainWhy(c),
  };
}

export interface AiPicks { picks?: Array<{ keyword?: unknown; match_type?: unknown; reason?: unknown }>; not_relevant?: unknown[] }

/**
 * The AI's choice applied to the shortlist: only keywords that ARE on the shortlist, a valid
 * match type, each keyword once, the bid from code. Null when the AI gave nothing usable (the
 * caller then falls back to the scored order).
 */
export function applyAiPicks(kept: Candidate[], ai: AiPicks | null, bid: (c: Candidate, m: MatchType) => number, max = MAX_PICKS): { picks: KeywordPick[]; not_relevant: string[] } | null {
  if (!ai || !Array.isArray(ai.picks)) return null;
  const byKey = new Map(kept.map((c) => [c.key, c]));
  const seen = new Set<string>();
  const picks: KeywordPick[] = [];
  for (const p of ai.picks) {
    const c = byKey.get(normalizeKeyword(String(p?.keyword ?? '')));
    if (!c || seen.has(c.key)) continue;
    const m = String(p?.match_type ?? '').toUpperCase() as MatchType;
    const match = MATCH_TYPES.includes(m) ? m : defaultMatchType(c);
    seen.add(c.key);
    picks.push(toPick(c, match, bid(c, match), typeof p?.reason === 'string' ? p.reason.slice(0, 160) : undefined));
    if (picks.length >= max) break;
  }
  if (!picks.length) return null;
  const notRelevant = (Array.isArray(ai.not_relevant) ? ai.not_relevant : [])
    .map((k) => byKey.get(normalizeKeyword(String(k)))?.keyword)
    .filter((k): k is string => !!k && !seen.has(normalizeKeyword(k)));
  return { picks, not_relevant: [...new Set(notRelevant)] };
}

/** The scored order, when the AI is off or failed. */
export function fallbackPicks(kept: Candidate[], bid: (c: Candidate, m: MatchType) => number, max = MAX_PICKS): KeywordPick[] {
  return kept.slice(0, max).map((c) => {
    const m = defaultMatchType(c);
    return toPick(c, m, bid(c, m));
  });
}

export interface ProductInfo { asin: string; title: string; parent_asin?: string | null }
export interface ProductGroup { name: string; asins: string[]; titles: string[] }

/**
 * "All products" split into groups of similar products (one ad group each, at most
 * MAX_GROUP_SIZE): variations of one parent stay together, then each product joins the group
 * whose title words it shares most (Jaccard >= `minSimilarity`), else starts a new one.
 * Deterministic: products are taken in ASIN order.
 */
export function groupProducts(products: ProductInfo[], minSimilarity = 0.3, maxSize = MAX_GROUP_SIZE): ProductGroup[] {
  const byParent = new Map<string, ProductInfo[]>();
  for (const p of [...products].sort((a, b) => a.asin.localeCompare(b.asin))) {
    const k = (p.parent_asin && p.parent_asin.trim()) || p.asin;
    (byParent.get(k) ?? byParent.set(k, []).get(k)!).push(p);
  }
  type G = { members: ProductInfo[]; words: Map<string, number> };
  const groups: G[] = [];
  const setOf = (items: ProductInfo[]) => new Set(items.flatMap((x) => tokens(x.title)));
  const jaccard = (a: Set<string>, b: Set<string>) => {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    return inter / (a.size + b.size - inter);
  };
  // Biggest families first, so a large parent anchors its group.
  const families = [...byParent.values()].sort((a, b) => b.length - a.length || a[0]!.asin.localeCompare(b[0]!.asin));
  for (const fam of families) {
    for (let i = 0; i < fam.length; i += maxSize) {
      const part = fam.slice(i, i + maxSize);
      const words = setOf(part);
      let best: G | null = null;
      let bestSim = minSimilarity;
      for (const g of groups) {
        if (g.members.length + part.length > maxSize) continue;
        // Compare with the group's common words (in at least half its products).
        const common = new Set([...g.words].filter(([, n]) => n * 2 >= g.members.length).map(([w]) => w));
        const sim = jaccard(words, common);
        if (sim >= bestSim) { best = g; bestSim = sim; }
      }
      const g = best ?? (groups.push({ members: [], words: new Map() }), groups[groups.length - 1]!);
      for (const p of part) {
        g.members.push(p);
        for (const w of new Set(tokens(p.title))) g.words.set(w, (g.words.get(w) ?? 0) + 1);
      }
    }
  }
  return groups.map((g) => {
    // One product: the start of its title reads better than its three commonest words.
    if (g.members.length === 1) {
      const t = g.members[0]!.title.split(/\s+/).filter(Boolean).slice(0, 6).join(' ').replace(/[,;:\-]+$/, '');
      return { name: t || g.members[0]!.asin, asins: [g.members[0]!.asin], titles: [g.members[0]!.title] };
    }
    const name = [...g.words].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([w]) => w).join(' ') || g.members[0]!.asin;
    return { name, asins: g.members.map((m) => m.asin), titles: g.members.map((m) => m.title) };
  });
}

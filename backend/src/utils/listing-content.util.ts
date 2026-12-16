/**
 * What a seller's own listing says (title, bullets, description, backend search terms) from the
 * SP-API Listings Items API, and whether chosen search terms appear in it. Pure: the service reads,
 * this reads the answer. Probed on account 192 (Dec 2026): `attributes.bullet_point`,
 * `product_description` and `item_name` come back where set; `generic_keyword` (backend search
 * terms) only where the seller has set it; parent and offer-only listings carry none of them.
 */

type Rec = Record<string, unknown>;

export interface ListingContent {
  sku: string;
  asin: string | null;
  title: string | null;
  title_chars: number;
  bullets: string[];
  description: string | null;
  backend_terms: string | null;
  backend_bytes: number;
  brand: string | null;
  product_type: string | null;
  statuses: string[];
  issues: Array<{ severity: string; message: string }>;
}

/** The values of a Listings Items attribute for one marketplace (an attribute without a marketplace counts). */
function attr(attributes: Rec | undefined, name: string, marketplaceId: string): string[] {
  const list = attributes?.[name];
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => {
      const m = (e as Rec)?.['marketplace_id'];
      return m == null || String(m) === marketplaceId;
    })
    .map((e) => String((e as Rec)?.['value'] ?? '').trim())
    .filter(Boolean);
}

export function readListingItem(item: Rec, marketplaceId: string): ListingContent {
  const attributes = item['attributes'] as Rec | undefined;
  const summary = ((item['summaries'] as Rec[] | undefined) ?? []).find((s) => String(s?.['marketplaceId']) === marketplaceId)
    ?? ((item['summaries'] as Rec[] | undefined) ?? [])[0];
  const title = attr(attributes, 'item_name', marketplaceId)[0] ?? (summary?.['itemName'] ? String(summary['itemName']) : null);
  const backend = attr(attributes, 'generic_keyword', marketplaceId).join(' ').trim() || null;
  return {
    sku: String(item['sku'] ?? ''),
    asin: summary?.['asin'] ? String(summary['asin']) : null,
    title,
    title_chars: title ? title.length : 0,
    bullets: attr(attributes, 'bullet_point', marketplaceId),
    description: attr(attributes, 'product_description', marketplaceId)[0] ?? null,
    backend_terms: backend,
    backend_bytes: backend ? Buffer.byteLength(backend, 'utf8') : 0,
    brand: attr(attributes, 'brand', marketplaceId)[0] ?? (summary?.['brand'] ? String(summary['brand']) : null),
    product_type: summary?.['productType'] ? String(summary['productType']) : null,
    statuses: Array.isArray(summary?.['status']) ? (summary!['status'] as unknown[]).map(String) : [],
    issues: ((item['issues'] as Rec[] | undefined) ?? [])
      .filter((i) => !i['marketplaceIds'] || (i['marketplaceIds'] as unknown[]).map(String).includes(marketplaceId))
      .slice(0, 10)
      .map((i) => ({ severity: String(i['severity'] ?? ''), message: String(i['message'] ?? '').slice(0, 200) })),
  };
}

/** Lower case, letters and digits only, one space between words, a trailing plural "s" dropped. */
export function termWords(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

export type TermMatch = 'phrase' | 'words' | null;

/** phrase = the words in a row; words = all of them somewhere in the text. */
export function matchTerm(term: string, text: string | null | undefined): TermMatch {
  const t = termWords(term);
  if (!t.length || !text) return null;
  const words = termWords(text);
  for (let i = 0; i + t.length <= words.length; i++) {
    if (t.every((w, j) => words[i + j] === w)) return 'phrase';
  }
  const set = new Set(words);
  return t.every((w) => set.has(w)) ? 'words' : null;
}

export interface TermCoverage {
  term: string;
  title: TermMatch;
  /** 1-based numbers of the bullets that hold it (phrase or all words). */
  bullets: number[];
  description: TermMatch;
  backend: TermMatch;
  /** True when it appears in the title, a bullet or the description (what shoppers see). */
  visible: boolean;
}

export function termCoverage(terms: string[], c: ListingContent): TermCoverage[] {
  return terms.map((term) => {
    const title = matchTerm(term, c.title);
    const bullets = c.bullets.map((b, i) => (matchTerm(term, b) ? i + 1 : 0)).filter(Boolean);
    const description = matchTerm(term, c.description);
    const backend = matchTerm(term, c.backend_terms);
    return { term, title, bullets, description, backend, visible: !!title || bullets.length > 0 || !!description };
  });
}

/** Amazon's usual limits: a title of 200 characters and 249 bytes of backend search terms. */
export const USUAL_TITLE_CHARS = 200;
export const USUAL_BACKEND_BYTES = 249;
export const WANTED_BULLETS = 5;

/** Plain facts about the content itself (no judgement of the wording). */
export function contentFacts(c: ListingContent): string[] {
  const out: string[] = [];
  if (!c.title) out.push('No title was returned for this listing.');
  else if (c.title_chars > USUAL_TITLE_CHARS) out.push(`The title is ${c.title_chars} characters, over the usual limit of ${USUAL_TITLE_CHARS}.`);
  if (!c.bullets.length) out.push('No bullet points were returned for this SKU (a variation child may carry them on its parent).');
  else if (c.bullets.length < WANTED_BULLETS) out.push(`Only ${c.bullets.length} of the usual ${WANTED_BULLETS} bullet points are set.`);
  if (!c.description) out.push('No product description is set (a listing with A+ content may still show one).');
  if (!c.backend_terms) out.push('No backend search terms are set.');
  else if (c.backend_bytes > USUAL_BACKEND_BYTES) out.push(`The backend search terms are ${c.backend_bytes} bytes, over the usual limit of ${USUAL_BACKEND_BYTES}; Amazon may ignore all of them.`);
  const repeated = c.backend_terms && c.title
    ? [...new Set(termWords(c.backend_terms))].filter((w) => w.length > 3 && new Set(termWords(c.title!)).has(w))
    : [];
  if (repeated.length >= 3) out.push(`The backend terms repeat ${repeated.length} words already in the title (e.g. ${repeated.slice(0, 3).join(', ')}); repeats add nothing.`);
  return out;
}

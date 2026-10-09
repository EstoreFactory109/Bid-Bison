/**
 * Turns an Amazon targeting expression into text a seller can read.
 *
 * Reports hand us product/auto targets as raw expressions — `asin-expanded="B0B6GFD4JS"`,
 * `category="1234" brand="5678"`, `close-match`, SD's `views=(exactProduct lookback=30)` — and
 * the API uses enum forms (`ASIN_SAME_AS`, `QUERY_HIGH_REL_MATCHES`). Plain keyword text has no
 * expression syntax and is returned unchanged, so this is safe to run over any "keyword" cell.
 */

// Auto-targeting groups (report text and API enum spellings).
const PREDEFINED: Record<string, string> = {
  "close-match": "Close match",
  "loose-match": "Loose match",
  substitutes: "Substitutes",
  complements: "Complements",
  query_high_rel_matches: "Close match",
  query_broad_rel_matches: "Loose match",
  asin_substitute_related: "Substitutes",
  asin_accessory_related: "Complements",
};

// Expression keys (lower-cased; report kebab-case and API enum spellings).
const KEY_LABELS: Record<string, string> = {
  asin: "ASIN",
  "asin-same-as": "ASIN",
  asin_same_as: "ASIN",
  asinsameas: "ASIN",
  "asin-expanded": "ASIN (expanded)",
  "asin-expanded-from": "ASIN (expanded)",
  asin_expanded_from: "ASIN (expanded)",
  asinexpandedfrom: "ASIN (expanded)",
  category: "Category",
  "asin-category": "Category",
  "asin-category-same-as": "Category",
  asin_category_same_as: "Category",
  asincategorysameas: "Category",
  brand: "Brand",
  "asin-brand": "Brand",
  "asin-brand-same-as": "Brand",
  asin_brand_same_as: "Brand",
  asinbrandsameas: "Brand",
  "asin-price-between": "Price",
  asin_price_between: "Price",
  "asin-price-greater-than": "Price above",
  asin_price_greater_than: "Price above",
  "asin-price-less-than": "Price below",
  asin_price_less_than: "Price below",
  "asin-review-rating-between": "Rating",
  asin_review_rating_between: "Rating",
  "asin-review-rating-greater-than": "Rating above",
  asin_review_rating_greater_than: "Rating above",
  "asin-review-rating-less-than": "Rating below",
  asin_review_rating_less_than: "Rating below",
  "asin-is-prime-shipping-eligible": "Prime eligible",
  asin_is_prime_shipping_eligible: "Prime eligible",
  "asin-age-range-same-as": "Age range",
  asin_age_range_same_as: "Age range",
  "asin-genre-same-as": "Genre",
  asin_genre_same_as: "Genre",
  "keyword-group-same-as": "Keyword group",
  // Sponsored Display audiences
  views: "Views",
  purchases: "Purchases",
  audience: "Audience",
  lookback: "Lookback (days)",
  exactproduct: "Advertised products",
  similarproduct: "Similar products",
  relatedproduct: "Related products",
};

function humanize(key: string): string {
  const spaced = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function labelFor(key: string): string {
  const k = key.trim();
  const lower = k.toLowerCase();
  return PREDEFINED[lower] ?? KEY_LABELS[lower] ?? humanize(k);
}

/** Inside SD's `views=( ... )`: bare words and nested key=value pairs. */
function formatInner(inner: string): string {
  const parts: string[] = [];
  const re = /([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|([^\s)]+))|([A-Za-z][\w-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    if (m[4]) parts.push(labelFor(m[4]));
    else parts.push(`${labelFor(m[1])}: ${m[2] ?? m[3] ?? ""}`);
  }
  return parts.length ? parts.join(", ") : inner.trim();
}

/** Array form from the API: [{ type: "asinSameAs", value: "B0..." }, ...] */
function formatJsonExpression(s: string): string | null {
  try {
    const parsed = JSON.parse(s);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const parts = list
      .filter((e) => e && typeof e === "object" && e.type)
      .map((e) => {
        const label = labelFor(String(e.type));
        if (e.value === undefined || e.value === null || e.value === "") return label;
        const value = Array.isArray(e.value)
          ? e.value.map((v: any) => (v && typeof v === "object" ? formatJsonExpression(JSON.stringify(v)) : String(v))).join(" ")
          : String(e.value);
        return `${label}: ${value}`;
      });
    return parts.length ? parts.join(", ") : null;
  } catch {
    return null;
  }
}

export function formatTargetingText(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).trim();
  if (!s) return "";

  const predefined = PREDEFINED[s.toLowerCase()];
  if (predefined) return predefined;

  if (s.startsWith("[") || s.startsWith("{")) {
    const fromJson = formatJsonExpression(s);
    if (fromJson) return fromJson;
  }

  // No expression syntax: ordinary keyword text, shown as-is.
  if (!s.includes("=")) return s;

  const parts: string[] = [];
  const re = /([A-Za-z][\w-]*)\s*=\s*(?:"([^"]*)"|\(([^)]*)\)|([^\s"]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const label = labelFor(m[1]);
    if (m[3] !== undefined) parts.push(`${label}: ${formatInner(m[3])}`);
    else parts.push(`${label}: ${m[2] ?? m[4] ?? ""}`);
  }
  return parts.length ? parts.join(", ") : s;
}

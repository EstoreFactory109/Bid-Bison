/**
 * A product target or auto targeting group in plain words, for B Mate's cards and answers.
 *
 * Amazon's report text (`category="Jeep Soft Tops" rating=0.000000-4.000000`, `asin="B0…"`,
 * `substitutes`) reached a change card as-is, inside quotes. Keywords are never passed here:
 * their text is what the seller typed and is shown exactly. Pure, for the tests.
 */

const AUTO_GROUPS: Record<string, string> = {
  'close-match': 'Close match (auto group)',
  'loose-match': 'Loose match (auto group)',
  substitutes: 'Substitutes (auto group)',
  complements: 'Complements (auto group)',
};

const CLAUSE = /([a-z][a-z-]*)\s*(<=|>=|=|<|>)\s*(?:"([^"]*)"|([^\s"]+))/gi;
const KNOWN = /^(asin|asin-expanded|category|keyword-group|brand|rating|price|prime-shipping-eligible|age-range|genre)\s*(<=|>=|=|<|>)/i;

/** True for an auto group or a target expression; false for keyword text. */
export function looksLikeTarget(text: unknown): boolean {
  const t = String(text ?? '').trim();
  return t.toLowerCase() in AUTO_GROUPS || KNOWN.test(t);
}

/** 0.000000 -> 0, 4.500000 -> 4.5 */
const n = (v: string): string => (Number.isFinite(Number(v)) && v !== '' ? String(Number(v)) : v);
/** "0-4" -> "0 to 4" (numbers tidied); anything else unchanged. */
const range = (v: string): string => {
  const m = /^(-?[\d.]+)\s*-\s*(-?[\d.]+)$/.exec(v);
  return m ? `${n(m[1]!)} to ${n(m[2]!)}` : n(v);
};
const compare = (op: string): string => ({ '>': 'above', '>=': 'at least', '<': 'below', '<=': 'at most' } as Record<string, string>)[op] ?? '';

function clause(key: string, op: string, value: string): { main: boolean; text: string } {
  const k = key.toLowerCase();
  const by = op === '=' ? range(value) : `${compare(op)} ${n(value)}`;
  switch (k) {
    case 'asin': return { main: true, text: `Product ${value.toUpperCase()}` };
    case 'asin-expanded': return { main: true, text: `Products like ${value.toUpperCase()}` };
    case 'category': return { main: true, text: `Category "${value}"` };
    // Sponsored Brands theme targeting.
    case 'keyword-group': return { main: true, text: `Theme "${value}"` };
    case 'brand': return { main: false, text: `brand ${value}` };
    case 'rating': return { main: false, text: `rating ${by} stars` };
    case 'price': return { main: false, text: `price ${by}` };
    case 'prime-shipping-eligible': return { main: false, text: value.toLowerCase() === 'true' ? 'Prime only' : 'not Prime' };
    default: return { main: false, text: `${k.replace(/-/g, ' ')} ${by}` };
  }
}

/** Plain words for a target expression or auto group; anything it cannot read is returned as it is. */
export function targetLabel(text: unknown): string {
  const raw = String(text ?? '').trim();
  const auto = AUTO_GROUPS[raw.toLowerCase()];
  if (auto) return auto;
  const parts = [...raw.matchAll(CLAUSE)].map((m) => clause(m[1]!, m[2]!, m[3] ?? m[4] ?? ''));
  if (!parts.length) return raw;
  // The target itself first (product / category), then its refinements.
  const ordered = [...parts.filter((p) => p.main), ...parts.filter((p) => !p.main)].map((p) => p.text);
  const first = ordered[0]!;
  return [first.charAt(0).toUpperCase() + first.slice(1), ...ordered.slice(1)].join(', ');
}

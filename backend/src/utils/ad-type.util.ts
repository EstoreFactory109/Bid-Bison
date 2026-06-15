/**
 * ad-type.util.ts
 *
 * Resolves which advertising type a rule targets, WITHOUT any schema change.
 *
 * AI-Strategy master rules store a JSON metadata blob in `master_rule_data.description`
 * (an existing column). For SB/SD strategies that blob carries `ad_type`. Any rule whose
 * description is empty, non-JSON, or missing `ad_type` — i.e. every existing SP and custom
 * rule — resolves to SPONSORED_PRODUCTS, preserving today's behavior exactly.
 *
 * This deliberately avoids adding/reading a new `rule_management.ad_type` column, so the
 * rule-evaluation worker can never reference a column that may not yet exist on a tenant DB
 * (which would silently halt SP rule evaluation until a migration ran).
 */

export type RuleAdType = 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS' | 'SPONSORED_DISPLAY';

const VALID_AD_TYPES: ReadonlySet<string> = new Set([
  'SPONSORED_PRODUCTS',
  'SPONSORED_BRANDS',
  'SPONSORED_DISPLAY',
]);

/**
 * Returns the rule's ad type from a master rule's `description` metadata.
 * Defaults to 'SPONSORED_PRODUCTS' for anything that is not an SB/SD AI Strategy.
 */
export function parseStrategyAdType(description: unknown): RuleAdType {
  if (typeof description !== 'string' || description.length === 0) {
    return 'SPONSORED_PRODUCTS';
  }
  try {
    const meta = JSON.parse(description) as { ad_type?: unknown };
    const t = meta?.ad_type;
    if (typeof t === 'string' && VALID_AD_TYPES.has(t)) {
      return t as RuleAdType;
    }
  } catch {
    // Not JSON (legacy/custom rule) → treat as Sponsored Products.
  }
  return 'SPONSORED_PRODUCTS';
}

/**
 * Returns the lookback window (days) for a strategy from its master `description` metadata.
 * Clamped to [14, 90] (14 = Amazon attribution-lag floor). Defaults to 30 when unset/invalid.
 */
export function parseStrategyLookbackDays(description: unknown, fallback = 30): number {
  if (typeof description !== 'string' || description.length === 0) return fallback;
  try {
    const meta = JSON.parse(description) as { lookback_days?: unknown };
    const n = Number(meta?.lookback_days);
    if (Number.isFinite(n) && n >= 14 && n <= 90) return Math.trunc(n);
  } catch {
    // not JSON → fallback
  }
  return fallback;
}

/**
 * FBA customer returns (Aakaar list #63 / #64): return rate per product and why customers send
 * things back. Pure: the service reads the rows, this turns them into figures. A return is
 * counted in the period it was RECEIVED, against units sold in the same period, so the rate is
 * an approximation (a return usually belongs to an earlier sale): the answer says so.
 */

export interface ReturnRow {
  asin: string;
  sku: string | null;
  title: string | null;
  quantity: number;
  reason: string | null;
  disposition: string | null;
}

/** Plain words for Amazon's return reason codes; an unknown code is made readable. */
const REASON_LABELS: Record<string, string> = {
  DEFECTIVE: 'Defective',
  NOT_AS_DESCRIBED: 'Not as described',
  NOT_COMPATIBLE: 'Not compatible',
  PART_NOT_COMPATIBLE: 'Part not compatible',
  ORDERED_WRONG_ITEM: 'Ordered the wrong item',
  UNWANTED_ITEM: 'No longer wanted',
  NO_REASON_GIVEN: 'No reason given',
  QUALITY_UNACCEPTABLE: 'Quality not acceptable',
  UNAUTHORIZED_PURCHASE: 'Unauthorized purchase',
  MISSED_ESTIMATED_DELIVERY: 'Arrived too late',
  DAMAGED_BY_FC: 'Damaged at the warehouse',
  DAMAGED_BY_CARRIER: 'Damaged by the carrier',
  CUSTOMER_DAMAGED: 'Damaged by the customer',
  FOUND_BETTER_PRICE: 'Found a better price',
  MISLEADING_INFO: 'Misleading product information',
  EXTRA_ITEM: 'Received an extra item',
  SWITCHEROO: 'Received a different item',
  WRONG_ITEM: 'Received the wrong item',
  UNDELIVERABLE_REFUSED: 'Refused at delivery',
  UNDELIVERABLE_UNKNOWN: 'Could not be delivered',
  APPAREL_TOO_SMALL: 'Too small',
  APPAREL_TOO_LARGE: 'Too large',
  APPAREL_STYLE: 'Style not liked',
};

export function reasonLabel(code: string | null | undefined): string {
  const c = String(code ?? '').trim().toUpperCase();
  if (!c) return 'Not given';
  return REASON_LABELS[c] ?? c.toLowerCase().replace(/_/g, ' ').replace(/^./, (m) => m.toUpperCase());
}

/** A product counts as "high return" at this share of its units sold, with enough volume to mean it. */
export const HIGH_RETURN_PCT = 10;
export const HIGH_RETURN_MIN_RETURNS = 3;
export const HIGH_RETURN_MIN_SOLD = 20;
export const TOP_REASONS = 3;

export interface ReasonShare { reason: string; label: string; units: number; share_pct: number }

export interface ProductReturns {
  asin: string;
  title: string | null;
  units_returned: number;
  units_sold: number | null;
  return_rate_pct: number | null;
  high_return: boolean;
  top_reasons: ReasonShare[];
  /** Units that went back on the shelf (disposition SELLABLE) as a share of the returned units. */
  resellable_pct: number | null;
}

export interface ReturnsSummary {
  units_returned: number;
  units_sold: number | null;
  return_rate_pct: number | null;
  reasons: ReasonShare[];
  products: ProductReturns[];
  products_total: number;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;
const upper = (s: string | null | undefined): string => String(s ?? '').trim().toUpperCase();

function reasonShares(tally: Map<string, number>, total: number, limit: number): ReasonShare[] {
  return [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
    .map(([reason, units]) => ({ reason, label: reasonLabel(reason), units, share_pct: total > 0 ? r1((units / total) * 100) : 0 }));
}

/**
 * Per product and account-wide figures. `unitsSold` is ASIN -> units sold in the period (the
 * dashboard's definition); a product missing from it has an unknown sold count, never 0.
 * Products come back with the high-return ones first, then by units returned (a 1-of-1 sale is a
 * 100% rate and means nothing), then by rate.
 */
export function summarizeReturns(rows: ReturnRow[], unitsSold: Map<string, number> | null, limit = 20): ReturnsSummary {
  const byAsin = new Map<string, { title: string | null; units: number; reasons: Map<string, number>; resellable: number }>();
  const reasons = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    const asin = upper(r.asin);
    const q = Number.isFinite(r.quantity) && r.quantity > 0 ? r.quantity : 1;
    if (!asin) continue;
    total += q;
    const reason = upper(r.reason) || 'NOT_GIVEN';
    reasons.set(reason, (reasons.get(reason) ?? 0) + q);
    const p = byAsin.get(asin) ?? { title: null, units: 0, reasons: new Map<string, number>(), resellable: 0 };
    p.units += q;
    p.title = p.title ?? (r.title ? String(r.title) : null);
    p.reasons.set(reason, (p.reasons.get(reason) ?? 0) + q);
    if (upper(r.disposition) === 'SELLABLE') p.resellable += q;
    byAsin.set(asin, p);
  }

  const products: ProductReturns[] = [...byAsin.entries()].map(([asin, p]) => {
    const sold = unitsSold?.has(asin) ? unitsSold.get(asin)! : null;
    const rate = sold != null && sold > 0 ? r1((p.units / sold) * 100) : null;
    return {
      asin, title: p.title, units_returned: p.units, units_sold: sold, return_rate_pct: rate,
      high_return: rate != null && rate >= HIGH_RETURN_PCT && p.units >= HIGH_RETURN_MIN_RETURNS && (sold ?? 0) >= HIGH_RETURN_MIN_SOLD,
      top_reasons: reasonShares(p.reasons, p.units, TOP_REASONS),
      resellable_pct: p.units > 0 ? r1((p.resellable / p.units) * 100) : null,
    };
  }).sort((a, b) => Number(b.high_return) - Number(a.high_return) || b.units_returned - a.units_returned
    || (b.return_rate_pct ?? -1) - (a.return_rate_pct ?? -1) || a.asin.localeCompare(b.asin));

  let soldTotal: number | null = null;
  if (unitsSold) { soldTotal = 0; for (const v of unitsSold.values()) soldTotal += v; }
  return {
    units_returned: total,
    units_sold: soldTotal,
    return_rate_pct: soldTotal != null && soldTotal > 0 ? r1((total / soldTotal) * 100) : null,
    reasons: reasonShares(reasons, total, 8),
    products: products.slice(0, limit),
    products_total: products.length,
  };
}

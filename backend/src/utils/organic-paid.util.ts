/**
 * Organic vs paid sales per ASIN (Aakaar list #8). Total = the store's sales of the ASIN (orders
 * report); paid = the ad sales credited to that same ASIN. Organic = total minus paid, never
 * below zero: ads report sales by click date and attribution window while orders are by order
 * date, so a small mismatch can put paid above total for a day or a slow product. Pure.
 */

export interface AsinSales { asin: string; sales: number; units?: number }

export interface OrganicPaidRow {
  asin: string;
  total_sales: number;
  paid_sales: number;
  organic_sales: number;
  /** Paid share of the total, %; null without store sales. */
  paid_share: number | null;
  units: number | null;
  /** Ad-credited sales above the store's own sales for the ASIN (timing or a missing orders day). */
  paid_above_total: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Joins store sales and paid sales by ASIN (case ignored). ASINs with neither are dropped. */
export function organicPaidRows(total: readonly AsinSales[], paid: readonly AsinSales[]): OrganicPaidRow[] {
  const map = new Map<string, { total: number; paid: number; units: number | null }>();
  for (const t of total) {
    const k = t.asin.toUpperCase();
    const m = map.get(k) ?? { total: 0, paid: 0, units: null };
    m.total += t.sales;
    m.units = (m.units ?? 0) + (t.units ?? 0);
    map.set(k, m);
  }
  for (const p of paid) {
    const k = p.asin.toUpperCase();
    const m = map.get(k) ?? { total: 0, paid: 0, units: null };
    m.paid += p.sales;
    map.set(k, m);
  }
  return [...map.entries()]
    .filter(([, m]) => m.total > 0 || m.paid > 0)
    .map(([asin, m]) => ({
      asin,
      total_sales: r2(m.total),
      paid_sales: r2(m.paid),
      organic_sales: r2(Math.max(0, m.total - m.paid)),
      paid_share: m.total > 0 ? r2(Math.min(100, (m.paid / m.total) * 100)) : null,
      units: m.units,
      paid_above_total: m.paid > m.total + 0.005,
    }));
}

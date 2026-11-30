/**
 * Product-level insights (Aakaar list, part 2): organic vs paid sales per ASIN (#8).
 * Reads only the tenant's own report tables.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { currentAttributionWindow, type AttributionWindow } from '../utils/attribution-window.util.js';
import { organicPaidRows, type AsinSales, type OrganicPaidRow } from '../utils/organic-paid.util.js';
import { round2 } from '../utils/number.util.js';

export interface Period { from: string; to: string }

/** The same-SKU sales column of the Sponsored Products advertised product report for a window. */
const SAME_SKU_SALES: Record<AttributionWindow, string> = { '7d': 'attributed_sales_same_sku7d', '14d': 'attributed_sales_same_sku14d' };
const OTHER_SKU_SALES: Record<AttributionWindow, string> = { '7d': 'sales_other_sku7d', '14d': 'sales_other_sku14d' };

/** Sums one per-ASIN ad sales query; a report the tenant does not have (or cannot read) adds nothing. */
async function asinSales(dbName: string, sql: string, params: unknown[]): Promise<AsinSales[]> {
  try {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(sql, params);
    return (rows as RowDataPacket[]).map((r) => ({ asin: String(r['asin']), sales: Number(r['sales'] ?? 0) }));
  } catch {
    return [];
  }
}

export interface OrganicPaidResult {
  totals: { total_sales: number; paid_sales: number; organic_sales: number; paid_share: number | null };
  /** Which ad sales were counted: SP always; SP halo and SB only when their reports are stored. */
  paid_sources: { sp_same_sku: boolean; sp_other_sku: boolean; sb: boolean };
  rows: OrganicPaidRow[];
  total_matching: number;
}

/**
 * Per ASIN: store sales (orders report, the dashboard's Total Sales rule), the ad sales credited
 * to the ASIN itself (SP same-SKU; plus SP sales of other SKUs credited to the ASIN bought and SB
 * purchased-product sales when those reports are stored), and the organic rest.
 */
export async function organicVsPaid(
  dbName: string, marketplaceId: string, per: Period,
  opts: { spWindow?: AttributionWindow; asins?: string[]; sortBy?: 'total' | 'paid' | 'organic' | 'paid_share'; limit: number; offset: number },
): Promise<OrganicPaidResult> {
  const w: AttributionWindow = opts.spWindow ?? currentAttributionWindow();
  const p = [marketplaceId, per.from, per.to];
  const [total, spSame, spOther, sb] = await Promise.all([
    advertisingRepository.getOrderSalesByAsin(dbName, marketplaceId, per.from, per.to),
    asinSales(dbName, `SELECT UPPER(advertised_asin) AS asin, SUM(${SAME_SKU_SALES[w]}) AS sales FROM sp_advertised_product_report
      WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND advertised_asin IS NOT NULL AND advertised_asin <> '' GROUP BY UPPER(advertised_asin)`, p),
    asinSales(dbName, `SELECT UPPER(purchased_asin) AS asin, SUM(${OTHER_SKU_SALES[w]}) AS sales FROM sp_purchased_product_report
      WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND purchased_asin IS NOT NULL AND purchased_asin <> '' GROUP BY UPPER(purchased_asin)`, p),
    asinSales(dbName, `SELECT UPPER(purchased_asin) AS asin, SUM(sales_14d) AS sales FROM sb_purchased_product_report
      WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND purchased_asin IS NOT NULL AND purchased_asin <> '' GROUP BY UPPER(purchased_asin)`, p),
  ]);
  let rows = organicPaidRows(total, [...spSame, ...spOther, ...sb]);
  const only = opts.asins?.map((a) => a.trim().toUpperCase()).filter(Boolean);
  if (only?.length) rows = rows.filter((r) => only.includes(r.asin));

  // Paid counted only up to each ASIN's own store sales, so the totals never show more paid than sold.
  const sum = rows.reduce((t, r) => ({ total: t.total + r.total_sales, paid: t.paid + Math.min(r.paid_sales, r.total_sales) }), { total: 0, paid: 0 });
  const key = (r: OrganicPaidRow): number => {
    switch (opts.sortBy) {
      case 'paid': return r.paid_sales;
      case 'organic': return r.organic_sales;
      case 'paid_share': return r.paid_share ?? -1;
      default: return r.total_sales;
    }
  };
  rows.sort((a, b) => key(b) - key(a) || a.asin.localeCompare(b.asin));
  return {
    totals: {
      total_sales: round2(sum.total), paid_sales: round2(sum.paid), organic_sales: round2(Math.max(0, sum.total - sum.paid)),
      paid_share: sum.total > 0 ? round2((sum.paid / sum.total) * 100) : null,
    },
    paid_sources: { sp_same_sku: true, sp_other_sku: spOther.length > 0, sb: sb.length > 0 },
    rows: rows.slice(opts.offset, opts.offset + opts.limit),
    total_matching: rows.length,
  };
}

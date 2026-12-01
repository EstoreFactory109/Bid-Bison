/**
 * Profit after ads (Aakaar list #56-59): per product and for the account, against the period
 * before ("this month vs last" for a month-to-date period), and the products with sales but no
 * unit cost. Rules in utils/profit.util.ts. Also the product list for entering unit costs.
 * Read only, except saveCosts.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { productCostRepository } from '../repositories/product-cost.repository.js';
import { periodFigures } from './period-compare.service.js';
import { profitRows, type ProfitRow, type ProfitTotals } from '../utils/profit.util.js';
import { previousMonthOrPeriod, type Period } from '../utils/period-compare.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { addDays, todayYmd } from '../utils/time.util.js';

/** Products shown on the unit cost list at most (the busiest first). */
const COST_LIST_MAX = 5000;

export interface ProfitReport {
  currency: string;
  period: Period;
  compared_with: Period;
  fee_pct: number | null;
  totals: ProfitTotals;
  previous: ProfitTotals;
  rows: Array<ProfitRow & { title: string | null; sku: string | null; image: string | null }>;
  notes: string[];
}

/** Sponsored Products spend per advertised ASIN for a period. */
async function spSpendByAsin(dbName: string, marketplaceId: string, per: Period): Promise<Map<string, number>> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT UPPER(advertised_asin) AS asin, SUM(cost) AS spend FROM sp_advertised_product_report
      WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND advertised_asin IS NOT NULL AND advertised_asin <> ''
      GROUP BY UPPER(advertised_asin)`, [marketplaceId, per.from, per.to]);
  return new Map(rows.map((r) => [String(r['asin']), Number(r['spend'] ?? 0)]));
}

/** Title, SKU and picture per ASIN, from the listings report. */
async function productInfo(dbName: string, marketplaceId: string, asins: string[] | null): Promise<Map<string, { title: string | null; sku: string | null; image: string | null }>> {
  const only = asins ? ` AND asin1 IN (${asins.map(() => '?').join(',')})` : '';
  if (asins && !asins.length) return new Map();
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title, MAX(seller_sku) AS sku, MAX(image_url) AS image
       FROM product_report_data WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> ''${only}
      GROUP BY UPPER(asin1) LIMIT ${COST_LIST_MAX * 2}`, [marketplaceId, ...(asins ?? [])]);
  return new Map(rows.map((r) => [String(r['asin']), {
    title: r['title'] ? String(r['title']) : null, sku: r['sku'] ? String(r['sku']) : null, image: r['image'] ? String(r['image']) : null,
  }]));
}

async function compute(dbName: string, marketplaceId: string, per: Period, costs: Map<string, number>, feePct: number | null) {
  const [sales, ads, figures] = await Promise.all([
    advertisingRepository.getOrderSalesByAsin(dbName, marketplaceId, per.from, per.to),
    spSpendByAsin(dbName, marketplaceId, per),
    periodFigures(dbName, marketplaceId, per),
  ]);
  return profitRows(sales, ads, costs, { feePct, totalAdSpend: figures.spend });
}

export const profitService = {
  async report(dbName: string, marketplaceId: string, per: Period, opts: { feePct?: number | null } = {}): Promise<ProfitReport> {
    const feePct = opts.feePct != null && opts.feePct > 0 && opts.feePct < 100 ? opts.feePct : null;
    const before = previousMonthOrPeriod(per);
    const stored = await productCostRepository.costs(dbName, marketplaceId);
    const costs = new Map([...stored].map(([a, c]) => [a, c.unit_cost]));
    const [now, prev] = await Promise.all([
      compute(dbName, marketplaceId, per, costs, feePct),
      compute(dbName, marketplaceId, before, costs, feePct),
    ]);
    const info = await productInfo(dbName, marketplaceId, now.rows.map((r) => r.asin));
    const notes = [
      feePct == null
        ? 'Amazon fees are not taken off: Bid Bison does not receive your fee data. Enter your average fee % to include an estimate.'
        : `Amazon fees are an estimate at ${feePct}% of sales, not Amazon's own figures.`,
      'Sponsored Brands and Display spend cannot be split by product; it is taken off at account level only.',
      'Unit costs are your current ones, applied to both periods.',
    ];
    if (now.totals.missing_cogs) notes.unshift(`${now.totals.missing_cogs} products with sales have no unit cost, so the account profit is not shown. Add their costs to see it.`);
    return {
      currency: currencySymbolFor(marketplaceId), period: per, compared_with: before, fee_pct: feePct,
      totals: now.totals, previous: prev.totals,
      rows: now.rows.sort((a, b) => b.sales - a.sales).map((r) => ({ ...r, ...(info.get(r.asin) ?? { title: null, sku: null, image: null }) })),
      notes,
    };
  },

  /** Every listed product with its unit cost, busiest (30-day sales) first, for the cost editor. */
  async costList(dbName: string, marketplaceId: string) {
    const to = addDays(todayYmd(), -1);
    const [info, stored, sales] = await Promise.all([
      productInfo(dbName, marketplaceId, null),
      productCostRepository.costs(dbName, marketplaceId),
      advertisingRepository.getOrderSalesByAsin(dbName, marketplaceId, addDays(to, -29), to),
    ]);
    const sold = new Map(sales.map((s) => [s.asin, s]));
    const asins = new Set([...info.keys(), ...stored.keys(), ...sold.keys()]);
    const rows = [...asins].map((asin) => ({
      asin, ...(info.get(asin) ?? { title: null, sku: null, image: null }),
      unit_cost: stored.get(asin)?.unit_cost ?? null, updated_at: stored.get(asin)?.updated_at ?? null,
      sales_30d: sold.get(asin)?.sales ?? 0, units_30d: sold.get(asin)?.units ?? 0,
    }));
    rows.sort((a, b) => b.sales_30d - a.sales_30d || a.asin.localeCompare(b.asin));
    return { currency: currencySymbolFor(marketplaceId), products: rows.slice(0, COST_LIST_MAX), total: rows.length };
  },

  async saveCosts(dbName: string, marketplaceId: string, items: Array<{ asin: string; unit_cost: number | null }>, userId: number | null) {
    return productCostRepository.save(dbName, marketplaceId, items, userId);
  },
};

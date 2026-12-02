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
import { amazonFeesService } from './amazon-fees.service.js';
import { LATEST_LISTING_SNAPSHOT_JOIN } from '../utils/product-alert.util.js';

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

/** Fulfilled by Amazon, per ASIN, from the latest listings snapshot (any FBA SKU counts). */
async function fbaAsins(dbName: string, marketplaceId: string): Promise<Set<string>> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
    `SELECT DISTINCT UPPER(p.asin1) AS asin FROM product_report_data p ${LATEST_LISTING_SNAPSHOT_JOIN}
      WHERE p.marketplace_id = ? AND UPPER(COALESCE(p.fulfillment_channel, '')) LIKE 'AMAZON%'`,
    [marketplaceId, marketplaceId, marketplaceId]);
  return new Set(rows.map((r) => String(r['asin'])));
}

/** Seconds Amazon is asked for fees per page load: this period first, then what the period before lacks. */
const FEE_BUDGET_MS = 20_000;
const PRIOR_FEE_BUDGET_MS = 6_000;

/**
 * Amazon's fee per unit for each product sold in the period, at its average selling price there
 * (store sales / units), the biggest sellers asked first (a budget cut leaves the small ones).
 * `known` (the other period's fees) is used as it is, so the period before asks only for the
 * products this one did not sell. Null when Amazon cannot be asked (no SP-API connection).
 */
async function periodUnitFees(
  dbName: string, marketplaceId: string, sales: Array<{ asin: string; sales: number; units: number }>,
  known: Map<string, number> | null, budgetMs: number,
): Promise<Map<string, number> | null> {
  const out = new Map<string, number>();
  const ask = sales
    .filter((s) => s.units > 0 && s.sales > 0)
    .sort((a, b) => b.sales - a.sales)
    .filter((s) => {
      const k = known?.get(s.asin.toUpperCase());
      if (k != null) { out.set(s.asin.toUpperCase(), k); return false; }
      return true;
    });
  if (!ask.length) return out;
  const fba = await fbaAsins(dbName, marketplaceId).catch(() => new Set<string>());
  const fees = await amazonFeesService.unitFees(dbName, marketplaceId,
    ask.map((s) => ({ asin: s.asin.toUpperCase(), price: s.sales / s.units, fba: fba.has(s.asin.toUpperCase()) })), budgetMs);
  if (!fees) return out.size ? out : null;
  for (const [asin, f] of fees) out.set(asin, f.total);
  return out;
}

async function compute(
  dbName: string, marketplaceId: string, per: Period, costs: Map<string, number>, feePct: number | null,
  fees: { known: Map<string, number> | null; budgetMs: number } = { known: null, budgetMs: FEE_BUDGET_MS },
) {
  const [sales, ads, figures] = await Promise.all([
    advertisingRepository.getOrderSalesByAsin(dbName, marketplaceId, per.from, per.to),
    spSpendByAsin(dbName, marketplaceId, per),
    periodFigures(dbName, marketplaceId, per),
  ]);
  // A fee % the seller typed overrides Amazon's fees; otherwise Amazon is asked.
  const unitFees = feePct == null ? await periodUnitFees(dbName, marketplaceId, sales, fees.known, fees.budgetMs) : null;
  return { ...profitRows(sales, ads, costs, { feePct, totalAdSpend: figures.spend, unitFees }), unitFees };
}

export const profitService = {
  async report(dbName: string, marketplaceId: string, per: Period, opts: { feePct?: number | null } = {}): Promise<ProfitReport> {
    const feePct = opts.feePct != null && opts.feePct > 0 && opts.feePct < 100 ? opts.feePct : null;
    const before = previousMonthOrPeriod(per);
    const stored = await productCostRepository.costs(dbName, marketplaceId);
    const costs = new Map([...stored].map(([a, c]) => [a, c.unit_cost]));
    // In turn, not together: both ask Amazon for fees, and its rate limit is per seller.
    const now = await compute(dbName, marketplaceId, per, costs, feePct);
    const prev = await compute(dbName, marketplaceId, before, costs, feePct, { known: now.unitFees, budgetMs: PRIOR_FEE_BUDGET_MS });
    const info = await productInfo(dbName, marketplaceId, now.rows.map((r) => r.asin));
    const feeNote = feePct != null
      ? `Amazon fees use your ${feePct}% of sales for every product. Clear the box to use Amazon's own fee for each product.`
      : now.totals.fee_source === 'amazon'
        ? `Amazon fees are Amazon's own fee for each product (referral, FBA and closing fees) at its average selling price in this period, times the units sold.${now.totals.fees_missing ? ` ${now.totals.fees_missing} products have no fee yet (Amazon is still being asked); open the page again in a minute.` : ''}`
        : 'Amazon fees could not be read for this account (no Seller Central connection, or Amazon refused). Enter your average fee % to include an estimate.';
    const notes = [
      feeNote,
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

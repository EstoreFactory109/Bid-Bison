/**
 * Profit after ads per product and for the account (Aakaar list #56-59). Pure, for the tests.
 *
 * Profit = store sales - cost of goods (the seller's unit cost x units) - Amazon fees - ad spend.
 * Amazon fees: Amazon's own fee per unit (Product Fees API, services/amazon-fees.service.ts) x
 * units; a fee % the seller types overrides it for every product (an estimate of their own). A
 * product whose fee Amazon has not answered yet has `fee_missing` and no fee taken off. Per product, the ad spend is its Sponsored Products spend; Sponsored Brands and Display
 * spend cannot be split by product and is taken off at account level only. A product without a
 * unit cost gets no profit figure: it is listed as missing COGS, never counted as costing 0.
 */

export interface ProfitRow {
  asin: string;
  units: number;
  sales: number;
  unit_cost: number | null;
  cogs: number | null;
  fees: number | null;
  /** Where the fee came from: Amazon's estimate per unit, the seller's %, or none. */
  fee_source: 'amazon' | 'percent' | null;
  /** Amazon's fee per unit used (fee_source amazon). */
  fee_per_unit: number | null;
  /** Sold, and no fee known for it (Amazon not answered yet): profit has no fee taken off. */
  fee_missing: boolean;
  ad_spend: number;
  profit: number | null;
  margin_pct: number | null;
  missing_cogs: boolean;
  loses_money_after_ads: boolean | null;
}

export interface ProfitTotals {
  sales: number;
  units: number;
  cogs: number;
  fees: number | null;
  /** Sponsored Products spend on products in the list. */
  product_ad_spend: number;
  /** Every other ad cost (SB, SD, and SP spend on products with no store sale in the period). */
  other_ad_spend: number;
  /** Account profit; null while any product with sales has no unit cost. */
  profit: number | null;
  margin_pct: number | null;
  /** Profit of the products that have a unit cost (their own SP spend only). */
  profit_of_costed_products: number;
  missing_cogs: number;
  missing_cogs_sales: number;
  /** Where the fees came from: 'amazon', 'percent', or null (no fee known). */
  fee_source: 'amazon' | 'percent' | null;
  /** Selling products with no fee known (Amazon not answered yet). */
  fees_missing: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function profitRows(
  sales: Array<{ asin: string; sales: number; units: number }>,
  adSpendByAsin: Map<string, number>,
  unitCosts: Map<string, number>,
  opts: { feePct?: number | null; totalAdSpend: number; unitFees?: Map<string, number> | null },
): { rows: ProfitRow[]; totals: ProfitTotals } {
  const feePct = opts.feePct != null && opts.feePct > 0 && opts.feePct < 100 ? opts.feePct : null;
  const unitFees = feePct == null ? opts.unitFees ?? null : null;
  const rows: ProfitRow[] = sales.map((s) => {
    const asin = s.asin.toUpperCase();
    const cost = unitCosts.get(asin);
    const ad = adSpendByAsin.get(asin) ?? 0;
    const perUnit = unitFees?.get(asin);
    const feeSource: ProfitRow['fee_source'] = feePct != null ? 'percent' : perUnit != null ? 'amazon' : null;
    const fees = feePct != null ? r2((s.sales * feePct) / 100) : perUnit != null ? r2(perUnit * s.units) : null;
    const cogs = cost != null ? r2(cost * s.units) : null;
    const profit = cogs != null ? r2(s.sales - cogs - (fees ?? 0) - ad) : null;
    return {
      asin, units: s.units, sales: r2(s.sales), unit_cost: cost ?? null, cogs, fees,
      fee_source: feeSource, fee_per_unit: perUnit ?? null, fee_missing: unitFees != null && fees == null && s.units > 0,
      ad_spend: r2(ad), profit,
      margin_pct: profit != null && s.sales > 0 ? r2((profit / s.sales) * 100) : null,
      missing_cogs: cost == null,
      loses_money_after_ads: profit == null ? null : profit < 0,
    };
  });

  const sum = (f: (r: ProfitRow) => number) => r2(rows.reduce((t, r) => t + f(r), 0));
  const salesTotal = sum((r) => r.sales);
  const productAd = sum((r) => r.ad_spend);
  const otherAd = r2(Math.max(0, opts.totalAdSpend - productAd));
  const missing = rows.filter((r) => r.missing_cogs && r.sales > 0);
  const cogs = sum((r) => r.cogs ?? 0);
  const anyFee = rows.some((r) => r.fees != null);
  const fees = anyFee ? sum((r) => r.fees ?? 0) : null;
  const profit = missing.length ? null : r2(salesTotal - cogs - (fees ?? 0) - productAd - otherAd);
  return {
    rows,
    totals: {
      sales: salesTotal, units: rows.reduce((t, r) => t + r.units, 0), cogs, fees,
      product_ad_spend: productAd, other_ad_spend: otherAd, profit,
      margin_pct: profit != null && salesTotal > 0 ? r2((profit / salesTotal) * 100) : null,
      profit_of_costed_products: sum((r) => r.profit ?? 0),
      missing_cogs: missing.length, missing_cogs_sales: r2(missing.reduce((t, r) => t + r.sales, 0)),
      fee_source: feePct != null ? 'percent' : anyFee ? 'amazon' : null,
      fees_missing: rows.filter((r) => r.fee_missing).length,
    },
  };
}

/** One line of pasted CSV ("ASIN,cost" or "ASIN;cost" or tab): the ASIN and the cost, or why not. */
export function parseCostLine(line: string): { asin: string; unit_cost: number } | { error: string } | null {
  const t = line.trim();
  if (!t) return null;
  const [rawAsin, rawCost] = t.split(/[,;\t]/).map((x) => x.trim().replace(/^"|"$/g, ''));
  const asin = String(rawAsin ?? '').toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return /asin/i.test(String(rawAsin)) ? null : { error: `"${rawAsin}" is not an ASIN` };
  const cost = Number(String(rawCost ?? '').replace(/[^0-9.]/g, ''));
  if (!rawCost || !Number.isFinite(cost) || cost <= 0) return { error: `${asin}: "${rawCost ?? ''}" is not a cost` };
  return { asin, unit_cost: Math.round(cost * 100) / 100 };
}

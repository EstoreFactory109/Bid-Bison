/**
 * Why one product's sales went up or down (Aakaar list #3): the figures of two periods and the
 * likely reasons, each a plain threshold on a stored figure (stock-outs, ad spend, ad visibility,
 * price, sales without ads). Pure, for the tests. It names what changed; it does not prove cause.
 */
import { changePct } from './period-compare.util.js';

export interface AsinPeriodFacts {
  days: number;
  /** Store sales and units from the orders report (the dashboard's Total Sales rule). */
  storeSales: number;
  units: number;
  /** Sponsored Products figures of this product (advertised product report). */
  adSpend: number;
  adSales: number;
  impressions: number;
  clicks: number;
  /** Days the product was out of stock (inventory reports), null when not known. */
  oosDays: number | null;
}

export interface ChangeReason { kind: 'out_of_stock' | 'ad_spend' | 'ad_visibility' | 'price' | 'organic' | 'ad_sales'; text: string }

/** A change this big (%, either way) counts as a reason. */
export const REASON_CHANGE_PCT = 20;
/** The average price moved this much (%). */
export const PRICE_CHANGE_PCT = 5;

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const avgPrice = (f: AsinPeriodFacts) => (f.units > 0 ? f.storeSales / f.units : null);
const organic = (f: AsinPeriodFacts) => Math.max(0, f.storeSales - f.adSales);
const perDay = (n: number, days: number) => (days > 0 ? n / days : 0);

export function asinChangeReasons(now: AsinPeriodFacts, before: AsinPeriodFacts): {
  direction: 'down' | 'up' | 'flat' | 'no_sales';
  sales_change_pct: number | null;
  units_change_pct: number | null;
  reasons: ChangeReason[];
} {
  // Per day, so periods of different lengths still compare fairly.
  const salesNow = perDay(now.storeSales, now.days);
  const salesBefore = perDay(before.storeSales, before.days);
  const salesChange = changePct(salesNow, salesBefore);
  const unitsChange = changePct(perDay(now.units, now.days), perDay(before.units, before.days));
  const direction = salesNow === 0 && salesBefore === 0 ? 'no_sales'
    : salesChange == null ? (salesNow > 0 ? 'up' : 'flat')
      : salesChange <= -5 ? 'down' : salesChange >= 5 ? 'up' : 'flat';

  const reasons: ChangeReason[] = [];
  if (now.oosDays != null && now.oosDays > 0 && now.oosDays > (before.oosDays ?? 0)) {
    reasons.push({ kind: 'out_of_stock', text: `Out of stock on ${now.oosDays} of ${now.days} days (before: ${before.oosDays ?? 'unknown'}).` });
  }
  const spendChange = changePct(perDay(now.adSpend, now.days), perDay(before.adSpend, before.days));
  if (spendChange != null && Math.abs(spendChange) >= REASON_CHANGE_PCT) {
    reasons.push({ kind: 'ad_spend', text: `Ad spend ${spendChange < 0 ? 'down' : 'up'} ${Math.abs(spendChange)}% a day (${money(before.adSpend)} to ${money(now.adSpend)} in total).` });
  } else if (before.adSpend > 0 && now.adSpend === 0) {
    reasons.push({ kind: 'ad_spend', text: 'No ad spend at all this period, against some before: the ads stopped.' });
  }
  const imprChange = changePct(perDay(now.impressions, now.days), perDay(before.impressions, before.days));
  if (imprChange != null && imprChange <= -REASON_CHANGE_PCT && (spendChange == null || spendChange > -REASON_CHANGE_PCT)) {
    reasons.push({ kind: 'ad_visibility', text: `Ad impressions down ${Math.abs(imprChange)}% a day at similar spend: the ads are shown less (bids, competition or relevance).` });
  }
  const adSalesChange = changePct(perDay(now.adSales, now.days), perDay(before.adSales, before.days));
  if (adSalesChange != null && Math.abs(adSalesChange) >= REASON_CHANGE_PCT) {
    reasons.push({ kind: 'ad_sales', text: `Sales credited to its ads ${adSalesChange < 0 ? 'down' : 'up'} ${Math.abs(adSalesChange)}% a day.` });
  }
  const priceNow = avgPrice(now), priceBefore = avgPrice(before);
  const priceChange = changePct(priceNow, priceBefore);
  if (priceChange != null && Math.abs(priceChange) >= PRICE_CHANGE_PCT) {
    reasons.push({ kind: 'price', text: `Average selling price ${priceChange < 0 ? 'down' : 'up'} ${Math.abs(priceChange)}% (${money(priceBefore!)} to ${money(priceNow!)}).` });
  }
  const orgChange = changePct(perDay(organic(now), now.days), perDay(organic(before), before.days));
  if (orgChange != null && Math.abs(orgChange) >= REASON_CHANGE_PCT) {
    reasons.push({ kind: 'organic', text: `Sales without ads ${orgChange < 0 ? 'down' : 'up'} ${Math.abs(orgChange)}% a day (organic ranking, reviews, listing or competition).` });
  }
  return { direction, sales_change_pct: salesChange, units_change_pct: unitsChange, reasons };
}

/**
 * The figures of one period for comparing with another (Aakaar list #2): ad spend, ad sales and
 * orders per ad type (the campaign reports, as everywhere else) and store sales (the orders
 * report, the dashboard's Total Sales rule). Read only.
 */
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { flattenBuckets } from './autopilot.service.js';
import { round2 } from '../utils/number.util.js';
import type { Period, PeriodKpis } from '../utils/period-compare.util.js';

type Kpi = { spend: number; sales: number; orders: number };

const SHORT: Record<string, 'SP' | 'SB' | 'SD'> = { SPONSORED_PRODUCTS: 'SP', SPONSORED_BRANDS: 'SB', SPONSORED_DISPLAY: 'SD' };

export interface PeriodFigures extends PeriodKpis {
  by_ad_type: Record<'SP' | 'SB' | 'SD', Kpi>;
}

export async function periodFigures(dbName: string, marketplaceId: string, per: Period): Promise<PeriodFigures> {
  const [snapshot, storeRows] = await Promise.all([
    advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, per.from, per.to),
    // A store-sales read that fails is "unknown", never 0 (TACoS would read as 0%).
    advertisingRepository.getOrderSales(dbName, marketplaceId, per.from, per.to, false).catch(() => null),
  ]);
  const by: Record<'SP' | 'SB' | 'SD', Kpi> = { SP: { spend: 0, sales: 0, orders: 0 }, SB: { spend: 0, sales: 0, orders: 0 }, SD: { spend: 0, sales: 0, orders: 0 } };
  for (const e of flattenBuckets(snapshot as never).values()) {
    const t = by[SHORT[e.adType] ?? 'SP'];
    t.spend += e.kpi.spend; t.sales += e.kpi.sales; t.orders += e.kpi.orders;
  }
  for (const k of Object.values(by)) { k.spend = round2(k.spend); k.sales = round2(k.sales); }
  const all = Object.values(by);
  return {
    spend: round2(all.reduce((t, k) => t + k.spend, 0)),
    sales: round2(all.reduce((t, k) => t + k.sales, 0)),
    orders: all.reduce((t, k) => t + k.orders, 0),
    store_sales: storeRows ? round2((storeRows as Array<Record<string, unknown>>).reduce((t, r) => t + Number(r['sales'] ?? 0), 0)) : null,
    by_ad_type: by,
  };
}

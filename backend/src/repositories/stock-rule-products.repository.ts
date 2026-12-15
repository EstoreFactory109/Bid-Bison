/**
 * The products a stock rule watches, read the way the inventory guard reads them: every
 * product, its ASIN list, or the products advertised in its campaigns (resolveGuardAsins).
 * Shared by the stock rule checks (advertising.service) and the stock-but-no-campaign list
 * (unadvertised-products.service).
 */
import type { Pool } from 'mysql2/promise';
import { resolveGuardAsins } from './inventory.repository.js';
import { stockRuleSub, stockScopeLists, type StockProducts } from '../utils/stock-rule.util.js';

export async function stockRuleProducts(pool: Pool, marketplaceId: string, subs: Array<Record<string, unknown>>): Promise<StockProducts> {
  const sub = stockRuleSub(subs);
  const { campaigns, asins } = sub ? stockScopeLists(sub) : { campaigns: [], asins: [] };
  if (!campaigns.length && !asins.length) return 'all';
  return new Set(await resolveGuardAsins(pool, marketplaceId, campaigns.map((c) => c.id), asins));
}

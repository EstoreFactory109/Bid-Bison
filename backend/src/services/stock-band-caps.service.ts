import { stockBidCapRepository, type StockCapRow, type StockPctCapRow } from '../repositories/stock-bid-cap.repository.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { logger } from '../utils/logger.js';
import { bandFor, isPctBand, lockPctCap, type StockBidBand } from '../utils/stock-rule.util.js';
import type { LowerResult } from './max-bid.service.js';

/**
 * A stock rule's "max bid by days of stock" bands after a live guard run (utils/stock-rule.util.ts),
 * kept out of the rule-evaluation worker so the guard only hands over what it judged.
 *
 *   - Amount band: every SP ad group advertising the product gets the cap (stock_bid_caps).
 *   - Percent band: every live SP keyword/target in those ad groups gets its own cap, locked
 *     once from its bid when the product enters the band (stock_bid_pct_caps, `lockPctCap`).
 *   - Out of every band: the product's caps lift (bids are not raised back).
 *
 * Products the guard did not judge this run keep their caps. Then bids already above a cap are
 * lowered (maxBidService.enforceStockCaps, History source stock_guard). Throws on a write error;
 * the caller logs it and carries on (the pauses already made stand).
 */

/** One product the guard judged, with the SP ad groups advertising it. */
export interface JudgedProduct {
  asin: string;
  /** Null = unlimited cover. */
  daysOfCover: number | null;
  spAdGroups: Array<{ ad_group_id: string; campaign_id: string | null }>;
}

export interface BandCapResult {
  /** Products held by a band now. */
  products: number;
  /** Of them, held by a percent band. */
  pctProducts: number;
  /** What lowering bids above the caps did, null when nothing is capped. */
  lowered: LowerResult | null;
}

export async function applyStockBidBands(i: {
  userId: string;
  dbName: string;
  marketplaceId: string;
  /** master_rule_data.id of the stock rule. */
  ruleId: number;
  bands: StockBidBand[];
  judged: JudgedProduct[];
}): Promise<BandCapResult> {
  const none: BandCapResult = { products: 0, pctProducts: 0, lowered: null };
  const judgedAsins = i.judged.map((p) => p.asin);
  if (!i.bands.length) {
    // No bands (the usual case): only lift caps a band left behind earlier. Quietly, so a rule
    // that never used bands never reports a band problem in its run summary.
    if (judgedAsins.length) {
      await stockBidCapRepository.replaceForRule(i.dbName, i.marketplaceId, i.ruleId, judgedAsins, [])
        .catch((err: unknown) => logger.warn(`stock-bands: rule=${i.ruleId} could not clear old band caps: ${err instanceof Error ? err.message : String(err)}`));
    }
    return none;
  }

  const amountRows: StockCapRow[] = [];
  const pctProducts: Array<{ p: JudgedProduct; band: StockBidBand & { bid_pct: number } }> = [];
  for (const p of i.judged) {
    const band = bandFor(i.bands, p.daysOfCover);
    if (!band) continue;
    if (isPctBand(band)) { pctProducts.push({ p, band }); continue; }
    for (const g of p.spAdGroups) {
      amountRows.push({ asin: p.asin, campaign_id: g.campaign_id, ad_group_id: g.ad_group_id, max_bid: band.max_bid!, days_of_cover: p.daysOfCover });
    }
  }

  const pctRows: StockPctCapRow[] = [];
  if (pctProducts.length) {
    const groups = [...new Set(pctProducts.flatMap(({ p }) => p.spAdGroups.map((g) => g.ad_group_id)))];
    const [targets, locks] = await Promise.all([
      stockBidCapRepository.spTargetsInAdGroups(i.dbName, i.marketplaceId, groups),
      stockBidCapRepository.pctLocks(i.dbName, i.marketplaceId, i.ruleId, pctProducts.map(({ p }) => p.asin)),
    ]);
    const byGroup = new Map<string, typeof targets>();
    for (const t of targets) byGroup.set(t.ad_group_id, [...(byGroup.get(t.ad_group_id) ?? []), t]);
    const limits = getBidLimits(i.marketplaceId);
    const now = Math.floor(Date.now() / 1000);
    for (const { p, band } of pctProducts) {
      for (const g of p.spAdGroups) {
        for (const t of byGroup.get(g.ad_group_id) ?? []) {
          const lock = lockPctCap(locks.get(`${p.asin}|${t.keyword_id}`), band, t.bid, limits, now);
          if (!lock) continue;
          pctRows.push({ ...lock, asin: p.asin, keyword_id: t.keyword_id, campaign_id: t.campaign_id ?? g.campaign_id, ad_group_id: t.ad_group_id, days_of_cover: p.daysOfCover });
        }
      }
    }
  }

  await stockBidCapRepository.replaceForRule(i.dbName, i.marketplaceId, i.ruleId, judgedAsins, amountRows, pctRows);
  if (!amountRows.length && !pctRows.length) return none;
  const { maxBidService } = await import('./max-bid.service.js');
  const lowered = await maxBidService.enforceStockCaps(i.userId, i.dbName, i.marketplaceId);
  const pctAsins = new Set(pctRows.map((r) => r.asin));
  return {
    products: new Set([...amountRows.map((r) => r.asin), ...pctAsins]).size,
    pctProducts: pctAsins.size,
    lowered,
  };
}

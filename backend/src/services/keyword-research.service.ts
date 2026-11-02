/**
 * Keywords for a new Sponsored Products campaign (B Mate `keyword_ideas`).
 *
 * 1. Gather, in code: Amazon's keyword recommendations for the products (v4, up to 200, with
 *    a suggested bid per match type), and the account's own search terms from ad groups that
 *    advertise these products (last 60 days).
 * 2. Cut, in code (utils/keyword-research.util.ts): one row per keyword, leave out keywords
 *    already running for these products, their negatives, searches made to read rather than
 *    buy, ASINs and terms that already spent with no sale; score; keep the best 150.
 * 3. Judge, with the AI (one call per product group, only the shortlist): which keywords are
 *    really about these products, which match type, and why. The AI never sets a number;
 *    bids come from code. With the AI off or failing, the scored order is used.
 *
 * Results are kept 6 hours per account, marketplace and product set.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { aiProvider } from '../lib/ai-provider.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { spCols } from '../utils/attribution-window.util.js';
import { groupKeywordRecommendations } from '../utils/campaign-create.util.js';
import {
  applyAiPicks, bidFor, fallbackPicks, groupProducts, markHighBids, mergeCandidates, normalizeKeyword, shortlist, tokens,
  MAX_PICKS, type AiPicks, type AmazonRec, type Candidate, type ExcludeReason, type MatchType, type KeywordPick, type ProductGroup, type ProductInfo, type SearchTermStat,
} from '../utils/keyword-research.util.js';
import { logger } from '../utils/logger.js';
import { seedsFor } from '../utils/google-keywords.util.js';
import { googleKeywordService, type GoogleStatus } from './google-keyword.service.js';

export const SEARCH_TERM_DAYS = 60;
const CACHE_MS = 6 * 3600 * 1000;
const CACHE_MAX = 200;

export interface KeywordResearch {
  products: Array<{ asin: string; title: string | null }>;
  picks: KeywordPick[];
  /** Shortlisted but not picked (best first), for "show more". */
  more: Array<{ keyword: string; match_type: MatchType; suggested_bid: number }>;
  not_relevant: string[];
  excluded: Partial<Record<ExcludeReason, number>>;
  sources: {
    amazon: number | 'unavailable';
    your_search_terms: number;
    /** Google Keyword Planner: status, keywords given a monthly volume, new ideas added. */
    google: { status: GoogleStatus; with_volume: number; ideas: number };
  };
  chosen_by: 'ai' | 'score';
  candidates: number;
  currency_min_bid: number | null;
  /** The account's usual cost per click (30 days), the fallback bid. */
  usual_cpc: number;
}

const cache = new Map<string, { at: number; value: KeywordResearch }>();

const marks = (n: number) => new Array(Math.max(n, 1)).fill('?').join(',');

async function read(dbName: string, sql: string, params: unknown[]): Promise<RowDataPacket[]> {
  const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(sql, params);
  return rows as RowDataPacket[];
}

/** Titles and parents of the products (the newest listing row per ASIN). */
export async function productInfo(dbName: string, marketplaceId: string, asins: string[]): Promise<ProductInfo[]> {
  if (!asins.length) return [];
  const rows = await read(dbName,
    `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title, MAX(parent_asin) AS parent_asin FROM product_report_data
      WHERE marketplace_id = ? AND UPPER(asin1) IN (${marks(asins.length)}) GROUP BY UPPER(asin1)`,
    [marketplaceId, ...asins]).catch(() => [] as RowDataPacket[]);
  const byAsin = new Map(rows.map((r) => [String(r['asin']), r]));
  return asins.map((a) => ({ asin: a, title: String(byAsin.get(a)?.['title'] ?? ''), parent_asin: (byAsin.get(a)?.['parent_asin'] as string | null) ?? null }));
}

/** Active products with a SKU (what "all products" means elsewhere in B Mate). */
export async function activeProducts(dbName: string, marketplaceId: string, limit = 1000): Promise<ProductInfo[]> {
  const rows = await read(dbName,
    `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title, MAX(parent_asin) AS parent_asin FROM product_report_data
      WHERE marketplace_id = ? AND asin1 IS NOT NULL AND asin1 <> '' AND seller_sku IS NOT NULL AND seller_sku <> ''
        AND COALESCE(status, '') LIKE 'Active%'
      GROUP BY UPPER(asin1) ORDER BY MAX(id) DESC LIMIT ${Math.max(1, Math.min(limit, 1000))}`,
    [marketplaceId]);
  return rows.map((r) => ({ asin: String(r['asin']), title: String(r['title'] ?? ''), parent_asin: (r['parent_asin'] as string | null) ?? null }));
}

/** Ad groups (and their campaigns) that advertise these products, from the product ad report. */
async function adGroupsOf(dbName: string, marketplaceId: string, asins: string[]): Promise<Array<{ campaign_id: string; ad_group_id: string }>> {
  const rows = await read(dbName,
    `SELECT DISTINCT campaign_id, ad_group_id FROM sp_advertised_product_report
      WHERE marketplace_id = ? AND UPPER(advertised_asin) IN (${marks(asins.length)})
        AND report_date >= DATE_SUB(CURDATE(), INTERVAL 90 DAY) AND ad_group_id IS NOT NULL AND ad_group_id <> ''`,
    [marketplaceId, ...asins]).catch(() => [] as RowDataPacket[]);
  return rows.map((r) => ({ campaign_id: String(r['campaign_id']), ad_group_id: String(r['ad_group_id']) }));
}

async function searchTermsOf(dbName: string, marketplaceId: string, adGroups: string[]): Promise<SearchTermStat[]> {
  if (!adGroups.length) return [];
  const c = spCols();
  const rows = await read(dbName,
    `SELECT search_term AS term, SUM(clicks) AS clicks, SUM(cost) AS spend, SUM(${c.orders}) AS orders, SUM(${c.sales}) AS sales
       FROM sp_search_term_report
      WHERE marketplace_id = ? AND ad_group_id IN (${marks(adGroups.length)})
        AND report_date >= DATE_SUB(CURDATE(), INTERVAL ${SEARCH_TERM_DAYS} DAY) AND search_term IS NOT NULL AND search_term <> ''
      GROUP BY search_term HAVING SUM(clicks) > 0
      ORDER BY SUM(${c.orders}) DESC, SUM(clicks) DESC LIMIT 2000`,
    [marketplaceId, ...adGroups]).catch(() => [] as RowDataPacket[]);
  return rows.map((r) => ({ term: String(r['term']), clicks: Number(r['clicks'] ?? 0), spend: Number(r['spend'] ?? 0), orders: Number(r['orders'] ?? 0), sales: Number(r['sales'] ?? 0) }));
}

/** Keyword texts already targeted in these ad groups, and the negatives on them or their campaigns. */
async function existingAndNegatives(dbName: string, marketplaceId: string, groups: Array<{ campaign_id: string; ad_group_id: string }>): Promise<{ existing: Set<string>; negatives: Set<string> }> {
  if (!groups.length) return { existing: new Set(), negatives: new Set() };
  const ag = [...new Set(groups.map((g) => g.ad_group_id))];
  const camps = [...new Set(groups.map((g) => g.campaign_id))];
  const [mirror, reported, negs] = await Promise.all([
    read(dbName,
      `SELECT keyword_text AS t FROM advertising_keyword_targeting
        WHERE marketplace_id = ? AND ad_group_id IN (${marks(ag.length)}) AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`,
      [marketplaceId, ...ag]).catch(() => [] as RowDataPacket[]),
    read(dbName,
      `SELECT keyword AS t FROM all_targeting_list
        WHERE marketplace_id = ? AND ad_group_id IN (${marks(ag.length)}) AND keyword IS NOT NULL AND keyword <> ''
          AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'`,
      [marketplaceId, ...ag]).catch(() => [] as RowDataPacket[]),
    read(dbName,
      `SELECT keyword_text AS t FROM advertising_negative_keywords
        WHERE marketplace_id = ? AND deleted_at IS NULL AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
          AND (campaign_id IN (${marks(camps.length)}) OR ad_group_id IN (${marks(ag.length)}))`,
      [marketplaceId, ...camps, ...ag]).catch(() => [] as RowDataPacket[]),
  ]);
  const set = (rows: RowDataPacket[]) => new Set(rows.map((r) => normalizeKeyword(String(r['t'] ?? ''))).filter(Boolean));
  return { existing: new Set([...set(mirror), ...set(reported)]), negatives: set(negs) };
}

async function accountCpc(dbName: string, marketplaceId: string, minBid: number): Promise<number> {
  const rows = await read(dbName,
    `SELECT SUM(cost) AS cost, SUM(clicks) AS clicks FROM sp_targeting_report
      WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)`,
    [marketplaceId]).catch(() => [] as RowDataPacket[]);
  const r = rows[0] ?? {};
  const cpc = Number(r['clicks']) > 0 ? Number(r['cost']) / Number(r['clicks']) : 0;
  return Math.max(minBid, Math.round(cpc * 100) / 100 || 0.5);
}

async function amazonRecs(dbName: string, marketplaceId: string, asins: string[]): Promise<AmazonRec[] | null> {
  try {
    const client = new AmazonAdvertisingClient(dbName, marketplaceId);
    const raw = await client.getKeywordTargetingSuggestions({ asins, maxResults: 200 });
    const rows = groupKeywordRecommendations(raw, null, 10 ** getBidLimits(marketplaceId).decimals);
    // Amazon's order is its rank (groupKeywordRecommendations sorts by it).
    return rows.map((r, i) => ({ keyword: String(r['keyword']), rank: i + 1, bid_info: (r['bid_info'] ?? {}) as AmazonRec['bid_info'] }));
  } catch (err) {
    logger.warn(`keyword-research: Amazon recommendations failed for ${dbName} ${marketplaceId}: ${(err as Error).message}`);
    return null;
  }
}

const AI_SYSTEM = [
  'You choose keywords for a new Amazon Sponsored Products campaign.',
  'You get the products (titles) and a shortlist of candidate keywords with facts: r = Amazon rank (1 = best), o = orders this search already brought in the seller\'s own campaigns, c = its clicks, v = monthly searches on GOOGLE (not Amazon), t = Google trend in percent (last 3 months against the 3 before), g = 1 when only Google suggested it.',
  'Amazon rank and orders are the strongest evidence. Google volume shows demand, not whether Amazon shoppers buy: prefer a keyword with Amazon evidence over a Google-only idea of similar meaning, and pick a Google-only idea only when it clearly describes these products.',
  `Pick up to ${MAX_PICKS} keywords a shopper would type to BUY these products. Leave out keywords about a different product, a different use, or another brand's name unless the product is that brand.`,
  'Match type: EXACT for proven, specific searches (orders, or a precise product phrase); PHRASE for strong but broader ones; BROAD for discovery.',
  'reason: one short plain sentence, no numbers you were not given, no em dashes. Put clearly unrelated candidates in not_relevant.',
  'Use only keywords from the list, spelled as given.',
].join('\n');

const AI_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { keyword: { type: 'string' }, match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] }, reason: { type: 'string' } },
        required: ['keyword', 'match_type', 'reason'], additionalProperties: false,
      },
    },
    not_relevant: { type: 'array', items: { type: 'string' } },
  },
  required: ['picks', 'not_relevant'], additionalProperties: false,
};

async function aiChoose(products: ProductInfo[], kept: Candidate[]): Promise<AiPicks | null> {
  if (!aiProvider.isEnabled() || !kept.length) return null;
  const payload = {
    products: products.slice(0, 20).map((p) => ({ asin: p.asin, title: p.title.slice(0, 200) })),
    candidates: kept.map((c) => ({
      k: c.keyword,
      ...(c.amazon_rank != null ? { r: c.amazon_rank } : {}),
      ...(c.search_term ? { o: c.search_term.orders, c: c.search_term.clicks } : {}),
      ...(c.google?.volume != null ? { v: c.google.volume } : {}),
      ...(c.google?.trend_pct != null ? { t: c.google.trend_pct } : {}),
      ...(c.google_idea && c.amazon_rank == null && !c.search_term ? { g: 1 } : {}),
    })),
  };
  try {
    const res = await aiProvider.complete([{ role: 'user', content: JSON.stringify(payload) }], {
      systemPrompt: AI_SYSTEM, maxTokens: 4000, jsonSchema: { name: 'keyword_picks', schema: AI_SCHEMA },
    });
    return JSON.parse(res.content) as AiPicks;
  } catch (err) {
    logger.warn(`keyword-research: AI choice failed, using the scored order: ${(err as Error).message}`);
    return null;
  }
}

export const keywordResearchService = {
  /** Keyword picks for one set of products (at most 50: one Amazon call). */
  async research(dbName: string, marketplaceId: string, asinsIn: string[]): Promise<KeywordResearch> {
    const asins = [...new Set(asinsIn.map((a) => String(a).trim().toUpperCase()).filter((a) => /^[A-Z0-9]{10}$/.test(a)))].slice(0, 50);
    if (!asins.length) throw new Error('Give at least one ASIN.');
    const key = `${dbName}|${marketplaceId}|${[...asins].sort().join(',')}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const limits = getBidLimits(marketplaceId);
    const minBid = limits.minBid ?? 0.02;
    const [products, recs, groups, cpc, maxBid] = await Promise.all([
      productInfo(dbName, marketplaceId, asins),
      amazonRecs(dbName, marketplaceId, asins),
      adGroupsOf(dbName, marketplaceId, asins),
      accountCpc(dbName, marketplaceId, minBid),
      import('../repositories/max-bid.repository.js')
        .then(({ maxBidRepository }) => maxBidRepository.getLimits(dbName, marketplaceId))
        .then((l) => l.max_bid.SP ?? null)
        .catch(() => null),
    ]);
    const [terms, ex] = await Promise.all([
      searchTermsOf(dbName, marketplaceId, [...new Set(groups.map((g) => g.ad_group_id))]),
      existingAndNegatives(dbName, marketplaceId, groups),
    ]);
    // Google: new ideas from the best Amazon keywords, proven terms and the titles, then the
    // search volume of every candidate (shared 30-day cache; skipped when Google is off).
    const seeds = seedsFor(
      [...(recs ?? []).slice(0, 10).map((r) => r.keyword), ...terms.filter((t) => t.orders > 0).slice(0, 5).map((t) => t.term)],
      products.map((p) => p.title), tokens,
    );
    const ideas = await googleKeywordService.ideas(marketplaceId, seeds, 300);
    const ideaKeys = new Set(ideas.ideas.map((i) => i.keyword));
    const vols = await googleKeywordService.volumes(marketplaceId, [...(recs ?? []).map((r) => r.keyword), ...terms.map((t) => t.term)].filter((k) => !ideaKeys.has(normalizeKeyword(k))));
    const candidates = mergeCandidates(recs ?? [], terms, vols.metrics, ideas.ideas);
    const googleStatus: GoogleStatus = ideas.status === 'unavailable' || vols.status === 'unavailable' ? 'unavailable' : vols.status;
    const { kept, excluded } = shortlist(candidates, products.map((p) => p.title), ex.existing, ex.negatives);
    const bid = (c: Candidate, m: MatchType) => bidFor(c, m, cpc, minBid, maxBid);
    const ai = await aiChoose(products, kept);
    const chosen = applyAiPicks(kept, ai, bid);
    const picks = markHighBids(chosen?.picks ?? fallbackPicks(kept, bid), cpc);
    const picked = new Set(picks.map((p) => normalizeKeyword(p.keyword)));
    const notRelevant = new Set((chosen?.not_relevant ?? []).map(normalizeKeyword));
    const more = kept
      .filter((c) => !picked.has(c.key) && !notRelevant.has(c.key))
      .slice(0, 60)
      .map((c) => ({ keyword: c.keyword, match_type: 'BROAD' as MatchType, suggested_bid: bid(c, 'BROAD') }));

    const value: KeywordResearch = {
      products: products.map((p) => ({ asin: p.asin, title: p.title ? p.title.slice(0, 120) : null })),
      picks, more, not_relevant: chosen?.not_relevant ?? [], excluded,
      sources: {
        amazon: recs ? recs.length : 'unavailable', your_search_terms: terms.filter((t) => t.orders > 0).length,
        google: { status: googleStatus, with_volume: candidates.filter((c) => c.google?.volume != null).length, ideas: candidates.filter((c) => c.google_idea).length },
      },
      chosen_by: chosen ? 'ai' : 'score',
      candidates: candidates.length,
      currency_min_bid: limits.minBid,
      usual_cpc: cpc,
    };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, { at: Date.now(), value });
    logger.info(`keyword-research: ${dbName} ${marketplaceId} asins=${asins.length} candidates=${candidates.length} shortlist=${kept.length} picks=${picks.length} by=${value.chosen_by} google=${googleStatus}`);
    return value;
  },

  /** "All products" (or a long list) split into groups of similar products. */
  async groups(dbName: string, marketplaceId: string, asins?: string[]): Promise<ProductGroup[]> {
    const products = asins?.length ? await productInfo(dbName, marketplaceId, asins) : await activeProducts(dbName, marketplaceId);
    return groupProducts(products);
  },

  /** For the tests. */
  clearCache(): void { cache.clear(); },
};

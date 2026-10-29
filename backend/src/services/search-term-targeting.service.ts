/**
 * "Is this search term already targeted?" for B Mate's search-term reads and the analysis.
 *
 * Three answers, never more than the data supports:
 *  - already_targeted: a live (not archived) keyword with the same text exists. Any evidence
 *    counts: the keyword mirror or the report-derived list. Where it is (campaign, ad group,
 *    match type) is listed, so a keyword in one campaign is not read as covering every one.
 *  - not_found: no keyword with that text in the COMPLETE, recent keyword mirror.
 *  - unknown: the mirror is missing, too old, or could not be read, so absence proves nothing.
 *
 * Sources, all read in bulk for one page of terms (no request per term):
 *  - advertising_keyword_targeting: every SP / SB keyword Amazon lists, replaced by bid-sync
 *    only after a listing that completed (keyword-entity.repository).
 *  - all_targeting_list: report-derived; only keywords that served lately. Positive evidence only.
 *  - advertising_negative_keywords: negatives, to say where a term is blocked.
 *  - advertising_product_targeting / advertising_negative_product_targeting: ASIN terms are
 *    product placements, checked against SP product targets (ASIN_SAME_AS), never as keywords.
 * Text is compared with normalizeKeywordText (case and spacing only; words are not changed).
 * Phrase and broad keywords whose words appear in the term are reported as "may match", not
 * as targeted: Amazon also matches plurals and close variants, which this cannot see.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { normalizeKeywordText, normalizedSql } from '../repositories/keyword-entity.repository.js';
import { asinFromSearchTerm, ASIN_SAME_AS } from '../repositories/product-target-entity.repository.js';

export type TargetingStatus = 'already_targeted' | 'not_found' | 'unknown';

/** The mirror is refreshed by the daily bid-sync; older than this and absence proves nothing. */
export const TARGETING_STALE_HOURS = 72;
/** At most this many phrase/broad keywords (and phrase negatives) are scanned for "may match". */
export const PHRASE_SCAN_CAP = 20_000;
const MAX_LISTED = 5;

export interface KeywordRow { text: string; match_type: string; campaign_id: string; ad_group_id: string; state?: string | null }
export interface NegativeRow { text: string; match_type: string; level: string; campaign_id: string; ad_group_id: string }
export interface AsinRow { asin: string; campaign_id: string; ad_group_id: string; level?: string }
export interface Source { campaign_id: string; ad_group_id: string }

export interface TargetingInput {
  /** Positive keywords whose normalised text equals one of the terms; null = could not be read. */
  exactText: KeywordRow[] | null;
  /** Phrase/broad keywords for "may match"; null = not read or over the scan cap. */
  phraseBroad: KeywordRow[] | null;
  negatives: NegativeRow[] | null;
  /** Keyword mirror state for this ad type: newest row (unix seconds) and row count; null = unreadable. */
  mirror: { at: number | null; rows: number } | null;
  productTargets: AsinRow[] | null;
  negatedAsins: AsinRow[] | null;
  productMirror: { at: number | null; rows: number } | null;
  /** SB product targets are not mirrored: ASIN terms are only checked for SP. */
  asinCheckable: boolean;
}

export interface TermTargeting {
  status: TargetingStatus;
  /** Live keywords with exactly this text: where, and with which match type (first 5). */
  targeted_in: Array<{ campaign_id: string; ad_group_id: string; match_type: string }>;
  targeted_in_source_campaign: boolean;
  /** Phrase/broad keywords whose words appear in the term (counts); null when not checked. */
  may_match_via: { phrase: number; broad: number } | null;
  /** Negatives with this text (or a phrase negative inside it) in a campaign the term ran in. */
  blocked_in_source: Array<{ campaign_id: string; ad_group_id: string | null; match_type: string }>;
  /** False when negatives could not be read: an empty blocked list then proves nothing. */
  blocked_checked: boolean;
  reason: string | null;
}

const words = (t: string): string[] => t.split(' ').filter(Boolean);
/** Phrase match: the keyword's words appear in the term, in order, next to each other. */
const containsPhrase = (term: string, kw: string): boolean => ` ${term} `.includes(` ${kw} `);
/** Broad match (as far as text shows): every keyword word appears somewhere in the term. */
const containsAll = (term: string, kw: string): boolean => { const t = new Set(words(term)); return words(kw).every((w) => t.has(w)); };
const isLive = (state: unknown): boolean => String(state ?? '').toUpperCase() !== 'ARCHIVED';

/** Why the keyword mirror cannot prove absence, or null when it can. */
export function mirrorProblem(m: { at: number | null; rows: number } | null, nowSec: number, what = 'keyword list'): string | null {
  if (!m) return `The ${what} could not be read.`;
  if (!m.rows || !m.at) return `No ${what} has been synced from Amazon for this account yet.`;
  const hours = (nowSec - m.at) / 3600;
  if (hours > TARGETING_STALE_HOURS) return `The ${what} was last synced ${Math.floor(hours / 24)} days ago, too old to prove a keyword is missing.`;
  return null;
}

/**
 * Classifies each term. Pure, for the tests. `terms` are normalised; `sources` are the
 * campaigns and ad groups each term ran in.
 */
export function classifyTerms(terms: Array<{ term: string; sources: Source[] }>, i: TargetingInput, nowSec: number): Map<string, TermTargeting> {
  const byText = new Map<string, KeywordRow[]>();
  for (const k of i.exactText ?? []) {
    if (!isLive(k.state)) continue;
    const t = normalizeKeywordText(k.text);
    byText.set(t, [...(byText.get(t) ?? []), k]);
  }
  const negs = (i.negatives ?? []).map((n) => ({ ...n, text: normalizeKeywordText(n.text) }));
  const pb = (i.phraseBroad ?? []).filter((k) => isLive(k.state)).map((k) => ({ ...k, text: normalizeKeywordText(k.text) }));
  const kwProblem = mirrorProblem(i.mirror, nowSec);
  const asinProblem = i.asinCheckable ? mirrorProblem(i.productMirror, nowSec, 'product target list') : 'Sponsored Brands product targets are not synced here, so ASIN terms cannot be checked.';

  const out = new Map<string, TermTargeting>();
  for (const { term, sources } of terms) {
    const campaigns = new Set(sources.map((s) => s.campaign_id));
    const groups = new Set(sources.map((s) => `${s.campaign_id}|${s.ad_group_id}`));
    const inSource = (campaignId: string, adGroupId: string | null, level: string) =>
      campaigns.has(campaignId) && (level.toUpperCase() === 'CAMPAIGN' || !adGroupId || groups.has(`${campaignId}|${adGroupId}`));
    const asin = asinFromSearchTerm(term);

    if (asin) {
      const a = asin.toLowerCase();
      const hits = (i.productTargets ?? []).filter((r) => r.asin.toLowerCase() === a);
      const blocked = (i.negatedAsins ?? []).filter((r) => r.asin.toLowerCase() === a && inSource(r.campaign_id, r.ad_group_id, r.level ?? ''));
      out.set(term, {
        status: hits.length ? 'already_targeted' : asinProblem || !i.productTargets ? 'unknown' : 'not_found',
        targeted_in: hits.slice(0, MAX_LISTED).map((r) => ({ campaign_id: r.campaign_id, ad_group_id: r.ad_group_id, match_type: 'PRODUCT' })),
        targeted_in_source_campaign: hits.some((r) => campaigns.has(r.campaign_id)),
        may_match_via: null,
        blocked_in_source: blocked.slice(0, MAX_LISTED).map((r) => ({ campaign_id: r.campaign_id, ad_group_id: r.ad_group_id || null, match_type: 'PRODUCT' })),
        blocked_checked: i.negatedAsins != null,
        reason: hits.length ? null : asinProblem,
      });
      continue;
    }

    const hits = byText.get(term) ?? [];
    const blocked = i.negatives == null ? [] : negs.filter((n) =>
      inSource(n.campaign_id, n.ad_group_id, n.level) &&
      (n.text === term || (n.match_type.toUpperCase().includes('PHRASE') && containsPhrase(term, n.text))));
    const status: TargetingStatus = hits.length ? 'already_targeted' : kwProblem || i.exactText == null ? 'unknown' : 'not_found';
    out.set(term, {
      status,
      targeted_in: hits.slice(0, MAX_LISTED).map((k) => ({ campaign_id: k.campaign_id, ad_group_id: k.ad_group_id, match_type: k.match_type.toUpperCase() })),
      targeted_in_source_campaign: hits.some((k) => campaigns.has(k.campaign_id)),
      may_match_via: i.phraseBroad == null ? null : {
        phrase: pb.filter((k) => k.match_type.toUpperCase() === 'PHRASE' && k.text !== term && containsPhrase(term, k.text)).length,
        broad: pb.filter((k) => k.match_type.toUpperCase() === 'BROAD' && k.text !== term && containsAll(term, k.text)).length,
      },
      blocked_in_source: blocked.slice(0, MAX_LISTED).map((n) => ({ campaign_id: n.campaign_id, ad_group_id: n.ad_group_id || null, match_type: n.match_type.toUpperCase() })),
      blocked_checked: i.negatives != null,
      reason: status === 'unknown' ? (kwProblem ?? 'The keyword list could not be read.') : null,
    });
  }
  return out;
}

const read = async (dbName: string, sql: string, params: unknown[]): Promise<RowDataPacket[] | null> =>
  getTenantPool(dbName).query<RowDataPacket[]>(sql, params).then(([r]) => r as RowDataPacket[]).catch(() => null);

export const searchTermTargeting = {
  /** Reads what is needed for `terms` (normalised) in a few bulk queries, then classifies them. */
  async check(dbName: string, marketplaceId: string, adType: 'SP' | 'SB', terms: Array<{ term: string; sources: Source[] }>): Promise<Map<string, TermTargeting>> {
    if (!terms.length) return new Map();
    const advType = adType === 'SB' ? 'SPONSORED_BRANDS' : 'SPONSORED_PRODUCTS';
    const texts = [...new Set(terms.map((t) => t.term))];
    const asins = texts.map((t) => asinFromSearchTerm(t)).filter((a): a is string => !!a).map((a) => a.toLowerCase());
    const marks = (n: number) => new Array(n).fill('?').join(',');
    const textIn = `${normalizedSql('%s')} IN (${marks(texts.length)})`;
    const asinCheckable = adType === 'SP';

    const [mirrorRows, exactMirror, exactReported, phraseBroad, negatives, productMirror, products, negProducts] = await Promise.all([
      read(dbName, `SELECT MAX(updated_at) AS at, COUNT(*) AS n FROM advertising_keyword_targeting WHERE marketplace_id = ? AND advertising_type = ?`, [marketplaceId, advType]),
      read(dbName,
        `SELECT keyword_text AS text, match_type, campaign_id, ad_group_id, state FROM advertising_keyword_targeting
          WHERE marketplace_id = ? AND advertising_type = ? AND match_type IN ('EXACT', 'PHRASE', 'BROAD') AND ${textIn.replace('%s', 'keyword_text')}`,
        [marketplaceId, advType, ...texts]),
      read(dbName,
        `SELECT COALESCE(NULLIF(keyword, ''), targeting) AS text, match_type, campaign_id, ad_group_id, ad_keyword_status AS state FROM all_targeting_list
          WHERE marketplace_id = ? AND match_type IN ('EXACT', 'PHRASE', 'BROAD') AND campaign_type ${adType === 'SB' ? "LIKE '%BRAND%'" : "NOT LIKE '%BRAND%'"}
            AND ${textIn.replace('%s', "COALESCE(NULLIF(keyword, ''), targeting)")}`,
        [marketplaceId, ...texts]),
      read(dbName,
        `SELECT keyword_text AS text, match_type, campaign_id, ad_group_id, state FROM advertising_keyword_targeting
          WHERE marketplace_id = ? AND advertising_type = ? AND match_type IN ('PHRASE', 'BROAD') AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
          LIMIT ${PHRASE_SCAN_CAP + 1}`,
        [marketplaceId, advType]),
      read(dbName,
        `SELECT keyword_text AS text, match_type, level, campaign_id, ad_group_id FROM advertising_negative_keywords
          WHERE marketplace_id = ? AND deleted_at IS NULL AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
            AND campaign_id IN (${marks(new Set(terms.flatMap((t) => t.sources.map((s) => s.campaign_id))).size || 1)})
          LIMIT ${PHRASE_SCAN_CAP + 1}`,
        [marketplaceId, ...(terms.some((t) => t.sources.length) ? [...new Set(terms.flatMap((t) => t.sources.map((s) => s.campaign_id)))] : [''])]),
      asinCheckable && asins.length
        ? read(dbName, `SELECT MAX(updated_at) AS at, COUNT(*) AS n FROM advertising_product_targeting WHERE marketplace_id = ? AND advertising_type = 'SPONSORED_PRODUCTS'`, [marketplaceId])
        : Promise.resolve([] as RowDataPacket[]),
      asinCheckable && asins.length
        ? read(dbName,
          `SELECT LOWER(TRIM(targeting_expression_value)) AS asin, campaign_id, ad_group_id FROM advertising_product_targeting
            WHERE marketplace_id = ? AND UPPER(targeting_expression_type) = '${ASIN_SAME_AS}' AND COALESCE(UPPER(product_targeting_state), '') <> 'ARCHIVED'
              AND LOWER(TRIM(targeting_expression_value)) IN (${marks(asins.length)})`,
          [marketplaceId, ...asins])
        : Promise.resolve([] as RowDataPacket[]),
      asinCheckable && asins.length
        ? read(dbName,
          `SELECT LOWER(TRIM(expression_value)) AS asin, campaign_id, ad_group_id, level FROM advertising_negative_product_targeting
            WHERE marketplace_id = ? AND deleted_at IS NULL AND UPPER(expression_type) = '${ASIN_SAME_AS}' AND COALESCE(UPPER(state), '') <> 'ARCHIVED'
              AND LOWER(TRIM(expression_value)) IN (${marks(asins.length)})`,
          [marketplaceId, ...asins])
        : Promise.resolve([] as RowDataPacket[]),
    ]);

    const str = (v: unknown) => String(v ?? '');
    const kw = (r: RowDataPacket): KeywordRow => ({ text: str(r['text']), match_type: str(r['match_type']), campaign_id: str(r['campaign_id']), ad_group_id: str(r['ad_group_id']), state: r['state'] == null ? null : str(r['state']) });
    const mirrorOf = (rows: RowDataPacket[] | null) => (rows ? { at: Number(rows[0]?.['at']) || null, rows: Number(rows[0]?.['n']) || 0 } : null);
    const exact = exactMirror == null && exactReported == null ? null : [...(exactMirror ?? []), ...(exactReported ?? [])].map(kw);
    return classifyTerms(terms, {
      exactText: exact,
      // Over the scan cap, "may match" is not reported rather than reported from part of the list.
      phraseBroad: phraseBroad && phraseBroad.length <= PHRASE_SCAN_CAP ? phraseBroad.map(kw) : null,
      negatives: negatives && negatives.length <= PHRASE_SCAN_CAP
        ? negatives.map((r) => ({ text: str(r['text']), match_type: str(r['match_type']), level: str(r['level']), campaign_id: str(r['campaign_id']), ad_group_id: str(r['ad_group_id']) }))
        : null,
      // The mirror alone decides whether absence is proven; the report list never does.
      mirror: exactMirror == null ? null : mirrorOf(mirrorRows),
      productTargets: products ? products.map((r) => ({ asin: str(r['asin']), campaign_id: str(r['campaign_id']), ad_group_id: str(r['ad_group_id']) })) : null,
      negatedAsins: negProducts ? negProducts.map((r) => ({ asin: str(r['asin']), campaign_id: str(r['campaign_id']), ad_group_id: str(r['ad_group_id']), level: str(r['level']) })) : null,
      productMirror: asinCheckable && asins.length ? mirrorOf(productMirror) : null,
      asinCheckable,
    }, Math.floor(Date.now() / 1000));
  },
};

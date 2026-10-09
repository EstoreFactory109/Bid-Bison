import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { KeywordEntity } from '../lib/amazon-advertising.client.js';

/**
 * The keyword ENTITY mirror: every SP / SB keyword Amazon lists for a marketplace,
 * stored in the tenant's `advertising_keyword_targeting` table by bid-sync.
 *
 * all_targeting_list is built from the targeting REPORTS, and Amazon's reports only
 * carry keywords that had activity — then targeting-sync drops anything older than 30
 * days. A keyword that never served, or that has been paused for a month, is therefore
 * absent from it, and the Keyword Harvesting "already a keyword?" checks used to offer
 * (and the harvesting rule used to re-create) such keywords as if they were new.
 */

/** Normalised text for "is this the same keyword?": case-, edge- and inner-whitespace-insensitive. */
export function normalizeKeywordText(text: unknown): string {
  return String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** SQL twin of normalizeKeywordText, for comparisons done inside a query. */
export const normalizedSql = (expr: string): string =>
  `LOWER(TRIM(REGEXP_REPLACE(${expr}, '[[:space:]]+', ' ')))`;

/** An ASIN-shaped search term — a product, to be targeted as a product, never as a keyword. */
export const ASIN_TERM_RE = /^b0[a-z0-9]{8}$/i;
export const asinTermSql = (expr: string): string =>
  `LOWER(TRIM(${expr})) REGEXP '^b0[a-z0-9]{8}$'`;

const INSERT_BATCH = 500;

export const keywordEntityRepository = {
  /**
   * Replace one ad type's keyword list for a marketplace with a fresh, COMPLETE listing.
   * Callers must only pass a listing that finished — a partial one would delete keywords
   * that still exist.
   */
  async replaceKeywordEntities(
    dbName: string,
    marketplaceId: string,
    advertisingType: 'SPONSORED_PRODUCTS' | 'SPONSORED_BRANDS',
    entities: KeywordEntity[],
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        `DELETE FROM advertising_keyword_targeting WHERE marketplace_id = ? AND advertising_type = ?`,
        [marketplaceId, advertisingType],
      );
      for (let i = 0; i < entities.length; i += INSERT_BATCH) {
        const batch = entities.slice(i, i + INSERT_BATCH);
        await conn.query(
          `INSERT INTO advertising_keyword_targeting
             (advertising_type, campaign_id, ad_group_id, keyword_id, keyword_text, match_type,
              bid, state, marketplace_id, created_at, updated_at)
           VALUES ?`,
          [batch.map((e) => [
            advertisingType, e.campaignId, e.adGroupId, e.keywordId,
            e.keywordText.slice(0, 200), e.matchType, e.bid, e.state, marketplaceId, now, now,
          ])],
        );
      }
      await conn.commit();
      return entities.length;
    } catch (err) {
      await conn.rollback().catch(() => null);
      throw err;
    } finally {
      conn.release();
    }
  },

  /**
   * Normalised texts that already exist in one campaign and must not be harvested into it
   * again: live (non-archived) keywords of any match type, and negative keywords at the
   * campaign or ad-group level (a positive keyword there could never serve).
   */
  async listBlockedTermsForCampaign(
    pool: Pool,
    marketplaceId: string,
    campaignId: string,
  ): Promise<Set<string>> {
    const read = async (sql: string, params: unknown[]): Promise<RowDataPacket[]> => {
      const [rows] = await pool.query<RowDataPacket[]>(sql, params)
        .catch(() => [[] as RowDataPacket[], null]);
      return rows as RowDataPacket[];
    };
    const [keywords, negatives] = await Promise.all([
      read(
        `SELECT keyword_text AS kw FROM advertising_keyword_targeting
          WHERE marketplace_id = ? AND campaign_id = ?
            AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
            AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`,
        [marketplaceId, campaignId],
      ),
      read(
        `SELECT keyword_text AS kw FROM advertising_negative_keywords
          WHERE marketplace_id = ? AND campaign_id = ? AND deleted_at IS NULL
            AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`,
        [marketplaceId, campaignId],
      ),
    ]);
    const out = new Set<string>();
    for (const r of [...keywords, ...negatives]) {
      const k = normalizeKeywordText(r['kw']);
      if (k) out.add(k);
    }
    return out;
  },
};

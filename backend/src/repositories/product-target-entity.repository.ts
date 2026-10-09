import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { ProductTargetEntity } from '../lib/amazon-advertising.client.js';
import { ASIN_TERM_RE } from './keyword-entity.repository.js';

/**
 * ASIN search terms and the Sponsored Products PRODUCT targets they are harvested into.
 *
 * A shopper's search term that is an ASIN ("b0c1x2y3z4") means Amazon showed the ad on that
 * product's page. Amazon's own practice for harvesting one is a manual product target on the
 * ASIN (`asin="B0C1X2Y3Z4"`, expression ASIN_SAME_AS) — and for blocking one, a negative
 * product target. Creating the ten characters as a keyword (or negative keyword) would act on
 * shoppers typing them, not on the product placement.
 *
 * "Is this ASIN already targeted?" reads three sources, because none is complete alone:
 *   - all_targeting_list: the report-derived list (`targeting` = 'asin="B0…"', match type
 *     TARGETING_EXPRESSION). Only targets that served in the last 30 days.
 *   - advertising_product_targeting: every SP targeting clause, mirrored from Amazon by
 *     bid-sync (replaceProductTargetEntities below), served or not.
 *   - advertising_negative_product_targeting: negative product targets (negative-sync) — an
 *     ASIN the seller has blocked is not offered back as a target.
 */

/** The canonical (upper-case) ASIN when a search term is ASIN-shaped, else null. */
export function asinFromSearchTerm(term: unknown): string | null {
  const t = String(term ?? '').trim();
  return ASIN_TERM_RE.test(t) ? t.toUpperCase() : null;
}

/** The ASIN in a report targeting text `asin="B0…"` (lower-case), else null. Not asin-expanded. */
export function asinFromTargetingText(text: unknown): string | null {
  const m = /^asin="(b0[a-z0-9]{8})"$/i.exec(String(text ?? '').trim());
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * SQL twin of asinFromTargetingText: the lower-case ASIN of a report targeting expression
 * `asin="B0…"`, NULL for anything else (keywords, asin-expanded, category, auto groups).
 */
export const asinFromTargetingSql = (expr: string): string =>
  `(CASE WHEN LOWER(TRIM(${expr})) REGEXP '^asin="b0[a-z0-9]{8}"$' ` +
  `THEN SUBSTRING(LOWER(TRIM(${expr})), 7, 10) END)`;

/** The expression type Amazon uses for a single-ASIN product target (SP v3). */
export const ASIN_SAME_AS = 'ASIN_SAME_AS';

const INSERT_BATCH = 500;

export const productTargetEntityRepository = {
  /**
   * Replace the marketplace's SP targeting-clause mirror with a fresh, COMPLETE listing.
   * Callers must only pass a listing that finished — a partial one would delete targets that
   * still exist, and the harvest would then offer (and create) duplicates.
   */
  async replaceProductTargetEntities(
    dbName: string,
    marketplaceId: string,
    entities: ProductTargetEntity[],
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const now = Math.floor(Date.now() / 1000);
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.query(
        `DELETE FROM advertising_product_targeting WHERE marketplace_id = ? AND advertising_type = 'SPONSORED_PRODUCTS'`,
        [marketplaceId],
      );
      for (let i = 0; i < entities.length; i += INSERT_BATCH) {
        const batch = entities.slice(i, i + INSERT_BATCH);
        await conn.query(
          `INSERT INTO advertising_product_targeting
             (advertising_type, campaign_id, ad_group_id, target_id,
              targeting_expression_type, targeting_expression_value,
              resolved_expression_type, resolved_expression_value,
              product_targeting_state, bid, targeting_type, marketplace_id, created_at, updated_at)
           VALUES ?`,
          [batch.map((e) => [
            'SPONSORED_PRODUCTS', e.campaignId, e.adGroupId, e.targetId,
            e.expressionType.slice(0, 100), e.expressionValue.slice(0, 100),
            e.resolvedExpressionType.slice(0, 100), e.resolvedExpressionValue.slice(0, 100),
            e.state, e.bid ?? 0, e.targetingType, marketplaceId, now, now,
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
   * Lower-case ASINs that must not be harvested into one campaign again: live (non-archived)
   * single-ASIN product targets there, from the report-derived list and the full mirror, and
   * ASINs negatively targeted there (a target next to a negative of the same ASIN never serves).
   */
  async listTargetedAsinsForCampaign(
    pool: Pool,
    marketplaceId: string,
    campaignId: string,
  ): Promise<Set<string>> {
    const read = async (sql: string, params: unknown[]): Promise<RowDataPacket[]> => {
      const [rows] = await pool.query<RowDataPacket[]>(sql, params)
        .catch(() => [[] as RowDataPacket[], null]);
      return (rows ?? []) as RowDataPacket[];
    };
    const [reported, mirrored, negatives] = await Promise.all([
      read(
        `SELECT ${asinFromTargetingSql('targeting')} AS asin FROM all_targeting_list
          WHERE marketplace_id = ? AND campaign_id = ?
            AND match_type = 'TARGETING_EXPRESSION'
            AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'`,
        [marketplaceId, campaignId],
      ),
      read(
        `SELECT LOWER(TRIM(targeting_expression_value)) AS asin FROM advertising_product_targeting
          WHERE marketplace_id = ? AND campaign_id = ?
            AND UPPER(targeting_expression_type) = '${ASIN_SAME_AS}'
            AND COALESCE(UPPER(product_targeting_state), '') <> 'ARCHIVED'`,
        [marketplaceId, campaignId],
      ),
      read(
        `SELECT LOWER(TRIM(expression_value)) AS asin FROM advertising_negative_product_targeting
          WHERE marketplace_id = ? AND campaign_id = ? AND deleted_at IS NULL
            AND UPPER(expression_type) = '${ASIN_SAME_AS}'
            AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`,
        [marketplaceId, campaignId],
      ),
    ]);
    const out = new Set<string>();
    for (const r of [...reported, ...mirrored, ...negatives]) {
      const a = String(r['asin'] ?? '').trim().toLowerCase();
      if (a) out.add(a);
    }
    return out;
  },

  /**
   * ASINs already negatively targeted in one campaign, keyed `${adGroupId}|${asin}` (asin
   * lower-case). A campaign-level negative is keyed `*|${asin}` — it covers every ad group.
   */
  async listNegatedAsinsForCampaign(
    pool: Pool,
    marketplaceId: string,
    campaignId: string,
  ): Promise<Set<string>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT level, ad_group_id, LOWER(TRIM(expression_value)) AS asin
         FROM advertising_negative_product_targeting
        WHERE marketplace_id = ? AND campaign_id = ? AND deleted_at IS NULL
          AND UPPER(expression_type) = '${ASIN_SAME_AS}'
          AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`,
      [marketplaceId, campaignId],
    ).catch(() => [[] as RowDataPacket[], null]);
    const out = new Set<string>();
    for (const r of (rows ?? []) as RowDataPacket[]) {
      const asin = String(r['asin'] ?? '');
      if (!asin) continue;
      const ag = String(r['ad_group_id'] ?? '');
      out.add(String(r['level'] ?? '').toUpperCase() === 'CAMPAIGN' || !ag ? `*|${asin}` : `${ag}|${asin}`);
    }
    return out;
  },

  /**
   * The live (non-archived) ad groups of one campaign, from the ad-group sync. A negative
   * product target is created per ad group (/sp/negativeTargets), so blocking an ASIN in a
   * campaign means one negative in each of its ad groups.
   */
  async listAdGroupIdsForCampaign(
    pool: Pool,
    marketplaceId: string,
    campaignId: string,
  ): Promise<string[]> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT ad_group_id FROM advertising_campaign_ad_groups
        WHERE marketplace_id = ? AND campaign_id = ?
          AND NULLIF(ad_group_id, '') IS NOT NULL
          AND COALESCE(UPPER(ad_group_state), '') <> 'ARCHIVED'`,
      [marketplaceId, campaignId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return ((rows ?? []) as RowDataPacket[]).map((r) => String(r['ad_group_id'])).filter(Boolean);
  },
};

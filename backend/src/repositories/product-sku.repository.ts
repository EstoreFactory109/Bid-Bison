/**
 * product-sku.repository.ts — the seller SKU of each ASIN, from the account's own reports
 * (the SP advertised-product report, then the listings). Sellers must create product ads by
 * SKU, so every path that creates one reads it here (B Mate campaign tools, Autopilot's
 * harvest campaigns).
 */

import type { Pool, RowDataPacket } from 'mysql2/promise';

/** Upper-case ASIN -> SKU for the ASINs this seller has a SKU for; the rest are left out. Throws on a DB error. */
export async function loadSkusByAsin(pool: Pool, marketplaceId: string, asins: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(asins.map((a) => String(a).toUpperCase()).filter(Boolean))];
  if (!wanted.length) return new Map();
  const marks = wanted.map(() => '?').join(',');
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT UPPER(asin) AS asin, MAX(sku) AS sku FROM (
       SELECT advertised_asin AS asin, advertised_sku AS sku FROM sp_advertised_product_report WHERE marketplace_id = ? AND advertised_asin IN (${marks})
       UNION ALL SELECT asin1, seller_sku FROM product_report_data WHERE marketplace_id = ? AND asin1 IN (${marks})
     ) x WHERE sku IS NOT NULL AND sku <> '' GROUP BY UPPER(asin)`,
    [marketplaceId, ...wanted, marketplaceId, ...wanted],
  );
  return new Map((rows as RowDataPacket[]).map((r) => [String(r['asin']), String(r['sku'])]));
}

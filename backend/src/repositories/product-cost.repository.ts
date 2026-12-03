/**
 * The seller's cost of goods per product (`product_costs`, see its migration). The table is
 * created on first use per tenant; a failed create is retried on the next call.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { productCostSchemaService } from '../services/user-db-migration.service.js';
import { nowSec } from '../utils/time.util.js';
import { logger } from '../utils/logger.js';

const ready = new Map<string, Promise<void>>();

function ensure(dbName: string): Promise<void> {
  let run = ready.get(dbName);
  if (!run) {
    run = productCostSchemaService.ensureForTenant(dbName).catch((err: unknown) => {
      ready.delete(dbName);
      logger.warn(`product-costs: table not ready for ${dbName} - ${(err as Error).message}`);
      throw err;
    });
    ready.set(dbName, run);
  }
  return run;
}

export const productCostRepository = {
  /** Unit cost per ASIN (upper case) for one marketplace. */
  async costs(dbName: string, marketplaceId: string): Promise<Map<string, { unit_cost: number; updated_at: number | null }>> {
    await ensure(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      'SELECT asin, unit_cost, updated_at FROM product_costs WHERE marketplace_id = ?', [marketplaceId]);
    return new Map(rows.map((r) => [String(r['asin']).toUpperCase(), { unit_cost: Number(r['unit_cost']), updated_at: r['updated_at'] == null ? null : Number(r['updated_at']) }]));
  },

  /** Saves unit costs; a null cost removes the product's row. Returns how many were saved and removed. */
  async save(
    dbName: string, marketplaceId: string, items: Array<{ asin: string; unit_cost: number | null }>, userId: number | null,
  ): Promise<{ saved: number; removed: number }> {
    await ensure(dbName);
    const pool = getTenantPool(dbName);
    const set = items.filter((i) => i.unit_cost != null);
    const drop = items.filter((i) => i.unit_cost == null).map((i) => i.asin);
    const now = nowSec();
    if (set.length) {
      await pool.query(
        `INSERT INTO product_costs (marketplace_id, asin, unit_cost, updated_by, updated_at) VALUES ${set.map(() => '(?, ?, ?, ?, ?)').join(',')}
         ON DUPLICATE KEY UPDATE unit_cost = VALUES(unit_cost), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)`,
        set.flatMap((i) => [marketplaceId, i.asin, i.unit_cost, userId, now]));
    }
    if (drop.length) {
      await pool.query(`DELETE FROM product_costs WHERE marketplace_id = ? AND asin IN (${drop.map(() => '?').join(',')})`, [marketplaceId, ...drop]);
    }
    return { saved: set.length, removed: drop.length };
  },
};

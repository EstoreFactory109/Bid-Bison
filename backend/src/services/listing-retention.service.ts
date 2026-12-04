import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';

/**
 * Old listings snapshots in `product_report_data`, removed without losing what readers need.
 *
 * Every listings fetch appends a full copy of the catalogue (tagged with its
 * system_event_process_id) and nothing removed the old copies: 28 GB over 314 tenants, 21 GB of
 * it Trueline Automotive (6.9M rows), against a 5.6 GB MySQL buffer pool, so every large read
 * went to disk and pushed other tenants out of the cache (Dashboard 0 of 5 sections, 4 Dec 2026).
 *
 * What old rows carry that new rows do not (every reader was checked, Dec 2026):
 *  - parent_asin and brand_name: written by the catalog sync on the rows present at the time and
 *    never copied onto later snapshots; image_url is copied forward only after the catalog sync.
 *  - Which SKU / ASIN pairs ever existed: ads on delisted SKUs map to an ASIN through them, the
 *    Product List and several MAX(id)-per-ASIN reads list every pair ever seen.
 *  - The earliest open_date (the "new product" launch date) and the oldest created_at of a pair.
 *  - Price 7+ days ago (price change alert) and rows 3+ days old (out-of-stock duration).
 *
 * So a row is KEPT when any of these holds, and only the rest is deleted:
 *  1. it is the FIRST or the LAST row of its (marketplace, seller_sku, asin1) pair: every pair
 *     stays, MAX(id) per SKU / ASIN is unchanged, and the first row keeps the earliest
 *     open_date / created_at; also its last row with status Active (the popup and B Mate list an
 *     ASIN that was ever Active, with that row's SKU and title);
 *  2. it is newer than KEEP_DAYS (the 7-day price window and the 3-day duration with room);
 *  3. it belongs to the newest snapshot of its marketplace (sales-snapshot product counts);
 *  4. it has no system_event_process_id (catalog-only and stock-sync rows: few, and sometimes
 *     the only place an advertised but unlisted ASIN keeps its title and picture).
 * Before deleting, parent_asin / brand_name / image_url are filled in on the kept rows of each
 * ASIN where empty, from the ASIN's own rows (the MAX every reader already takes), so the values
 * readers see do not change and the catalog sync does not re-fetch the ASINs.
 *
 * Batched by primary key range, rows created after the run started are never touched, and a dry
 * run (the default) only counts.
 */
export const LISTING_KEEP_DAYS = 14;
const DELETE_BATCH_IDS = 20_000;
const PAUSE_BETWEEN_BATCHES_MS = 200;

export interface ListingRetentionResult {
  dbName: string;
  dryRun: boolean;
  rows: number;
  kept_pairs: number;
  deletable: number;
  deleted: number;
  filled: number;
  ms: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The WHERE part deciding a row may go (alias p, keep table k LEFT JOINed). Pure, for the tests. */
export function deletableSql(newestEvents: readonly number[]): string {
  const ev = newestEvents.filter((n) => Number.isInteger(n));
  return [
    'k.id IS NULL',
    'p.created_at < ?',
    'p.system_event_process_id IS NOT NULL',
    ...(ev.length ? [`p.system_event_process_id NOT IN (${ev.join(',')})`] : []),
  ].join(' AND ');
}

async function newestEventIds(conn: PoolConnection): Promise<number[]> {
  const [mkts] = await conn.query<RowDataPacket[]>(`SELECT DISTINCT marketplace_id FROM product_report_data`);
  const out: number[] = [];
  for (const m of mkts) {
    const [r] = await conn.query<RowDataPacket[]>(
      `SELECT system_event_process_id AS ev FROM product_report_data
        WHERE marketplace_id <=> ? AND system_event_process_id IS NOT NULL ORDER BY id DESC LIMIT 1`,
      [m['marketplace_id']],
    );
    if (r[0]?.['ev'] != null) out.push(Number(r[0]['ev']));
  }
  return out;
}

export const listingRetentionService = {
  /**
   * Gives the space of deleted rows back to the disk (InnoDB rebuilds the table online; reads and
   * writes carry on). Run after `run` with dryRun false. Returns the table size before / after.
   */
  async optimize(dbName: string): Promise<{ before_mb: number; after_mb: number; ms: number }> {
    const started = Date.now();
    // One connection: the size is read with the statistics cache off, else MySQL shows the old size.
    const conn = await getTenantPool(dbName).getConnection();
    try {
      await conn.query('SET SESSION information_schema_stats_expiry = 0');
      // OPTIMIZE needs a short exclusive lock; while it waits behind a long read, every new query
      // on the table queues behind it. Give up after 20 s instead (the caller reports a skip).
      await conn.query('SET SESSION lock_wait_timeout = 20');
      const size = async (): Promise<number> => {
        const [[r]] = await conn.query<RowDataPacket[]>(
          `SELECT ROUND((DATA_LENGTH + INDEX_LENGTH) / 1048576) AS mb FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_report_data'`,
        );
        return Number(r?.['mb'] ?? 0);
      };
      const before = await size();
      await conn.query('OPTIMIZE TABLE product_report_data');
      const after = await size();
      logger.info(`listing-retention: ${dbName} optimized ${before} MB -> ${after} MB, ${Date.now() - started} ms`);
      return { before_mb: before, after_mb: after, ms: Date.now() - started };
    } finally {
      conn.release();
    }
  },

  async run(dbName: string, opts: { dryRun?: boolean; keepDays?: number } = {}): Promise<ListingRetentionResult> {
    const dryRun = opts.dryRun !== false;
    const started = Date.now();
    const cutoff = Math.floor(started / 1000) - (opts.keepDays ?? LISTING_KEEP_DAYS) * 86_400;
    const conn = await getTenantPool(dbName).getConnection();
    try {
      const [[edge]] = await conn.query<RowDataPacket[]>(`SELECT MAX(id) AS max_id, COUNT(*) AS n FROM product_report_data`);
      const maxId = Number(edge?.['max_id'] ?? 0);
      const rows = Number(edge?.['n'] ?? 0);
      const result: ListingRetentionResult = { dbName, dryRun, rows, kept_pairs: 0, deletable: 0, deleted: 0, filled: 0, ms: 0 };
      if (!maxId) return { ...result, ms: Date.now() - started };

      const newest = await newestEventIds(conn);

      // 1. First and last row of every pair (one pass over the table).
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_pairs');
      await conn.query(
        `CREATE TEMPORARY TABLE _lr_pairs
         SELECT MIN(id) AS first_id, MAX(id) AS last_id,
                MAX(CASE WHEN UPPER(COALESCE(status, '')) = 'ACTIVE' THEN id END) AS active_id
           FROM product_report_data
          WHERE id <= ? GROUP BY marketplace_id, seller_sku, asin1`,
        [maxId],
      );
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_keep');
      await conn.query(`CREATE TEMPORARY TABLE _lr_keep (id BIGINT NOT NULL PRIMARY KEY)`);
      await conn.query(`INSERT IGNORE INTO _lr_keep (id) SELECT first_id FROM _lr_pairs`);
      await conn.query(`INSERT IGNORE INTO _lr_keep (id) SELECT last_id FROM _lr_pairs`);
      await conn.query(`INSERT IGNORE INTO _lr_keep (id) SELECT active_id FROM _lr_pairs WHERE active_id IS NOT NULL`);
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_pairs');
      const [[kp]] = await conn.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM _lr_keep`);
      result.kept_pairs = Number(kp?.['n'] ?? 0);

      const where = deletableSql(newest);
      const [[cnt]] = await conn.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM product_report_data p LEFT JOIN _lr_keep k ON k.id = p.id WHERE p.id <= ? AND ${where}`,
        [maxId, cutoff],
      );
      result.deletable = Number(cnt?.['n'] ?? 0);
      if (dryRun || !result.deletable) return { ...result, ms: Date.now() - started };

      // 2. Values only old rows carry, onto the rows that stay (only where empty).
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_attr');
      await conn.query(
        `CREATE TEMPORARY TABLE _lr_attr (KEY k (marketplace_id, asin1))
         SELECT marketplace_id, asin1,
                MAX(NULLIF(parent_asin, '')) AS parent_asin,
                MAX(NULLIF(brand_name, '')) AS brand_name,
                MAX(NULLIF(image_url, '')) AS image_url
           FROM product_report_data WHERE id <= ? AND asin1 IS NOT NULL
          GROUP BY marketplace_id, asin1`,
        [maxId],
      );
      // In primary key batches, like the delete: one UPDATE over a large table holds row locks for
      // minutes and the pipeline's own listings writes would wait on them.
      const [[lo]] = await conn.query<RowDataPacket[]>(`SELECT MIN(id) AS min_id FROM product_report_data`);
      const minId = Number(lo?.['min_id'] ?? 1);
      for (let from = minId; from <= maxId; from += DELETE_BATCH_IDS) {
        const to = Math.min(from + DELETE_BATCH_IDS - 1, maxId);
        const [fill] = await conn.query<ResultSetHeader>(
          `UPDATE product_report_data p
             JOIN _lr_attr a ON a.marketplace_id <=> p.marketplace_id AND a.asin1 = p.asin1
              SET p.parent_asin = COALESCE(NULLIF(p.parent_asin, ''), a.parent_asin),
                  p.brand_name  = COALESCE(NULLIF(p.brand_name, ''), a.brand_name),
                  p.image_url   = COALESCE(NULLIF(p.image_url, ''), a.image_url)
            WHERE p.id BETWEEN ? AND ?
              AND (p.id IN (SELECT id FROM _lr_keep) OR p.created_at >= ? OR p.system_event_process_id IS NULL
                   ${newest.length ? `OR p.system_event_process_id IN (${newest.join(',')})` : ''})
              AND ((NULLIF(p.parent_asin, '') IS NULL AND a.parent_asin IS NOT NULL)
                OR (NULLIF(p.brand_name, '') IS NULL AND a.brand_name IS NOT NULL)
                OR (NULLIF(p.image_url, '') IS NULL AND a.image_url IS NOT NULL))`,
          [from, to, cutoff],
        );
        result.filled += fill.affectedRows;
      }

      // 3. Delete in primary key batches.
      for (let from = minId; from <= maxId; from += DELETE_BATCH_IDS) {
        const to = Math.min(from + DELETE_BATCH_IDS - 1, maxId);
        const [del] = await conn.query<ResultSetHeader>(
          `DELETE p FROM product_report_data p LEFT JOIN _lr_keep k ON k.id = p.id WHERE p.id BETWEEN ? AND ? AND ${where}`,
          [from, to, cutoff],
        );
        result.deleted += del.affectedRows;
        if (del.affectedRows) await sleep(PAUSE_BETWEEN_BATCHES_MS);
      }
      result.ms = Date.now() - started;
      logger.info(`listing-retention: ${dbName} deleted=${result.deleted} of rows=${rows}, filled=${result.filled}, ${result.ms} ms`);
      return result;
    } finally {
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_keep').catch(() => undefined);
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_attr').catch(() => undefined);
      await conn.query('DROP TEMPORARY TABLE IF EXISTS _lr_pairs').catch(() => undefined);
      conn.release();
    }
  },
};

/**
 * Orders reports eStore Factory (SellerQI) already fetched from Amazon and shares with Bid Bison, so the seller's one Amazon
 * allowance is not spent twice. The backend keeps each message in the master table `esf_shared_documents`
 * (POST /internal/v1/data/documents); this step downloads the file from `<ESF_BASE_URL><path>` with its token and, by
 * BIDBISON_SHARED_ORDERS:
 *   own     - nothing (the default; Bid Bison asks Amazon as before)
 *   compare - Bid Bison still asks Amazon; for each marketplace day wholly inside the file's window that Bid Bison already
 *             fetched, units per ASIN are compared with order_report_data and the result is the row's note
 *   shared  - the file is saved exactly as Bid Bison's own orders report would be (saveSpApiReport: replace by order), and the
 *             pending orders events of those days are closed, so Amazon is not asked for them. The requester holds new orders
 *             events back SHARED_ORDERS_WAIT_HOURS (12) for a file to arrive, then asks Amazon as before.
 * Both apps count a day in the marketplace's own time zone (marketplaceDate), so the days line up.
 */
import { gunzipSync } from 'node:zlib';
import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { saveSpApiReport, parseTsv } from '../savers/spApiSaver';
import { marketplaceDate } from '../utils/marketplaceTimezone';
import { regionLabel } from '../utils/marketplaceRegion';
import { isForeignSalesChannel } from '../utils/salesChannel';
import { logger } from '../utils/logger';
import { ORDERS_EVENT, sharedOrdersMode, type SharedOrdersMode } from '../utils/sharedOrders';

const ORDERS_REPORT = 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL';
const MAX_ATTEMPTS = 3;
const BATCH = 20;
const DAY_MS = 86_400_000;

/** The marketplace days that lie wholly inside [from, to] (ISO times). */
export function fullMarketplaceDays(from: string, to: string, marketplaceId: string): string[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  const first = marketplaceDate(new Date(start).toISOString(), marketplaceId);
  const last = marketplaceDate(new Date(end).toISOString(), marketplaceId);
  if (!first || !last || first > last) return [];
  const days: string[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += DAY_MS) days.push(new Date(t).toISOString().slice(0, 10));
  // the first day counts only when the window starts at its first moment, the last only when it ends at its last
  const startsDay = marketplaceDate(new Date(start - 1).toISOString(), marketplaceId) !== first;
  const endsDay = marketplaceDate(new Date(end + 1).toISOString(), marketplaceId) !== last;
  return days.filter((d, i) => (i > 0 || startsDay) && (i < days.length - 1 || endsDay));
}

/** Units per marketplace day and ASIN of the file's lines for this marketplace (other stores' lines left out, as saveTsv does). */
export function unitsByDay(rows: Record<string, string>[], marketplaceId: string, days: Set<string>): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (isForeignSalesChannel(r.sales_channel, marketplaceId)) continue;
    const day = r.purchase_date ? marketplaceDate(r.purchase_date, marketplaceId) : null;
    if (!day || !days.has(day) || !r.asin) continue;
    const qty = Number.parseInt(r.quantity ?? '', 10);
    if (!Number.isFinite(qty)) continue;
    const m = out.get(day) ?? out.set(day, new Map()).get(day)!;
    m.set(r.asin, (m.get(r.asin) ?? 0) + qty);
  }
  return out;
}

export interface DayDifference { day: string; asin: string; shared: number; own: number }

export function compareDays(shared: Map<string, Map<string, number>>, own: Map<string, Map<string, number>>, days: string[]): { same: number; differ: DayDifference[] } {
  let same = 0;
  const differ: DayDifference[] = [];
  for (const day of days) {
    const a = shared.get(day) ?? new Map<string, number>();
    const b = own.get(day) ?? new Map<string, number>();
    let ok = true;
    for (const asin of new Set([...a.keys(), ...b.keys()])) {
      const s = a.get(asin) ?? 0, o = b.get(asin) ?? 0;
      if (s !== o) { ok = false; differ.push({ day, asin, shared: s, own: o }); }
    }
    if (ok) same++;
  }
  return { same, differ };
}

interface SharedRow extends mysql.RowDataPacket {
  id: number; user_id: number; db_name: string; document_id: string; marketplace_id: string; range_from: string; range_to: string;
  path: string; token: string; gzip: number; attempts: number;
}

async function ownUnits(conn: mysql.Connection, marketplaceId: string, days: string[]): Promise<Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, number>>();
  if (!days.length) return out;
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT DATE_FORMAT(purchase_date_n, '%Y-%m-%d') AS d, asin, SUM(quantity) AS q FROM order_report_data
     WHERE marketplace_id = ? AND purchase_date_n IN (${days.map(() => '?').join(',')}) AND asin <> '' GROUP BY d, asin`,
    [marketplaceId, ...days],
  );
  for (const r of rows) {
    const m = out.get(String(r.d)) ?? out.set(String(r.d), new Map()).get(String(r.d))!;
    m.set(String(r.asin), Number(r.q) || 0);
  }
  return out;
}

/** The days Bid Bison's own orders events already finished (done or no data). */
async function ownFetchedDays(conn: mysql.Connection, marketplaceId: string, days: string[]): Promise<Set<string>> {
  if (!days.length) return new Set();
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(event_date, '%Y-%m-%d') AS d FROM system_event_processes
     WHERE LOWER(event_name) = ? AND marketplace_id = ? AND event_status IN ('DONE', 'NO_DATA') AND event_date IN (${days.map(() => '?').join(',')})`,
    [ORDERS_EVENT, marketplaceId, ...days],
  );
  return new Set(rows.map((r) => String(r.d)));
}

/** Pending orders events of these days no longer need Amazon: the shared file covered them. */
async function closeOrdersEvents(conn: mysql.Connection, marketplaceId: string, days: string[]): Promise<number> {
  if (!days.length) return 0;
  const [res] = await conn.execute<mysql.ResultSetHeader>(
    `UPDATE system_event_processes SET event_status = 'DONE', updated_at = UNIX_TIMESTAMP()
     WHERE LOWER(event_name) = ? AND marketplace_id = ? AND event_status = 'PENDING' AND event_date IN (${days.map(() => '?').join(',')})
       AND (event_details IS NULL OR event_details = '' OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = '')`,
    [ORDERS_EVENT, marketplaceId, ...days],
  );
  return res.affectedRows;
}

export interface SharedDeps {
  download: (url: string, token: string) => Promise<Buffer>;
  connect: (dbName: string) => Promise<mysql.Connection>;
}

const defaultDeps: SharedDeps = {
  async download(url, token) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw Object.assign(new Error(`download answered ${res.status}`), { status: res.status });
    return Buffer.from(await res.arrayBuffer());
  },
  connect: (dbName) => connectUserDb(process.env.DB_HOST || '', process.env.DB_USER || '', process.env.DB_PASSWORD || '', dbName),
};

/** One file -> [status, note]. */
export async function handleSharedDocument(conn: mysql.Connection, row: SharedRow, bytes: Buffer, mode: Exclude<SharedOrdersMode, 'own'>): Promise<['done' | 'skipped', string]> {
  const text = (row.gzip ? gunzipSync(bytes) : bytes).toString('utf8');
  const rows = parseTsv(text);
  const days = fullMarketplaceDays(row.range_from, row.range_to, row.marketplace_id);
  if (!rows.length) return ['skipped', 'empty file'];
  if (!days.length) return ['skipped', 'no whole marketplace day in the window'];
  if (mode === 'compare') {
    const fetched = await ownFetchedDays(conn, row.marketplace_id, days);
    const checked = days.filter((d) => fetched.has(d));
    const r = compareDays(unitsByDay(rows, row.marketplace_id, new Set(checked)), await ownUnits(conn, row.marketplace_id, checked), checked);
    const sample = r.differ.slice(0, 5).map((x) => `${x.day} ${x.asin} shared ${x.shared} own ${x.own}`).join('; ');
    return ['done', `${checked.length} days compared, ${r.same} same, ${checked.length - r.same} differ${sample ? ` (${sample})` : ''}`];
  }
  await saveSpApiReport(conn, ORDERS_REPORT, Buffer.from(text, 'utf8'), 0, row.marketplace_id, regionLabel(row.marketplace_id));
  const closed = await closeOrdersEvents(conn, row.marketplace_id, days);
  return ['done', `saved ${rows.length} order lines for ${days.length} days; ${closed} orders events no longer need Amazon`];
}

export async function runSharedDocuments(deps: SharedDeps = defaultDeps, pool: mysql.Pool = getMasterPool()): Promise<void> {
  const mode = sharedOrdersMode();
  const base = (process.env.ESF_BASE_URL ?? '').replace(/\/+$/, '');
  if (mode === 'own' || !base) return;
  await pool.execute(`DELETE FROM esf_shared_documents WHERE expires_at < UNIX_TIMESTAMP() - 7 * 86400`);
  const [rows] = await pool.execute<SharedRow[]>(
    `SELECT d.id, d.user_id, u.db_name, d.document_id, d.marketplace_id, d.range_from, d.range_to, d.path, d.token, d.gzip, d.attempts
     FROM esf_shared_documents d JOIN users u ON u.id = d.user_id
     WHERE d.status = 'pending' AND d.type = 'orders' AND d.expires_at > UNIX_TIMESTAMP() AND u.db_name IS NOT NULL AND u.db_name <> ''
     ORDER BY d.range_to ASC, d.id ASC LIMIT ${BATCH}`,
  );
  for (const row of rows) {
    let status: 'done' | 'skipped' | 'failed' | 'pending' = 'pending';
    let note = '';
    let conn: mysql.Connection | null = null;
    try {
      const bytes = await deps.download(`${base}${row.path}`, row.token);
      conn = await deps.connect(row.db_name);
      [status, note] = await handleSharedDocument(conn, row, bytes, mode);
    } catch (err) {
      const code = (err as { status?: number }).status;
      const gone = code === 401 || code === 403 || code === 404 || code === 410;
      status = gone || row.attempts + 1 >= MAX_ATTEMPTS ? 'failed' : 'pending';
      note = err instanceof Error ? err.message : String(err);
    } finally {
      if (conn) await conn.end().catch(() => undefined);
    }
    await pool.execute(
      `UPDATE esf_shared_documents SET status = ?, note = ?, attempts = attempts + 1, processed_at = UNIX_TIMESTAMP() WHERE id = ?`,
      [status, note.slice(0, 2000), row.id],
    );
    logger.info('shared orders file', { action: 'shared_orders', mode, userId: row.user_id, documentId: row.document_id, status, note });
  }
}

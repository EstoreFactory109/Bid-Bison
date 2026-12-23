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
 *
 * Listings files (GET_MERCHANT_LISTINGS_ALL_DATA, a snapshot), by BIDBISON_SHARED_LISTINGS:
 *   compare - the file's SKUs and prices are compared with product_report_data (the row's note)
 *   shared  - the file is saved like Bid Bison's own listings report, and pending listings events up to the file's day are closed
 */
import { gunzipSync } from 'node:zlib';
import mysql from 'mysql2/promise';
import { getMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { saveSpApiReport, parseTsv, syncProductImagesAfterReport } from '../savers/spApiSaver';
import { getSpCredentials, FETCH_ALLOWED_SQL } from '../db/queries';
import { marketplaceDate } from '../utils/marketplaceTimezone';
import { regionLabel } from '../utils/marketplaceRegion';
import { isForeignSalesChannel } from '../utils/salesChannel';
import { logger } from '../utils/logger';
import { LISTINGS_EVENT, ORDERS_EVENT, sharedListingsMode, sharedOrdersMode, type SharedMode, type SharedOrdersMode } from '../utils/sharedOrders';

const ORDERS_REPORT = 'GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL';
const LISTINGS_REPORT = 'GET_MERCHANT_LISTINGS_ALL_DATA';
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

/**
 * The UTC days that lie wholly inside [from, to]. Bid Bison's orders event for day D asks Amazon for UTC day D
 * (spApi.ts), so only those events may be closed by a file: a marketplace day is shifted by hours and would leave the
 * orders of the event's other hours unfetched.
 */
export function fullUtcDays(from: string, to: string): string[] {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
  const days: string[] = [];
  for (let t = Math.ceil(start / DAY_MS) * DAY_MS; t + DAY_MS - 1000 <= end; t += DAY_MS) days.push(new Date(t).toISOString().slice(0, 10));
  return days;
}

/**
 * The UTC days wholly covered by this file together with the other saved files of the same marketplace (SellerQI sends
 * marketplace-day windows back to back, so a UTC day is usually split over two files), limited to days this file touches.
 */
export function coveredUtcDays(window: [string, string], others: Array<[string, string]>): string[] {
  const spans = [window, ...others]
    .map(([a, b]) => [Date.parse(a), Date.parse(b)] as [number, number])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b >= a)
    .sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1] + 1000) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const from = Date.parse(window[0]);
  const to = Date.parse(window[1]);
  const out = new Set<string>();
  for (const [a, b] of merged) {
    for (const d of fullUtcDays(new Date(a).toISOString(), new Date(b).toISOString())) {
      const start = Date.parse(`${d}T00:00:00Z`);
      if (start <= to && start + DAY_MS > from) out.add(d);
    }
  }
  return [...out].sort();
}

/**
 * The file's text without the order lines of UTC days Bid Bison itself fetched AFTER the file was made: saving them
 * would put older order statuses back over newer ones (save = replace by order). Header kept.
 */
export function withoutNewerDays(text: string, newerDays: Set<string>): { text: string; dropped: number } {
  if (!newerDays.size) return { text, dropped: 0 };
  const lines = text.split(/\r?\n/);
  const header = (lines[0] ?? '').split('\t').map((h) => h.trim().toLowerCase());
  const col = header.indexOf('purchase-date') >= 0 ? header.indexOf('purchase-date') : header.indexOf('purchase_date');
  if (col < 0) return { text, dropped: 0 };
  let dropped = 0;
  const kept = [lines[0]];
  for (const line of lines.slice(1)) {
    if (!line) continue;
    const t = Date.parse(line.split('\t')[col] ?? '');
    if (Number.isFinite(t) && newerDays.has(new Date(t).toISOString().slice(0, 10))) { dropped++; continue; }
    kept.push(line);
  }
  return { text: kept.join('\n') + '\n', dropped };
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
  id: number; user_id: number; type?: string; db_name: string; document_id: string; marketplace_id: string; range_from: string; range_to: string;
  path: string; token: string; gzip: number; attempts: number; created_at?: number;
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

/** UTC days whose Bid Bison orders event finished with a report after `since` (unix seconds). */
async function ownNewerDays(conn: mysql.Connection, marketplaceId: string, days: string[], since: number): Promise<Set<string>> {
  if (!days.length) return new Set();
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT DISTINCT DATE_FORMAT(event_date, '%Y-%m-%d') AS d FROM system_event_processes
     WHERE LOWER(event_name) = ? AND marketplace_id = ? AND event_status IN ('DONE', 'NO_DATA') AND updated_at > ?
       AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NOT NULL AND JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) <> ''
       AND event_date IN (${days.map(() => '?').join(',')})`,
    [ORDERS_EVENT, marketplaceId, since, ...days],
  );
  return new Set(rows.map((r) => String(r.d)));
}

/** Pending orders events of these (UTC) days no longer need Amazon: the shared file covered them. */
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
export async function handleSharedDocument(conn: mysql.Connection, row: SharedRow, bytes: Buffer, mode: Exclude<SharedOrdersMode, 'own'>, otherWindows: Array<[string, string]> = []): Promise<['done' | 'skipped', string]> {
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
  // Lines of days Bid Bison fetched itself after this file was made are left out (theirs are newer), and only the
  // events of UTC days wholly inside the file are closed.
  const utcDays = coveredUtcDays([row.range_from, row.range_to], otherWindows);
  const lineDays = new Set(rows.map((r) => Date.parse(r.purchase_date ?? '')).filter(Number.isFinite).map((t) => new Date(t).toISOString().slice(0, 10)));
  const newer = await ownNewerDays(conn, row.marketplace_id, [...new Set([...utcDays, ...lineDays])], Number(row.created_at) || 0);
  const kept = withoutNewerDays(text, newer);
  if (kept.dropped < rows.length) {
    await saveSpApiReport(conn, ORDERS_REPORT, Buffer.from(kept.text, 'utf8'), 0, row.marketplace_id, regionLabel(row.marketplace_id));
  }
  const closed = await closeOrdersEvents(conn, row.marketplace_id, utcDays.filter((d) => !newer.has(d)));
  return ['done', `saved ${rows.length - kept.dropped} order lines (${kept.dropped} left out: Bid Bison has newer); ${closed} orders events no longer need Amazon`];
}

export interface ListingsComparison { both: number; onlyShared: number; onlyOwn: number; priceDiffer: number; sample: string[] }

/** SKUs and prices of a listings file against what product_report_data holds for the marketplace. */
export function compareListings(shared: Record<string, string>[], own: Array<{ sku: string; price: string | null }>): ListingsComparison {
  const a = new Map<string, string>();
  for (const r of shared) if (r.seller_sku) a.set(r.seller_sku, r.price ?? '');
  const b = new Map<string, string>();
  for (const r of own) if (r.sku) b.set(r.sku, r.price ?? '');
  const out: ListingsComparison = { both: 0, onlyShared: 0, onlyOwn: 0, priceDiffer: 0, sample: [] };
  const num = (v: string) => (v === '' ? null : Number(v));
  for (const [sku, price] of a) {
    if (!b.has(sku)) { out.onlyShared++; if (out.sample.length < 5) out.sample.push(`${sku} only in shared`); continue; }
    out.both++;
    const x = num(price), y = num(b.get(sku) ?? '');
    if (x !== y && !(x !== null && y !== null && Math.abs(x - y) < 0.005)) {
      out.priceDiffer++;
      if (out.sample.length < 5) out.sample.push(`${sku} price shared ${price || '-'} own ${b.get(sku) || '-'}`);
    }
  }
  for (const sku of b.keys()) if (!a.has(sku)) { out.onlyOwn++; if (out.sample.length < 5) out.sample.push(`${sku} only in Bid Bison`); }
  return out;
}

/**
 * Pending listings events up to the file's day no longer need Amazon: a newer snapshot is saved under its own event.
 * They end as NO_DATA, not DONE: they hold no rows, and the product count (sales-snapshot) reads the newest DONE
 * listings runs, which must be runs that stored the catalog.
 */
async function closeListingsEvents(conn: mysql.Connection, marketplaceId: string, day: string, keepId: number): Promise<number> {
  const [res] = await conn.execute<mysql.ResultSetHeader>(
    `UPDATE system_event_processes SET event_status = 'NO_DATA', updated_at = UNIX_TIMESTAMP()
     WHERE LOWER(event_name) = ? AND marketplace_id = ? AND event_status = 'PENDING' AND event_date <= ? AND id <> ?
       AND (event_details IS NULL OR event_details = '' OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) IS NULL OR JSON_UNQUOTE(JSON_EXTRACT(event_details, '$.report_id')) = '')`,
    [LISTINGS_EVENT, marketplaceId, day, keepId],
  );
  return res.affectedRows;
}

/**
 * A real event row for a shared listings file, so its rows carry an event id like Bid Bison's own downloads: the latest
 * snapshot pick (product-alert.util.ts), the product count and listing retention all key on that id, and id 0 made every
 * shared copy ever saved look like one snapshot. Copies the newest listings event of the marketplace (its scheduler row,
 * names, region), dated the file's day, DONE. null = the marketplace has no listings schedule: the file is not saved.
 */
export async function listingsEventFor(conn: mysql.Connection, marketplaceId: string, day: string, documentId: string): Promise<number | null> {
  const [res] = await conn.execute<mysql.ResultSetHeader>(
    `INSERT INTO system_event_processes
       (user_data_scheduler_id, event_date, event_name, event_type, event_status, event_details, priority, retry_count,
        marketplace, marketplace_id, region, profile_id, status, created_at, updated_at)
     SELECT user_data_scheduler_id, ?, event_name, event_type, 'DONE', ?, priority, 0,
            marketplace, marketplace_id, region, profile_id, status, UNIX_TIMESTAMP(), UNIX_TIMESTAMP()
       FROM system_event_processes
      WHERE LOWER(event_name) = ? AND marketplace_id = ?
      ORDER BY id DESC LIMIT 1`,
    [day, JSON.stringify({ source: 'esf_shared', document_id: documentId }), LISTINGS_EVENT, marketplaceId],
  );
  return res.affectedRows ? Number(res.insertId) : null;
}

/** One listings file -> [status, note]. */
export async function handleSharedListings(conn: mysql.Connection, row: SharedRow, bytes: Buffer, mode: Exclude<SharedMode, 'own'>): Promise<['done' | 'skipped', string]> {
  const raw = row.gzip ? gunzipSync(bytes) : bytes;
  const rows = parseTsv(raw.toString('utf8'));
  if (!rows.length) return ['skipped', 'empty file'];
  if (mode === 'compare') {
    const [own] = await conn.execute<mysql.RowDataPacket[]>(
      'SELECT seller_sku AS sku, price FROM product_report_data WHERE marketplace_id = ? AND seller_sku IS NOT NULL AND seller_sku <> \'\'',
      [row.marketplace_id],
    );
    const r = compareListings(rows, own.map((o) => ({ sku: String(o.sku), price: o.price === null ? null : String(o.price) })));
    return ['done', `${r.both} SKUs in both, ${r.onlyShared} only in shared, ${r.onlyOwn} only in Bid Bison, ${r.priceDiffer} prices differ${r.sample.length ? ` (${r.sample.join('; ')})` : ''}`];
  }
  const day = marketplaceDate(row.range_to, row.marketplace_id) ?? row.range_to.slice(0, 10);
  const eventId = await listingsEventFor(conn, row.marketplace_id, day, row.document_id);
  if (eventId === null) return ['skipped', 'no listings schedule for this marketplace'];
  await saveSpApiReport(conn, LISTINGS_REPORT, raw, eventId, row.marketplace_id, regionLabel(row.marketplace_id));
  const closed = await closeListingsEvents(conn, row.marketplace_id, day, eventId);
  // Same follow-up as Bid Bison's own listings download: fill missing pictures and titles. Best effort.
  const creds = await getSpCredentials(conn, row.marketplace_id).catch(() => null);
  if (creds) await syncProductImagesAfterReport(conn, creds, row.marketplace_id).catch((err) =>
    logger.warn('shared listings image sync failed', { action: 'shared_listings', marketplaceId: row.marketplace_id, error: String(err) }));
  return ['done', `saved ${rows.length} listings as event ${eventId}; ${closed} listings events no longer need Amazon`];
}

export async function runSharedDocuments(deps: SharedDeps = defaultDeps, pool: mysql.Pool = getMasterPool()): Promise<void> {
  const modes: Record<string, SharedMode> = { orders: sharedOrdersMode(), listings: sharedListingsMode() };
  const types = Object.keys(modes).filter((t) => modes[t] !== 'own');
  const base = (process.env.ESF_BASE_URL ?? '').replace(/\/+$/, '');
  if (!types.length || !base) return;
  await pool.execute(`DELETE FROM esf_shared_documents WHERE expires_at < UNIX_TIMESTAMP() - 7 * 86400`);
  const [rows] = await pool.execute<SharedRow[]>(
    // `users` keeps its own name (no alias): FETCH_ALLOWED_SQL refers to users.<column>, and MySQL rejects that name once
    // the table is aliased ("Unknown column 'users.data_only'"), which failed every cycle.
    `SELECT d.id, d.user_id, d.type, users.db_name, d.document_id, d.marketplace_id, d.range_from, d.range_to, d.path, d.token, d.gzip, d.attempts, d.created_at
     FROM esf_shared_documents d JOIN users ON users.id = d.user_id
     WHERE d.status = 'pending' AND d.type IN (${types.map(() => '?').join(',')}) AND d.expires_at > UNIX_TIMESTAMP() AND users.db_name IS NOT NULL AND users.db_name <> ''
       AND ${FETCH_ALLOWED_SQL}
     ORDER BY d.range_to ASC, d.id ASC LIMIT ${BATCH}`,
    types,
  );
  for (const row of rows) {
    const type = row.type ?? 'orders';
    const mode = modes[type] as Exclude<SharedMode, 'own'>;
    let status: 'done' | 'skipped' | 'failed' | 'pending' = 'pending';
    let note = '';
    let conn: mysql.Connection | null = null;
    try {
      const bytes = await deps.download(`${base}${row.path}`, row.token);
      conn = await deps.connect(row.db_name);
      if (type === 'listings') {
        [status, note] = await handleSharedListings(conn, row, bytes, mode);
      } else {
        const [others] = await pool.execute<mysql.RowDataPacket[]>(
          `SELECT range_from, range_to FROM esf_shared_documents
            WHERE user_id = ? AND marketplace_id = ? AND type = 'orders' AND status = 'done' AND note LIKE 'saved %' AND id <> ?`,
          [row.user_id, row.marketplace_id, row.id],
        );
        const windows = (Array.isArray(others) ? others : []).map((o) => [String(o.range_from), String(o.range_to)] as [string, string]);
        [status, note] = await handleSharedDocument(conn, row, bytes, mode as Exclude<SharedOrdersMode, 'own'>, windows);
      }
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
    logger.info('shared report file', { action: `shared_${type}`, mode, userId: row.user_id, documentId: row.document_id, status, note });
  }
}

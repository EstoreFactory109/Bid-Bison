import { describe, it, expect, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import type mysql from 'mysql2/promise';
import { compareDays, compareListings, fullMarketplaceDays, handleSharedDocument, handleSharedListings, runSharedDocuments, unitsByDay } from '../../crons/sharedDocuments';
import { sharedHolds, sharedOrdersWaitSeconds } from '../../utils/sharedOrders';

const US = 'ATVPDKIKX0DER';
const HEAD = ['amazon-order-id', 'purchase-date', 'order-status', 'sales-channel', 'asin', 'quantity'].join('\t');
const tsv = (...rows: string[][]) => [HEAD, ...rows.map((r) => r.join('\t'))].join('\n');
/** SellerQI's window of the US marketplace day 2026-03-01 (Pacific, UTC-8). */
const DAY_WINDOW = { range_from: '2026-03-01T08:00:00.000Z', range_to: '2026-03-02T07:59:59.999Z' };

describe('shared orders files: days', () => {
  it('takes the marketplace days wholly inside the window', () => {
    expect(fullMarketplaceDays(DAY_WINDOW.range_from, DAY_WINDOW.range_to, US)).toEqual(['2026-03-01']);
    expect(fullMarketplaceDays('2026-03-01T08:00:00.000Z', '2026-03-04T07:59:59.999Z', US)).toEqual(['2026-03-01', '2026-03-02', '2026-03-03']);
    // a UTC-day window is not a whole Pacific day at either end
    expect(fullMarketplaceDays('2026-03-01T00:00:00.000Z', '2026-03-02T23:59:59.999Z', US)).toEqual(['2026-03-01']);
    expect(fullMarketplaceDays('2026-03-01T10:00:00.000Z', '2026-03-01T20:00:00.000Z', US)).toEqual([]);
  });

  it('counts units per marketplace day and ASIN, leaving other stores out', () => {
    const rows = [
      { purchase_date: '2026-03-01T20:00:00+00:00', sales_channel: 'Amazon.com', asin: 'A1', quantity: '2' },
      { purchase_date: '2026-03-02T06:00:00+00:00', sales_channel: 'Amazon.com', asin: 'A1', quantity: '1' }, // still 1 March in Pacific time
      { purchase_date: '2026-03-01T20:00:00+00:00', sales_channel: 'Amazon.ca', asin: 'A1', quantity: '9' },
      { purchase_date: '2026-03-02T09:00:00+00:00', sales_channel: 'Amazon.com', asin: 'A1', quantity: '4' }, // 2 March
    ];
    expect(unitsByDay(rows, US, new Set(['2026-03-01']))).toEqual(new Map([['2026-03-01', new Map([['A1', 3]])]]));
  });

  it('compares per day and ASIN', () => {
    const m = (o: Record<string, Record<string, number>>) => new Map(Object.entries(o).map(([d, a]) => [d, new Map(Object.entries(a))]));
    expect(compareDays(m({ d1: { A1: 1 } }), m({ d1: { A1: 1, A2: 2 } }), ['d1', 'd2'])).toEqual({ same: 1, differ: [{ day: 'd1', asin: 'A2', shared: 0, own: 2 }] });
  });
});

describe('shared orders files: handling', () => {
  const row = (over = {}) => ({ id: 1, user_id: 7, db_name: 'esf_db_x', document_id: 'a'.repeat(24), marketplace_id: US, path: `/internal/v1/data/documents/${'a'.repeat(24)}`, token: 't', gzip: 1, attempts: 0, ...DAY_WINDOW, ...over }) as any;
  const file = tsv(['o1', '2026-03-01T20:00:00+00:00', 'Shipped', 'Amazon.com', 'A1', '2']);

  it('compare: only days Bid Bison already fetched, against order_report_data', async () => {
    const sql: string[] = [];
    const conn = { execute: async (q: string) => {
      sql.push(q);
      if (q.includes('FROM system_event_processes')) return [[{ d: '2026-03-01' }]];
      if (q.includes('FROM order_report_data')) return [[{ d: '2026-03-01', asin: 'A1', q: '3' }]];
      return [[]];
    } } as unknown as mysql.Connection;
    const [status, note] = await handleSharedDocument(conn, row(), gzipSync(Buffer.from(file)), 'compare');
    expect(status).toBe('done');
    expect(note).toBe('1 days compared, 0 same, 1 differ (2026-03-01 A1 shared 2 own 3)');
    expect(sql.some((q) => q.includes('INSERT') || q.includes('UPDATE') || q.includes('DELETE'))).toBe(false);
  });

  it('shared: saves the file like Bid Bison\'s own orders report and closes that day\'s pending orders events', async () => {
    const sql: { q: string; p: unknown[] }[] = [];
    const conn = {
      execute: async (q: string, p: unknown[] = []) => {
        sql.push({ q, p });
        if (q.includes('information_schema')) return [['amazon_order_id', 'purchase_date', 'asin', 'quantity', 'marketplace_id', 'purchase_date_n', 'sales_channel'].map((c) => ({ COLUMN_NAME: c }))];
        if (q.startsWith('UPDATE system_event_processes')) return [{ affectedRows: 1 }];
        return [{ affectedRows: 0 }];
      },
      beginTransaction: async () => undefined, commit: async () => undefined, rollback: async () => undefined,
    } as unknown as mysql.Connection;
    const [status, note] = await handleSharedDocument(conn, row(), gzipSync(Buffer.from(file)), 'shared');
    expect(status).toBe('done');
    expect(note).toBe('saved 1 order lines for 1 days; 1 orders events no longer need Amazon');
    const close = sql.find((s) => s.q.startsWith('UPDATE system_event_processes'))!;
    expect(close.p).toEqual(['get_flat_file_all_orders_data_by_order_date_general', US, '2026-03-01']);
    expect(sql.some((s) => s.q.includes('order_report_data') && s.q.includes('amazon_order_id IN'))).toBe(true); // replace by order
  });

  it('an empty file or a window with no whole day is skipped', async () => {
    const conn = { execute: async () => [[]] } as unknown as mysql.Connection;
    expect(await handleSharedDocument(conn, row(), gzipSync(Buffer.from(HEAD)), 'shared')).toEqual(['skipped', 'empty file']);
    expect(await handleSharedDocument(conn, row({ range_from: '2026-03-01T10:00:00Z', range_to: '2026-03-01T20:00:00Z' }), gzipSync(Buffer.from(file)), 'shared')).toEqual(['skipped', 'no whole marketplace day in the window']);
  });
});

describe('shared orders files: the cron step', () => {
  afterEach(() => { delete process.env.BIDBISON_SHARED_ORDERS; delete process.env.BIDBISON_SHARED_LISTINGS; delete process.env.ESF_BASE_URL; delete process.env.SHARED_ORDERS_WAIT_HOURS; });
  const poolWith = (rows: any[]) => {
    const updates: unknown[][] = [];
    const pool = { execute: async (q: string, p: unknown[] = []) => {
      if (q.startsWith('SELECT')) return [rows];
      if (q.startsWith('UPDATE esf_shared_documents')) updates.push(p);
      return [{}];
    } } as unknown as mysql.Pool;
    return { pool, updates };
  };
  const pending = { id: 5, user_id: 7, db_name: 'esf_db_x', document_id: 'b'.repeat(24), marketplace_id: US, path: `/internal/v1/data/documents/${'b'.repeat(24)}`, token: 'tok', gzip: 1, attempts: 0, ...DAY_WINDOW };

  it('does nothing when own (the default)', async () => {
    const { pool, updates } = poolWith([pending]);
    let downloads = 0;
    await runSharedDocuments({ download: async () => { downloads++; return Buffer.alloc(0); }, connect: async () => ({}) as any }, pool);
    expect(downloads).toBe(0);
    expect(updates).toEqual([]);
  });

  it('downloads with the token; a file eStore Factory no longer has fails at once, a passing error is tried again', async () => {
    process.env.BIDBISON_SHARED_ORDERS = 'compare';
    process.env.ESF_BASE_URL = 'https://esf.example/app/platform/';
    const { pool, updates } = poolWith([pending, { ...pending, id: 6, document_id: 'c'.repeat(24), path: `/internal/v1/data/documents/${'c'.repeat(24)}` }]);
    const asked: string[] = [];
    await runSharedDocuments({
      download: async (url, token) => { asked.push(`${url} ${token}`); throw Object.assign(new Error(url.endsWith('b'.repeat(24)) ? 'download answered 410' : 'socket hang up'), url.endsWith('b'.repeat(24)) ? { status: 410 } : {}); },
      connect: async () => ({}) as any,
    }, pool);
    expect(asked[0]).toBe(`https://esf.example/app/platform/internal/v1/data/documents/${'b'.repeat(24)} tok`);
    expect(updates.map((u) => [u[0], u[2]])).toEqual([['failed', 5], ['pending', 6]]);
  });

  it('holds new orders events back only in shared mode', () => {
    expect(sharedOrdersWaitSeconds()).toBe(0);
    process.env.BIDBISON_SHARED_ORDERS = 'shared';
    expect(sharedOrdersWaitSeconds()).toBe(12 * 3600);
    process.env.SHARED_ORDERS_WAIT_HOURS = '2';
    expect(sharedOrdersWaitSeconds()).toBe(7200);
  });
});

describe('shared listings files', () => {
  afterEach(() => { delete process.env.BIDBISON_SHARED_ORDERS; delete process.env.BIDBISON_SHARED_LISTINGS; delete process.env.ESF_BASE_URL; });
  const LHEAD = ['item-name', 'seller-sku', 'price', 'quantity', 'asin1', 'fulfillment-channel'].join('\t');
  const listings = [LHEAD, ['Mug', 'SKU-1', '12.50', '3', 'B001', 'DEFAULT'].join('\t'), ['Cup', 'SKU-2', '8', '0', 'B002', 'AMAZON_NA'].join('\t')].join('\n');
  const snap = { id: 9, user_id: 7, type: 'listings', db_name: 'esf_db_x', document_id: 'd'.repeat(24), marketplace_id: US,
    range_from: '2026-03-02T13:00:00.000Z', range_to: '2026-03-02T13:00:00.000Z', path: '/p', token: 't', gzip: 1, attempts: 0 } as any;

  it('compares SKUs and prices', () => {
    const r = compareListings(
      [{ seller_sku: 'A', price: '10' }, { seller_sku: 'B', price: '5' }, { seller_sku: 'C', price: '' }],
      [{ sku: 'A', price: '10' }, { sku: 'B', price: '5.5' }, { sku: 'D', price: '1' }],
    );
    expect(r).toMatchObject({ both: 2, onlyShared: 1, onlyOwn: 1, priceDiffer: 1 });
  });

  it('compare: against product_report_data, nothing written', async () => {
    const sql: string[] = [];
    const conn = { execute: async (q: string) => { sql.push(q); return [[{ sku: 'SKU-1', price: 12.5 }, { sku: 'SKU-2', price: 8 }]]; } } as unknown as mysql.Connection;
    const [status, note] = await handleSharedListings(conn, snap, gzipSync(Buffer.from(listings)), 'compare');
    expect(status).toBe('done');
    expect(note).toBe('2 SKUs in both, 0 only in shared, 0 only in Bid Bison, 0 prices differ');
    expect(sql.every((q) => q.startsWith('SELECT'))).toBe(true);
  });

  it('shared: saves like Bid Bison\'s own listings report and closes pending listings events up to the file\'s day', async () => {
    const sql: { q: string; p: unknown[] }[] = [];
    const conn = {
      execute: async (q: string, p: unknown[] = []) => {
        sql.push({ q, p });
        if (q.includes('information_schema')) return [['item_name', 'seller_sku', 'price', 'quantity', 'asin1', 'fulfillment_channel', 'marketplace_id', 'stock_quantity'].map((c) => ({ COLUMN_NAME: c }))];
        if (q.startsWith('UPDATE system_event_processes')) return [{ affectedRows: 2 }];
        return [[]];
      },
      query: async () => [[]],
      beginTransaction: async () => undefined, commit: async () => undefined, rollback: async () => undefined,
    } as unknown as mysql.Connection;
    const [status, note] = await handleSharedListings(conn, snap, gzipSync(Buffer.from(listings)), 'shared');
    expect(status).toBe('done');
    expect(note).toBe('saved 2 listings; 2 listings events no longer need Amazon');
    expect(sql.some((s) => s.q.includes('INSERT IGNORE INTO `product_report_data`'))).toBe(true);
    const close = sql.find((s) => s.q.startsWith('UPDATE system_event_processes'))!;
    expect(close.p).toEqual(['get_merchant_listings_all_data', US, '2026-03-02']);
  });

  it('the cron reads only the types switched on, and listings files go to the listings handler', async () => {
    process.env.BIDBISON_SHARED_LISTINGS = 'compare';
    process.env.ESF_BASE_URL = 'https://esf.example';
    const selects: unknown[][] = [];
    const updates: unknown[][] = [];
    const pool = { execute: async (q: string, p: unknown[] = []) => {
      if (q.startsWith('SELECT')) { selects.push(p); return [[snap]]; }
      if (q.startsWith('UPDATE esf_shared_documents')) updates.push(p);
      return [{}];
    } } as unknown as mysql.Pool;
    const conn = { execute: async () => [[]], end: async () => undefined } as unknown as mysql.Connection;
    await runSharedDocuments({ download: async () => gzipSync(Buffer.from(listings)), connect: async () => conn }, pool);
    expect(selects).toEqual([['listings']]);
    expect(updates[0]![0]).toBe('done');
    expect(String(updates[0]![1])).toContain('2 only in shared');
  });

  it('holds listings events only when listings are shared', () => {
    expect(sharedHolds()).toEqual([]);
    process.env.BIDBISON_SHARED_LISTINGS = 'shared';
    expect(sharedHolds()).toEqual([{ event: 'get_merchant_listings_all_data', seconds: 12 * 3600 }]);
  });
});

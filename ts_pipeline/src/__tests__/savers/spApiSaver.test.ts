/**
 * Tests for parseTsv and the SP report→table map in savers/spApiSaver.
 *
 * WHY THE TSV PARSER IS WORTH PINNING EXHAUSTIVELY
 * SP-API flat-file reports are tab-separated text produced by Amazon, and the
 * parser is positional: header index N maps to value index N. Every one of the
 * failure modes below is silent — a shifted row writes real values into the
 * wrong columns and the insert succeeds, so nothing surfaces until someone
 * notices an order total in a date field.
 *
 * The three that matter most:
 *   1. A RAGGED row (fewer cells than headers) must fill with '' rather than
 *      shifting the remaining values left.
 *   2. A blank line anywhere must not become a row of empty strings, and must
 *      not shift the rows after it.
 *   3. Header normalisation (trim → hyphens to underscores → lowercase) has to
 *      match the DB column names exactly, or every value is dropped by the
 *      caller's column filter and the row inserts as all-NULL.
 *
 * (3) is the one with no visible symptom at all: the insert succeeds, the row
 * count is right, and every column is null.
 */

import { describe, expect, it } from 'vitest';
import { SP_TABLE_MAP, afnInventoryRows, parseTsv, resetForeignOrderCleanup, saveSalesTrafficReport, saveTsv, toSql } from '../../savers/spApiSaver';

const tsv = (...lines: string[]) => lines.join('\n');

describe('parseTsv — happy path', () => {
  it('parses a header row plus data rows', () => {
    expect(
      parseTsv(tsv('order-id\tamount\tsku', '111\t10.50\tABC', '222\t20.00\tDEF')),
    ).toEqual([
      { order_id: '111', amount: '10.50', sku: 'ABC' },
      { order_id: '222', amount: '20.00', sku: 'DEF' },
    ]);
  });

  it('returns every value as a STRING, never coerced', () => {
    // The caller decides what each column means; coercing here would guess
    // wrong for an id that looks numeric but must stay a string.
    const [row] = parseTsv(tsv('qty\tprice', '0\t0.00'));
    expect(row).toEqual({ qty: '0', price: '0.00' });
    expect(typeof row!['qty']).toBe('string');
  });

  it('handles a single data row', () => {
    expect(parseTsv(tsv('a\tb', '1\t2'))).toEqual([{ a: '1', b: '2' }]);
  });

  it('handles a single column', () => {
    expect(parseTsv(tsv('asin', 'B01', 'B02'))).toEqual([{ asin: 'B01' }, { asin: 'B02' }]);
  });

  it('parses a large report without dropping rows', () => {
    const lines = ['id\tvalue', ...Array.from({ length: 5000 }, (_, i) => `${i}\tv${i}`)];
    const rows = parseTsv(tsv(...lines));
    expect(rows).toHaveLength(5000);
    expect(rows[0]).toEqual({ id: '0', value: 'v0' });
    expect(rows[4999]).toEqual({ id: '4999', value: 'v4999' });
  });
});

describe('parseTsv — header normalisation', () => {
  it('lowercases headers', () => {
    expect(parseTsv(tsv('OrderId\tSKU', '1\tA'))).toEqual([{ orderid: '1', sku: 'A' }]);
  });

  it('replaces hyphens with underscores', () => {
    // Amazon's flat-file headers are hyphenated ("order-id", "purchase-date");
    // the DB columns are underscored. This is the mapping that makes the two
    // meet, and a mismatch drops every value silently.
    expect(parseTsv(tsv('order-id\tpurchase-date', '1\t2026-09-01'))).toEqual([
      { order_id: '1', purchase_date: '2026-09-01' },
    ]);
  });

  it('replaces EVERY hyphen, not just the first', () => {
    expect(parseTsv(tsv('a-b-c-d', '1'))).toEqual([{ a_b_c_d: '1' }]);
  });

  it('trims surrounding whitespace from headers', () => {
    expect(parseTsv(tsv('  order-id  \t  amount  ', '1\t2'))).toEqual([
      { order_id: '1', amount: '2' },
    ]);
  });

  it('applies trim BEFORE the hyphen swap, so a padded header still maps', () => {
    expect(parseTsv(tsv(' order-id ', '1'))).toEqual([{ order_id: '1' }]);
  });

  it('does NOT strip other punctuation — a dotted header stays dotted', () => {
    // Only hyphens are handled. A header Amazon spells with a dot or a space
    // would not match a DB column, and every value for it would be dropped.
    // Pinned so the limit of the normalisation is explicit.
    expect(parseTsv(tsv('order.id\torder id', '1\t2'))).toEqual([
      { 'order.id': '1', 'order id': '2' },
    ]);
  });

  it('a DUPLICATE header keeps the LAST value', () => {
    // Object assignment, so the later column wins. Amazon does not emit
    // duplicate headers, but a malformed report would silently lose a column
    // rather than erroring.
    expect(parseTsv(tsv('sku\tsku', 'A\tB'))).toEqual([{ sku: 'B' }]);
  });
});

describe('parseTsv — the ragged-row guard', () => {
  it('fills MISSING trailing cells with an empty string, not undefined', () => {
    // The critical one. `values[idx] ?? ''` — without it the column would be
    // undefined, mysql2 would omit it from the insert, and the schema default
    // would silently take over.
    expect(parseTsv(tsv('a\tb\tc', '1\t2'))).toEqual([{ a: '1', b: '2', c: '' }]);
  });

  it('does NOT shift values left when a middle cell is empty', () => {
    // A row with an empty middle cell must keep its positional alignment. If it
    // shifted, `c` would receive `b`'s value and the row would look plausible.
    expect(parseTsv(tsv('a\tb\tc', '1\t\t3'))).toEqual([{ a: '1', b: '', c: '3' }]);
  });

  it('IGNORES extra cells beyond the header count', () => {
    // `headers.forEach` drives the loop, so surplus values are dropped rather
    // than creating a numeric key.
    expect(parseTsv(tsv('a\tb', '1\t2\t3\t4'))).toEqual([{ a: '1', b: '2' }]);
  });

  it('a row of only TABS is dropped entirely, not inserted as an all-empty row', () => {
    // `l.trim() !== ''` treats tabs as whitespace, so a line of only separators
    // never becomes a row. Worth knowing precisely: it means a data row whose
    // every column is empty is silently skipped rather than inserted as NULLs —
    // which is the right call for a flat file, since such a line carries no
    // information and an inserted row would need a delete-key it does not have.
    expect(parseTsv(tsv('a\tb\tc', '\t\t'))).toEqual([]);
    expect(parseTsv(tsv('a\tb\tc', '1\t2\t3', '\t\t', '4\t5\t6'))).toEqual([
      { a: '1', b: '2', c: '3' },
      { a: '4', b: '5', c: '6' },
    ]);
  });

  it('a row with SOME content is kept, even if most cells are empty', () => {
    // The boundary: one non-whitespace character is enough to make it a row.
    expect(parseTsv(tsv('a\tb\tc', '\t\t3'))).toEqual([{ a: '', b: '', c: '3' }]);
    expect(parseTsv(tsv('a\tb\tc', '1\t\t'))).toEqual([{ a: '1', b: '', c: '' }]);
  });

  it('every row has exactly as many keys as there are headers', () => {
    // The structural invariant. It holds even for ragged input, which is why a
    // shift would be invisible without the positional assertions above.
    const rows = parseTsv(tsv('a\tb\tc', '1', '1\t2', '1\t2\t3', '1\t2\t3\t4'));
    for (const row of rows) {
      expect(Object.keys(row)).toEqual(['a', 'b', 'c']);
    }
  });
});

describe('parseTsv — blank lines and whitespace', () => {
  it('drops blank lines mid-file WITHOUT shifting the rows after them', () => {
    // `.filter(l => l.trim() !== '')` runs before indexing, so a blank line does
    // not become an empty row and does not offset the rows that follow.
    expect(parseTsv(tsv('a\tb', '1\t2', '', '3\t4'))).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('drops a whitespace-only line', () => {
    expect(parseTsv(tsv('a\tb', '1\t2', '   ', '3\t4'))).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('drops a trailing newline rather than emitting an empty row', () => {
    expect(parseTsv('a\tb\n1\t2\n')).toEqual([{ a: '1', b: '2' }]);
  });

  it('drops several consecutive blank lines', () => {
    expect(parseTsv(tsv('a', '1', '', '', '', '2'))).toEqual([{ a: '1' }, { a: '2' }]);
  });

  it('drops a LEADING blank line, treating the next line as the header', () => {
    expect(parseTsv(tsv('', 'a\tb', '1\t2'))).toEqual([{ a: '1', b: '2' }]);
  });

  it('TRIMS each value', () => {
    expect(parseTsv(tsv('a\tb', '  1  \t  2  '))).toEqual([{ a: '1', b: '2' }]);
  });

  it('GAP: a CRLF file leaves a stray \\r on the LAST value of every row', () => {
    // The split is on '\n' only, and the per-value `.trim()` does remove a
    // trailing '\r' — so this actually survives. Asserted to prove it, because
    // a parser that split on '\n' WITHOUT trimming would corrupt the last
    // column of every row in a Windows-line-ending report.
    expect(parseTsv('a\tb\r\n1\t2\r\n3\t4\r\n')).toEqual([
      { a: '1', b: '2' },
      { a: '3', b: '4' },
    ]);
  });

  it('a CR-only file is NOT split into rows', () => {
    // Classic-Mac line endings would arrive as one long line. Amazon does not
    // emit them; pinned so the assumption is on record.
    const rows = parseTsv('a\tb\r1\t2\r3\t4');
    expect(rows).toEqual([]);
  });
});

describe('parseTsv — degenerate input', () => {
  it('returns [] for an empty string', () => {
    expect(parseTsv('')).toEqual([]);
  });

  it('returns [] for whitespace only', () => {
    expect(parseTsv('   \n\n  \n')).toEqual([]);
  });

  it('returns [] for a HEADER-ONLY report — a legitimately empty window', () => {
    // `lines.length < 2`. An empty report is normal (no orders that day) and
    // must not be an error.
    expect(parseTsv('order-id\tamount')).toEqual([]);
    expect(parseTsv('order-id\tamount\n')).toEqual([]);
  });

  it('returns [] for a single blank-padded header line', () => {
    expect(parseTsv('  order-id  \n   \n')).toEqual([]);
  });

  it('never throws, for any input', () => {
    for (const input of ['', '\n', '\t', 'a', 'a\n', '\t\t\t', 'a\tb\n\t\t\t\t']) {
      expect(() => parseTsv(input), JSON.stringify(input)).not.toThrow();
    }
  });

  it('handles a value containing a quote or comma without special-casing', () => {
    // TSV, not CSV — quotes and commas are ordinary characters here.
    expect(parseTsv(tsv('name', 'Shoes, "Mens"'))).toEqual([{ name: 'Shoes, "Mens"' }]);
  });
});

describe('parseTsv — a realistic Amazon orders report', () => {
  it('parses the flat-file shape end to end', () => {
    const report = tsv(
      'amazon-order-id\tpurchase-date\tsku\tquantity\titem-price\tship-city',
      '111-2223334-4445556\t2026-09-01T10:00:00+00:00\tABC-123\t2\t24.99\tSeattle',
      '111-2223334-4445557\t2026-09-01T11:30:00+00:00\tDEF-456\t1\t9.50\t',
    );

    expect(parseTsv(report)).toEqual([
      {
        amazon_order_id: '111-2223334-4445556',
        purchase_date: '2026-09-01T10:00:00+00:00',
        sku: 'ABC-123',
        quantity: '2',
        item_price: '24.99',
        ship_city: 'Seattle',
      },
      {
        amazon_order_id: '111-2223334-4445557',
        purchase_date: '2026-09-01T11:30:00+00:00',
        sku: 'DEF-456',
        quantity: '1',
        item_price: '9.50',
        ship_city: '',
      },
    ]);
  });

  it('a hyphenated VALUE is untouched — only headers are rewritten', () => {
    // The order id itself contains hyphens and must survive verbatim.
    const [row] = parseTsv(tsv('amazon-order-id', '111-2223334-4445556'));
    expect(row!['amazon_order_id']).toBe('111-2223334-4445556');
  });
});

describe('toSql', () => {
  it('behaves identically to the advSaver copy', () => {
    // The same function is declared in both savers. Pinned here so the two
    // cannot drift into different NULL/coercion semantics for the same input.
    expect(toSql(null)).toBeNull();
    expect(toSql(undefined)).toBeNull();
    expect(toSql('')).toBe('');
    expect(toSql(0)).toBe(0);
    expect(toSql(false)).toBe(false);
    expect(toSql({ a: 1 })).toBe('[object Object]');
  });

  it('passes a Date and a Buffer through by reference', () => {
    const d = new Date('2026-09-01T00:00:00Z');
    expect(toSql(d)).toBe(d);
    const b = Buffer.from('x');
    expect(toSql(b)).toBe(b);
  });
});

describe('SP_TABLE_MAP', () => {
  it('routes the reports the dashboard actually reads', () => {
    // These four feed the finance, product, inventory and traffic views. A
    // wrong table here means the report lands somewhere nothing queries.
    expect(SP_TABLE_MAP['get_flat_file_all_orders_data_by_order_date_general']).toBe('order_report_data');
    expect(SP_TABLE_MAP['get_merchant_listings_all_data']).toBe('product_report_data');
    expect(SP_TABLE_MAP['get_sales_and_traffic_report']).toBe('fba_sales_and_traffic_report');
    expect(SP_TABLE_MAP['get_afn_inventory_data']).toBe('fba_fulfilled_inventory');
  });

  it('every KEY is lowercase — the lookup is done on a lowercased report name', () => {
    for (const key of Object.keys(SP_TABLE_MAP)) {
      expect(key, key).toBe(key.toLowerCase());
    }
  });

  it('every key and table is a valid MySQL identifier', () => {
    for (const [key, table] of Object.entries(SP_TABLE_MAP)) {
      expect(key, `key ${key}`).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(table, `table ${table}`).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it('has no self-referential surprises — a key mapping to itself is the default shape', () => {
    // Many entries deliberately map a report name to a table of the SAME name.
    // The interesting ones are the RENAMES, which are the mappings that would
    // break a dashboard query if they drifted.
    const renames = Object.entries(SP_TABLE_MAP).filter(([k, v]) => k !== v);
    expect(renames.length).toBeGreaterThan(5);
    expect(Object.fromEntries(renames)).toMatchObject({
      get_flat_file_all_orders_data_by_order_date_general: 'order_report_data',
      get_merchant_listings_all_data: 'product_report_data',
      get_sales_and_traffic_report: 'fba_sales_and_traffic_report',
      get_afn_inventory_data: 'fba_fulfilled_inventory',
      get_fba_storage_fee_charges_data: 'fba_storage_fees_charges',
      get_fba_estimated_fba_fees_txt_data: 'fba_fees_report_preview',
      get_date_range_financial_transaction_data: 'transaction_report_data',
      get_v2_settlement_report_data_flat_file: 'settlement_report_data',
      get_stranded_inventory_ui_data: 'fba_stranded_inventory_report',
      get_restock_inventory_recommendations_report: 'fba_restock_data',
    });
  });

  it('the two open-listings spellings share one table', () => {
    // An alias pair. Different tables would split one report's data across two
    // places depending on which spelling the event carried.
    expect(SP_TABLE_MAP['get_open_listings_data']).toBe(
      SP_TABLE_MAP['get_flat_file_open_listings_data'],
    );
  });

  it('an unknown report name is absent rather than mapped to a default', () => {
    // The caller treats undefined as "no table" and skips, which is safer than
    // routing an unrecognised report into an arbitrary table.
    expect(SP_TABLE_MAP['get_not_a_real_report']).toBeUndefined();
    expect(SP_TABLE_MAP['GET_SALES_AND_TRAFFIC_REPORT']).toBeUndefined();
  });
});

describe('saveSalesTrafficReport — an unrecognised payload must not look like success', () => {
  /**
   * THE BUG THIS PINS. The function used to return void and bail silently when the
   * payload held neither salesAndTrafficByAsin nor salesAndTrafficByDate, while
   * saveSpApiReport reported success anyway — so the event was marked DONE with
   * nothing stored. getExistingEventDates never re-seeds a DONE date, so one
   * unexpected payload lost that day's sales data permanently, with nothing in the
   * log to say so. fba_sales_and_traffic_report can sit empty for months this way
   * while every other report loads fine.
   *
   * A connection stub is enough: both paths tested here return before any SQL.
   */
  const conn = () => {
    const calls: string[] = []
    return {
      calls,
      beginTransaction: async () => { calls.push('begin') },
      execute: async (sql: string) => { calls.push(sql); return [{}] },
      commit: async () => { calls.push('commit') },
      rollback: async () => { calls.push('rollback') },
    }
  }

  it('reports 0 rows for a payload with neither expected key, and touches no SQL', async () => {
    const c = conn()
    const raw = Buffer.from(JSON.stringify({ reportSpecification: {}, somethingElse: [] }))

    const stored = await saveSalesTrafficReport(c as never, raw, 1, 'ATVPDKIKX0DER')

    expect(stored).toBe(0)
    expect(c.calls).toEqual([])
  })

  it('reports 0 rows for an empty array rather than claiming a save', async () => {
    const c = conn()
    const raw = Buffer.from(JSON.stringify({ salesAndTrafficByAsin: [] }))

    expect(await saveSalesTrafficReport(c as never, raw, 1, 'ATVPDKIKX0DER')).toBe(0)
    expect(c.calls).toEqual([])
  })

  it('THROWS when the body is not JSON, so the event is retried instead of marked done', async () => {
    const c = conn()
    // What a gzip that was never decompressed, or an Amazon error page, looks like.
    const raw = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00])

    await expect(saveSalesTrafficReport(c as never, raw, 1, 'ATVPDKIKX0DER')).rejects.toThrow(/not JSON/)
    expect(c.calls).toEqual([])
  })

  it('includes a sample of the body in the error, so the real cause is visible', async () => {
    const c = conn()
    const raw = Buffer.from('<html><body>Access Denied</body></html>')

    await expect(saveSalesTrafficReport(c as never, raw, 1, 'ATVPDKIKX0DER'))
      .rejects.toThrow(/Access Denied/)
  })
})


describe('saveTsv — order_report_data is replaced by order, not just by timestamp', () => {
  /**
   * WHY THIS EXISTS. The all-orders report is a snapshot of order STATE, not a
   * ledger. An order is Pending when we first see it and turns Shipped — or
   * Cancelled, item_price dropping to 0 — days later, so the seeder now re-fetches
   * the rolling window instead of reading each date once and freezing it.
   *
   * That only corrects anything if a re-fetch REPLACES the stale rows. The
   * original delete matched on the raw purchase_date string, and the table has no
   * unique key, so any timestamp Amazon rendered differently the second time
   * produced a second row for the same order — turning a re-fetch meant to fix
   * the total into a way of inflating it.
   *
   * The key is amazon_order_id alone. The report is fetched by order date and
   * every line of an order shares that date, so an order that appears at all
   * appears complete: clearing it and re-inserting the batch's lines is a
   * faithful replace. It also uses idx-order_report_data-amazon_order_id, which a
   * (amazon_order_id, COALESCE(sku,'')) pair could not.
   */
  const ORDER_COLS = [
    'amazon_order_id', 'sku', 'purchase_date', 'purchase_date_n', 'order_status',
    'item_price', 'marketplace_id', 'region', 'system_event_process_id',
    'created_at', 'updated_at',
  ]

  /** A stub that answers the column lookup and records every statement. */
  const conn = (cols = ORDER_COLS) => {
    const calls: { sql: string; params: unknown[] }[] = []
    return {
      calls,
      deletes: () => calls.filter(c => /^\s*DELETE/i.test(c.sql)),
      beginTransaction: async () => {},
      commit: async () => { calls.push({ sql: '__commit__', params: [] }) },
      rollback: async () => {},
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('information_schema')) {
          return [cols.map(COLUMN_NAME => ({ COLUMN_NAME }))]
        }
        calls.push({ sql, params })
        return [{}]
      },
    }
  }

  const line = (over: Record<string, string> = {}) => ({
    amazon_order_id: '111-2222222-3333333',
    sku: 'SKU-A',
    purchase_date: '2026-08-08T02:25:14+00:00',
    order_status: 'Pending',
    item_price: '22.49',
    ...over,
  })

  const orderDelete = (c: ReturnType<typeof conn>) =>
    c.deletes().filter(d => d.sql.includes('amazon_order_id'))

  it('deletes by amazon_order_id as well as by purchase_date', async () => {
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line()], 7, 'ATVPDKIKX0DER', 'na')

    expect(orderDelete(c)).toHaveLength(1)
    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333'])
  })

  it('leaves the indexed column bare, so the delete can use its index', async () => {
    // COALESCE(sku, '') was the alternative, and a function on an indexed column
    // forces a scan of the whole table on every single save.
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line()], 7, 'ATVPDKIKX0DER', 'na')

    const d = orderDelete(c)[0]!
    expect(d.sql).toMatch(/amazon_order_id IN \(\?\)/)
    expect(d.sql).not.toContain('COALESCE')
  })

  it('scopes the delete to the marketplace, so one region cannot wipe another', async () => {
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line()], 7, 'A1F83G8C2ARO7P', 'eu')

    const d = orderDelete(c)[0]!
    expect(d.sql).toMatch(/marketplace_id\s*=\s*\?/)
    expect(d.params[0]).toBe('A1F83G8C2ARO7P')
  })

  it("leaves out another store's orders but still clears what was stored for them", async () => {
    // A unified account's US report carries Amazon.ca / Amazon.com.mx orders too (KultureGames, Dec 2026).
    resetForeignOrderCleanup()
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [
      line({ sales_channel: 'Amazon.com' }),
      line({ amazon_order_id: '702-1', sales_channel: 'Amazon.ca' }),
      line({ amazon_order_id: '702-2', sales_channel: 'Amazon.com.mx' }),
      line({ amazon_order_id: '702-3', sales_channel: 'Non-Amazon US' }),
      line({ amazon_order_id: '702-4', sales_channel: 'Amazon.somewhere-new' }),
    ], 7, 'ATVPDKIKX0DER', 'na')

    const inserts = c.calls.filter(x => /^\s*INSERT/i.test(x.sql))
    expect(inserts.map(x => x.params[0])).toEqual(['111-2222222-3333333', '702-3', '702-4'])
    // Every order of the batch is cleared, the dropped ones included.
    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333', '702-1', '702-2', '702-3', '702-4'])
    // And the whole table's stored lines of other stores go, never this store's own.
    const cleanup = c.deletes().find(d => d.sql.includes('sales_channel IN'))!
    expect(cleanup.params[0]).toBe('ATVPDKIKX0DER')
    expect(cleanup.params).toContain('Amazon.ca')
    expect(cleanup.params).not.toContain('Amazon.com')
    // After the commit, not inside the save transaction (it scans the whole table).
    const commitAt = c.calls.findIndex(x => x.sql === '__commit__')
    expect(commitAt).toBeGreaterThan(-1)
    expect(c.calls.indexOf(cleanup)).toBeGreaterThan(commitAt)

    // Once a day per account and marketplace.
    const again = conn()
    await saveTsv(again as never, 'order_report_data', [line({ sales_channel: 'Amazon.com' })], 7, 'ATVPDKIKX0DER', 'na')
    expect(again.deletes().some(d => d.sql.includes('sales_channel IN'))).toBe(false)
  })

  it('a batch of only other stores still runs the deletes, and inserts nothing', async () => {
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line({ sales_channel: 'Amazon.de' })], 7, 'A1F83G8C2ARO7P', 'eu')
    expect(c.calls.filter(x => /^\s*INSERT/i.test(x.sql))).toHaveLength(0)
    expect(orderDelete(c)).toHaveLength(1)
  })

  it('replaces an order whose timestamp is rendered differently on re-fetch', async () => {
    // The exact case the purchase_date delete misses: same order, a timestamp
    // Amazon serialised with a Z instead of an offset. Without this delete the
    // row lands beside the old one and the order is counted twice.
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: '2026-08-08T02:25:14Z', order_status: 'Cancelled', item_price: '0' })],
      9, 'ATVPDKIKX0DER', 'na',
    )

    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333'])
  })

  it('clears a multi-item order once, not once per SKU', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line(), line({ sku: 'SKU-B' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333'])
  })

  it('names each distinct order exactly once', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line(), line({ sku: 'SKU-B' }), line({ amazon_order_id: '999-0000000-1111111' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    expect(orderDelete(c)[0]!.params).toEqual([
      'ATVPDKIKX0DER', '111-2222222-3333333', '999-0000000-1111111',
    ])
  })

  it('handles a blank sku without needing it as part of the key', async () => {
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line({ sku: '' })], 7, 'ATVPDKIKX0DER', 'na')

    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333'])
  })

  it('skips rows with no order id instead of deleting on an empty key', async () => {
    // A DELETE bound to '' would match nothing, but an unfiltered one would be a
    // silent no-op that let duplicates through.
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ amazon_order_id: '' }), line()],
      7, 'ATVPDKIKX0DER', 'na',
    )

    expect(orderDelete(c)[0]!.params).toEqual(['ATVPDKIKX0DER', '111-2222222-3333333'])
  })

  it('chunks at 1000 orders so a busy day stays under the parameter limit', async () => {
    const c = conn()
    const rows = Array.from({ length: 2300 }, (_, i) => line({ amazon_order_id: `order-${i}` }))

    await saveTsv(c as never, 'order_report_data', rows, 7, 'ATVPDKIKX0DER', 'na')

    const ds = orderDelete(c)
    expect(ds).toHaveLength(3)
    expect(ds.map(d => d.params.length - 1)).toEqual([1000, 1000, 300])
  })

  it('leaves other report tables untouched by the order delete', async () => {
    const c = conn(['asin', 'date', 'marketplace_id', 'region', 'system_event_process_id', 'created_at', 'updated_at'])
    await saveTsv(
      c as never, 'fba_fulfilled_inventory',
      [{ asin: 'B01', date: '2026-08-08' }],
      7, 'ATVPDKIKX0DER', 'na',
    )

    expect(orderDelete(c)).toHaveLength(0)
  })

  it('runs the delete inside the same transaction as the insert', async () => {
    // A delete that committed on its own would leave the day's orders missing if
    // the insert then failed.
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line()], 7, 'ATVPDKIKX0DER', 'na')

    const kinds = c.calls.map(x => (/^\s*DELETE/i.test(x.sql) ? 'delete' : 'insert'))
    expect(kinds.indexOf('insert')).toBeGreaterThan(kinds.lastIndexOf('delete'))
  })

  it('derives purchase_date_n in the marketplace day, not the UTC one', async () => {
    // 02:25 UTC on the 8th is 19:25 on the 7th in Los Angeles. Amazon buckets a
    // US seller's sales by Pacific day, so this order belongs to the 7th — the
    // UTC date used to push every order placed after 5pm Pacific into tomorrow.
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line()], 7, 'ATVPDKIKX0DER', 'na')

    const insert = c.calls.find(x => /^\s*INSERT/i.test(x.sql))!
    expect(insert.params).toContain('2026-08-07')
    expect(insert.params).not.toContain('2026-08-08')
  })

  it('keeps the UTC day when it already matches the marketplace day', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: '2026-08-08T18:00:00+00:00' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    const insert = c.calls.find(x => /^\s*INSERT/i.test(x.sql))!
    expect(insert.params).toContain('2026-08-08')
  })

  it('uses each marketplace own day, so one account cannot borrow another timezone', async () => {
    // 22:00 UTC is already the next morning in Tokyo.
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: '2026-08-08T22:00:00+00:00' })],
      7, 'A1VC38T7YXB528', 'fe',
    )

    const insert = c.calls.find(x => /^\s*INSERT/i.test(x.sql))!
    expect(insert.params).toContain('2026-08-09')
  })

  it('stores no date rather than a wrong one when the timestamp is unparseable', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: 'not a date' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    const insert = c.calls.find(x => /^\s*INSERT/i.test(x.sql))!
    // A null is visibly missing; 1970-01-01 reads like real data.
    expect(insert.params).toContain(null)
    expect(insert.params).not.toContain('1970-01-01')
  })
})

describe('saveTsv — purchase_date_n survives a bad first row', () => {
  /**
   * saveTsv derives its insert columns from the FIRST row's keys, so a key that
   * is only set conditionally is dropped for the ENTIRE batch. The file already
   * guards product_report_data.stock_quantity for exactly this reason;
   * purchase_date_n was not guarded, and the consequence is worse: one order
   * whose purchase-date Amazon left blank or malformed would leave every order
   * that day with no date, and a day of orders with no date is a day of sales
   * the dashboard cannot see at all.
   */
  const ORDER_COLS = [
    'amazon_order_id', 'sku', 'purchase_date', 'purchase_date_n', 'order_status',
    'item_price', 'marketplace_id', 'region', 'system_event_process_id',
    'created_at', 'updated_at',
  ]

  const conn = () => {
    const calls: { sql: string; params: unknown[] }[] = []
    return {
      calls,
      inserts: () => calls.filter(c => /^\s*INSERT/i.test(c.sql)),
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('information_schema')) {
          return [ORDER_COLS.map(COLUMN_NAME => ({ COLUMN_NAME }))]
        }
        calls.push({ sql, params })
        return [{}]
      },
    }
  }

  const line = (over: Record<string, string> = {}) => ({
    amazon_order_id: '111-2222222-3333333',
    sku: 'SKU-A',
    purchase_date: '2026-08-08T18:00:00+00:00',
    order_status: 'Shipped',
    item_price: '22.49',
    ...over,
  })

  it('still writes the column when the FIRST row has no purchase date', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: '' }), line(), line({ sku: 'SKU-B' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    // The column must appear in the statement, or the whole day loses its dates.
    for (const ins of c.inserts()) expect(ins.sql).toContain('purchase_date_n')
    // …and the rows that DO have a date must carry it.
    const dated = c.inserts().filter(i => i.params.includes('2026-08-08'))
    expect(dated).toHaveLength(2)
  })

  it('gives the undated row a NULL rather than dropping the column', async () => {
    const c = conn()
    await saveTsv(c as never, 'order_report_data', [line({ purchase_date: '' })], 7, 'ATVPDKIKX0DER', 'na')

    const ins = c.inserts()[0]!
    expect(ins.sql).toContain('purchase_date_n')
    expect(ins.params).toContain(null)
  })

  it('still writes the column when the first row is undated AND the rest unparseable', async () => {
    const c = conn()
    await saveTsv(
      c as never, 'order_report_data',
      [line({ purchase_date: '' }), line({ purchase_date: 'not a date' })],
      7, 'ATVPDKIKX0DER', 'na',
    )

    for (const ins of c.inserts()) expect(ins.sql).toContain('purchase_date_n')
  })
})

describe('afnInventoryRows: GET_AFN_INVENTORY_DATA into fba_fulfilled_inventory', () => {
  // The report's own headers, as parseTsv turns them into keys ("Quantity Available" keeps
  // its space). None of them matched the table, so every row was saved with only an ASIN.
  const tsv = [
    'seller-sku\tfulfillment-channel-sku\tasin\tcondition-type\tWarehouse-Condition-code\tQuantity Available',
    'JP-BRAVE-3PACK\tX001\tB0H3L888QJ\tNewItem\tSELLABLE\t4',
    'JP-BRAVE-3PACK\tX001\tB0H3L888QJ\tNewItem\tUNSELLABLE\t2',
    'CH-CRYSTAL\tX002\tB0H343SSCH\tNewItem\tSELLABLE\t0',
  ].join('\n');

  it('maps the columns and keeps one row per SKU, sellable units as fulfillable stock', () => {
    const out = afnInventoryRows(parseTsv(tsv), '2026-10-28');
    expect(out).toEqual([
      { sku: 'JP-BRAVE-3PACK', fnsku: 'X001', asin: 'B0H3L888QJ', condition: 'NewItem', afn_fulfillable_quantity: '4', afn_unsellable_quantity: '2', afn_total_quantity: '6', snapshot_date: '2026-10-28' },
      { sku: 'CH-CRYSTAL', fnsku: 'X002', asin: 'B0H343SSCH', condition: 'NewItem', afn_fulfillable_quantity: '0', afn_unsellable_quantity: '0', afn_total_quantity: '0', snapshot_date: '2026-10-28' },
    ]);
  });

  it('drops rows with no SKU', () => {
    expect(afnInventoryRows([{ asin: 'B0X' }])).toEqual([]);
  });
});

describe('FBA customer returns (list #63 / #64)', () => {
  const RETURN_COLS = [
    'return_date', 'return_date_n', 'order_id', 'sku', 'asin', 'quantity', 'reason', 'detailed_disposition',
    'license_plate_number', 'marketplace_id', 'region', 'system_event_process_id', 'created_at', 'updated_at',
  ]
  const conn = () => {
    const inserts: { sql: string; params: unknown[] }[] = []
    return {
      inserts,
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      execute: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('information_schema')) return [RETURN_COLS.map(COLUMN_NAME => ({ COLUMN_NAME }))]
        if (/^\s*INSERT/i.test(sql)) inserts.push({ sql, params })
        return [{}]
      },
    }
  }

  const REPORT = tsv(
    'return-date\torder-id\tsku\tasin\tfnsku\tproduct-name\tquantity\tfulfillment-center-id\tdetailed-disposition\treason\tstatus\tlicense-plate-number\tcustomer-comments',
    '2026-12-15T12:24:06+00:00\t112-1356815-0761828\t15433201\tB07PSKSFXT\tX00495O6P3\tSoft top bar\t1\tSDF6\tSELLABLE\tNOT_COMPATIBLE\tUnit returned to inventory\tLPNND68DN36ZM\tNot Compatible|text a buyer typed',
  )

  it('is stored in its own table', () => {
    expect(SP_TABLE_MAP['get_fba_fulfillment_customer_returns_data']).toBe('fba_customer_returns')
  })

  it("parses Amazon's header and leaves the buyer's comment out of what is inserted", async () => {
    const c = conn()
    await saveTsv(c as never, 'fba_customer_returns', parseTsv(REPORT), 5, 'ATVPDKIKX0DER', 'na')
    expect(c.inserts).toHaveLength(1)
    const sql = c.inserts[0]!.sql
    expect(sql).toMatch(/INSERT IGNORE INTO `fba_customer_returns`/)
    expect(sql).not.toContain('customer_comments')
    expect(c.inserts[0]!.params).not.toContain('Not Compatible|text a buyer typed')
  })

  it("gives each return the day it was received in the marketplace's own time zone", async () => {
    const c = conn()
    await saveTsv(c as never, 'fba_customer_returns', parseTsv(REPORT), 5, 'ATVPDKIKX0DER', 'na')
    const cols = [...c.inserts[0]!.sql.matchAll(/`(\w+)`/g)].map(m => m[1]).slice(1)
    const day = c.inserts[0]!.params[cols.indexOf('return_date_n')]
    expect(day).toBe('2026-12-15')
  })
})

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
import { SP_TABLE_MAP, parseTsv, saveSalesTrafficReport, toSql } from '../../savers/spApiSaver';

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

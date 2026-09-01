/**
 * Tests for export.util — CSV generation for the report-export endpoints.
 *
 * FIXED: `rowsToCsv` now takes the UNION of keys across all rows. It used to
 * derive the column list from `rows[0]` alone, so a column present on row 2 but
 * absent from row 1 was dropped from the export entirely — silently, with every
 * row still the same width so nothing looked wrong. (Same absent-vs-zero class
 * as ZERO_CAMPAIGN_METRICS on the display path.) Extra keys are APPENDED, so a
 * consumer reading the original columns by position is unaffected.
 *
 * STILL OPEN — deliberately: `escapeCsvField` quotes commas, quotes and
 * newlines (correct RFC 4180) but does not neutralise a leading `=`, `+`, `-` or
 * `@`, which Excel and Google Sheets evaluate as formulas on open. Campaign and
 * keyword names are advertiser-controlled free text, so a name beginning `=`
 * reaches a spreadsheet as a live formula.
 *
 * Not fixed because every available mitigation CHANGES the exported cell
 * contents — prefixing `'` or a tab would mangle a legitimate campaign name
 * starting with `-`, which is common ("-Brand Defense"). That is a product
 * decision about export output, not a silent code fix. The GAP tests below
 * document the exposure so it stays visible.
 */

import { describe, expect, it } from 'vitest';
import { escapeCsvField, rowsToCsv } from '../../utils/export.util.js';

describe('escapeCsvField — RFC 4180 quoting', () => {
  it('leaves a plain value alone', () => {
    expect(escapeCsvField('Brand Defense')).toBe('Brand Defense');
    expect(escapeCsvField(42)).toBe('42');
    expect(escapeCsvField(0)).toBe('0');
    expect(escapeCsvField(false)).toBe('false');
  });

  it('renders null and undefined as an empty cell, not the words', () => {
    expect(escapeCsvField(null)).toBe('');
    expect(escapeCsvField(undefined)).toBe('');
  });

  it('quotes a value containing a comma', () => {
    expect(escapeCsvField('Shoes, Mens')).toBe('"Shoes, Mens"');
  });

  it('quotes and doubles an embedded double quote', () => {
    expect(escapeCsvField('12" laptop')).toBe('"12"" laptop"');
  });

  it('quotes a value containing a newline or carriage return', () => {
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvField('line1\rline2')).toBe('"line1\rline2"');
    expect(escapeCsvField('line1\r\nline2')).toBe('"line1\r\nline2"');
  });

  it('quotes a value that is only a quote character', () => {
    expect(escapeCsvField('"')).toBe('""""');
  });

  it('does NOT quote a value containing a semicolon or tab', () => {
    // Only the four RFC 4180 triggers are handled. Fine for a comma-delimited
    // file; noted because a locale that opens CSV as semicolon-delimited would
    // mis-split these cells.
    expect(escapeCsvField('a;b')).toBe('a;b');
    expect(escapeCsvField('a\tb')).toBe('a\tb');
  });

  it('stringifies an object rather than serialising it', () => {
    expect(escapeCsvField({ a: 1 })).toBe('[object Object]');
  });

  it('renders an array via String(), which inserts commas and then quotes it', () => {
    expect(escapeCsvField(['a', 'b'])).toBe('"a,b"');
  });

  it('GAP: does not neutralise a formula-leading character', () => {
    // Excel evaluates each of these on open. The standard mitigation is to
    // prefix a tab or single quote when a value starts with = + - @.
    expect(escapeCsvField('=1+1')).toBe('=1+1');
    expect(escapeCsvField('+1')).toBe('+1');
    expect(escapeCsvField('-1')).toBe('-1');
    expect(escapeCsvField('@SUM(A1)')).toBe('@SUM(A1)');
  });

  it('GAP: a formula containing a comma is quoted but still a live formula', () => {
    // Quoting satisfies the CSV parser; it does not stop the spreadsheet
    // evaluating the contents once unquoted.
    expect(escapeCsvField('=HYPERLINK("http://x","click")')).toBe(
      '"=HYPERLINK(""http://x"",""click"")"',
    );
  });
});

describe('rowsToCsv', () => {
  const rows = [
    { campaign: 'Alpha', spend: 10, sales: 40 },
    { campaign: 'Beta', spend: 20, sales: 100 },
  ];

  it('writes a header row from the keys, then one row per record', () => {
    expect(rowsToCsv(rows)).toBe('campaign,spend,sales\nAlpha,10,40\nBeta,20,100');
  });

  it('returns an empty string for no rows — no header-only file', () => {
    // A caller streaming this straight to a download produces a 0-byte file
    // rather than a file with just headers. Pinned because the client's
    // DownloadCsvUsingApi checks the blob type, not its length.
    expect(rowsToCsv([])).toBe('');
  });

  it('honours an explicit column list and its order', () => {
    expect(rowsToCsv(rows, ['sales', 'campaign'])).toBe('sales,campaign\n40,Alpha\n100,Beta');
  });

  it('an explicit column absent from the data yields empty cells, not undefined', () => {
    expect(rowsToCsv(rows, ['campaign', 'acos'])).toBe('campaign,acos\nAlpha,\nBeta,');
  });

  it('applies header labels without changing the data lookup key', () => {
    expect(rowsToCsv(rows, ['campaign', 'spend'], { campaign: 'Campaign Name', spend: 'Ad Spend' })).toBe(
      'Campaign Name,Ad Spend\nAlpha,10\nBeta,20',
    );
  });

  it('falls back to the raw key for a column with no label', () => {
    expect(rowsToCsv(rows, ['campaign', 'spend'], { campaign: 'Campaign Name' })).toBe(
      'Campaign Name,spend\nAlpha,10\nBeta,20',
    );
  });

  it('escapes header labels too', () => {
    expect(rowsToCsv([{ a: 1 }], ['a'], { a: 'Spend, USD' })).toBe('"Spend, USD"\n1');
  });

  it('escapes data cells', () => {
    expect(rowsToCsv([{ name: 'Shoes, Mens', note: 'say "hi"' }])).toBe(
      'name,note\n"Shoes, Mens","say ""hi"""',
    );
  });

  it('renders null and undefined values as empty cells', () => {
    expect(rowsToCsv([{ a: null, b: undefined, c: 0 }])).toBe('a,b,c\n,,0');
  });

  it('uses \\n as the row separator and adds no trailing newline', () => {
    const csv = rowsToCsv(rows);
    expect(csv.endsWith('\n')).toBe(false);
    expect(csv.split('\n')).toHaveLength(3); // header + 2 rows
  });

  it('takes the UNION of keys, so a key only on a later row survives', () => {
    // REGRESSION GUARD. Columns used to come from `rows[0]` alone, so `acos`
    // vanished from the export entirely — no header, no cell, and every row
    // still the same width, so nothing looked wrong.
    const ragged = [
      { campaign: 'Alpha', spend: 10 },
      { campaign: 'Beta', spend: 20, acos: 25 },
    ];
    expect(rowsToCsv(ragged)).toBe('campaign,spend,acos\nAlpha,10,\nBeta,20,25');
  });

  it('APPENDS the extra keys, keeping rows[0] order intact', () => {
    // Positional stability matters: a consumer reading the original columns by
    // index is unaffected, because new keys only ever arrive at the end.
    const ragged = [
      { campaign: 'Alpha', spend: 10 },
      { acos: 25, campaign: 'Beta', spend: 20 },
    ];
    expect(rowsToCsv(ragged).split('\n')[0]).toBe('campaign,spend,acos');
  });

  it('an explicit column list still wins over the union', () => {
    const ragged = [
      { campaign: 'Alpha', spend: 10 },
      { campaign: 'Beta', spend: 20, acos: 25 },
    ];
    expect(rowsToCsv(ragged, ['campaign', 'acos'])).toBe('campaign,acos\nAlpha,\nBeta,25');
  });

  it('collects keys across MANY rows, not just the first two', () => {
    const ragged = [{ a: 1 }, { b: 2 }, { c: 3 }, { d: 4 }];
    expect(rowsToCsv(ragged).split('\n')[0]).toBe('a,b,c,d');
  });

  it('a key on rows[0] alone still becomes a column, with empty cells elsewhere', () => {
    // Unchanged by the union fix — this direction always worked, because rows[0]
    // dictated the schema. Kept so both directions stay covered.
    const ragged = [
      { campaign: 'Alpha', spend: 10, acos: 25 },
      { campaign: 'Beta', spend: 20 },
    ];
    expect(rowsToCsv(ragged)).toBe('campaign,spend,acos\nAlpha,10,25\nBeta,20,');
  });

  it('every output row has the same number of cells as the header', () => {
    // The structural invariant that still holds despite the dropped-key gap —
    // the file is always well-formed, which is exactly why the loss is silent.
    const csv = rowsToCsv([
      { a: 1, b: 2 },
      { a: 3, b: 4, c: 5 },
      { a: 6 },
    ]);
    const lines = csv.split('\n');
    const widths = lines.map((l) => l.split(',').length);
    expect(new Set(widths).size).toBe(1);
  });

  it('does not mutate the input rows', () => {
    const input = [{ a: 1 }, { a: 2 }];
    const snapshot = JSON.stringify(input);
    rowsToCsv(input, ['a', 'missing']);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('handles a large export without producing malformed rows', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: `Campaign, ${i}` }));
    const csv = rowsToCsv(many);
    const lines = csv.split('\n');
    expect(lines).toHaveLength(5001);
    expect(lines[1]).toBe('0,"Campaign, 0"');
    expect(lines[5000]).toBe('4999,"Campaign, 4999"');
  });
});

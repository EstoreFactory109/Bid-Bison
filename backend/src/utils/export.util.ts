export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Every key across all rows, in first-seen order (so rows[0] leads). */
function unionOfKeys(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) for (const key of Object.keys(row)) seen.add(key);
  return [...seen];
}

export function rowsToCsv(
  rows: Record<string, unknown>[],
  columns?: string[],
  headerLabels?: Record<string, string>,
): string {
  if (rows.length === 0) return '';
  // When no explicit column list is given, take the union of keys across ALL
  // rows rather than just rows[0]. Advertising rows are assembled from per-ad-type
  // queries that do not all emit the same keys, so a column present on row 2 but
  // absent from row 1 used to be dropped from the export entirely — silently,
  // with every row still the same width so nothing looked wrong.
  //
  // rows[0]'s order is preserved and any additional keys are APPENDED, so a
  // consumer reading the existing columns by position is unaffected.
  const cols = columns ?? unionOfKeys(rows);
  const headerRow = cols.map(c => escapeCsvField(headerLabels?.[c] ?? c)).join(',');
  const body = rows.map(row => cols.map(c => escapeCsvField(row[c])).join(',')).join('\n');
  return `${headerRow}\n${body}`;
}

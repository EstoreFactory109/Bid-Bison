export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function rowsToCsv(
  rows: Record<string, unknown>[],
  columns?: string[],
  headerLabels?: Record<string, string>,
): string {
  if (rows.length === 0) return '';
  const cols = columns ?? Object.keys(rows[0]);
  const headerRow = cols.map(c => escapeCsvField(headerLabels?.[c] ?? c)).join(',');
  const body = rows.map(row => cols.map(c => escapeCsvField(row[c])).join(',')).join('\n');
  return `${headerRow}\n${body}`;
}

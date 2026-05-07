export function computeChangePercentage(current: number, prev: number): number {
  if (!prev) return 0;
  return Math.round(((current - prev) / prev) * 10000) / 100;
}

// Merge an array of rows (from SP+SB+SD queries) by report_date, summing rawKeys.
export function mergeRowsByDate(
  rows: Record<string, unknown>[],
  sumKeys: string[],
): Map<string, Record<string, unknown>> {
  const byDate = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const d = String(row['report_date'] ?? '');
    if (!byDate.has(d)) {
      byDate.set(d, { report_date: d, ...Object.fromEntries(sumKeys.map(k => [k, 0])) });
    }
    const entry = byDate.get(d)!;
    for (const k of sumKeys) {
      (entry[k] as number) = ((entry[k] as number) ?? 0) + Number(row[k] ?? 0);
    }
  }
  return byDate;
}

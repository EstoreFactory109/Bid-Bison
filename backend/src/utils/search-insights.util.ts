/**
 * Pure helpers of the search-term insights (services/search-insights.service.ts), for the tests.
 */

/** The first day of `months` calendar months ending with `to`'s month. */
export function trendStart(to: string, months: number): string {
  const d = new Date(`${to.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - (months - 1));
  return d.toISOString().slice(0, 10);
}

/** The last day of a YYYY-MM month. */
export function monthEnd(m: string): string {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

/** Plain name of a match group ("auto:close-match" -> "Auto: close match"). */
export function matchGroupLabel(group: string): string {
  const fixed: Record<string, string> = {
    exact: 'Exact keywords', phrase: 'Phrase keywords', broad: 'Broad keywords',
    product: 'Product (ASIN) targets', category: 'Category targets', other: 'Other',
  };
  if (fixed[group]) return fixed[group]!;
  if (group.startsWith('auto:')) return `Auto: ${group.slice(5).replace(/[-_]/g, ' ') || 'unknown group'}`;
  return group;
}

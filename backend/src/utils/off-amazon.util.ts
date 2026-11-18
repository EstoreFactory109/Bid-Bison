/**
 * "Adjust reach on and off Amazon" on Sponsored Products campaigns (Amazon, from Aug 2026:
 * creator / off-Amazon inventory). Two choices in the console: "Increase reach" (Amazon's
 * default, on for every new and existing campaign) and "Limit reach to Amazon". Placement bid
 * adjustments do not apply off Amazon.
 *
 * In the SP v3 API the setting is the campaign's `offAmazonSettings` object:
 * `{ offAmazonBudgetControlStrategy: 'MAXIMIZE_REACH' | 'MINIMIZE_SPEND' }` (the enum Amazon
 * named when refusing an invalid value, Nov 2026). A campaign never changed answers `{}` (the
 * default, "Increase reach"); campaigns switched in the console answer MINIMIZE_SPEND (28 on
 * test account 192). Pure, for the tests.
 */

export type OffAmazonReach = 'increase' | 'limit';

/** The `offAmazonSettings` to SEND for each choice (verified live on account 192, Nov 2026). */
export const OFF_AMAZON_WRITE: Record<OffAmazonReach, Record<string, unknown> | null> = {
  increase: { offAmazonBudgetControlStrategy: 'MAXIMIZE_REACH' },
  limit: { offAmazonBudgetControlStrategy: 'MINIMIZE_SPEND' },
};

export const offAmazonWritable = (w: Record<OffAmazonReach, Record<string, unknown> | null> = OFF_AMAZON_WRITE): boolean =>
  w.increase != null && w.limit != null;

/** What a campaign's stored `offAmazonSettings` (JSON text, or the object) says; null = not read (or not SP). */
export function offAmazonReachOf(raw: unknown): OffAmazonReach | null {
  if (raw == null || raw === '') return null;
  let v: unknown = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  // Empty is Amazon's default ("Increase reach"); MAXIMIZE_REACH is the same choice set
  // explicitly. MINIMIZE_SPEND (or a value we do not know) is the other one.
  const strategy = String((v as Record<string, unknown>)['offAmazonBudgetControlStrategy'] ?? '').toUpperCase();
  if (!Object.keys(v as Record<string, unknown>).length || strategy === 'MAXIMIZE_REACH') return 'increase';
  return 'limit';
}

/** The `offAmazonSettings` to send for a choice, or null when sending it is not confirmed yet. */
export function offAmazonSettingsFor(reach: OffAmazonReach, w: Record<OffAmazonReach, Record<string, unknown> | null> = OFF_AMAZON_WRITE): Record<string, unknown> | null {
  return w[reach] ?? null;
}

/** Seller-facing name of each choice (Amazon console wording). */
export const OFF_AMAZON_LABEL: Record<OffAmazonReach, string> = {
  increase: 'Increase reach (on and off Amazon)',
  limit: 'Limit reach to Amazon',
};

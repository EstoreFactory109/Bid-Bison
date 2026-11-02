/**
 * "Adjust reach on and off Amazon" on Sponsored Products campaigns (Amazon, from Aug 2026:
 * creator / off-Amazon inventory). Two choices in the console: "Increase reach" (Amazon's
 * default, on for every new and existing campaign) and "Limit reach to Amazon". Placement bid
 * adjustments do not apply off Amazon.
 *
 * In the SP v3 API the setting is the campaign's `offAmazonSettings` object. Verified live on
 * test account 192 (Oct 2026): every campaign answers `{}` (the default), with or without
 * `includeExtendedDataFields`. Amazon publishes no schema for it, so what "Limit reach to Amazon"
 * looks like is not known yet: campaign-sync logs the first non-empty value it meets
 * (`campaign-sync: off-Amazon setting seen`), and the write shapes below stay null until then.
 * While they are null, nothing sends the setting to Amazon (`offAmazonWritable` is false and
 * the pages hide the controls). Pure, for the tests.
 */

export type OffAmazonReach = 'increase' | 'limit';

/**
 * The `offAmazonSettings` to SEND for each choice. Null = not confirmed against Amazon yet:
 * fill both from a campaign switched in the console (read back, never guessed).
 */
export const OFF_AMAZON_WRITE: Record<OffAmazonReach, Record<string, unknown> | null> = {
  increase: null,
  limit: null,
};

export const offAmazonWritable = (w: Record<OffAmazonReach, Record<string, unknown> | null> = OFF_AMAZON_WRITE): boolean =>
  w.increase != null && w.limit != null;

/** What a campaign's stored `offAmazonSettings` (JSON text, or the object) says; null = not read (or not SP). */
export function offAmazonReachOf(raw: unknown): OffAmazonReach | null {
  if (raw == null || raw === '') return null;
  let v: unknown = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  // Empty is Amazon's default ("Increase reach"). The setting has only two choices, so any
  // value set on it is the other one.
  return Object.keys(v as Record<string, unknown>).length === 0 ? 'increase' : 'limit';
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

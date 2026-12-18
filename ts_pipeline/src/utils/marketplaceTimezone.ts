/**
 * marketplaceTimezone.ts
 *
 * Amazon marketplace ID → IANA timezone, and the date helper that uses it.
 *
 * WHY THE PIPELINE NEEDS THIS. SP-API timestamps are UTC, but every figure
 * Amazon reports back to a seller — Ordered Product Sales, the Business Report,
 * the sales dashboard — is bucketed by the MARKETPLACE's local day. Deriving
 * order_report_data.purchase_date_n with toISOString() put every order placed
 * after 5pm Pacific into the next day, which shifted a US account's monthly
 * total by around $215 against Amazon's own figure and moved sales across the
 * boundaries of every date range the dashboard offers.
 *
 * This map is duplicated from backend/src/utils/marketplace.data.ts
 * (TIMEZONE_BY_MARKETPLACE), which is authoritative. ts_pipeline is a separate
 * deployable with no import path into the backend, so the copy is pinned by a
 * contract test in the same way ADV_EVENT_MAP already is — see
 * src/__tests__/pipeline-contract.test.ts.
 */

export const TIMEZONE_BY_MARKETPLACE: Record<string, string> = {
  'A2EUQ1WTGCTBG2': 'America/Los_Angeles',
  'ATVPDKIKX0DER':  'America/Los_Angeles',
  'A1AM78C64UM0Y8': 'America/Los_Angeles', // same as eStore Factory (SellerQI), so days match across the apps
  'A2Q3Y263D00KWC': 'America/Sao_Paulo',
  'A1RKKUPIHCS9HS': 'Europe/Berlin',
  // Europe/London, not Etc/GMT: Etc/GMT is fixed at UTC+0 all year, so a UK date
  // would be an hour off for the whole of BST (late March to late October).
  'A1F83G8C2ARO7P': 'Europe/London',
  'A13V1IB3VIYZZH': 'Europe/Berlin',
  'AMEN7PMS3EDWL':  'Europe/Brussels',
  // Ireland (also in the backend copy).
  'A28R8C7NBKEWEA': 'Europe/Dublin',
  'A1805IZSGTT6HS': 'Europe/Berlin',
  'A1PA6795UKMFR9': 'Europe/Berlin',
  'APJ6JRA9NG5V4':  'Europe/Berlin',
  'A2NODRKZP88ZB9': 'Europe/Stockholm',
  'AE08WJ6YKNBMC':  'Africa/Johannesburg',
  'A1C3SOZRARQ6R3': 'Europe/Warsaw',
  'ARBP9OOSHTCHU':  'Africa/Cairo',
  'A33AVAJ2PDY3EV': 'Europe/Istanbul',
  'A17E79C6D8DWNP': 'Asia/Riyadh',
  'A2VIGQ35RCS4UG': 'Asia/Dubai',
  'A21TJRUUN4KGV':  'Asia/Kolkata',
  'A19VAU5U5O7RUS': 'Asia/Singapore',
  'A39IBJ37TRP1C6': 'Australia/Sydney',
  'A1VC38T7YXB528': 'Asia/Tokyo',
};

/**
 * The calendar date a UTC timestamp falls on in a marketplace's local time,
 * as 'YYYY-MM-DD'.
 *
 * Returns null for a timestamp that cannot be parsed, so the caller can leave
 * the column NULL rather than storing a wrong date — a null is visibly missing,
 * whereas 1970-01-01 reads like real data.
 *
 * Falls back to UTC for a marketplace not in the map. That is the old behaviour
 * and only ever off by hours, which beats dropping the date entirely; a
 * marketplace missing here should be added rather than relied on.
 *
 * Built from formatToParts rather than a locale string: 'en-CA' happens to
 * render ISO-like today, but the parts are guaranteed and a locale's rendering
 * is not.
 */
export function marketplaceDate(timestamp: string, marketplaceId: string): string | null {
  const at = new Date(timestamp);
  if (Number.isNaN(at.getTime())) return null;

  const tz = TIMEZONE_BY_MARKETPLACE[marketplaceId];
  if (!tz) return at.toISOString().slice(0, 10);

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year:  'numeric',
      month: '2-digit',
      day:   '2-digit',
    }).formatToParts(at);

    const get = (type: string) => parts.find(p => p.type === type)?.value;
    const y = get('year');
    const m = get('month');
    const d = get('day');

    if (!y || !m || !d) return at.toISOString().slice(0, 10);
    return `${y}-${m}-${d}`;
  } catch {
    // An unknown timezone name throws rather than degrading; UTC is still a date.
    return at.toISOString().slice(0, 10);
  }
}

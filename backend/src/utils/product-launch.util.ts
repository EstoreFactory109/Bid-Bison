/**
 * "New" products: launched in the last NEW_PRODUCT_DAYS days. The launch day is the earliest
 * listing open date Amazon gives for the ASIN (merchant listings report `open-date`, stored in
 * product_report_data.open_date as text, e.g. "2026-10-23 05:41:07 PDT" in the US and
 * "23/10/2026 05:41:07 BST" in Europe), moved earlier when the product already sold before it
 * (a relisted product is not new). Pure, for the tests.
 */

export const NEW_PRODUCT_DAYS = 30;

/** The calendar day of an open date (YYYY-MM-DD), or null when it cannot be read. */
export function parseOpenDate(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let y: number, m: number, d: number;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (hit) { y = +hit[1]!; m = +hit[2]!; d = +hit[3]!; }
  else if ((hit = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/.exec(s))) {
    // Amazon's European reports are day first. A first number above 12 settles it either way.
    const a = +hit[1]!, b = +hit[2]!;
    y = +hit[3]!;
    if (b > 12 && a <= 12) { m = a; d = b; } else { d = a; m = b; }
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null;
  return date.toISOString().slice(0, 10);
}

/** Earliest readable open date per ASIN, then earlier if the first order came before it. */
export function launchDates(
  openDates: Array<{ asin: string; open_date: unknown }>,
  firstOrders: Map<string, string> = new Map(),
): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of openDates) {
    const day = parseOpenDate(r.open_date);
    const asin = String(r.asin ?? '').toUpperCase();
    if (!day || !asin) continue;
    const prev = out.get(asin);
    if (!prev || day < prev) out.set(asin, day);
  }
  for (const [asin, day] of out) {
    const sold = firstOrders.get(asin);
    if (sold && sold < day) out.set(asin, sold);
  }
  return out;
}

/** Launched within NEW_PRODUCT_DAYS of `today` (YYYY-MM-DD). */
export function isNewLaunch(launchedAt: string | null | undefined, today: string, days = NEW_PRODUCT_DAYS): boolean {
  if (!launchedAt) return false;
  const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${launchedAt}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(age) && age >= 0 && age < days;
}

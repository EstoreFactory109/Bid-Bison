/**
 * Merge-field formatting for lifecycle emails (spec section 9):
 *   money       marketplace currency, no decimals      $2,340
 *   percentages one decimal                             31.2%
 *   dates       day and short month                     14 Oct
 *   changes     arrow, sign-free magnitude, one decimal ▲ 6.0% / ▼ 3.0%
 *
 * Spec global rule 5 — "empty, null or zero where a number is expected" holds
 * the email — is applied by the `positive` variants, which return null for
 * anything that is not a finite number above zero. Use the plain variants only
 * where zero is a legitimate, sendable value (the weekly report's counts).
 */

export function isPositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: 'narrowSymbol',
      maximumFractionDigits: 0,
      minimumFractionDigits: 0,
    }).format(Math.round(amount));
  } catch {
    return `${Math.round(amount).toLocaleString('en-US')} ${currency}`;
  }
}

export function formatCount(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function formatPercent(n: number): string {
  return `${n.toFixed(1)}%`;
}

/** 14 Oct — in the user's own zone, so a date near midnight is the day they see. */
export function formatDayMonth(unix: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone }).format(new Date(unix * 1000));
}

// Rounded first: 0.4 is above zero but would print as "$0", which is the exact
// email the rule exists to stop.
const roundsToPositive = (n: unknown): n is number => isPositive(n) && Math.round(n) >= 1;

export const positiveMoney = (amount: unknown, currency: string | null): string | null =>
  roundsToPositive(amount) && currency ? formatMoney(amount, currency) : null;

export const positiveCount = (n: unknown): string | null => (roundsToPositive(n) ? formatCount(n) : null);

export const positivePercent = (n: unknown): string | null => (isPositive(n) ? formatPercent(n) : null);

/**
 * Week-on-week change for the weekly report: arrow plus whole percent, the
 * spec's "▲ 6%" / "▼ 3%". An em dash when there is nothing to compare against.
 */
export function formatChange(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '-';
  if (Math.abs(pct) < 0.5) return '0%';
  return `${pct > 0 ? '▲' : '▼'} ${Math.round(Math.abs(pct))}%`;
}

/** "rose 6%" / "fell 3%" / "held steady" — the same change, for a sentence. */
export function describeChange(pct: number | null): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  if (Math.abs(pct) < 0.5) return 'held steady';
  return `${pct > 0 ? 'rose' : 'fell'} ${Math.round(Math.abs(pct))}%`;
}

/** Relative change from `before` to `after`, in percent; null when `before` is not positive. */
export function percentChange(before: number | null, after: number | null): number | null {
  if (before === null || after === null || !(before > 0)) return null;
  return ((after - before) / before) * 100;
}

/** Money in short form for copy — "$10K", "£7.9K". */
export function formatMoneyCompact(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      // minimumFractionDigits is explicit: without it Node 22's ICU keeps the
      // currency's minimum and prints "$10.0K" where Node 24 prints "$10K".
      style: 'currency', currency, currencyDisplay: 'narrowSymbol', notation: 'compact',
      minimumFractionDigits: 0, maximumFractionDigits: 1,
    }).format(amount);
  } catch {
    return formatMoney(amount, currency);
  }
}

/** A percent as written in copy: "3%", "2.5%". */
export function formatRate(pct: number): string {
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}


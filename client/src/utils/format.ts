/**
 * Shared display formatters. Each one reproduces, character for character, the local
 * helper it replaced; helpers that round or separate differently were left where they are.
 */

/** "1234567" -> "1,234,567". Falsy input (0, "", null) is returned unchanged. */
export const numberWithCommas = (x) => {
  if (!x) return x;
  return x.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

/**
 * Currency sign + amount in the browser's locale: up to 2 decimals under 100, whole
 * numbers from 100 up ("$12.5", "$1,234").
 */
export const formatMoney = (n: number, currency: string): string =>
  `${currency}${n.toLocaleString(undefined, { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

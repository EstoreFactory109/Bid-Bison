/**
 * number.util.ts — small number and array helpers. Leaf module: imports nothing.
 */

/** `n` rounded to 2 decimals (Math.round, so .5 rounds up). NaN stays NaN. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** `n` rounded to 1 decimal (Math.round, so .5 rounds up). NaN stays NaN. */
export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** `items` split into consecutive slices of `size` (the last may be shorter). `size` must be > 0. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** `v` as a finite number; null for null, undefined, '' and anything that is not a finite number. */
export function finiteOrNull(v: unknown): number | null {
  return v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
}

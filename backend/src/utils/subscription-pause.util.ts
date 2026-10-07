/** A customer pause is in force only while its end is still ahead. */
export function isPausedNow(pausedUntil: number | null | undefined, now: number): boolean {
  return pausedUntil != null && Number(pausedUntil) > now;
}

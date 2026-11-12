/**
 * The comparison group. A fixed share of each account's keywords and targets is never touched
 * by an AI strategy's bid rules, so the AI's effect can be measured against keywords that went
 * through the same weeks (season, Prime Day, a competitor) without it. Without one, "ACoS fell
 * after the change" also counts everything else that moved ACoS.
 *
 * The group is chosen by a hash of marketplace + keyword id: the same keywords every run, no
 * table to keep, and new keywords join it at the same rate. Pure, for the tests.
 */

/**
 * Share held back, in percent. Change this number here to set it in code (0 = off).
 * `AI_HOLDOUT_PCT` on the server, when set, wins over it; leave it unset to use this one.
 */
export const DEFAULT_HOLDOUT_PCT = 10;
/** Never more than this: the group exists to measure, not to leave the account unmanaged. */
export const MAX_HOLDOUT_PCT = 20;

export function holdoutPct(env: Record<string, string | undefined> = process.env): number {
  const raw = env['AI_HOLDOUT_PCT'];
  if (raw == null || raw.trim() === '') return DEFAULT_HOLDOUT_PCT;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(MAX_HOLDOUT_PCT, Math.floor(n));
}

/** FNV-1a, 32 bit: stable across processes and Node versions. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The bucket 0..99 a keyword falls in for this marketplace. */
export function holdoutBucket(marketplaceId: string, entityId: string): number {
  return fnv1a(`${marketplaceId}:${entityId}`) % 100;
}

/** True when this keyword/target belongs to the comparison group. */
export function inHoldout(marketplaceId: string, entityId: string, pct: number = holdoutPct()): boolean {
  if (!entityId || pct <= 0) return false;
  return holdoutBucket(marketplaceId, entityId) < pct;
}

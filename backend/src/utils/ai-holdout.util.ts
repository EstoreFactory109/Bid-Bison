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
 * Share held back, in percent (ad expert, Nov 2026: 10% cost small accounts too much): 5%, and
 * LARGE_ACCOUNT_HOLDOUT_PCT on accounts with LARGE_ACCOUNT_KEYWORDS or more keywords. Change the
 * numbers here to set them in code (0 = off). `AI_HOLDOUT_PCT` on the server, when set, wins over
 * both; leave it unset to use these. A seller can also switch the group off (ai_settings).
 */
export const DEFAULT_HOLDOUT_PCT = 5;
export const LARGE_ACCOUNT_HOLDOUT_PCT = 3;
export const LARGE_ACCOUNT_KEYWORDS = 10_000;
/** Never more than this: the group exists to measure, not to leave the account unmanaged. */
export const MAX_HOLDOUT_PCT = 20;
/** The top share of keywords by spend never joins the group: leaving them alone costs too much. */
export const TOP_SPEND_EXCLUDED_SHARE = 0.1;
/** The group changes every this many days, so no keyword is left out of the AI for ever. */
export const HOLDOUT_ROTATE_DAYS = 90;

/** The share for an account with `keywordCount` keywords (unknown = the default). */
export function holdoutPct(env: Record<string, string | undefined> = process.env, keywordCount?: number | null): number {
  const raw = env['AI_HOLDOUT_PCT'];
  if (raw == null || raw.trim() === '') {
    return keywordCount != null && keywordCount >= LARGE_ACCOUNT_KEYWORDS ? LARGE_ACCOUNT_HOLDOUT_PCT : DEFAULT_HOLDOUT_PCT;
  }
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

/** The rotation period a time falls in (a new group every HOLDOUT_ROTATE_DAYS). */
export function holdoutPeriod(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 86_400_000 / HOLDOUT_ROTATE_DAYS);
}

/** The bucket 0..99 a keyword falls in for this marketplace and rotation period. */
export function holdoutBucket(marketplaceId: string, entityId: string, period: number = holdoutPeriod()): number {
  return fnv1a(`${marketplaceId}:${period}:${entityId}`) % 100;
}

/** True when this keyword/target belongs to the comparison group. */
export function inHoldout(marketplaceId: string, entityId: string, pct: number = holdoutPct(), period: number = holdoutPeriod()): boolean {
  if (!entityId || pct <= 0) return false;
  return holdoutBucket(marketplaceId, entityId, period) < pct;
}

/**
 * The keywords that never join the group: the top TOP_SPEND_EXCLUDED_SHARE of all keywords by
 * spend (counted over every keyword, spending or not). Pure.
 */
export function topSpendIds(spendById: ReadonlyMap<string, number>, share: number = TOP_SPEND_EXCLUDED_SHARE): Set<string> {
  const n = Math.ceil(spendById.size * share);
  const ranked = [...spendById].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, n);
  return new Set(ranked.map(([id]) => id));
}

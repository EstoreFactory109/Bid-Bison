/**
 * jitter.util.ts — deterministic spreading of per-account work over the week.
 * Leaf module: imports nothing.
 */

/**
 * Day of the week (0 = Sunday … 6 = Saturday) for a weekly job, spread deterministically.
 *
 * Autopilot used to put EVERY account on Monday 07:xx, so the whole platform's planning ran
 * inside one hour: 103 accounts against a worker with concurrency 1 already overran that
 * window, and anything that makes a single plan slower multiplies across all of them at
 * once. Spreading over seven days divides that peak by seven for the cost of one hash.
 *
 * The salt matters. Reusing jitterMinute's hash directly would tie the day to the minute,
 * so every account landing on Tuesday would also cluster in the same few minutes. Salting
 * makes the two choices independent.
 *
 * Deterministic on purpose: the same account must land on the same day across restarts and
 * redeploys, or its schedule would move every time the scheduler ran and the churn guard
 * would see a different cadence each week.
 */
export function jitterDay(seed: string): number {
  let h = 0;
  const salted = `day:${seed}`;
  for (let i = 0; i < salted.length; i++) h = (Math.imul(131, h) + salted.charCodeAt(i)) | 0;
  return Math.abs(h) % 7;
}

/** Deterministic jitter: spreads jobs across [0,59] minutes based on a userId(+marketplaceId) hash. */
export function jitterMinute(seed: string, offset = 0): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return ((Math.abs(h) + offset) % 60);
}

// Phase 6: "Group B" — campaign-sync (09:00), report-sync (11:00), rule-evaluation (12:00)
// share this per-user+marketplace minute so their documented freshness margins stay exactly
// as wide as today, just shifted together by the same per-tenant offset for every queue in
// the chain. The Rule Book shows the rule-evaluation time from it (nextRuleRunAt).
export function campaignReportRuleMinute(userId: string, marketplaceId: string): number {
  return jitterMinute(`${userId}:${marketplaceId}`);
}

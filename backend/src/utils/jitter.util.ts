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

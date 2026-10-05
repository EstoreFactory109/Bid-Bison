/**
 * autopilot-access.util.ts — who Autopilot is allowed to act for.
 *
 * ⚠️ NO LONGER A RUNTIME GATE. Autopilot is open to every account; the only thing that
 * opens or closes it is the admin platform switch (app_settings.autopilot_enabled). These
 * helpers are kept because the diagnostic scripts still report on the variable, and because
 * re-introducing a narrow pilot later should not mean rewriting the parsing rules. Setting
 * AUTOPILOT_ALLOWED_USER_IDS today changes nothing by itself — a call site has to be put
 * back for it to mean anything again.
 *
 * ── original note, kept for whoever does that ──
 *
 * A second, independent gate in front of the platform switch, and it exists for one
 * situation the platform switch cannot cover: piloting the feature on a named account
 * while the code runs against a shared production database.
 *
 * The platform switch is all-or-nothing. Turning it on to test one seller would arm
 * Autopilot for every tenant that later configures a marketplace — including by accident,
 * from a developer's laptop, since a local `pnpm dev` points at the same RDS instance as
 * production. This narrows it to an explicit list of user ids.
 *
 * ENV: AUTOPILOT_ALLOWED_USER_IDS="187,188,191,192"
 *
 * The current pilot cohort, for whoever maintains that variable:
 *   187  Ankan Mandal    ankanmandal2001@gmail.com   (Wellness Heavens LLC)
 *   188  Ankan M         ankanmandal20@gmail.com     (Idyllic Grace)
 *   191  Ayan Mukherjee  arunm102435@gmail.com
 *   192  Rohit Rathi     nodes38713@heavty.com
 *
 *   set   → ONLY those user ids may be planned for. Everyone else is skipped, silently
 *           and safely, exactly as if the platform switch were off for them.
 *   unset → no restriction; the platform switch is the only gate. This is the intended
 *           end state once the pilot is over, so removing the variable is how the feature
 *           graduates rather than something that has to be un-wired.
 *
 * Deliberately env-driven rather than a database flag: it is a property of THIS deployment
 * (a laptop must be able to be more restrictive than production), and it must be readable
 * without a query on every planning tick.
 *
 * Pure — the raw string is always passed in, never read from process.env here, so the
 * behaviour is testable without stubbing the environment.
 */

export const AUTOPILOT_ALLOWLIST_ENV = 'AUTOPILOT_ALLOWED_USER_IDS';

/**
 * Parses the allowlist. Returns null when unrestricted, which is NOT the same as an empty
 * set: null means "no list configured, allow everyone", an empty set would mean "a list was
 * configured and it allows no one". A value of "" or "  ,  " is treated as unset, because
 * a blank variable is how a shell hands you "not configured".
 */
export function parseAllowedUserIds(raw: string | undefined): Set<string> | null {
  const ids = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.length > 0 ? new Set(ids) : null;
}

/** Whether Autopilot may act for this user under the given allowlist value. */
export function isUserAllowed(userId: string | number, raw: string | undefined): boolean {
  const allowed = parseAllowedUserIds(raw);
  if (allowed === null) return true;
  return allowed.has(String(userId).trim());
}

/** Reads the live environment. Kept separate so callers can stay pure where it matters. */
export function isUserAllowedNow(userId: string | number): boolean {
  return isUserAllowed(userId, process.env[AUTOPILOT_ALLOWLIST_ENV]);
}

/** For logs and the readiness script — describes the restriction in one line. */
export function describeAllowlist(raw: string | undefined): string {
  const allowed = parseAllowedUserIds(raw);
  return allowed === null
    ? 'unrestricted (no AUTOPILOT_ALLOWED_USER_IDS set)'
    : `restricted to user id(s): ${[...allowed].join(', ')}`;
}

/**
 * Which status decides whether a user is still stuck on the account-setup screen.
 *
 * Signup builds the tenant schema in two halves: the four tables onboarding needs
 * are created inline (about a second), and the ~87 report tables follow on a
 * background queue while the user is already connecting Amazon. `core_migration_status`
 * tracks the first half and is the only one the UI may gate on — `migration_status`
 * covers the second and stays 0 for minutes after the user is perfectly able to work.
 *
 * Falls back to `migration_status` for a session whose stored `user_data` predates
 * the split. A payload carrying neither yields NaN, which reads as "not blocked" —
 * the same way the original check behaved on a missing field.
 */
export function getSetupStatus(userData: unknown): number {
  const data = userData as Record<string, unknown> | null | undefined;
  const core = data?.["core_migration_status"];
  if (core !== undefined && core !== null) return Number(core);
  return Number(data?.["migration_status"]);
}

/** 0 = still provisioning, 2 = failed. Anything else lets the user through. */
export function isSetupIncomplete(userData: unknown): boolean {
  const status = getSetupStatus(userData);
  return status === 0 || status === 2;
}

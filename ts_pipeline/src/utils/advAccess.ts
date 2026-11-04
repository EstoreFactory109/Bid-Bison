/**
 * Advertising API: the connected Amazon login has lost access to the ad profile.
 *
 * Amazon answers 401 "Customer X does not have access to profile Y" (or "Not authorized to
 * access this advertiser") when the person who connected Bid Bison was removed from the ad
 * account or lost its rights. The token still refreshes, so nothing else notices: four
 * accounts were found failing every report for weeks with no prompt to reconnect (audit,
 * Nov 2026). Only the seller reconnecting with a login that has access fixes it, so the
 * credential is flagged (`user_credentials.reconnect_required_at`, reason `profile_access`)
 * and the app shows its reconnect prompt. Pure, for the tests.
 */
export const PROFILE_ACCESS_REASON = 'profile_access';

export function isProfileAccessLost(status: number | undefined, body: unknown): boolean {
  if (status !== 401 && status !== 403) return false;
  const text = (typeof body === 'string' ? body : JSON.stringify(body ?? '')).toLowerCase();
  return text.includes('does not have access to profile') || text.includes('not authorized to access this advertiser');
}

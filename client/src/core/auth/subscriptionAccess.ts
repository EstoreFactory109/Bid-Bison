import { safeJsonParse } from "../../config";
import { isNonSellerUserType } from "./userTypes";

/**
 * Subscription access rules, in one place.
 *
 * Mirrors `ACTIVE_SUBSCRIPTION_STATUSES` in
 * `backend/src/services/subscription.service.ts` — keep the two in sync. The
 * backend is the real enforcement (403 SUBSCRIPTION_REQUIRED); this only decides
 * what the SPA renders, so a stale localStorage value can never grant data.
 */
const ACTIVE_STATUSES = new Set(["trialing", "active", "canceling"]);

/** Event fired by the axios interceptor when the API rejects with 403 SUBSCRIPTION_REQUIRED. */
export const SUBSCRIPTION_REQUIRED_EVENT = "subscription-required";

/**
 * Routes that stay reachable while an account is locked, so the user can
 * actually get back to a paying state. `/subscription-plan`, `/setting`,
 * `/profile` and `/support` all render <Setting/> with a different tab.
 *
 * `/callbacksp` and `/callbackads` are load-bearing: with the admin
 * collect-card toggle ON, a brand-new seller has `stripe_status = null` and is
 * therefore "blocked" from their very first request. Both OAuth callbacks render
 * inside PageIndex, so locking them would swap in the lockout screen before the
 * callback component mounts — and Amazon's single-use authorization code would
 * be burned without ever being exchanged, making it impossible to connect an
 * Amazon account at all.
 *
 * `/add-amazon-account` is deliberately NOT here: a locked account should not be
 * connecting additional marketplaces.
 */
const UNLOCKED_PATHS = new Set([
  "/subscription-plan",
  "/subscription/checkout-success",
  "/subscription/checkout-cancel",
  "/setting",
  "/profile",
  "/support",
  "/book-a-call",
  "/sample-preview",
  "/onboarding-user",
  "/callbacksp",
  "/callbackads",
  // Autopilot changes bids on a schedule. A seller whose subscription lapsed must still
  // be able to reach the page and switch it off — the backend route for pause/resume is
  // mounted above dataGuard for the same reason (see autopilot-pause.routes.ts).
  "/automation/autopilot",
]);

export function isSubscriptionActive(status: unknown): boolean {
  return ACTIVE_STATUSES.has(String(status ?? "").toLowerCase());
}

/**
 * Where to send a session whose connection status could not be determined.
 *
 * Both redirect paths (the login page and PageIndex) fail open when
 * `GET /onboarding/status` errors, so that a transient failure never strands a
 * working account. The trap is the destination: `homePath` is `/dashboard` for a
 * seller, which is not an unlocked path — so for anyone without a live
 * subscription, failing open lands on the lockout screen instead of the app. With
 * the collect-card toggle ON that is every brand-new signup, whose `stripe_status`
 * is null until they reach the billing step of the wizard. They would be shown
 * "Choose a Plan" before ever being offered onboarding.
 *
 * Onboarding is in UNLOCKED_PATHS and is where an unclassified account belongs
 * anyway — it is the one place that can move them forward.
 */
export function safeLandingPath(homePath: string): string {
  return isSubscriptionBlocked() ? "/onboarding-user" : homePath;
}

/**
 * Whether a data page may call its APIs, given the session's stripe_status.
 *
 * An admin in "Switch Account" always may: support has to be able to inspect a
 * canceled, paused or expired account's data, and the server already lets
 * impersonation tokens past subscriptionStatusMiddleware. `isAdmin` is set only
 * by the admin switch (agency login-as-client never sets it). Everyone else
 * keeps the live-subscription rule the pages used to hand-roll.
 */
export function canLoadPageData(stripeStatus: unknown): boolean {
  if (localStorage.getItem("isAdmin") === "1") return true;
  return isSubscriptionActive(stripeStatus);
}

export function isUnlockedPath(pathname: string): boolean {
  return UNLOCKED_PATHS.has(pathname);
}

/**
 * True when this session should be shown the subscription lockout.
 *
 * Exempt, mirroring subscriptionStatusMiddleware on the backend:
 *   - admins and admin "Switch Account" impersonation, so support can always
 *     inspect an account,
 *   - agency sessions and agency-managed clients, whose access is governed by
 *     `agency_state` instead — for them `stripe_status` is a manual admin
 *     switch, not a Stripe subscription state.
 */
export function isSubscriptionBlocked(): boolean {
  if (isExemptFromSubscriptionGates()) return false;
  const userData = safeJsonParse(localStorage.getItem("user_data"));
  return !isSubscriptionActive(userData?.stripe_status);
}

function isExemptFromSubscriptionGates(): boolean {
  if (localStorage.getItem("isAdmin") === "1") return true;

  const userType = localStorage.getItem("user_type");
  if (isNonSellerUserType(userType)) return true;

  const userData = safeJsonParse(localStorage.getItem("user_data"));
  if (userData?.login_source === "switch_user") return true;
  if (safeJsonParse(localStorage.getItem("agency_parent_data"))) return true;

  // An agency governs this client — the agency lockout is the relevant gate.
  return userData?.agency_state != null && String(userData.agency_state) !== "";
}

/**
 * Unix seconds a customer-requested pause ends, or null when not paused.
 *
 * Distinct from `stripe_status === "paused"`, which means a trial ended without a
 * card and locks the account. A customer pause keeps the account usable behind
 * the resume popup.
 */
export function subscriptionPausedUntil(userData: unknown, nowMs: number = Date.now()): number | null {
  const raw = (userData as { subscription_paused_until?: unknown } | null)?.subscription_paused_until;
  const until = Number(raw);
  return raw != null && Number.isFinite(until) && until * 1000 > nowMs ? until : null;
}

/** True when this session should see the "resume your subscription" popup. */
export function shouldShowPausedPopup(pathname: string): boolean {
  if (isUnlockedPath(pathname) || isExemptFromSubscriptionGates()) return false;
  return subscriptionPausedUntil(safeJsonParse(localStorage.getItem("user_data"))) !== null;
}

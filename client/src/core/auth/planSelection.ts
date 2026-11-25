import { safeSession } from "../storage/safeStorage";
import {
  isBillingInterval,
  type BillingInterval,
  type PlanKey,
} from "../../modules/pages/pricing/plans-data";

/**
 * Package pre-selection carried in from a marketing-site "Buy Now" link.
 *
 * The external pricing site links to `/sign-up?plan=growth`. The chosen package
 * has to survive signup, OTP verification, auto-login and the whole onboarding
 * wizard before it can be acted on at the plan step — at which point the user is
 * sent straight to Stripe rather than being asked to pick the same package again.
 *
 * ── Why sessionStorage, not localStorage ────────────────────────────────────
 * `localStorage.clear()` runs on the *happy path* of both auth pages: in
 * `sign-up.tsx` right after the post-OTP auto-login, and in `auth/index.tsx`
 * right after a successful login. A selection stashed in localStorage would be
 * wiped by the very next step of the same flow.
 *
 * sessionStorage is never cleared wholesale anywhere in the app — `clearSession()`
 * removes exactly one key (`onboarding_credentials_ok`) — and its lifetime (the
 * browser tab) is precisely this funnel's lifetime.
 */

/** sessionStorage key. Follows the app's lowercase snake_case convention. */
const PENDING_PLAN_KEY = "pending_plan_key";

const PENDING_INTERVAL_KEY = "pending_plan_interval";

/** Query-string parameter the marketing site sets. */
export const PLAN_QUERY_PARAM = "plan";

/** Optional companion parameter: `interval=year` picks the yearly price. Absent means monthly. */
export const INTERVAL_QUERY_PARAM = "interval";

const VALID_PLAN_KEYS: readonly PlanKey[] = [
  "starter",
  "growth",
  "scale",
  "unlimited",
];

function isPlanKey(value: string | null): value is PlanKey {
  return !!value && (VALID_PLAN_KEYS as readonly string[]).includes(value);
}

/**
 * Read `?plan=` from the current URL, store it, and strip it from the address bar.
 *
 * Stripping mirrors how the onboarding wizard consumes `?billing=done`: leaving
 * the parameter in place would let a refresh re-arm a selection the user has
 * already used.
 *
 * Unrecognised values (`?plan=pro`, a typo, an empty value) are ignored
 * entirely — no store, no strip — so the user simply picks a plan as they would
 * without a deep link. The parameter is user-controlled, but it is not a trust
 * boundary: it only ever selects among these four keys, and the backend
 * independently rejects any price ID outside its own plan registry.
 *
 * Returns the captured key, or null when there was nothing valid to capture.
 */
export function capturePlanFromUrl(): PlanKey | null {
  if (typeof window === "undefined") return null;

  // An offer code rides on the same links and pages; it is captured on its own,
  // whether or not a valid package came with it.
  captureOfferFromUrl();

  let raw: string | null = null;
  let rawInterval: string | null = null;
  try {
    const params = new URLSearchParams(window.location.search);
    raw = params.get(PLAN_QUERY_PARAM);
    rawInterval = params.get(INTERVAL_QUERY_PARAM);
  } catch {
    return null;
  }
  if (!isPlanKey(raw)) return null;

  safeSession.set(PENDING_PLAN_KEY, raw);
  // Always overwritten, so a new monthly link can't inherit an older yearly pick.
  safeSession.set(PENDING_INTERVAL_KEY, isBillingInterval(rawInterval) ? rawInterval : "month");

  try {
    // Drop just these parameters, keeping any others (e.g. campaign tags) intact.
    const url = new URL(window.location.href);
    url.searchParams.delete(PLAN_QUERY_PARAM);
    url.searchParams.delete(INTERVAL_QUERY_PARAM);
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // A failed URL rewrite is cosmetic — the selection is already stored.
  }

  return raw;
}

/** Current selection without consuming it. Use for rendering decisions. */
export function peekPendingPlan(): PlanKey | null {
  const raw = safeSession.get(PENDING_PLAN_KEY);
  return isPlanKey(raw) ? raw : null;
}

/** Interval of the pending selection. Read it before consumePendingPlan(), which clears it. */
export function peekPendingInterval(): BillingInterval {
  const raw = safeSession.get(PENDING_INTERVAL_KEY);
  return isBillingInterval(raw) ? raw : "month";
}

/**
 * Read the selection and delete it in the same breath — deliberately use-once.
 *
 * Call this the moment an auto-apply begins, *before* the network request. That
 * is what keeps an abandoned Stripe Checkout safe: Checkout's `cancel_url` comes
 * back with no marker of its own, so a surviving selection would immediately
 * re-trigger the redirect and trap the user in a loop they could never escape.
 *
 * Losing the selection to a transient error is the right trade — the user falls
 * back to the ordinary plan cards, which is simply the pre-deep-link behaviour.
 */
export function consumePendingPlan(): PlanKey | null {
  const plan = peekPendingPlan();
  if (plan) clearPendingPlan();
  return plan;
}

export function clearPendingPlan(): void {
  safeSession.remove(PENDING_PLAN_KEY);
  safeSession.remove(PENDING_INTERVAL_KEY);
}

/**
 * Append the pending selection (package and offer) to an in-app path, so moving
 * between the signup and sign-in pages doesn't drop it.
 */
export function withPendingPlan(path: string): string {
  const parts: string[] = [];
  const plan = peekPendingPlan();
  if (plan) {
    parts.push(`${PLAN_QUERY_PARAM}=${plan}`);
    if (peekPendingInterval() === "year") parts.push(`${INTERVAL_QUERY_PARAM}=year`);
  }
  const offer = peekPendingOffer();
  if (offer) parts.push(`${OFFER_QUERY_PARAM}=${encodeURIComponent(offer)}`);
  if (!parts.length) return path;
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}${parts.join("&")}`;
}

// ── Link offer (`?offer=BISON50`) ────────────────────────────────────────────
//
// A discount code carried in on a marketing link. Captured independently of
// `?plan=` (an offer link without a package still works when the user picks one).
// The server decides whether it applies (allowlisted code, monthly price, new
// Checkout only), so the client only stores and forwards it.
//
// Unlike the package, it is NOT consumed when a checkout starts: someone who
// backs out of Stripe and picks again should still get the price they were
// promised. It is cleared once a checkout succeeds.

const PENDING_OFFER_KEY = "pending_offer_code";

/** Query-string parameter carrying the offer code. */
export const OFFER_QUERY_PARAM = "offer";

function normalizeOffer(raw: string | null): string | null {
  if (!raw) return null;
  const code = raw.trim().toUpperCase();
  return code && code.length <= 32 && /^[A-Z0-9_-]+$/.test(code) ? code : null;
}

/**
 * Read `?offer=` from the current URL, store it, and strip it from the address bar.
 * Malformed values are ignored. Returns the stored code or null.
 */
export function captureOfferFromUrl(): string | null {
  if (typeof window === "undefined") return null;
  let code: string | null = null;
  try {
    code = normalizeOffer(new URLSearchParams(window.location.search).get(OFFER_QUERY_PARAM));
  } catch {
    return null;
  }
  if (!code) return null;
  safeSession.set(PENDING_OFFER_KEY, code);
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete(OFFER_QUERY_PARAM);
    window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // Cosmetic only: the code is already stored.
  }
  return code;
}

export function peekPendingOffer(): string | null {
  return normalizeOffer(safeSession.get(PENDING_OFFER_KEY));
}

export function clearPendingOffer(): void {
  safeSession.remove(PENDING_OFFER_KEY);
}

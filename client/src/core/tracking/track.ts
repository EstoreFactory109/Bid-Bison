/**
 * The one place the app reports conversions to GA4, Google Ads and the Meta pixel.
 *
 * Event ids are deterministic and match what the backend sends to Meta's Conversions
 * API (backend/src/services/conversion-tracking.service.ts), so Meta keeps one of each
 * browser/server pair:
 *
 *   sign_up        → signup_<userId>
 *   connect_amazon → connect_<userId>
 *   purchase       → sub_<checkoutSessionId>
 *
 * Each conversion is fired from the success of the action, never from a page load,
 * and guarded with `onceOnly` so a refresh or a Back navigation is not a second one.
 * Every call is a no-op when the tags are blocked or not loaded.
 */

const GOOGLE_ADS_ID = "AW-18336955110";

export type TrackedEvent = "sign_up" | "connect_amazon" | "purchase" | "generate_lead";

const META_EVENT: Record<TrackedEvent, string> = {
  sign_up: "CompleteRegistration",
  connect_amazon: "StartTrial",
  purchase: "Subscribe",
  generate_lead: "Schedule",
};

const GOOGLE_ADS_LABEL: Partial<Record<TrackedEvent, string>> = {
  sign_up: `${GOOGLE_ADS_ID}/LhKTCO6Jm7EdEOb13qdE`,
  purchase: `${GOOGLE_ADS_ID}/VGOCCNjJm7EdEOb13qdE`,
};

export interface TrackOptions {
  eventId: string;
  value?: number;
  currency?: string;
  transactionId?: string;
  /** Enables Google Ads enhanced conversions (gtag hashes it). */
  email?: string;
}

/** True the first time a key is seen in this browser. Storage failures allow the event. */
export function onceOnly(key: string): boolean {
  try {
    if (localStorage.getItem(key)) return false;
    localStorage.setItem(key, String(Date.now()));
  } catch {
    // Private window: better a rare double-count than a lost conversion.
  }
  return true;
}

export function track(event: TrackedEvent, opts: TrackOptions): void {
  const w = window as any;
  const { eventId, value, currency = "USD", transactionId, email } = opts;
  const valued = value != null ? { value, currency } : {};

  try {
    if (typeof w.gtag === "function") {
      if (email) w.gtag("set", "user_data", { email: email.trim().toLowerCase() });
      w.gtag("event", event, { ...valued, transaction_id: transactionId ?? eventId });
      const label = GOOGLE_ADS_LABEL[event];
      if (label) {
        w.gtag("event", "conversion", {
          send_to: label,
          value: value ?? 1.0,
          currency,
          transaction_id: transactionId ?? eventId,
        });
      }
    }
    if (typeof w.fbq === "function") {
      w.fbq("track", META_EVENT[event], valued, { eventID: eventId });
    }
  } catch {
    // A tag throwing must never break the flow that reported it.
  }
}

/** Meta PageView for an in-app navigation (the first load is counted by index.html). */
export function trackPageView(): void {
  try {
    (window as any).fbq?.("track", "PageView");
  } catch {
    /* ignore */
  }
}

/**
 * Account created. Call only after POST /verify-otp succeeded for a signup.
 */
export function trackSignup(userId: string | number, email?: string): void {
  if (!onceOnly(`bb_conv_signup:${userId}`)) return;
  track("sign_up", { eventId: `signup_${userId}`, email });
}

/** How long after the first full connect the browser may still report it. */
const CONNECT_WINDOW_SECONDS = 24 * 60 * 60;

/**
 * Both Amazon APIs connected. `connectedAt` is the backend's first-connect time, so a
 * long-connected account signing in on a new browser is not reported again.
 */
export function trackAmazonConnected(userId: string | number, connectedAt: number | null | undefined): void {
  if (!connectedAt || Date.now() / 1000 - connectedAt > CONNECT_WINDOW_SECONDS) return;
  if (!onceOnly(`bb_conv_connect:${userId}`)) return;
  track("connect_amazon", { eventId: `connect_${userId}` });
}

export interface CheckoutVerification {
  conversion?: boolean;
  value?: number;
  currency?: string;
}

/**
 * Card on file for a plan. `verification` is GET /subscription/checkout-success's
 * answer; only a checkout the backend counts as a conversion is reported.
 */
export function trackCheckout(sessionId: string, verification: CheckoutVerification | null | undefined): void {
  if (!verification?.conversion) return;
  if (!onceOnly(`bb_conv_sub:${sessionId}`)) return;
  track("purchase", {
    eventId: `sub_${sessionId}`,
    transactionId: sessionId,
    value: verification.value,
    currency: verification.currency,
  });
}

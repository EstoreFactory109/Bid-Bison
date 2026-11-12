/**
 * Stripe statuses that count as a live plan (product access, background fetching).
 * Same set as `ACTIVE_SUBSCRIPTION_STATUSES` in services/subscription.service.ts, which
 * keeps its own copy for now. Leaf module: imports nothing, so the gates can use it
 * without importing the subscription service (an import cycle).
 */
export const LIVE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(['trialing', 'active', 'canceling']);

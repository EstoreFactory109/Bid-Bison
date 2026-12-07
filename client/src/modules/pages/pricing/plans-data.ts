// Shared marketing copy for the public /pricing page and the in-app
// "Choose Your Plan" section.
//
// Copy only — price and stripe_price_id are authoritative in Stripe and arrive
// from GET /subscription/plans. Merge the two with mergePlans() below, keyed on
// `key`, so a price change in Stripe never needs a frontend deploy.

export type PlanKey = "starter" | "growth" | "scale" | "unlimited";

/** Each tier has a monthly price and, when configured, a yearly one (monthly × 10). */
export type BillingInterval = "month" | "year";

export function isBillingInterval(value: unknown): value is BillingInterval {
  return value === "month" || value === "year";
}

export function intervalSuffix(interval: BillingInterval): string {
  return interval === "year" ? "/yr" : "/mo";
}

/** True once the live catalogue offers at least one yearly price. */
export function hasYearly(livePlans: LivePlan[] | null | undefined): boolean {
  return (livePlans ?? []).some((p) => p?.billing_interval === "year");
}

/**
 * Fallback trial length, used only until the live plan list loads.
 *
 * The real length depends on the admin card-collection mode — 14 days when a
 * card is collected at checkout, 90 when it isn't — so it is never hardcoded in
 * copy. Read it off the API with `trialDaysFrom()`; matches TRIAL_PERIOD_DAYS on
 * the backend.
 */
export const DEFAULT_TRIAL_DAYS = 14;

/**
 * Effective trial length as reported by GET /subscription/plans, which already
 * accounts for the card-collection mode. Falls back while loading, or if the
 * catalogue is empty (unset price IDs).
 */
export function trialDaysFrom(
  livePlans: LivePlan[] | null | undefined,
  interval: BillingInterval = "month"
): number {
  const days = (livePlans ?? []).find(
    (p) => p?.billing_interval === interval && (p?.trial_period_days ?? 0) > 0
  )?.trial_period_days;
  return days && days > 0 ? days : DEFAULT_TRIAL_DAYS;
}

export interface PlanCopy {
  key: PlanKey;
  icon: string;
  tag: string;
  name: string;
  description: string;
  /** Fallback price, shown only until the live Stripe amount loads. */
  price: string;
  /** Marketplaces included. -1 = unlimited. */
  maxMarketplaces: number;
}

export const SELF_SERVE_PLANS: PlanCopy[] = [
  {
    key: "starter",
    icon: "fa-rocket",
    tag: "Self-serve · 1 marketplace",
    name: "Starter",
    description: "The complete platform for one Amazon marketplace.",
    price: "$49",
    maxMarketplaces: 1,
  },
  {
    key: "growth",
    icon: "fa-chart-line",
    tag: "Self-serve · 2 marketplaces",
    name: "Growth",
    description: "Run the platform across two Amazon marketplaces.",
    price: "$79",
    maxMarketplaces: 2,
  },
  {
    key: "scale",
    icon: "fa-layer-group",
    tag: "Self-serve · 3 marketplaces",
    name: "Scale",
    description: "Manage three Amazon marketplaces on one plan.",
    price: "$129",
    maxMarketplaces: 3,
  },
  {
    key: "unlimited",
    icon: "fa-infinity",
    tag: "Self-serve · Unlimited marketplaces",
    name: "Unlimited",
    description: "Every marketplace you sell in, on one plan.",
    price: "$179",
    maxMarketplaces: -1,
  },
];

/** A plan row as returned by GET /subscription/plans. */
export interface LivePlan {
  id: number;
  key: PlanKey;
  name: string;
  stripe_price_id: string;
  billing_interval: BillingInterval;
  price: number;
  formatted_price: string;
  currency: string;
  trial_period_days: number;
  has_trial: boolean;
  max_marketplaces: number;
  features: string[];
}

export type MergedPlan = PlanCopy & {
  /** Present once the live catalogue has loaded; absent means "not purchasable yet". */
  live?: LivePlan;
  displayPrice: string;
};

/**
 * Overlay live Stripe pricing onto the static copy.
 *
 * Tiers Stripe doesn't return are still rendered (with their fallback price and
 * no CTA) rather than vanishing — a misconfigured price ID should degrade the
 * page, not silently shrink the product line-up.
 */
export function mergePlans(
  livePlans: LivePlan[] | null | undefined,
  interval: BillingInterval = "month"
): MergedPlan[] {
  // Filter before keying: each tier has one row per interval, and keying the
  // whole list would let the yearly row overwrite the monthly one.
  const byKey = new Map<string, LivePlan>(
    (livePlans ?? [])
      .filter((p) => p && p.key && p.billing_interval === interval)
      .map((p) => [p.key, p])
  );

  return SELF_SERVE_PLANS.map((copy) => {
    const live = byKey.get(copy.key);
    return {
      ...copy,
      live,
      // The static fallback is a monthly amount, so it is never shown as yearly.
      displayPrice: live?.formatted_price ?? (interval === "month" ? copy.price : "-"),
    };
  });
}

export const MANAGED_SERVICE = {
  tag: "Managed service",
  name: "We run it for you",
  description: "Done-for-you management by the team that built the tool.",
  price: "$499",
  note: "Flat monthly fee · cancel anytime · no free trial",
  features: [
    "A dedicated Amazon PPC specialist on your account",
    "Strategy, bids, keywords and negatives handled for you",
    "The same live dashboard, full transparency",
    "Regular reviews and reporting",
    "Everything in the self-serve platform, run by experts",
  ],
};

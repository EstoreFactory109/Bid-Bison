import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { peekPendingOffer } from "../../../core/auth/planSelection";
import type { MergedPlan } from "./plans-data";

/**
 * A discount carried in on a marketing link (`?offer=BISON50`), for display only.
 *
 * Whether the discount is really applied is decided by the server at checkout
 * (allowlisted code, monthly price, new Checkout only). These helpers only show the
 * price the customer will pay, and show nothing for a code the server does not
 * recognise.
 */
export interface LinkOffer {
  valid: true;
  code: string;
  percent_off: number | null;
  amount_off: number | null;
  currency: string | null;
  duration: "once" | "repeating" | "forever";
  months: number | null;
  first_time_only?: boolean;
  applies_to: "month";
}

/** The pending link offer, once the server has confirmed it. `enabled=false` hides it. */
export function useLinkOffer(enabled = true): LinkOffer | null {
  const [offer, setOffer] = useState<LinkOffer | null>(null);

  useEffect(() => {
    const code = peekPendingOffer();
    if (!enabled || !code) {
      setOffer(null);
      return;
    }
    let cancelled = false;
    (MakeApiCall(`subscription/offer?code=${encodeURIComponent(code)}`, "get", null, false) as Promise<any>)
      .then((res) => {
        const data = res?.data?.data;
        if (!cancelled) setOffer(res?.status && data?.valid ? (data as LinkOffer) : null);
      })
      .catch(() => {
        if (!cancelled) setOffer(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return offer;
}

/** The discounted price, or null when the offer does not apply to this plan. */
function discountedPrice(plan: MergedPlan, offer: LinkOffer | null): number | null {
  const live = plan.live;
  if (!offer || !live || live.billing_interval !== "month" || !(live.price > 0)) return null;
  if (offer.percent_off) return Math.max(0, live.price * (1 - offer.percent_off / 100));
  if (offer.amount_off && offer.currency?.toUpperCase() === live.currency?.toUpperCase()) {
    return Math.max(0, live.price - offer.amount_off / 100);
  }
  return null;
}

function formatLike(plan: MergedPlan, amount: number): string {
  const currency = plan.live?.currency?.toUpperCase();
  return currency === "USD" || !currency ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`;
}

/** "for your first 3 paid months", "for your first paid month", "for as long as you stay". */
function durationText(offer: LinkOffer): string {
  if (offer.duration === "forever") return "for as long as you stay subscribed";
  if (offer.duration === "once" || offer.months === 1) return "for your first paid month";
  return `for your first ${offer.months} paid months`;
}

/** The plan's price: struck through with the offer price beside it when the offer applies. */
export function OfferPrice({ plan, offer }: { plan: MergedPlan; offer: LinkOffer | null }) {
  const price = discountedPrice(plan, offer);
  if (price === null) return <>{plan.displayPrice}</>;
  return (
    <>
      <s style={{ opacity: 0.5, fontWeight: 400, fontSize: "0.65em", marginRight: 6 }}>{plan.displayPrice}</s>
      {formatLike(plan, price)}
    </>
  );
}

/** One line under the price saying what the offer gives. Nothing when it does not apply. */
export function OfferNote({ plan, offer }: { plan: MergedPlan; offer: LinkOffer | null }) {
  if (!offer || discountedPrice(plan, offer) === null) return null;
  const what = offer.percent_off ? `${offer.percent_off}% off` : "Discount";
  return (
    <div
      style={{
        marginTop: 6,
        fontSize: 12,
        fontWeight: 600,
        color: "#15803d",
        background: "rgba(22, 163, 74, 0.1)",
        borderRadius: 6,
        padding: "3px 8px",
        display: "inline-block",
      }}
    >
      {offer.code}: {what} {durationText(offer)}
      {offer.first_time_only ? " (new customers)" : ""}
    </div>
  );
}

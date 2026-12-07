import React, { useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../../config";
import ChangePlanModal from "./change-plan-modal";
import CancelSubscriptionModal from "./cancel-subscription-modal";
import dayjs from "dayjs";
import { GlobalContext } from "../../../../commonContext";
import {
  BillingInterval,
  MANAGED_SERVICE,
  DEFAULT_TRIAL_DAYS,
  intervalSuffix,
  isBillingInterval,
  trialDaysFrom,
  mergePlans,
} from "../../pricing/plans-data";
import IntervalToggle from "../../pricing/interval-toggle";
import {
  capturePlanFromUrl,
  consumePendingPlan,
  peekPendingInterval,
  peekPendingOffer,
  peekPendingPlan,
} from "../../../../core/auth/planSelection";
import { OfferNote, OfferPrice, useLinkOffer } from "../../pricing/link-offer";

const CARD_BRAND: Record<string, string> = {
  visa: "Visa", mastercard: "Mastercard", amex: "American Express", discover: "Discover",
  diners: "Diners Club", jcb: "JCB", unionpay: "UnionPay", link: "Link",
};

type PaymentCard = { brand?: string; last4?: string } | null | undefined;

/** Font Awesome brand icon and the brand's own colour (Visa blue etc.). */
const CARD_ICON: Record<string, { icon: string; color: string }> = {
  visa: { icon: "fa-cc-visa", color: "#1A1F71" },
  mastercard: { icon: "fa-cc-mastercard", color: "#EB001B" },
  amex: { icon: "fa-cc-amex", color: "#2E77BC" },
  discover: { icon: "fa-cc-discover", color: "#FF6000" },
  diners: { icon: "fa-cc-diners-club", color: "#0079BE" },
  jcb: { icon: "fa-cc-jcb", color: "#0B4EA2" },
};

function brandName(card: PaymentCard): string {
  const raw = String(card?.brand ?? "");
  return CARD_BRAND[raw] ?? (raw ? raw[0].toUpperCase() + raw.slice(1).replace(/_/g, " ") : "Card");
}

/** The card on file in a sentence: "Visa ending 2127". */
function cardLabel(card: PaymentCard): string | null {
  if (!card) return null;
  return card.last4 ? `${brandName(card)} ending ${card.last4}` : brandName(card);
}

/** Brand icon, then the number masked down to its last 4 digits: [VISA] •••• •••• •••• 2127. */
function CardBadge({ card }: { card: PaymentCard }) {
  if (!card) return <>None on file</>;
  const icon = CARD_ICON[String(card.brand ?? "")];
  return (
    <span className="d-inline-flex align-items-center gap-2" title={cardLabel(card) ?? undefined}>
      {icon ? (
        <i className={`fab ${icon.icon}`} style={{ color: icon.color, fontSize: 28, lineHeight: 1 }} aria-label={brandName(card)} />
      ) : (
        <i className="fas fa-credit-card" style={{ fontSize: 22, lineHeight: 1 }} aria-label={brandName(card)} />
      )}
      {card.last4 ? (
        <span style={{ letterSpacing: "0.08em", whiteSpace: "nowrap" }}>
          •••• •••• •••• {card.last4}
        </span>
      ) : (
        <span>{brandName(card)}</span>
      )}
    </span>
  );
}

const SubscriptionPlan = () => {
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [invoicesLoading, setInvoicesLoading] = useState(true);
  const [selectingPlan, setSelectingPlan] = useState(false);
  const [checkoutPlanKey, setCheckoutPlanKey] = useState(null);
  const [addingCard, setAddingCard] = useState(false);
  const [payingToResume, setPayingToResume] = useState(false);
  const [activePlanDetails, setActivePlanDetails] = useState(null);
  const [hasActivePlan, setHasActivePlan] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelingSubscription, setCancelingSubscription] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [pausing, setPausing] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [showChangePlan, setShowChangePlan] = useState(false);
  const [marketplaceAllowance, setMarketplaceAllowance] = useState(null);
  const [interval, setBillingInterval] = useState<BillingInterval>("month");
  // Fires at most once per mount — see the auto-apply effect below.
  const autoAppliedRef = useRef(false);
  // Link offer (`?offer=BISON50`): it only discounts a NEW Checkout, so it is
  // looked up and shown only once we know there is no live plan.
  const offer = useLinkOffer(!loading && !!activePlanDetails && !hasActivePlan);

  const userData = safeJsonParse(localStorage.getItem("user_data"), {});
  const stripeStatus = userData?.stripe_status;
  const isTrialing = stripeStatus === "trialing";
  const isCanceling = stripeStatus === "canceling";

  // Static copy overlaid with live Stripe pricing. A tier missing from the live
  // catalogue still renders, just without a working CTA.
  const displayPlans = mergePlans(plans, interval);
  // 14 days monthly / 60 yearly when a card is collected at checkout, 90 when it
  // isn't — the API reports whichever mode the admin has active.
  const trialDays = plans.length ? trialDaysFrom(plans, interval) : DEFAULT_TRIAL_DAYS;

  const hasPaymentMethod = activePlanDetails?.has_payment_method === true;
  /** "Visa ending 2127" for the card on file; null when there is none. */
  const cardText = cardLabel(activePlanDetails?.payment_card);
  const currentPlanKey = activePlanDetails?.plan_key ?? null;
  // `plan_id` in the details payload is the Stripe price id.
  const currentPriceId = activePlanDetails?.plan_id ?? null;
  const trialEnd = activePlanDetails?.subscription_details?.trial_end ?? null;
  // A trial is cancelled outright — there is no paid period left to run out, so
  // access stops the moment the customer confirms. Anything else keeps its
  // remaining paid period. Derived once so the request payload and the warning
  // shown in the cancel dialog can never disagree about which one happens.
  const cancelRevokesNow =
    activePlanDetails?.subscription_details?.status === "trialing";
  const trialDaysLeft = trialEnd
    ? Math.max(0, Math.ceil((trialEnd * 1000 - Date.now()) / 86400000))
    : null;

  const subStatus = String(
    activePlanDetails?.subscription_details?.status ?? stripeStatus ?? ""
  ).toLowerCase();
  const isPaused = subStatus === "paused";
  // A customer-requested pause (billing skipped, automations off) — NOT the no-card
  // trial pause above, which locks the account until a card is added.
  const pauseState = activePlanDetails?.pause ?? null;
  const pausedUntil = pauseState?.paused_until ?? null;
  const isVoluntarilyPaused = pausedUntil != null && pausedUntil * 1000 > Date.now();
  const isPastDue = subStatus === "past_due";

  /**
   * Every state whose remedy is "give Stripe a card", not "pick a plan":
   *   - trialing with no card  → access pauses when the trial ends
   *   - paused                 → the trial already ended without one
   *   - past_due               → the card on file was declined
   * All three are fixed by the setup-mode session, which also resumes a paused
   * subscription. Without covering the latter two, a paying customer whose card
   * declines has no way to update it anywhere in the app.
   */
  const needsCard = (isTrialing && !hasPaymentMethod) || isPaused || isPastDue;
  /**
   * Paused after the trial although a card IS on file: the card was added but the first
   * payment did not go through (or still needs 3D Secure). Asking for a card again is
   * wrong; the remedy is to take that payment ("Pay and restore access").
   */
  const pausedWithCard = isPaused && hasPaymentMethod;

  /**
   * On a retired package (the old Pro / Management prices).
   *
   * These accounts keep working, but they must be able to move to a current
   * package — otherwise they would renew onto a product we no longer sell. The
   * plan grid is therefore shown to them even though they have a live
   * subscription, and `handleChangePlan` (not checkout) does the switch.
   */
  const isLegacyPlan = activePlanDetails?.is_legacy_plan === true && hasActivePlan;

  useEffect(() => {
    // Honour a deep link (`/subscription-plan?plan=growth`), and pick up a
    // selection a returning visitor carried in through sign-in.
    capturePlanFromUrl();
    // The plan catalogue is needed for the cards, not just the change-plan
    // modal, so load it alongside the subscription details.
    // All four requests start together. Payment history is fetched in parallel
    // rather than after the details call (which used to hold the whole page on
    // its spinner until a second Stripe round trip finished).
    GetSubscriptionPlans();
    GetMarketplaceAllowance();
    GetInvoices();
    CheckCurrentSubscription({ withInvoices: false });
  }, []);

  /**
   * Act on a package pre-selected from a marketing "Buy Now" link.
   *
   * Mirrors the onboarding plan step: subscribe if there is nothing live, switch
   * tier if there is, and do nothing if they are already on it. Gated on the
   * details fetch having finished, since which branch is correct depends on it.
   */
  useEffect(() => {
    if (loading || autoAppliedRef.current) return;
    // activePlanDetails is set for both the "has plan" and "no plan" outcomes,
    // so a null here means the fetch hasn't landed (or failed) — don't guess.
    if (!activePlanDetails) return;

    const pending = peekPendingPlan();
    if (!pending) return;
    const pendingInterval = peekPendingInterval();

    autoAppliedRef.current = true;
    // Consume before the request — see planSelection.ts on the redirect loop.
    consumePendingPlan();
    setBillingInterval(pendingInterval);

    const plan = mergePlans(plans, pendingInterval).find((p) => p.key === pending);
    if (!plan?.live?.stripe_price_id) {
      DisplayNotification(
        "error",
        "Unavailable",
        `The ${pending} plan isn't available right now. Please choose another.`
      );
      return;
    }

    // Compared by price, so the same tier on the other interval is still a switch.
    if (hasActivePlan && currentPriceId === plan.live.stripe_price_id) {
      DisplayNotification("success", "Plan confirmed", `You're on the ${plan.name} plan.`);
      return;
    }

    if (hasActivePlan) {
      handleChangePlan(plan.live);
    } else {
      handleStartCheckout(plan);
    }
  }, [loading, activePlanDetails, plans, hasActivePlan, currentPriceId]);

  /** How much of the tier's marketplace allowance is in use. Best-effort. */
  const GetMarketplaceAllowance = async () => {
    try {
      const response = await MakeApiCall(
        "subscription/capabilities",
        "get",
        null,
        true
      );
      const caps = (response as any)?.data?.data ?? (response as any)?.data;
      if (response?.status && caps?.limits) {
        setMarketplaceAllowance({
          limit: caps.limits.max_marketplaces,
          used: caps.usage?.marketplaces_used ?? 0,
        });
      }
    } catch (error) {
      console.error("Error fetching plan capabilities:", error);
    }
  };

  // Deliberately does not touch the page-level `loading` flag —
  // CheckCurrentSubscription owns that, and the two run concurrently on mount.
  const GetSubscriptionPlans = async () => {
    try {
      const response = await MakeApiCall(
        "subscription/plans",
        "get",
        null,
        true
      );

      if (response?.status) {
        setPlans(Array.isArray(response?.data) ? response.data : []);
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription plans"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription plans"
      );
      console.error("Error fetching subscription plans:", error);
    }
  };

  const GetInvoices = async () => {
    setInvoicesLoading(true);
    try {
      const response = await MakeApiCall(
        "subscription/invoices",
        "get",
        null,
        true
      );
      if (response?.status) {
        const raw = response?.data;
        const list = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.data)
          ? raw.data
          : [];
        setInvoices(list);
      }
    } catch (error) {
      console.error("Error fetching invoices:", error);
    } finally {
      setInvoicesLoading(false);
    }
  };

  const openChangePlanModal = async () => {
    await GetSubscriptionPlans();
    setShowChangePlan(true);
  };

  /**
   * Merge a server `user_data` payload into the stored session.
   *
   * Spreads over the existing blob rather than replacing it: `/subscription/*`
   * returns `toPublic(user)`, which carries no `agency_state` or `login_source`.
   * Replacing outright used to wipe `agency_state`, letting a suspended agency
   * clear its own lockout just by opening this tab.
   */
  const mergeUserData = (fresh) => {
    if (!fresh) return;
    const stored = safeJsonParse(localStorage.getItem("user_data"), {});
    const merged = {
      ...stored,
      ...fresh,
      login_source: stored?.login_source,
      agency_state: stored?.agency_state,
    };
    localStorage.setItem("user_data", JSON.stringify(merged));
    contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(merged) });
  };

  /** Start a subscription for a user who doesn't have one yet. */
  const handleStartCheckout = async (plan) => {
    const priceId = plan?.live?.stripe_price_id;
    if (!priceId) {
      DisplayNotification(
        "error",
        "Unavailable",
        "This plan isn't available right now. Please contact support."
      );
      return;
    }

    try {
      setCheckoutPlanKey(plan.key);
      const origin = window.location.origin;
      const response = await MakeApiCall(
        "subscription/checkout",
        "post",
        {
          price_id: priceId,
          // The server applies the offer only to a monthly price; yearly is full price.
          offer_code: peekPendingOffer(),
          success_url: `${origin}/subscription/checkout-success?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/subscription/checkout-cancel`,
        },
        true
      );

      const url = (response as any)?.data?.data?.url ?? (response as any)?.data?.url;
      if (response?.status && url) {
        window.location.assign(url);
        return; // leaving the SPA, keep the button spinning
      }
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Could not start checkout"
      );
    } catch (error) {
      DisplayNotification("error", "Error", "Something went wrong starting checkout");
      console.error("Error starting checkout:", error);
    }
    setCheckoutPlanKey(null);
  };

  /**
   * Attach a card to a subscription that already exists — a no-card trial, or
   * one Stripe paused when the trial ended. Regular checkout refuses outright
   * when a subscription is present, so this uses a setup-mode session.
   */
  const handleAddPaymentMethod = async () => {
    try {
      setAddingCard(true);
      const origin = window.location.origin;
      const response = await MakeApiCall(
        "subscription/payment-method-session",
        "post",
        {
          success_url: `${origin}/subscription/checkout-success?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${origin}/subscription-plan`,
        },
        true
      );

      const url = (response as any)?.data?.data?.url ?? (response as any)?.data?.url;
      if (response?.status && url) {
        window.location.assign(url);
        return;
      }
      DisplayNotification(
        "error",
        "Error",
        response?.message || "Could not open the payment form"
      );
    } catch (error) {
      DisplayNotification("error", "Error", "Something went wrong adding your card");
      console.error("Error creating setup session:", error);
    }
    setAddingCard(false);
  };

  /**
   * Paused with a card on file: retry the first payment with that card. Not paid (declined,
   * or the bank wants 3D Secure): Stripe's invoice page takes the payment, and paying there
   * restores access through the usual webhooks.
   */
  const handlePayToResume = async () => {
    try {
      setPayingToResume(true);
      const response = await MakeApiCall("subscription/pay-to-resume", "post", {}, true);
      const result = (response as any)?.data?.data;
      if (!response?.status || !result) {
        DisplayNotification("error", "Error", response?.message || "Could not take the payment");
        return;
      }
      mergeUserData(result.user_data);
      if (result.resumed) {
        DisplayNotification("success", "Access restored", "Your payment went through and your account is active again.");
        await CheckCurrentSubscription();
        return;
      }
      if (result.invoice_url) {
        DisplayNotification(
          "info",
          "One more step",
          "Your bank needs you to confirm this payment. Opening the secure payment page."
        );
        window.location.assign(result.invoice_url);
        return;
      }
      DisplayNotification(
        "error",
        "Payment not taken",
        "Your card was not charged. Try again, or add a different card."
      );
    } catch (error) {
      DisplayNotification("error", "Error", "Something went wrong taking the payment");
      console.error("Error resuming subscription:", error);
    } finally {
      setPayingToResume(false);
    }
  };

  // `withInvoices: false` on mount only — the mount effect already fetches
  // payment history in parallel. After a plan change / pause / cancel the
  // history is refreshed too, but never awaited: it renders when it lands.
  const CheckCurrentSubscription = async ({ withInvoices = true } = {}) => {
    try {
      setLoading(true);
      const response = await MakeApiCall(
        "subscription/details",
        "get",
        null,
        true
      );

      if (response?.status) {
        const data = (response as any)?.data || {};
        // Open the plan grid on the interval the customer is already billed on.
        if (isBillingInterval(data?.billing_interval)) setBillingInterval(data.billing_interval);
        if (!data?.has_active_plan) {
          setHasActivePlan(false);
          // Still keep the payload: has_payment_method and user_data are
          // meaningful even with no live plan.
          setActivePlanDetails(data);
          mergeUserData(data?.user_data);
          return;
        }

        setHasActivePlan(true);
        setActivePlanDetails(data);
        mergeUserData(data?.user_data);
        if (withInvoices) GetInvoices();
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription details"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription details"
      );
      console.error("Error fetching subscription details:", error);
    } finally {
      setLoading(false);
    }
  };

  const handleChangePlan = async (plan) => {
    try {
      setSelectingPlan(true);

      // The server forces proration when this changes the interval.
      const response = await MakeApiCall(
        "subscription/change-plan",
        "post",
        {
          new_plan_id: plan?.stripe_price_id || "",
          billing_interval: plan?.billing_interval || "",
          prorate: false,
        },
        true
      );

      if (response?.status) {
        DisplayNotification(
          "success",
          "Success",
          response?.message || "Plan changed successfully"
        );
        setShowChangePlan(false);
        await CheckCurrentSubscription();
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to change plan"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while changing the plan"
      );
      console.error("Error changing plan:", error);
    } finally {
      setSelectingPlan(false);
      setCheckoutPlanKey(null);
    }
  };

  const handlePauseSubscription = async (days) => {
    try {
      setPausing(true);
      const response = await MakeApiCall(
        "subscription/pause",
        "post",
        { days, reason: cancelReason || undefined },
        true
      );
      if (response?.status) {
        DisplayNotification(
          "success",
          "Subscription paused",
          `You won't be billed for the next ${days} days.`
        );
        mergeUserData((response as any)?.data?.user_data);
        setShowCancelModal(false);
        setCancelReason("");
        await CheckCurrentSubscription();
      } else {
        DisplayNotification("error", "Error", response?.message || "Failed to pause subscription");
      }
    } catch (error) {
      DisplayNotification("error", "Error", "Something went wrong while pausing your subscription");
      console.error("Error pausing subscription:", error);
    } finally {
      setPausing(false);
    }
  };

  const handleResumeSubscription = async () => {
    try {
      setResuming(true);
      const response = await MakeApiCall("subscription/resume", "post", null, true);
      if (response?.status) {
        DisplayNotification("success", "Subscription resumed", "Billing and automations are running again.");
        mergeUserData({ ...((response as any)?.data?.user_data ?? {}), subscription_paused_until: null });
        await CheckCurrentSubscription();
      } else {
        DisplayNotification("error", "Error", response?.message || "Failed to resume subscription");
      }
    } catch (error) {
      DisplayNotification("error", "Error", "Something went wrong while resuming your subscription");
      console.error("Error resuming subscription:", error);
    } finally {
      setResuming(false);
    }
  };

  const handleCancelSubscription = async () => {
    if (!cancelReason) {
      DisplayNotification(
        "error",
        "Error",
        "Please select a reason for cancellation"
      );
      return;
    }

    try {
      setCancelingSubscription(true);
      const response = await MakeApiCall(
        "subscription/cancel-subscription",
        "post",
        {
          subscription_id:
            activePlanDetails?.subscription_details?.stripe_subscription_id,
          cancel_at_period_end: !cancelRevokesNow,
          reason: cancelReason,
        },
        true
      );

      if (response?.status) {
        DisplayNotification(
          "success",
          "Success",
          response?.message || "Subscription cancelled successfully"
        );
        mergeUserData((response as any)?.data?.user_data);
        setShowCancelModal(false);
        setCancelReason("");
        await CheckCurrentSubscription();
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to cancel subscription"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while cancelling subscription"
      );
      console.error("Error cancelling subscription:", error);
    } finally {
      setCancelingSubscription(false);
    }
  };

  const cancelReasons = [
    "Switching to different service",
    "Too expensive",
    "Not using the service enough",
    "Found a better alternative",
    "Temporary pause",
    "Service doesn't meet expectations",
    "Technical issues",
    "Other",
  ];

  const formatInvoiceAmount = (invoice) => {
    const amount = invoice?.amount_paid ?? invoice?.total ?? 0;
    const currency = (invoice?.currency || "usd").toUpperCase();
    const value = (amount / 100).toFixed(2);
    return currency === "USD" ? `$${value}` : `${value} ${currency}`;
  };

  return (
    <div className="subscription-billing-page">
      <div className="billing-hero">
        <div className="billing-hero-inner text-center">
          <div className="billing-logo-pill mb-4">
            <img
              src="/assets/media/bidbison_logo.png"
              alt="Bid Bison"
              height={28}
            />
          </div>
          <h1 className="billing-hero-title">Manage Your Plan &amp; Billing</h1>
          <p className="billing-hero-subtitle">
            {hasActivePlan
              ? "View your subscription, billing details, and payment history."
              : "Choose a plan to unlock campaign management, analytics, and Amazon advertising tools."}
          </p>
          {isTrialing && (
            <span className="billing-trial-pill">
              {trialDaysLeft != null
                ? trialDaysLeft === 0
                  ? "Free trial ends today"
                  : `${trialDaysLeft} day${trialDaysLeft === 1 ? "" : "s"} left in your free trial`
                : `${trialDays} day free trial`}
            </span>
          )}
        </div>
      </div>

      {loading ? (
        <div className="d-flex justify-content-center py-10">
          <div className="spinner-border text-primary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      ) : (
        <>
          {needsCard && (
            <div
              className={`alert billing-alert mb-6 ${
                isPaused || isPastDue ? "alert-danger" : "alert-warning"
              }`}
              role="alert"
            >
              <div className="d-flex align-items-start gap-3 flex-wrap">
                <i className="fas fa-credit-card mt-1" />
                <div className="flex-grow-1">
                  <div className="fw-bold mb-1">
                    {isPastDue
                      ? "Your last payment failed"
                      : pausedWithCard
                      ? "Access paused, payment not completed"
                      : isPaused
                      ? "Access paused, add a payment method"
                      : "No payment method on file"}
                  </div>
                  <div className="billing-alert-text">
                    {isPastDue
                      ? "We couldn't charge the card on file. Update your payment method to restore access, your plan and data are untouched."
                      : pausedWithCard
                      ? `Your card${cardText ? ` (${cardText})` : ""} is saved, but the first payment after your free trial has not gone through yet. Complete it to restore access, your plan and data are untouched.`
                      : isPaused
                      ? "Your free trial ended without a payment method, so your subscription is paused. Add a card to pick up right where you left off."
                      : `${
                          trialDaysLeft != null
                            ? `Your free trial ends in ${trialDaysLeft} day${trialDaysLeft === 1 ? "" : "s"}. `
                            : "Your free trial is running. "
                        }Add a card to keep uninterrupted access, without one, your account is paused when the trial ends. Nothing is charged until then.`}
                  </div>
                </div>
                {pausedWithCard ? (
                  <div className="d-flex gap-2 flex-wrap">
                    <button
                      type="button"
                      className="btn btn-primary billing-btn-secondary"
                      onClick={handlePayToResume}
                      disabled={payingToResume || addingCard}
                    >
                      {payingToResume ? "Processing…" : "Pay and restore access"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-light"
                      onClick={handleAddPaymentMethod}
                      disabled={payingToResume || addingCard}
                    >
                      {addingCard ? "Opening…" : "Use a different card"}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary billing-btn-secondary"
                    onClick={handleAddPaymentMethod}
                    disabled={addingCard}
                  >
                    {addingCard
                      ? "Opening…"
                      : isPastDue
                      ? "Update payment method"
                      : "Add payment method"}
                  </button>
                )}
              </div>
            </div>
          )}

          {isVoluntarilyPaused && hasActivePlan && (
            <div className="alert alert-warning billing-alert mb-6" role="alert">
              <div className="d-flex align-items-start gap-3 flex-wrap">
                <i className="fas fa-pause-circle mt-1" />
                <div className="flex-grow-1">
                  <div className="fw-bold mb-1">
                    Subscription paused until{" "}
                    {dayjs(pausedUntil * 1000).format("MMM DD, YYYY")}
                  </div>
                  <div className="billing-alert-text">
                    You won't be billed while paused, and your automations aren't
                    changing your campaigns. Reports keep updating. Billing resumes
                    automatically on that date, or resume now.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary billing-btn-secondary"
                  onClick={handleResumeSubscription}
                  disabled={resuming}
                >
                  {resuming ? "Resuming…" : "Resume now"}
                </button>
              </div>
            </div>
          )}

          {isCanceling && hasActivePlan && (
            <div className="alert alert-warning billing-alert mb-6" role="alert">
              <div className="d-flex align-items-start gap-3">
                <i className="fas fa-exclamation-triangle mt-1" />
                <div>
                  <div className="fw-bold mb-1">Plan cancellation scheduled</div>
                  <div className="billing-alert-text">
                    Your plan stays active until{" "}
                    {dayjs(
                      activePlanDetails?.subscription_details?.current_period_end *
                        1000
                    ).format("MMM DD, YYYY")}{" "}
                    and will cancel at the end of that period.
                  </div>
                </div>
              </div>
            </div>
          )}

          {hasActivePlan ? (
            <section className="billing-section">
              <h2 className="billing-section-title">Current Subscription</h2>
              <div className="billing-active-card">
                <div className="billing-active-card-header">
                  <div className="billing-active-icon">
                    <i className="fas fa-check-circle" />
                  </div>
                  <div>
                    <h3 className="billing-active-name mb-1">
                      {activePlanDetails?.plan_name || "Active Plan"}
                    </h3>
                    <p className="billing-active-meta mb-0">
                      {isLegacyPlan
                        ? "Legacy plan, no longer offered"
                        : activePlanDetails?.description || "Your current plan"}
                    </p>
                  </div>
                  <span className="billing-status-badge ms-auto">
                    {activePlanDetails?.status || "Active"}
                  </span>
                </div>
                <div className="billing-active-grid">
                  <div>
                    {/* current_period_start is the start of THIS billing period, not of the
                        subscription: labelled "Start date" it fell after the first payment. */}
                    <span className="billing-label">Current period started</span>
                    <span className="billing-value">
                      {dayjs(
                        activePlanDetails?.subscription_details
                          ?.current_period_start * 1000
                      ).format("MMM DD, YYYY")}
                    </span>
                  </div>
                  <div>
                    <span className="billing-label">Next billing</span>
                    <span className="billing-value">
                      {dayjs(activePlanDetails?.next_billing_date).format(
                        "MMM DD, YYYY"
                      )}
                    </span>
                  </div>
                  {activePlanDetails?.price && (
                    <div>
                      <span className="billing-label">Price</span>
                      <span className="billing-value billing-value-price">
                        {activePlanDetails.price}
                      </span>
                    </div>
                  )}
                  <div style={{ gridColumn: "span 2" }}>
                    <span className="billing-label">Payment method</span>
                    <span className="billing-value">
                      <CardBadge card={activePlanDetails?.payment_card} />
                    </span>
                  </div>
                  {activePlanDetails?.billing_interval && (
                    <div>
                      <span className="billing-label">Billing cycle</span>
                      <span className="billing-value">
                        {activePlanDetails.billing_interval === "year"
                          ? "Yearly"
                          : activePlanDetails.billing_interval === "month"
                          ? "Monthly"
                          : activePlanDetails.billing_interval}
                      </span>
                    </div>
                  )}
                  {currentPlanKey && (
                    <div>
                      <span className="billing-label">Marketplaces</span>
                      <span className="billing-value">
                        {marketplaceAllowance == null
                          ? "-"
                          : marketplaceAllowance.limit === -1
                          ? `${marketplaceAllowance.used} connected · unlimited`
                          : `${marketplaceAllowance.used} of ${marketplaceAllowance.limit} used`}
                      </span>
                    </div>
                  )}
                </div>
                {!isCanceling && (
                  <div className="billing-active-actions">
                    <button
                      type="button"
                      className="btn btn-light billing-btn-secondary"
                      onClick={openChangePlanModal}
                    >
                      <i className="fas fa-cog me-2" />
                      Change Plan
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger billing-btn-danger"
                      onClick={() => setShowCancelModal(true)}
                    >
                      <i className="fas fa-times me-2" />
                      Cancel Subscription
                    </button>
                  </div>
                )}
              </div>

              {/* Legacy subscribers pick a current package right here — the grid
                  is normally reserved for accounts with no subscription. */}
              {isLegacyPlan && (
                <div className="mt-6">
                  <h2 className="billing-section-title">
                    Move to a Current Plan
                  </h2>
                  <div className="alert alert-warning billing-alert mb-5" role="alert">
                    <div className="d-flex align-items-start gap-3">
                      <i className="fas fa-arrow-up-right-dots mt-1" />
                      <div>
                        <div className="fw-bold mb-1">
                          Your plan is no longer offered
                        </div>
                        <div className="billing-alert-text">
                          {isTrialing
                            ? "Pick one of the packages below before your trial ends so your subscription starts on a current plan. Your trial end date doesn't change, and you keep every feature until then."
                            : "Pick one of the packages below to move across. Nothing is interrupted, your campaigns, rules and history carry over exactly as they are."}
                        </div>
                      </div>
                    </div>
                  </div>
                  <IntervalToggle livePlans={plans} value={interval} onChange={setBillingInterval} />
                  <div className="row g-4 justify-content-center">
                    {displayPlans.map((plan) => {
                      const purchasable = !!plan.live?.stripe_price_id;
                      const busy = selectingPlan && checkoutPlanKey === plan.key;
                      return (
                        <div key={plan.key} className="col-lg-3 col-md-6">
                          <div className="billing-plan-card h-100">
                            <div className="billing-plan-icon-wrap">
                              <i className={`fas ${plan.icon}`} />
                            </div>
                            <div className="billing-plan-tag">{plan.tag}</div>
                            <h3 className="billing-plan-name">{plan.name}</h3>
                            <p className="billing-plan-desc">{plan.description}</p>
                            <div className="billing-plan-price">
                              {plan.displayPrice}
                              <span className="fs-6 fw-normal text-muted">
                                {intervalSuffix(interval)}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-primary billing-plan-cta w-100 mt-4"
                              disabled={!purchasable || selectingPlan}
                              onClick={() => {
                                setCheckoutPlanKey(plan.key);
                                handleChangePlan(plan.live);
                              }}
                            >
                              {!purchasable
                                ? "Unavailable"
                                : busy
                                ? "Switching…"
                                : `Switch to ${plan.name}`}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>
          ) : (
            <section className="billing-section">
              <h2 className="billing-section-title">
                {isTrialing ? "Upgrade Before Trial Ends" : "Choose Your Plan"}
              </h2>
              {/* This whole branch only renders when there is no live plan, so
                  every card below is a fresh subscribe, never a switch. */}
              <div className="billing-trial-banner mb-5">
                <div className="d-flex align-items-center flex-wrap gap-3">
                  <i className="fas fa-star billing-trial-star" />
                  <div className="flex-grow-1">
                    <div className="fw-bold">Try {trialDays} days for free</div>
                    <div className="billing-trial-banner-sub">
                      Every plan starts with a {trialDays}-day free trial.
                      Cancel any time before it ends and you won't be charged.
                    </div>
                  </div>
                </div>
              </div>
              <IntervalToggle livePlans={plans} value={interval} onChange={setBillingInterval} />
              <div className="row g-4 justify-content-center">
                {displayPlans.map((plan) => {
                  const purchasable = !!plan.live?.stripe_price_id;
                  const busy = checkoutPlanKey === plan.key;
                  return (
                    <div key={plan.key} className="col-lg-3 col-md-6">
                      <div className="billing-plan-card h-100">
                        <div className="billing-plan-icon-wrap">
                          <i className={`fas ${plan.icon}`} />
                        </div>
                        <div className="billing-plan-tag">{plan.tag}</div>
                        <h3 className="billing-plan-name">{plan.name}</h3>
                        <p className="billing-plan-desc">{plan.description}</p>
                        <div className="billing-plan-price">
                          <OfferPrice plan={plan} offer={offer} />
                          <span className="fs-6 fw-normal text-muted">
                            {intervalSuffix(interval)}
                          </span>
                        </div>
                        <OfferNote plan={plan} offer={offer} />
                        <span className="billing-plan-badge-free">
                          {trialDays}-day free trial
                        </span>
                        <button
                          type="button"
                          className="btn btn-primary billing-plan-cta w-100 mt-4"
                          disabled={!purchasable || busy}
                          onClick={() => handleStartCheckout(plan)}
                        >
                          {!purchasable
                            ? "Unavailable"
                            : busy
                            ? "Redirecting…"
                            : `Start ${trialDays}-day free trial`}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <p className="billing-plans-footnote">
                Every self-serve tier gets the full platform, every
                strategy, playbook, and alert. All plans include Sponsored
                Products, Brands, Display &amp; TV across US · UK · AU · CA.
                Plans differ only in how many Amazon marketplaces they cover.
              </p>

              <div className="billing-managed-card mt-6">
                <div className="billing-managed-left">
                  <div className="billing-plan-tag" style={{ color: "rgba(255,255,255,0.85)" }}>
                    {MANAGED_SERVICE.tag}
                  </div>
                  <h3 className="billing-managed-title">{MANAGED_SERVICE.name}</h3>
                  <p className="billing-managed-desc">
                    {MANAGED_SERVICE.description}
                  </p>
                  <ul className="billing-plan-features">
                    {MANAGED_SERVICE.features.map((feature, fi) => (
                      <li key={fi}>
                        <i className="fas fa-check" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="billing-managed-right">
                  <div className="billing-plan-price">
                    {MANAGED_SERVICE.price}
                    <span className="fs-6 fw-normal">/mo</span>
                  </div>
                  <p className="billing-managed-note">{MANAGED_SERVICE.note}</p>
                  <button
                    type="button"
                    onClick={() => navigate("/book-a-call")}
                    className="btn btn-primary billing-plan-cta"
                  >
                    Talk to our team
                  </button>
                </div>
              </div>
            </section>
          )}

          {hasActivePlan && (
            <section className="billing-section">
              <h2 className="billing-section-title">Payment History</h2>
              <div className="billing-history-card">
                {invoicesLoading && !(invoices?.length > 0) ? (
                  <div className="billing-empty py-6 text-center">
                    <span
                      className="spinner-border spinner-border-sm text-primary me-2"
                      role="status"
                    />
                    <span>Loading payment history…</span>
                  </div>
                ) : invoices?.length > 0 ? (
                  invoices.map((invoice, idx) => (
                    <div className="billing-history-row" key={invoice?.id || idx}>
                      <div className="billing-history-icon">
                        <i className="fas fa-receipt" />
                      </div>
                      <div className="billing-history-info flex-grow-1">
                        <div className="billing-history-title">
                          Subscription Payment
                        </div>
                        <div className="billing-history-date">
                          {invoice?.created
                            ? dayjs(invoice.created * 1000).format(
                                "MMM DD, YYYY"
                              )
                            : "-"}
                          {invoice?.number ? ` · ${invoice.number}` : ""}
                        </div>
                      </div>
                      <div className="billing-history-amount text-end me-4">
                        <div className="fw-bold">{formatInvoiceAmount(invoice)}</div>
                        <span
                          className={`billing-invoice-status ${
                            invoice?.status === "paid"
                              ? "billing-invoice-status--paid"
                              : ""
                          }`}
                        >
                          {invoice?.status === "paid" ? "Paid" : invoice?.status || "-"}
                        </span>
                      </div>
                      {(invoice?.hosted_invoice_url || invoice?.invoice_pdf) && (
                        <a
                          href={
                            invoice.hosted_invoice_url || invoice.invoice_pdf
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm billing-invoice-btn"
                        >
                          Invoice
                        </a>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="billing-empty py-6 text-center">
                    <p className="mb-0">No payment history yet</p>
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="billing-section billing-support-section text-center">
            <h2 className="billing-section-title">Need Help with Your Plan?</h2>
            <p className="billing-support-text">
              Our support team can help with billing, upgrades, and account
              questions.
            </p>
            <a
              href="mailto:support@bidbison.com"
              className="btn btn-primary billing-support-btn"
            >
              Contact Support
              <i className="fas fa-arrow-right ms-2" />
            </a>
          </section>
        </>
      )}

      <ChangePlanModal
        open={showChangePlan}
        onClose={() => setShowChangePlan(false)}
        plans={plans}
        onSelectPlan={handleChangePlan}
        selectingPlan={selectingPlan}
        currentPlan={activePlanDetails}
      />
      <CancelSubscriptionModal
        open={showCancelModal}
        onClose={() => {
          setShowCancelModal(false);
          setCancelReason("");
        }}
        cancelReason={cancelReason}
        onChangeCancelReason={setCancelReason}
        canceling={cancelingSubscription}
        onSubmit={handleCancelSubscription}
        cancelReasons={cancelReasons}
        revokesNow={cancelRevokesNow}
        pause={pauseState}
        onPause={handlePauseSubscription}
        pausing={pausing}
      />
    </div>
  );
};

export default SubscriptionPlan;

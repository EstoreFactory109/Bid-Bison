import React, { useEffect, useRef, useState } from 'react';
import { Button, Spin } from 'antd';
import { MakeApiCall } from '../../../../apis/make-api-call';
import { DisplayNotification } from '../../../../config';
import { intervalSuffix, mergePlans, trialDaysFrom } from '../../pricing/plans-data';
import type { BillingInterval, LivePlan, MergedPlan } from '../../pricing/plans-data';
import IntervalToggle from '../../pricing/interval-toggle';
import {
  consumePendingPlan,
  peekPendingInterval,
  peekPendingOffer,
  peekPendingPlan,
} from '../../../../core/auth/planSelection';
import { OfferNote, OfferPrice, useLinkOffer } from '../../pricing/link-offer';

/**
 * Onboarding step 5 — choose a package.
 *
 * Two shapes, depending on the admin "collect card at checkout" toggle:
 *
 *   Toggle OFF — signup already started a no-card trial on the entry tier. The
 *                cards switch tiers in place (the trial is preserved), and a
 *                separate action opens a setup-mode Checkout to attach a card.
 *                The step is **skippable**: the user already has access, and is
 *                reminded by banner and email before the trial runs out.
 *   Toggle ON  — the user has no subscription at all yet. Each card starts a
 *                subscription-mode Checkout that captures a card and begins the
 *                trial. The step is **not** skippable here, because skipping
 *                would land them on the subscription lockout screen with no
 *                trial to fall back on.
 *
 * This step owns its own footer for that reason — the wizard's generic
 * Continue button can't express "skippable, but only sometimes".
 */
interface Props {
  onContinue: () => void;
}

export default function BillingStep({ onContinue }: Props) {
  const [loading, setLoading] = useState(true);
  const [livePlans, setLivePlans] = useState<LivePlan[] | null>(null);
  const [interval, setBillingInterval] = useState<BillingInterval>('month');
  const plans = mergePlans(livePlans, interval);
  // Effective trial length for the shown interval — 14 days monthly / 60 yearly
  // when a card is collected at checkout, 90 when it isn't.
  const trialDays = trialDaysFrom(livePlans, interval);
  // The current subscription's Stripe price id. Compared by price, not tier, so
  // switching the same tier between monthly and yearly is still a choice.
  const [currentPriceId, setCurrentPriceId] = useState<string | null>(null);
  const [hasSubscription, setHasSubscription] = useState(false);
  const [hasPaymentMethod, setHasPaymentMethod] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [addingCard, setAddingCard] = useState(false);
  // Whether we actually know the subscription state. If the details call failed
  // we must not treat "no subscription" as fact — see canLeave below.
  const [detailsLoaded, setDetailsLoaded] = useState(false);
  // Package pre-selected from a marketing "Buy Now" link and currently being
  // applied — replaces the plan grid with a redirect panel while it runs.
  const [autoPlan, setAutoPlan] = useState<MergedPlan | null>(null);
  // A pre-selected tier that turned out not to be purchasable.
  const [autoUnavailable, setAutoUnavailable] = useState<string | null>(null);
  const autoAppliedRef = useRef(false);
  // A link offer (`?offer=BISON50`) only discounts a NEW Checkout, so it is shown
  // only while there is no subscription (the cards then switch tiers in place).
  const offer = useLinkOffer(!loading && !hasSubscription);

  useEffect(() => {
    let cancelled = false;

    Promise.all([
      MakeApiCall('subscription/plans', 'get', null, true) as Promise<any>,
      MakeApiCall('subscription/details', 'get', null, true) as Promise<any>,
    ])
      .then(([plansRes, detailsRes]) => {
        if (cancelled) return;

        const catalogue: LivePlan[] | null =
          plansRes?.status && Array.isArray(plansRes.data) ? plansRes.data : null;
        if (catalogue) setLivePlans(catalogue);
        if (detailsRes?.status) {
          const data = detailsRes.data ?? {};
          setHasSubscription(data?.has_active_plan === true);
          // `plan_id` in the details payload is the Stripe price id.
          const priceId: string | null = data?.plan_id ?? null;
          setCurrentPriceId(priceId);
          const current = catalogue?.find((p) => p.stripe_price_id === priceId);
          if (current) setBillingInterval(current.billing_interval);
          setHasPaymentMethod(data?.has_payment_method === true);
          setDetailsLoaded(true);
        }
      })
      .catch(() => {
        /* the step is skippable — a failure here must not trap the user */
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Checkout leaves the SPA, so send the user back to onboarding rather than
  // the dashboard — index.tsx restores the step from onboarding_current_step.
  const returnUrls = () => {
    const origin = window.location.origin;
    return {
      // session_id lets the wizard verify the checkout and report the conversion.
      success_url: `${origin}/onboarding-user?billing=done&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/onboarding-user`,
    };
  };

  const redirectOrWarn = (response: any, fallback: string) => {
    const url = response?.data?.data?.url ?? response?.data?.url;
    if (response?.status && url) {
      window.location.assign(url);
      return true; // leaving the page, leave the button spinning
    }
    DisplayNotification('error', 'Error', response?.message || fallback);
    return false;
  };

  /**
   * Apply a package. Returns true only when the browser is navigating away to
   * Stripe, so an auto-apply caller knows whether to keep showing its redirect
   * panel or fall back to the plan grid.
   */
  const handleSelectPlan = async (plan: MergedPlan): Promise<boolean> => {
    const priceId = plan.live?.stripe_price_id;
    if (!priceId) return false;

    try {
      setBusyKey(plan.key);

      if (hasSubscription) {
        // Already trialing (no-card mode) — switch tiers in place so the trial
        // and its end date are preserved.
        const response = (await MakeApiCall(
          'subscription/change-plan',
          'post',
          { new_plan_id: priceId, prorate: false },
          true,
        )) as any;

        if (response?.status) {
          setCurrentPriceId(priceId);
          DisplayNotification('success', 'Plan updated', `You're on the ${plan.name} plan.`);
        } else {
          DisplayNotification('error', 'Error', response?.message || 'Could not change plan');
        }
        setBusyKey(null);
        return false;
      }

      const response = (await MakeApiCall(
        'subscription/checkout',
        'post',
        // The server applies the offer only to a monthly price; yearly is full price.
        { price_id: priceId, offer_code: peekPendingOffer(), ...returnUrls() },
        true,
      )) as any;

      const navigating = redirectOrWarn(response, 'Could not start checkout');
      if (!navigating) setBusyKey(null);
      return navigating;
    } catch (error) {
      console.error('Error selecting plan:', error);
      DisplayNotification('error', 'Error', 'Something went wrong. Please try again.');
      setBusyKey(null);
      return false;
    }
  };

  /**
   * Act on a package pre-selected from a marketing-site "Buy Now" link, so the
   * user is never asked to choose the same thing twice.
   *
   * Runs only once the subscription details have actually loaded: the branch
   * `handleSelectPlan` takes depends on `hasSubscription`, and guessing it would
   * either issue a duplicate subscription or a change-plan against nothing. If
   * the details call failed, we fall through to the ordinary grid.
   */
  useEffect(() => {
    if (loading || !detailsLoaded) return;
    // React 18 StrictMode double-invokes effects in dev, and this component also
    // remounts on the way back from Checkout — fire at most once either way.
    if (autoAppliedRef.current) return;

    const pending = peekPendingPlan();
    if (!pending) return;
    const pendingInterval = peekPendingInterval();

    autoAppliedRef.current = true;
    // Consume before the request, never after: Checkout's cancel_url carries no
    // marker, so a surviving selection would re-trigger this redirect on return
    // and trap the user in a loop.
    consumePendingPlan();
    setBillingInterval(pendingInterval);

    const plan = mergePlans(livePlans, pendingInterval).find((p) => p.key === pending);
    if (!plan?.live?.stripe_price_id) {
      // Tier isn't purchasable (price ID missing from the registry) — show the
      // grid with an explanation rather than a broken redirect.
      setAutoUnavailable(pending);
      return;
    }

    // Already on this exact price (in no-card mode the trial starts on Starter
    // monthly, so `?plan=starter` lands here) — nothing to do but confirm it.
    if (hasSubscription && currentPriceId === plan.live.stripe_price_id) {
      DisplayNotification('success', 'Plan confirmed', `You're on the ${plan.name} plan.`);
      return;
    }

    setAutoPlan(plan);
    void handleSelectPlan(plan).then((navigating) => {
      // Not navigating to Stripe — either the tier switched in place (no-card
      // mode) or the call failed. Reveal the grid so the user is never stranded
      // on a redirect panel that will never redirect.
      if (!navigating) setAutoPlan(null);
    });
  }, [loading, detailsLoaded, livePlans, hasSubscription, currentPriceId]);

  const handleAddCard = async () => {
    try {
      setAddingCard(true);
      const response = (await MakeApiCall(
        'subscription/payment-method-session',
        'post',
        returnUrls(),
        true,
      )) as any;
      if (!redirectOrWarn(response, 'Could not open the payment form')) setAddingCard(false);
    } catch (error) {
      console.error('Error creating setup session:', error);
      DisplayNotification('error', 'Error', 'Something went wrong. Please try again.');
      setAddingCard(false);
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '48px 0' }}>
        <Spin />
      </div>
    );
  }

  /**
   * Whether the user may move past this step.
   *
   * A live trial means yes (they already have access). So does a *failed*
   * details lookup: we can't prove they lack a subscription, and trapping
   * someone on a step whose only actions all 400 ("you already have an active
   * subscription") is worse than letting them through — the lockout screen and
   * the trial-ending email both still catch a genuinely unsubscribed account.
   */
  const canLeave = hasSubscription || !detailsLoaded;

  // Pre-selected from a "Buy Now" link — they already chose, so don't show the
  // grid. The escape link exists because a redirect that silently fails would
  // otherwise be a dead end; it is an opt-out, not a second forced choice.
  if (autoPlan) {
    return (
      <div className="onb-billing">
        <div className="onb-billing-auto">
          <Spin />
          <div className="onb-billing-auto-title">
            Taking you to secure checkout for the {autoPlan.name} plan…
          </div>
          <div className="onb-billing-auto-meta">
            <OfferPrice plan={autoPlan} offer={offer} />
            {autoPlan.live?.billing_interval === 'year' ? '/year' : '/month'}
            {autoPlan.maxMarketplaces === -1
              ? ' · unlimited marketplaces'
              : ` · ${autoPlan.maxMarketplaces} marketplace${autoPlan.maxMarketplaces === 1 ? '' : 's'}`}
            {` · ${trialDays}-day free trial`}
          </div>
          <OfferNote plan={autoPlan} offer={offer} />
          <button
            type="button"
            className="onb-explore-link"
            onClick={() => {
              setAutoPlan(null);
              setBusyKey(null);
            }}
          >
            Choose a different plan instead
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="onb-billing">
      <div className="onb-billing-notice">
        <i className="fas fa-gift" />
        <span>
          {hasSubscription && !hasPaymentMethod
            ? `Your ${trialDays}-day free trial is already running. Pick the plan that matches how many marketplaces you sell in, you won't be charged until the trial ends.`
            : `Every plan includes a ${trialDays}-day free trial. Pick the one that matches how many Amazon marketplaces you sell in.`}
        </span>
      </div>

      {autoUnavailable && (
        <div className="onb-billing-notice onb-billing-notice--warn">
          <i className="fas fa-triangle-exclamation" />
          <span>
            The {autoUnavailable} plan isn't available right now. Please choose
            another below, or contact support if you need that one.
          </span>
        </div>
      )}

      <IntervalToggle livePlans={livePlans} value={interval} onChange={setBillingInterval} />

      <div className="onb-billing-grid">
        {plans.map((plan) => {
          const purchasable = !!plan.live?.stripe_price_id;
          const isCurrent =
            hasSubscription && !!currentPriceId && currentPriceId === plan.live?.stripe_price_id;
          const busy = busyKey === plan.key;

          return (
            <div
              key={plan.key}
              className={`onb-billing-card${isCurrent ? ' selected' : ''}`}
            >
              <div className="onb-billing-icon">
                <i className={`fas ${plan.icon}`} />
              </div>
              <div className="onb-billing-name">{plan.name}</div>
              <div className="onb-billing-price">
                <OfferPrice plan={plan} offer={offer} />
                <small>{intervalSuffix(interval)}</small>
              </div>
              <OfferNote plan={plan} offer={offer} />
              <div className="onb-billing-meta">
                {plan.maxMarketplaces === -1
                  ? 'Unlimited marketplaces'
                  : `${plan.maxMarketplaces} marketplace${plan.maxMarketplaces === 1 ? '' : 's'}`}
              </div>
              <Button
                type={isCurrent ? 'default' : 'primary'}
                block
                disabled={!purchasable || isCurrent}
                loading={busy}
                onClick={() => handleSelectPlan(plan)}
              >
                {isCurrent
                  ? 'Selected'
                  : !purchasable
                  ? 'Unavailable'
                  : hasSubscription
                  ? 'Choose'
                  : 'Start free trial'}
              </Button>
            </div>
          );
        })}
      </div>

      {hasSubscription && !hasPaymentMethod && (
        <div className="onb-billing-card-cta">
          <div>
            <div className="onb-billing-card-cta-title">Add a payment method</div>
            <div className="onb-billing-card-cta-text">
              Add your card now and access continues seamlessly when the trial
              ends. Without one, your account pauses until you add it.
            </div>
          </div>
          <Button onClick={handleAddCard} loading={addingCard}>
            Add card
          </Button>
        </div>
      )}

      <div className="onb-billing-footer">
        {canLeave ? (
          <>
            {hasSubscription && (
              <button type="button" className="onb-explore-link" onClick={onContinue}>
                Skip for now, decide before my trial ends &#8594;
              </button>
            )}
            <Button type="primary" size="large" onClick={onContinue}>
              Continue <i className="ki-outline ki-arrow-right ms-2" />
            </Button>
          </>
        ) : (
          <span className="onb-billing-required">
            Choose a plan above to finish setting up your account.
          </span>
        )}
      </div>
    </div>
  );
}

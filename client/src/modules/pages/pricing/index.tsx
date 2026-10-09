import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Collapse } from "antd";
import { PricingWrapper } from "./style";
import { MakeApiCall } from "../../../apis/make-api-call";
import {
  BillingInterval,
  MANAGED_SERVICE,
  intervalSuffix,
  mergePlans,
  trialDaysFrom,
} from "./plans-data";
import IntervalToggle from "./interval-toggle";

// Built from the live trial length rather than a constant, because the length
// depends on the interval and on whether card collection is switched on.
const buildFaqItems = (trialDays: number, interval: BillingInterval) => [
  {
    key: "1",
    label: "How does the free trial work?",
    children: `Every plan starts with a ${trialDays}-day free trial. You get the complete platform for the whole trial — nothing is held back. If you cancel before the trial ends, you are never charged.`,
  },
  {
    key: "2",
    label: "When am I charged?",
    children: `Your first payment is taken when the ${trialDays}-day trial ends, and ${interval === "year" ? "yearly" : "monthly"} from then on. We email you before the trial runs out, so the first charge is never a surprise.`,
  },
  {
    key: "3",
    label: "What happens if my trial ends and I haven't added a card?",
    children:
      "Access is paused until you add a payment method and choose a plan. Nothing is deleted — your campaigns, rules and history stay exactly as you left them, and everything resumes the moment you subscribe.",
  },
  {
    key: "4",
    label: "What counts as a marketplace?",
    children:
      "Each Amazon marketplace you connect an advertising account for — Amazon.com, Amazon.co.uk, Amazon.ca and so on. Every plan includes the full platform; the tiers differ only in how many marketplaces you can connect at once.",
  },
  {
    key: "5",
    label: "Can I switch plans or cancel anytime?",
    children:
      "Yes. You can upgrade, downgrade, or cancel directly from your account's subscription settings at any time — no long-term lock-in.",
  },
];

const Pricing = () => {
  const navigate = useNavigate();
  const [livePlans, setLivePlans] = useState(null);
  const [interval, setBillingInterval] = useState<BillingInterval>("month");

  // Public endpoint — pricing is authoritative in Stripe, so the page reads it
  // live rather than shipping hard-coded amounts. Falls back to the static copy
  // if the call fails, so the page never renders priceless.
  useEffect(() => {
    let cancelled = false;
    (MakeApiCall("subscription/plans", "get", null, false) as Promise<any>)
      .then((res) => {
        if (cancelled || !res?.status) return;
        if (Array.isArray(res.data)) setLivePlans(res.data);
      })
      .catch(() => {
        /* static copy is a fine fallback */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const plans = mergePlans(livePlans, interval);
  const trialDays = trialDaysFrom(livePlans, interval);
  const faqItems = buildFaqItems(trialDays, interval);

  return (
    <PricingWrapper>
      <div className="pr-nav">
        <button
          type="button"
          className="pr-nav-back"
          onClick={() => navigate(-1)}
        >
          <i className="fas fa-arrow-left" />
          Back
        </button>
        <Link to="/pricing" className="pr-nav-logo">
          <img src="/assets/media/bidbison_logo.png" alt="Bid Bison" />
        </Link>
      </div>

      <div className="pr-hero">
        <div className="pr-hero-inner">
          <span className="pr-hero-badge">
            <span className="dot" />
            {trialDays}-day free trial on every plan
          </span>
          <h1 className="pr-hero-title">
            Simple pricing for <span>serious</span> Amazon sellers
          </h1>
          <p className="pr-hero-subtitle">
            Run it yourself across as many marketplaces as you need, or let
            our team run it for you — every plan starts with a {trialDays}-day
            free trial.
          </p>
          <div className="pr-hero-actions">
            <Link to="/sign-up" className="pr-hero-cta-primary">
              Start Free Trial
            </Link>
            <a href="#plans" className="pr-hero-cta-ghost">
              See Plans
            </a>
          </div>
        </div>
      </div>

      <div className="pr-trial-notice-outer">
        <div className="pr-trial-notice">
          <div className="pr-trial-notice-icon">
            <i className="fas fa-credit-card" />
          </div>
          <div>
            <div className="pr-trial-notice-title">
              {trialDays} days free, then pick the plan that fits.
            </div>
            <div className="pr-trial-notice-text">
              Every plan below starts with a {trialDays}-day free trial of the
              complete platform — nothing held back. We'll remind you before it
              ends, and you can cancel any time up to then without being
              charged. Switch tiers whenever your marketplace count changes.
            </div>
          </div>
        </div>
      </div>

      <div className="pr-plans" id="plans">
        <IntervalToggle livePlans={livePlans} value={interval} onChange={setBillingInterval} />
        <div className="row g-4 justify-content-center">
          {plans.map((plan) => (
            <div key={plan.key} className="col-lg-3 col-md-6">
              <div className="pr-plan-card">
                <div className="pr-plan-icon">
                  <i className={`fas ${plan.icon}`} />
                </div>
                <div className="pr-plan-tag">{plan.tag}</div>
                <h3 className="pr-plan-name">{plan.name}</h3>
                <p className="pr-plan-desc">{plan.description}</p>
                <div className="pr-plan-price">
                  {plan.displayPrice}
                  <small>{intervalSuffix(interval)}</small>
                </div>
                <span className="pr-plan-badge-free">
                  {trialDays}-day free trial
                </span>
                {/* Carry the tier (and interval) through, so our own pricing page
                    gets the same no-second-choice flow as the marketing site. */}
                <Link
                  to={`/sign-up?plan=${plan.key}${interval === "year" ? "&interval=year" : ""}`}
                  className="pr-plan-cta"
                >
                  Get Started
                </Link>
              </div>
            </div>
          ))}
        </div>
        <p className="pr-plans-footnote">
          Every self-serve tier gets the full platform — every strategy,
          playbook, and alert. All plans include Sponsored Products, Brands,
          Display &amp; TV across US · UK · AU · CA. The tiers differ only in
          how many Amazon marketplaces you can connect.
        </p>
      </div>

      <div className="pr-managed">
        <div className="pr-managed-card">
          <div className="pr-managed-left">
            <div className="pr-plan-tag light">{MANAGED_SERVICE.tag}</div>
            <h3 className="pr-managed-title">{MANAGED_SERVICE.name}</h3>
            <p className="pr-managed-desc">{MANAGED_SERVICE.description}</p>
            <ul className="pr-plan-features">
              {MANAGED_SERVICE.features.map((feature, fi) => (
                <li key={fi}>
                  <i className="fas fa-check" />
                  <span>{feature}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="pr-managed-right">
            <div className="pr-plan-price">
              {MANAGED_SERVICE.price}
              <small>/mo</small>
            </div>
            <p className="pr-managed-note">{MANAGED_SERVICE.note}</p>
            <a
              href="mailto:support@bidbison.com?subject=Managed%20Service%20Inquiry"
              className="pr-plan-cta"
            >
              Talk to our team
            </a>
          </div>
        </div>
      </div>

      <div className="pr-trust">
        <div className="pr-trust-item">
          <div className="pr-trust-icon">
            <i className="fas fa-bolt" />
          </div>
          <div className="pr-trust-text">AI-powered bid automation</div>
        </div>
        <div className="pr-trust-item">
          <div className="pr-trust-icon">
            <i className="fas fa-chart-line" />
          </div>
          <div className="pr-trust-text">Real-time campaign analytics</div>
        </div>
        <div className="pr-trust-item">
          <div className="pr-trust-icon">
            <i className="fas fa-shield-alt" />
          </div>
          <div className="pr-trust-text">Secure Amazon Ads integration</div>
        </div>
        <div className="pr-trust-item">
          <div className="pr-trust-icon">
            <i className="fas fa-rotate" />
          </div>
          <div className="pr-trust-text">Cancel or switch anytime</div>
        </div>
      </div>

      <div className="pr-faq">
        <h2 className="pr-faq-title">Frequently asked questions</h2>
        <Collapse items={faqItems} defaultActiveKey={["1"]} expandIconPosition="end" />
      </div>

      <div className="pr-footer-cta">
        <h2>Ready to grow your Amazon business?</h2>
        <p>Create your free account and explore Bid Bison before billing starts.</p>
        <Link to="/sign-up" className="pr-hero-cta-primary">
          Get Started Free
        </Link>
      </div>

      <div className="pr-foot-links">
        Already have an account? <Link to="/sign-in">Sign in</Link>
      </div>
    </PricingWrapper>
  );
};

export default Pricing;

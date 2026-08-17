import React, { useMemo } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Collapse } from "antd";
import { PricingWrapper } from "./style";
import { SELF_SERVE_PLANS, MANAGED_SERVICE } from "./plans-data";

// This informational page retires itself once real billing starts —
// visitors are sent to the actual subscription-management page instead.
const SUBSCRIPTION_START_MS = Date.parse("2026-10-01T00:00:00Z");

const FAQ_ITEMS = [
  {
    key: "1",
    label: "When does billing actually start?",
    children:
      "For most accounts, billing begins October 1, 2026. If you signed up on our no-card free trial, your billing start date is individual instead — 3 months from the day your trial began, since no payment method was required to sign up.",
  },
  {
    key: "2",
    label: "Do I need a credit card to start my trial?",
    children:
      "No. You can use Bid Bison free for 3 months without adding a card. You'll only need to add one, and choose a plan, once you're ready to continue past your trial.",
  },
  {
    key: "3",
    label: "What happens if my trial ends and I haven't added a card?",
    children:
      "Access is paused until you add a payment method and select a plan. Add your card any time before your 3-month trial ends to avoid any interruption.",
  },
  {
    key: "4",
    label: "Can I switch plans or cancel anytime?",
    children:
      "Yes. You can upgrade, downgrade, or cancel directly from your account's subscription settings at any time — no long-term lock-in.",
  },
];

const Pricing = () => {
  const navigate = useNavigate();

  const daysUntilBilling = useMemo(
    () => Math.max(1, Math.ceil((SUBSCRIPTION_START_MS - Date.now()) / 86400000)),
    []
  );

  if (Date.now() >= SUBSCRIPTION_START_MS) {
    return <Navigate to="/subscription-plan" replace />;
  }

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
            Billing starts in {daysUntilBilling} days — October 1, 2026
          </span>
          <h1 className="pr-hero-title">
            Simple pricing for <span>serious</span> Amazon sellers
          </h1>
          <p className="pr-hero-subtitle">
            Run it yourself across as many marketplaces as you need, or let
            our team run it for you — start free today, and choose the plan
            that fits before billing begins.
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
              On a free trial? No card needed — for now.
            </div>
            <div className="pr-trial-notice-text">
              Free trial accounts run for 3 months from the day you signed
              up, with no payment method required to get started. Before
              your 3 months are up, add a card and choose a plan below to
              keep uninterrupted access — otherwise your account access will
              be paused until you do.
            </div>
          </div>
        </div>
      </div>

      <div className="pr-plans" id="plans">
        <div className="row g-4 justify-content-center">
          {SELF_SERVE_PLANS.map((plan) => (
            <div key={plan.name} className="col-lg-3 col-md-6">
              <div className="pr-plan-card">
                <div className="pr-plan-icon">
                  <i className={`fas ${plan.icon}`} />
                </div>
                <div className="pr-plan-tag">{plan.tag}</div>
                <h3 className="pr-plan-name">{plan.name}</h3>
                <p className="pr-plan-desc">{plan.description}</p>
                <div className="pr-plan-price">
                  {plan.price}
                  <small>/mo</small>
                </div>
                <span className="pr-plan-badge-free">
                  Free until Oct 1, 2026
                </span>
              </div>
            </div>
          ))}
        </div>
        <p className="pr-plans-footnote">
          Every self-serve tier gets the full platform — every strategy,
          playbook, and alert. All plans include Sponsored Products, Brands,
          Display &amp; TV across US · UK · AU · CA.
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
        <Collapse items={FAQ_ITEMS} defaultActiveKey={["1"]} expandIconPosition="end" />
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

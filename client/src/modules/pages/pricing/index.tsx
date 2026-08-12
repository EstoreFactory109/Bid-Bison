import React, { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Collapse } from "antd";
import { MakeApiCall } from "../../../apis/make-api-call";
import { PricingWrapper } from "./style";

// This informational page retires itself once real billing starts —
// visitors are sent to the actual subscription-management page instead.
const SUBSCRIPTION_START_MS = Date.parse("2026-10-01T00:00:00Z");

const planIcon = (name: string, hasTrial: boolean) => {
  if (hasTrial) return "fa-rocket";
  if (name === "Management") return "fa-briefcase";
  return "fa-star";
};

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
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState<any[]>([]);

  useEffect(() => {
    (async () => {
      try {
        const response = await MakeApiCall("subscription/plans", "get");
        if (response?.status) {
          setPlans(Array.isArray(response?.data) ? (response.data as any[]) : []);
        }
      } finally {
        setLoading(false);
      }
    })();
  }, []);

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
            Automated bid optimization, campaign analytics, and AI-driven
            recommendations — start free today, and choose the plan that
            fits before billing begins.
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
        {loading ? (
          <div className="pr-empty">
            <div className="spinner-border text-primary" role="status">
              <span className="visually-hidden">Loading...</span>
            </div>
          </div>
        ) : plans?.length > 0 ? (
          <div className="row g-4 justify-content-center">
            {plans.map((plan, index) => {
              const featured = !!plan?.has_trial;
              return (
                <div key={plan?.stripe_price_id || index} className="col-lg-5 col-md-6">
                  <div className={`pr-plan-card ${featured ? "featured" : ""}`}>
                    {featured && <div className="pr-plan-ribbon">Most Popular</div>}
                    <div className="pr-plan-icon">
                      <i className={`fas ${planIcon(plan?.name, featured)}`} />
                    </div>
                    <h3 className="pr-plan-name">{plan?.name || `Plan ${index + 1}`}</h3>
                    <div className="pr-plan-price">
                      {plan?.formatted_price || "—"}
                      <small>/{plan?.billing_interval || "mo"}</small>
                    </div>
                    <p className="pr-plan-interval">
                      {plan?.billing_interval_description || "Per billing period"}
                    </p>
                    {plan?.has_trial && (
                      <span className="pr-plan-trial">
                        {plan.trial_period_days}-day free trial
                      </span>
                    )}
                    {plan?.features?.length > 0 && (
                      <ul className="pr-plan-features">
                        {plan.features.map((feature: string, fi: number) => (
                          <li key={fi}>
                            <i className="fas fa-check" />
                            <span>{feature}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="pr-empty">
            <p className="mb-2">No subscription plans available yet.</p>
            <p className="mb-0">Please check back soon.</p>
          </div>
        )}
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

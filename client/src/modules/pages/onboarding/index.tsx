import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from 'antd';
import ProgressStepper from './components/ProgressStepper';
import MarketplaceStep from './steps/MarketplaceStep';
import SellerStep from './steps/SellerStep';
import AdsStep from './steps/AdsStep';
import ProfilesStep from './steps/ProfilesStep';
import BillingStep from './steps/BillingStep';
import CompleteStep from './steps/CompleteStep';
import { MakeApiCall } from '../../../apis/make-api-call';
import { openCalendly } from '../../../config/calendly';
import { trackCheckout } from '../../../core/tracking/track';
import { clearPendingOffer } from '../../../core/auth/planSelection';
import { PageJsWrapper } from '../style';
import './onboarding.css';

// Steps that show the "Book a Demo" escape hatch: marketplace, seller connect,
// ads connect and profile selection — the four points where a stuck user is
// most likely to need a human. Opened in a new tab: the onboarding guard in
// PageIndex would bounce an in-app navigation straight back here.
const DEMO_BUTTON_LAST_STEP = 4;

const STEP_META = [
  {
    title: 'Select Your Marketplace',
    desc: 'Choose the Amazon marketplace where you sell. This same marketplace will be used for both your Seller and Advertising accounts.',
  },
  {
    title: 'Connect Seller Account',
    desc: 'Connect your Amazon Seller Central account to enable product sync, inventory tracking, and sales reporting.',
  },
  {
    title: 'Connect Advertising Account',
    desc: 'Connect your Amazon Advertising account to enable campaign management, bid optimization, and performance analytics.',
  },
  {
    title: 'Select Ad Profile',
    desc: 'Choose the advertising profile for your marketplace. Only one profile per marketplace is allowed.',
  },
  {
    title: 'Choose Your Plan',
    // No trial length here — it depends on the admin card-collection mode, and
    // BillingStep quotes the effective one from the API.
    desc: 'Every plan includes a free trial and the complete platform, they differ only in how many Amazon marketplaces you can connect.',
  },
  {
    title: "You're All Set!",
    desc: 'Your accounts are connected. BidBison will start syncing your data, the first sync typically takes a few hours.',
  },
];

const LAST_STEP = STEP_META.length; // 6

/** Named because the Stripe return path has to land here. */
const BILLING_STEP = 5;

/**
 * Autopilot used to be step 5 of 7. It is now offered after the first data arrives (the
 * "your data has arrived" email links to the Autopilot setup dialog), so the wizard has 6
 * steps. A seller part-way through when that shipped still has an old step number saved;
 * without this, someone on the old billing step (6) would land on "You're All Set!" and skip
 * choosing a plan. The marker is written with every save, so the remap happens once.
 */
const STEP_LAYOUT_KEY = 'onboarding_step_layout';
const STEP_LAYOUT = '6-steps';

function readSavedStep(): number {
  const raw = parseInt(localStorage.getItem('onboarding_current_step') || '0') || 0;
  if (localStorage.getItem(STEP_LAYOUT_KEY) !== STEP_LAYOUT && raw >= 6) return Math.min(raw - 1, LAST_STEP);
  return Math.min(raw, LAST_STEP);
}

const clearOnboardingKeys = () => {
  [
    'onboarding_current_step',
    'onboarding_marketplace',
    'onboarding_marketplace_name',
    'onboarding_sp_connected',
    'onboarding_ads_connected',
    'onboarding_profiles',
    STEP_LAYOUT_KEY,
  ].forEach((k) => localStorage.removeItem(k));
  // Clear the guard cache so PageIndex re-validates on next navigation
  sessionStorage.removeItem('onboarding_credentials_ok');
  sessionStorage.removeItem('onboarding_oauth_in_progress');
};

export default function OnboardingUser() {
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [statusChecked, setStatusChecked] = useState(false);
  const [cred, setCred] = useState<any>(null);
  const [finalizing, setFinalizing] = useState(false);

  const [marketplace, setMarketplace] = useState<{ id: string; name: string } | null>(() => {
    const id = localStorage.getItem('onboarding_marketplace');
    const name = localStorage.getItem('onboarding_marketplace_name');
    return id && name ? { id, name } : null;
  });

  // Determine correct step on mount: check return-from-OAuth flags, then DB status
  useEffect(() => {
    const init = async () => {
      // Returning from Stripe Checkout — Checkout is a full page navigation, so
      // the wizard remounts here. Land back on the billing step with the fresh
      // subscription state rather than restarting the flow.
      //
      // The param is stripped immediately: leaving it in the URL would drag the
      // user back to the billing step on every subsequent reload, including from
      // the "You're All Set!" step they had already advanced to.
      //
      // BILLING_STEP, not a literal: the step count has changed before, and a
      // hardcoded number here would send a returning payer to the wrong step.
      const returnParams = new URLSearchParams(window.location.search);
      if (returnParams.get('billing') === 'done') {
        window.history.replaceState({}, '', window.location.pathname);
        // Same verified conversion the /subscription/checkout-success page reports.
        const sessionId = returnParams.get('session_id');
        if (sessionId) {
          (MakeApiCall(`subscription/checkout-success?session_id=${encodeURIComponent(sessionId)}`, 'get', null, true) as Promise<any>)
            .then((res) => {
              if (res?.status && res?.data?.data?.verified) {
                // A link offer has done its job once a checkout is confirmed.
                clearPendingOffer();
                trackCheckout(sessionId, res.data.data);
              }
            })
            .catch(() => { /* tracking only — never blocks the wizard */ });
        }
        localStorage.setItem('onboarding_current_step', String(BILLING_STEP));
        localStorage.setItem(STEP_LAYOUT_KEY, STEP_LAYOUT);
        setStep(BILLING_STEP);
        setStatusChecked(true);
        return;
      }
      // Past the connection steps already — don't drag the user back to step 4
      // on a reload just because the ads-connected flag is still set.
      const savedStep = readSavedStep();
      if (savedStep >= 5) {
        setStep(savedStep);
        setStatusChecked(true);
        return;
      }
      if (localStorage.getItem('onboarding_ads_connected')) {
        setStep(4);
        setStatusChecked(true);
        return;
      }
      if (localStorage.getItem('onboarding_sp_connected')) {
        setStep(3);
        setStatusChecked(true);
        return;
      }
      try {
        const res = await MakeApiCall('onboarding/status', 'get', null, true) as any;
        const backendOk = res?.status === true && res?.data?.status === true;
        if (backendOk) {
          const spConnected = res?.data?.data?.spConnected;
          if (spConnected) {
            // Login clears localStorage, taking the chosen marketplace with it.
            // Restore it from the SP-API credential: the Ads step and the
            // profile filter both need it, and with it empty no ad profile ever
            // matches — "Reconnect Advertising" then loops back here forever,
            // and the wizard has no Back button to re-pick it.
            const spMarketplace = res?.data?.data?.spMarketplace;
            if (spMarketplace?.id) {
              setMarketplace({ id: spMarketplace.id, name: spMarketplace.name });
              localStorage.setItem('onboarding_marketplace', spMarketplace.id);
              localStorage.setItem('onboarding_marketplace_name', spMarketplace.name);
            }
            setStep(3);
          } else {
            setStep(readSavedStep() || 1);
          }
        } else {
          setStep(readSavedStep() || 1);
        }
      } catch {
        setStep(readSavedStep() || 1);
      }
      setStatusChecked(true);
    };
    init();
  }, []);

  // Fetch OAuth app config (needed by SellerStep & AdsStep)
  useEffect(() => {
    (MakeApiCall('user-credentials?credential_type=SP-API', 'get', null, true) as Promise<any>).then((res) => {
      if (res?.status) {
        setCred((res?.data as any)?.app_config ?? null);
      }
    });
  }, []);

  const saveStep = (s: number) => {
    setStep(s);
    localStorage.setItem('onboarding_current_step', String(s));
    localStorage.setItem(STEP_LAYOUT_KEY, STEP_LAYOUT);
  };

  const handleMarketplaceSelect = (id: string, name: string) => {
    setMarketplace({ id, name });
    localStorage.setItem('onboarding_marketplace', id);
    localStorage.setItem('onboarding_marketplace_name', name);
  };

  // Confirms both accounts are visible in the DB before leaving onboarding.
  // Retries a few times to absorb any write-propagation lag so the dashboard
  // guard never bounces the user straight back to onboarding.
  const verifyConnected = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = (await MakeApiCall('onboarding/status', 'get', null, true)) as any;
        const ok = res?.status === true && res?.data?.status === true;
        if (ok && res?.data?.data?.spConnected && res?.data?.data?.adsConnected) return true;
      } catch {
        /* transient — retry below */
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return false;
  };

  const handleGoToDashboard = async () => {
    setFinalizing(true);
    // Wait until the backend confirms the connection (or retries are exhausted).
    await verifyConnected();
    clearOnboardingKeys();
    // Reaching this step means the user completed every connection, so prime the
    // guard cache to guarantee a clean hand-off to the dashboard with no bounce.
    sessionStorage.setItem('onboarding_credentials_ok', '1');
    navigate('/dashboard');
  };

  // Whether the "Continue" button is enabled for each step
  const canContinue = (() => {
    if (step === 1) return !!marketplace;
    if (step === 2) return !!localStorage.getItem('onboarding_sp_connected');
    if (step === 3) return !!localStorage.getItem('onboarding_ads_connected');
    return true;
  })();

  const meta = STEP_META[step - 1];

  if (finalizing) {
    return (
      <div className="onboarding-overlay">
        <PageJsWrapper $fullScreen style={{ flexDirection: 'column', gap: 8 }}>
          <svg viewBox="0 0 680 160" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Bid Bison">
            <text x="50%" y="50%" dy=".35em" textAnchor="middle">
              Bid Bison
            </text>
          </svg>
          <span
            style={{
              color: 'var(--color-text-muted)',
              fontSize: 14,
              textAlign: 'center',
            }}
          >
            Finalizing your setup and fetching your account details…
          </span>
        </PageJsWrapper>
      </div>
    );
  }

  if (!statusChecked) {
    return (
      <div className="onboarding-overlay">
        <div
          className="onboarding-card"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 320 }}
        >
          <span className="spinner-border spinner-border-sm me-3" />
          <span style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>Loading your account status…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="onboarding-overlay">
      <div className="onboarding-card">
        {/* ── Header ── */}
        <div className="onb-header">
          <span className="onb-eyebrow">Getting Started</span>
          <h1 className="onb-title">Connect Your Amazon Accounts</h1>
          <p className="onb-tagline">
            Complete the setup below to start optimizing your campaigns with BidBison.
          </p>
          {step <= DEMO_BUTTON_LAST_STEP && (
            <div className="onb-header-actions">
              {step <= 1 && (
                <button
                  type="button"
                  className="onb-explore-link"
                  onClick={() => navigate('/sample-preview')}
                >
                  Not ready to connect? Explore with sample data &#8594;
                </button>
              )}
              <button type="button" className="onb-demo-btn" onClick={openCalendly}>
                <i className="ki-outline ki-calendar" />
                Book a Demo
              </button>
            </div>
          )}
        </div>

        {/* ── Stepper ── */}
        <ProgressStepper current={step} />

        {/* ── Step content ── */}
        <div className="onb-content">
          <div className="onb-step-header">
            <h2 className="onb-step-title">{meta.title}</h2>
            <p className="onb-step-desc">{meta.desc}</p>
          </div>

          {step === 1 && (
            <MarketplaceStep
              selectedId={marketplace?.id ?? null}
              onSelect={handleMarketplaceSelect}
            />
          )}
          {step === 2 && (
            <SellerStep
              cred={cred}
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              connected={!!localStorage.getItem('onboarding_sp_connected')}
            />
          )}
          {step === 3 && (
            <AdsStep
              cred={cred}
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              connected={!!localStorage.getItem('onboarding_ads_connected')}
            />
          )}
          {step === 4 && (
            <ProfilesStep
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              onComplete={() => saveStep(BILLING_STEP)}
            />
          )}
          {step === BILLING_STEP && <BillingStep onContinue={() => saveStep(LAST_STEP)} />}
          {step === LAST_STEP && (
            <CompleteStep marketplaceName={marketplace?.name ?? ''} marketplaceId={marketplace?.id ?? ''} />
          )}
        </div>

        {/* ── Footer — hidden on the steps that manage their own buttons ──
            ProfilesStep needs a save action, and BillingStep's Continue is only
            offered when a trial is already running, so a generic one would let
            the user skip into a lockout. */}
        {/* Onboarding is forward-only: no Back button so users can't revisit
            completed steps and re-trigger account connections. */}
        {step !== 4 && step !== BILLING_STEP && (
          <div className="onb-footer">
            <div />
            <div className="onb-footer-right">
              {step < LAST_STEP && (
                <span className="onb-step-counter">Step {step} of {LAST_STEP}</span>
              )}
              {step === LAST_STEP ? (
                <Button
                  type="primary"
                  size="large"
                  onClick={handleGoToDashboard}
                  loading={finalizing}
                  disabled={finalizing}
                >
                  Go to Dashboard <i className="ki-outline ki-arrow-right ms-2" />
                </Button>
              ) : (
                <Button
                  type="primary"
                  size="large"
                  disabled={!canContinue}
                  onClick={() => saveStep(step + 1)}
                >
                  Continue <i className="ki-outline ki-arrow-right ms-2" />
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

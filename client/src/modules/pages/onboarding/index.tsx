import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from 'antd';
import ProgressStepper from './components/ProgressStepper';
import MarketplaceStep from './steps/MarketplaceStep';
import PermissionsStep from './steps/PermissionsStep';
import SellerStep from './steps/SellerStep';
import AdsStep from './steps/AdsStep';
import ProfilesStep from './steps/ProfilesStep';
import CompleteStep from './steps/CompleteStep';
import { MakeApiCall } from '../../../apis/make-api-call';
import { PageJsWrapper } from '../style';
import './onboarding.css';

const STEP_META = [
  {
    title: 'Select Your Marketplace',
    desc: 'Choose the Amazon marketplace where you sell. This same marketplace will be used for both your Seller and Advertising accounts.',
  },
  {
    title: 'Required Permissions',
    desc: 'BidBison needs the following permissions to optimize your campaigns and sync your data. Please review and acknowledge each item.',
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
    title: "You're All Set!",
    desc: 'Your accounts are connected. BidBison will start syncing your data — the first sync typically takes a few hours.',
  },
];

const DEFAULT_PERMS = { products: true, orders: true, advertising: true, reports: true };

const clearOnboardingKeys = () => {
  [
    'onboarding_current_step',
    'onboarding_marketplace',
    'onboarding_marketplace_name',
    'onboarding_sp_connected',
    'onboarding_ads_connected',
    'onboarding_profiles',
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

  const [permissions, setPermissions] = useState(DEFAULT_PERMS);

  // Determine correct step on mount: check return-from-OAuth flags, then DB status
  useEffect(() => {
    const init = async () => {
      if (localStorage.getItem('onboarding_ads_connected')) {
        setStep(5);
        setStatusChecked(true);
        return;
      }
      if (localStorage.getItem('onboarding_sp_connected')) {
        setStep(4);
        setStatusChecked(true);
        return;
      }
      try {
        const res = await MakeApiCall('onboarding/status', 'get', null, true) as any;
        const backendOk = res?.status === true && res?.data?.status === true;
        if (backendOk) {
          const spConnected = res?.data?.data?.spConnected;
          if (spConnected) {
            setStep(4);
          } else {
            setStep(parseInt(localStorage.getItem('onboarding_current_step') || '1'));
          }
        } else {
          setStep(parseInt(localStorage.getItem('onboarding_current_step') || '1'));
        }
      } catch {
        setStep(parseInt(localStorage.getItem('onboarding_current_step') || '1'));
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

  const allPermsChecked = Object.values(permissions).every(Boolean);

  // Whether the "Continue" button is enabled for each step
  const canContinue = (() => {
    if (step === 1) return !!marketplace;
    if (step === 2) return allPermsChecked;
    if (step === 3) return !!localStorage.getItem('onboarding_sp_connected');
    if (step === 4) return !!localStorage.getItem('onboarding_ads_connected');
    return true;
  })();

  const meta = STEP_META[step - 1];

  if (finalizing) {
    return (
      <div className="onboarding-overlay">
        <PageJsWrapper style={{ height: '100%', width: '100%' }}>
          <div
            style={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
            }}
          >
            <svg style={{ maxHeight: 220 }}>
              <text
                x="50%"
                y="50%"
                dy=".35em"
                textAnchor="middle"
                style={{
                  fontSize: window.innerWidth >= 992 ? '90px' : '60px',
                  fontWeight: 800,
                }}
              >
                Bid Bison
              </text>
            </svg>
            <span style={{ color: 'var(--color-text-muted)', fontSize: 14 }}>
              Finalizing your setup and fetching your account details…
            </span>
          </div>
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
          {step <= 2 && (
            <button
              type="button"
              className="onb-explore-link"
              onClick={() => navigate('/sample-preview')}
            >
              Not ready to connect? Explore with sample data &#8594;
            </button>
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
            <PermissionsStep
              checked={permissions}
              onChange={(key, val) => setPermissions((p) => ({ ...p, [key]: val }))}
            />
          )}
          {step === 3 && (
            <SellerStep
              cred={cred}
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              connected={!!localStorage.getItem('onboarding_sp_connected')}
            />
          )}
          {step === 4 && (
            <AdsStep
              cred={cred}
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              connected={!!localStorage.getItem('onboarding_ads_connected')}
            />
          )}
          {step === 5 && (
            <ProfilesStep
              marketplaceId={marketplace?.id ?? ''}
              marketplaceName={marketplace?.name ?? ''}
              onComplete={() => saveStep(6)}
            />
          )}
          {step === 6 && (
            <CompleteStep marketplaceName={marketplace?.name ?? ''} marketplaceId={marketplace?.id ?? ''} />
          )}
        </div>

        {/* ── Footer — hidden on step 5 (ProfilesStep manages its own buttons) ── */}
        {/* Onboarding is forward-only: no Back button so users can't revisit
            completed steps and re-trigger account connections. */}
        {step !== 5 && (
          <div className="onb-footer">
            <div />
            <div className="onb-footer-right">
              {step < 6 && (
                <span className="onb-step-counter">Step {step} of 6</span>
              )}
              {step === 6 ? (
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

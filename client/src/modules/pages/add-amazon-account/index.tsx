import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Input, message } from 'antd';
import { MakeApiCall } from '../../../apis/make-api-call';
import MarketplaceStep from '../onboarding/steps/MarketplaceStep';
import SellerStep from '../onboarding/steps/SellerStep';
import AdsStep from '../onboarding/steps/AdsStep';
import { PageJsWrapper } from '../style';
// The step components (marketplace cards, Connect boxes) are styled here. Pages are lazy loaded,
// so without this import the page was unstyled unless the onboarding page had been opened first.
import '../onboarding/onboarding.css';
import {
  ADD_ACCOUNT_ERROR_KEY,
  clearAddAccountState,
  readAddAccountProfiles,
  readReconnect,
} from './add-account-state';

const STEPS = ['Choose Marketplace', 'Connect Seller', 'Connect Ads', 'Select Profile'];

export default function AddAmazonAccount() {
  const navigate = useNavigate();

  // Set when Settings sent the seller here to re-authorise ONE existing connection
  // (Seller or Ads of one marketplace) rather than to add a new account.
  const [reconnect] = useState(readReconnect);
  const firstStep = reconnect ? (reconnect.kind === 'SP-API' ? 1 : 2) : 0;

  const [step, setStep] = useState(() =>
    Math.max(firstStep, Number(localStorage.getItem('add_account_current_step') || '0')),
  );
  // A refusal the OAuth callback sent back (e.g. a different Amazon account), shown until dismissed.
  const [flowError, setFlowError] = useState<string | null>(null);

  const [marketplaceId, setMarketplaceId] = useState(
    () => localStorage.getItem('add_account_marketplace') || ''
  );
  const [marketplaceName, setMarketplaceName] = useState(
    () => localStorage.getItem('add_account_marketplace_name') || ''
  );

  const [loadingInit, setLoadingInit] = useState(true);
  const [cred, setCred] = useState<any>(null);
  const [existingSpIds, setExistingSpIds] = useState<string[]>([]);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState('');
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');

  // Re-read from localStorage after async init so the values are fresh
  // even if localStorage was written just before the OAuth navigate().
  const [spConnected, setSpConnected] = useState(() => !!localStorage.getItem('add_account_sp_connected'));
  const [adsConnected, setAdsConnected] = useState(() => !!localStorage.getItem('add_account_ads_connected'));

  // Subscription tiers are priced on marketplace count. The backend rejects an
  // over-cap connection outright (403 MARKETPLACE_LIMIT_REACHED); showing the
  // allowance here just saves the user a pointless OAuth round trip.
  const [allowance, setAllowance] = useState<{ limit: number; used: number } | null>(null);

  useEffect(() => {
    (MakeApiCall('subscription/capabilities', 'get', null, true) as Promise<any>)
      .then((res) => {
        const caps = (res as any)?.data?.data ?? (res as any)?.data;
        if (res?.status && caps?.limits) {
          setAllowance({
            limit: caps.limits.max_marketplaces,
            used: caps.usage?.marketplaces_used ?? 0,
          });
        }
      })
      .catch(() => {
        /* best-effort — the backend is the real gate */
      });
  }, []);

  // A reconnect re-authorises a marketplace already counted, so the plan limit never blocks it.
  const atMarketplaceCap =
    !reconnect && allowance != null && allowance.limit !== -1 && allowance.used >= allowance.limit;

  useEffect(() => {
    // Reaching this page means no Amazon redirect is under way any more: a flag left by a seller
    // who went to Amazon and came back without finishing must not steer a later callback here.
    sessionStorage.removeItem('add_account_oauth_in_progress');
    const err = sessionStorage.getItem(ADD_ACCOUNT_ERROR_KEY);
    if (err) {
      sessionStorage.removeItem(ADD_ACCOUNT_ERROR_KEY);
      setFlowError(err);
    }
  }, []);

  // Load app config and existing SP marketplaces to exclude before showing the flow
  useEffect(() => {
    // Re-read connection flags and move the step up to what the OAuth callbacks finished,
    // so a seller who pressed back mid-flow and returned is never asked again for a done step.
    const syncFlags = () => {
      const sp = !!localStorage.getItem('add_account_sp_connected');
      const ads = !!localStorage.getItem('add_account_ads_connected');
      setSpConnected(sp);
      setAdsConnected(ads);
      setStep((prev) => {
        let next = prev;
        if (ads && next < 2) next = 2;
        else if (sp && next < 1) next = 1;
        // A reconnect has nothing to do between signing in and choosing its profile.
        if (reconnect && ads && next === 2) next = 3;
        if (next !== prev) localStorage.setItem('add_account_current_step', String(next));
        return next;
      });
      setLoadingInit(false);
    };
    (MakeApiCall('user-credentials?credential_type=SP-API', 'get', null, true) as Promise<any>)
      .then((res) => {
        if (res?.status) {
          const data = res?.data as any;
          setCred(data?.app_config ?? {});
          const ids: string[] = (data?.list ?? [])
            .map((r: any) => r.marketplace_id)
            .filter(Boolean);
          setExistingSpIds(ids);
        }
      })
      .catch(() => { /* the steps say so themselves when the app config is missing */ })
      .finally(syncFlags);
  }, []);

  const finish = (text: string) => {
    message.success(text);
    clearAddAccountState();
    sessionStorage.setItem('onboarding_credentials_ok', '1');
    navigate('/setting?tab=accounts');
  };

  // A Seller reconnect is complete as soon as the callback saved the new tokens.
  useEffect(() => {
    if (!loadingInit && reconnect?.kind === 'SP-API' && spConnected) {
      finish(`Seller account for ${reconnect.marketplace_name} reconnected.`);
    }
  }, [loadingInit, spConnected]);

  // Profiles of this marketplace from the Ads callback; on a reconnect only the profile that
  // was connected before, chosen for the seller.
  const loadProfiles = () => {
    const mktId = marketplaceId || localStorage.getItem('add_account_marketplace') || '';
    const filtered = readAddAccountProfiles().filter(
      (p) => p?.accountInfo?.marketplaceStringId === mktId &&
        (!reconnect?.profile_id || String(p?.profileId) === reconnect.profile_id),
    );
    setProfiles(filtered);
    if (filtered.length === 1) setSelectedProfileId(filtered[0].profileId);
  };

  // Back to the Ads step to sign in again (wrong Amazon login, or no profile found).
  const retryAds = () => {
    ['add_account_ads_connected', 'add_account_profiles'].forEach((k) => localStorage.removeItem(k));
    localStorage.setItem('add_account_current_step', '2');
    setAdsConnected(false);
    setProfiles([]);
    setSelectedProfileId('');
    setStep(2);
  };

  // Load profiles when at step 3 (handles page refresh mid-flow)
  useEffect(() => {
    if (step === 3 && profiles.length === 0) loadProfiles();
  }, [step]);

  const visibleProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p: any) => {
      const fields = [
        p.accountInfo?.name,
        String(p.profileId ?? ''),
        p.countryCode,
        p.accountInfo?.type,
        p.accountInfo?.marketplaceStringId,
      ];
      return fields.some((f) => String(f ?? '').toLowerCase().includes(q));
    });
  }, [profiles, search]);

  const handleSelectMarketplace = (id: string, name: string) => {
    setMarketplaceId(id);
    setMarketplaceName(name);
  };

  const handleNext = () => {
    if (step === 0) {
      if (!marketplaceId) { message.error('Please select a marketplace'); return; }
      localStorage.setItem('add_account_marketplace', marketplaceId);
      localStorage.setItem('add_account_marketplace_name', marketplaceName);
      localStorage.setItem('add_account_current_step', '1');
      setStep(1);
      return;
    }
    if (step === 1) {
      localStorage.setItem('add_account_current_step', '2');
      setStep(2);
      return;
    }
    if (step === 2) {
      loadProfiles();
      localStorage.setItem('add_account_current_step', '3');
      setStep(3);
    }
  };

  const handleSaveProfile = async () => {
    if (!selectedProfileId) { message.error('Please select a profile'); return; }
    setSaving(true);
    try {
      const res: any = await MakeApiCall(
        'user-credential/save-ad-profile',
        'post',
        { ad_profile_ids: [selectedProfileId] },
        true
      );
      if (res?.status) {
        finish(reconnect
          ? `Ads account for ${reconnect.marketplace_name} reconnected.`
          : 'Amazon account connected successfully!');
      } else {
        message.error(res?.message || 'Failed to save profile');
      }
    } catch {
      message.error('Failed to save profile. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    clearAddAccountState();
    navigate('/setting?tab=accounts');
  };

  if (loadingInit) {
    return (
      // Sits inside the app shell, so it centres in the space below the header
      // rather than taking the viewport.
      <PageJsWrapper style={{ minHeight: 'calc(100vh - 200px)' }}>
        <svg viewBox="0 0 680 160" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Bid Bison">
          <text x="50%" y="50%" dy=".35em" textAnchor="middle">
            Bid Bison
          </text>
        </svg>
      </PageJsWrapper>
    );
  }

  if (atMarketplaceCap) {
    return (
      <div style={{ maxWidth: 560, margin: '0 auto', padding: '48px 16px', textAlign: 'center' }}>
        <div
          className="d-inline-flex align-items-center justify-content-center rounded-circle mb-4"
          style={{ width: 72, height: 72, background: 'rgba(232,160,32,0.14)' }}
        >
          <i className="fas fa-store" style={{ fontSize: '1.75rem', color: '#E8A020' }} />
        </div>
        <h3 className="fw-bold mb-3">Marketplace limit reached</h3>
        <p className="fs-5 mb-2" style={{ color: '#444' }}>
          Your plan includes {allowance?.limit} marketplace
          {allowance?.limit === 1 ? '' : 's'}, and {allowance?.used} {allowance?.used === 1 ? 'is' : 'are'} already
          connected.
        </p>
        <p className="mb-5" style={{ color: '#777', fontSize: '0.95rem' }}>
          Upgrade to connect another Amazon marketplace. Everything already
          connected keeps running as normal.
        </p>
        <div className="d-flex flex-column flex-sm-row gap-3 justify-content-center">
          <Button type="primary" size="large" onClick={() => navigate('/subscription-plan')}>
            Upgrade plan
          </Button>
          <Button size="large" onClick={() => navigate('/setting?tab=accounts')}>
            Back to accounts
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 740, margin: '0 auto', padding: '32px 16px' }}>
      {flowError && (
        <Alert type="error" showIcon closable className="mb-4" message={flowError} onClose={() => setFlowError(null)} />
      )}

      {reconnect && (
        <Alert
          type="info"
          showIcon
          className="mb-6"
          message={`Reconnect the ${reconnect.kind === 'SP-API' ? 'Seller' : 'Advertising'} account for ${reconnect.marketplace_name}`}
          description={
            'Sign in to Amazon with the same account as before' +
            (reconnect.account_name && reconnect.account_name !== '-' ? ` (${reconnect.account_name})` : '') +
            '. A different Amazon account is refused and nothing is changed. Your settings, rules and history stay as they are.'
          }
        />
      )}

      {!reconnect && allowance != null && allowance.limit !== -1 && (
        <div
          className="alert alert-light d-flex align-items-center gap-2 mb-4"
          style={{ fontSize: 13 }}
          role="status"
        >
          <i className="fas fa-store" />
          <span>
            {allowance.used} of {allowance.limit} marketplace
            {allowance.limit === 1 ? '' : 's'} used on your current plan.
          </span>
        </div>
      )}

      {/* Step indicator (a reconnect is one step, so none) */}
      {!reconnect && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 36 }}>
        {STEPS.map((label, i) => (
          <React.Fragment key={i}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 120 }}>
              <div
                style={{
                  width: 36, height: 36, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: i < step ? '#12B76A' : i === step ? '#FF9900' : '#E4E6EF',
                  color: i <= step ? (i < step ? '#fff' : '#000') : '#9aa1b9',
                  fontWeight: 700, fontSize: 15,
                  border: i === step ? '2px solid #FF9900' : '2px solid transparent',
                  transition: 'all 0.2s',
                  flexShrink: 0,
                }}
              >
                {i < step
                  ? <i className="ki-outline ki-check" style={{ fontSize: 16, color: '#fff' }} />
                  : i + 1}
              </div>
              <span style={{
                fontSize: 12, marginTop: 6, textAlign: 'center', whiteSpace: 'nowrap',
                color: i === step ? '#FF9900' : i < step ? '#12B76A' : '#9aa1b9',
                fontWeight: i === step ? 600 : 400,
              }}>
                {label}
              </span>
            </div>
            {i < STEPS.length - 1 && (
              <div style={{
                flex: 1, height: 2,
                background: i < step ? '#12B76A' : '#E4E6EF',
                margin: '0 4px', marginBottom: 22,
                transition: 'background 0.2s',
              }} />
            )}
          </React.Fragment>
        ))}
      </div>}

      <div className="card">
        <div className="card-body p-8">
          {/* Step 0: Choose Marketplace */}
          {step === 0 && (
            <>
              <h4 className="fw-bold mb-2">Choose Marketplace</h4>
              <p className="text-muted fs-6 mb-6">
                Select the Amazon marketplace you want to add. Marketplaces already connected to your account are not shown.
              </p>
              <MarketplaceStep
                selectedId={marketplaceId || null}
                onSelect={handleSelectMarketplace}
                excludeIds={existingSpIds}
              />
              <div className="d-flex justify-content-between mt-8">
                <Button onClick={handleCancel}>Cancel</Button>
                <Button
                  disabled={!marketplaceId}
                  onClick={handleNext}
                  style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
                >
                  Continue
                </Button>
              </div>
            </>
          )}

          {/* Step 1: Connect Seller */}
          {step === 1 && (
            <>
              <h4 className="fw-bold mb-2">Connect Seller Account</h4>
              <p className="text-muted fs-6 mb-6">
                Connect your Amazon Seller Central account for <strong>{marketplaceName}</strong>.
              </p>
              {(cred !== null || spConnected) && (
                <SellerStep
                  cred={cred ?? {}}
                  marketplaceId={marketplaceId}
                  marketplaceName={marketplaceName}
                  connected={spConnected}
                  storagePrefix="add_account"
                />
              )}
              <div className="d-flex justify-content-between mt-8">
                <Button onClick={handleCancel}>Cancel</Button>
                {spConnected && !reconnect && (
                  <Button
                    onClick={handleNext}
                    style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
                  >
                    Continue
                  </Button>
                )}
              </div>
            </>
          )}

          {/* Step 2: Connect Ads */}
          {step === 2 && (
            <>
              <h4 className="fw-bold mb-2">Connect Advertising Account</h4>
              <p className="text-muted fs-6 mb-6">
                Connect your Amazon Advertising account for <strong>{marketplaceName}</strong>.
              </p>
              {(cred !== null || adsConnected) && (
                <AdsStep
                  cred={cred ?? {}}
                  marketplaceId={marketplaceId}
                  marketplaceName={marketplaceName}
                  connected={adsConnected}
                  storagePrefix="add_account"
                />
              )}
              <div className="d-flex justify-content-between mt-8">
                <Button onClick={handleCancel}>Cancel</Button>
                {adsConnected && (
                  <Button
                    onClick={handleNext}
                    style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
                  >
                    Continue
                  </Button>
                )}
              </div>
            </>
          )}

          {/* Step 3: Select Profile */}
          {step === 3 && (
            <>
              <h4 className="fw-bold mb-2">Select Advertising Profile</h4>
              <p className="text-muted fs-6 mb-6">
                Choose the advertising profile for <strong>{marketplaceName}</strong>.
              </p>

              {profiles.length === 0 ? (
                <div className="text-center py-8 text-muted fs-6">
                  {reconnect?.profile_id
                    ? `The Amazon login you used cannot see the advertising profile connected before` +
                      `${reconnect.account_name && reconnect.account_name !== '-' ? ` (${reconnect.account_name}, ` : ' ('}` +
                      `profile ${reconnect.profile_id}). Sign in with the Amazon account that owns it.`
                    : `No advertising profiles found for ${marketplaceName}. Sign in again with the Amazon account that runs its ads.`}
                  <div className="mt-4">
                    <Button onClick={retryAds}>Sign in again</Button>
                  </div>
                </div>
              ) : (
                <>
                  <Input
                    allowClear
                    size="large"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by profile name, ID, country, or type…"
                    prefix={<i className="ki-outline ki-magnifier" style={{ fontSize: 16, opacity: 0.6 }} />}
                    style={{ marginBottom: 12 }}
                  />
                  <div style={{ maxHeight: 320, overflowY: 'auto', paddingRight: 4 }}>
                    {visibleProfiles.length === 0 ? (
                      <div className="text-center py-6 text-muted fs-6">
                        No profiles match "{search}".
                      </div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        {visibleProfiles.map((p: any) => {
                          const isSelected = selectedProfileId === p.profileId;
                          return (
                            <div
                              key={p.profileId}
                              onClick={() => setSelectedProfileId(p.profileId)}
                              style={{
                                display: 'flex', alignItems: 'center', padding: '14px 16px',
                                borderRadius: 8, cursor: 'pointer',
                                border: `2px solid ${isSelected ? '#FF9900' : 'var(--bs-border-color)'}`,
                                background: isSelected ? 'rgba(255,153,0,0.06)' : 'var(--bs-body-bg)',
                                transition: 'all 0.15s',
                              }}
                            >
                              <div style={{
                                width: 20, height: 20, borderRadius: '50%', flexShrink: 0,
                                border: `2px solid ${isSelected ? '#FF9900' : 'var(--bs-border-color)'}`,
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                marginRight: 14,
                              }}>
                                {isSelected && (
                                  <div style={{ width: 10, height: 10, borderRadius: '50%', background: '#FF9900' }} />
                                )}
                              </div>
                              <div>
                                <div style={{ fontWeight: 600, color: 'var(--bs-body-color)', fontSize: 14 }}>
                                  {p.accountInfo?.name || p.profileId}
                                </div>
                                <div style={{ color: 'var(--bs-secondary-color)', fontSize: 12, marginTop: 2 }}>
                                  {p.countryCode} · Profile ID: {p.profileId}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="d-flex justify-content-between mt-8">
                <Button onClick={handleCancel}>Cancel</Button>
                <Button
                  disabled={!selectedProfileId || saving}
                  loading={saving}
                  onClick={handleSaveProfile}
                  style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
                >
                  {reconnect ? 'Reconnect' : 'Connect Account'}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

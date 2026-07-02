import React, { useMemo, useState } from 'react';
import { Alert, Button, Input, message } from 'antd';
import { MakeApiCall } from '../../../../apis/make-api-call';
import { DisplayNotification } from '../../../../config';

const marketplaceNames: Record<string, string> = {
  A2Q3Y263D00KWC: 'Amazon.com.br',
  A2EUQ1WTGCTBG2: 'Amazon.ca',
  A1AM78C64UM0Y8: 'Amazon.com.mx',
  ATVPDKIKX0DER:  'Amazon.com',
  A2VIGQ35RCS4UG: 'Amazon.ae',
  A1PA6795UKMFR9: 'Amazon.de',
  A1RKKUPIHCS9HS: 'Amazon.es',
  A13V1IB3VIYZZH: 'Amazon.fr',
  A1F83G8C2ARO7P: 'Amazon.uk',
  A21TJRUUN4KGV:  'Amazon.in',
  APJ6JRA9NG5V4:  'Amazon.it',
  A1805IZSGTT6HS: 'Amazon.nl',
  A17E79C6D8DWNP: 'Amazon.sa',
  A33AVAJ2PDY3EV: 'Amazon.tr',
  A19VAU5U5O7RUS: 'Amazon.sg',
  A1VC38T7YXB528: 'Amazon.jp',
  AAHKV2X7AFYLW:  'Amazon.cn',
};

interface AdProfile {
  profileId?: string;
  countryCode?: string;
  accountInfo?: {
    name?: string;
    marketplaceStringId?: string;
    type?: string;
  };
}

interface Props {
  marketplaceId: string;
  marketplaceName: string;
  onComplete: () => void;
}

export default function ProfilesStep({ marketplaceId, marketplaceName, onComplete }: Props) {
  const rawProfiles: AdProfile[] = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem('onboarding_profiles') || '[]');
    } catch { return []; }
  }, []);

  // Only show advertising profiles for the SAME marketplace the seller connected.
  // A USA seller should see only USA ad profiles, not every profile on the account.
  const profiles = useMemo(
    () => rawProfiles.filter((p) => p.accountInfo?.marketplaceStringId === marketplaceId),
    [rawProfiles, marketplaceId]
  );

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    return profiles.find((p) => p.profileId)?.profileId ?? null;
  });
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');

  const visibleProfiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) => {
      const mktId = String(p.accountInfo?.marketplaceStringId ?? '');
      const fields = [
        p.accountInfo?.name,
        p.profileId,
        p.countryCode,
        p.accountInfo?.type,
        mktId,
        marketplaceNames[mktId],
      ];
      // Fields can be numbers (e.g. profileId) — coerce before matching so a
      // stray non-string value never throws (which surfaced as "something went wrong").
      return fields.some((f) => String(f ?? '').toLowerCase().includes(q));
    });
  }, [profiles, search]);

  const handleSave = async () => {
    if (!selectedId) {
      DisplayNotification('error', 'Error', 'Please select one advertising profile to continue.');
      return;
    }
    setSaving(true);
    message.destroy();
    message.loading('Saving profile...', 0);
    try {
      const res = await MakeApiCall(
        'user-credential/save-ad-profile',
        'post',
        { ad_profile_ids: [selectedId] },
        true,
      ) as any;
      message.destroy();
      if (res?.status) {
        sessionStorage.setItem('onboarding_credentials_ok', '1');
        onComplete();
      } else {
        DisplayNotification('error', 'Error', res?.message || 'Failed to save profile');
      }
    } catch {
      message.destroy();
      DisplayNotification('error', 'Error', 'Failed to save profile. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (profiles.length === 0) {
    return (
      <div>
        <div className="profile-empty">
          <i className="ki-outline ki-information-2" style={{ fontSize: 32, opacity: 0.35, display: 'block', marginBottom: 12 }} />
          No advertising profile was found for {marketplaceName || 'your marketplace'}.
          Make sure you authorized the advertising account for the same marketplace, then reconnect.
        </div>
        <div className="onb-footer" style={{ marginTop: 24 }}>
          <div />
          <div className="onb-footer-right">
            <Button
              type="primary"
              size="large"
              onClick={() => {
                // Not a step-back: the advertising connection produced no usable
                // profile for this marketplace, so restart the Ads connect step.
                localStorage.removeItem('onboarding_ads_connected');
                localStorage.removeItem('onboarding_profiles');
                window.location.reload();
              }}
            >
              Reconnect Advertising <i className="ki-outline ki-arrow-right ms-2" />
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <p style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 16 }}>
        Select one advertising profile for <strong>{marketplaceName || 'your marketplace'}</strong>.
        Only profiles for this marketplace are shown, and only one can be connected.
      </p>
      <Alert
        type="warning"
        showIcon
        message="Use the same Amazon account and marketplace you connected as your Seller account. Selecting a profile from a different account or marketplace will cause your Seller and Advertising data to mismatch."
        style={{ marginBottom: 16, fontSize: 13 }}
      />
      <Input
        allowClear
        size="large"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search by profile name, ID, country, or type…"
        prefix={<i className="ki-outline ki-magnifier" style={{ fontSize: 16, opacity: 0.6 }} />}
        style={{ marginBottom: 16, maxWidth: 420 }}
      />
      {visibleProfiles.length === 0 ? (
        <div className="profile-empty" style={{ padding: '24px 0' }}>
          <i className="ki-outline ki-magnifier" style={{ fontSize: 28, opacity: 0.35, display: 'block', marginBottom: 10 }} />
          No profiles match “{search}”.
        </div>
      ) : (
      <div className="profile-grid">
        {visibleProfiles.map((p) => {
          const id = p.profileId ?? '';
          const isSelected = selectedId === id;
          const mktId = p.accountInfo?.marketplaceStringId ?? '';
          return (
            <div
              key={id}
              className={`profile-card${isSelected ? ' selected' : ''}`}
              onClick={() => setSelectedId(id)}
              role="radio"
              aria-checked={isSelected}
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setSelectedId(id); }}
            >
              {isSelected && (
                <span className="profile-sel-check" aria-hidden="true">
                  <i className="ki-outline ki-check" />
                </span>
              )}
              <div className="profile-card-header">
                <div className="profile-name">{p.accountInfo?.name || 'Unknown Profile'}</div>
                {p.accountInfo?.type && (
                  <span className="profile-badge">{p.accountInfo.type}</span>
                )}
              </div>
              {mktId && (
                <div className="profile-row">
                  <img
                    src={`/assets/media/domainImage/${mktId}.png`}
                    alt=""
                    onError={(e) => { (e.target as HTMLImageElement).src = '/assets/media/domainImage/red-flag.png'; }}
                  />
                  <span>{marketplaceNames[mktId] ?? mktId}</span>
                </div>
              )}
              {p.countryCode && (
                <div className="profile-row">
                  <i className="ki-outline ki-geolocation" style={{ fontSize: 14 }} />
                  <span>{p.countryCode}</span>
                </div>
              )}
              {id && <div className="profile-id">ID: {id}</div>}
            </div>
          );
        })}
      </div>
      )}

      <div className="onb-footer" style={{ marginTop: 28 }}>
        <div>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            {selectedId ? '1 profile selected' : 'Select a profile to continue'}
          </span>
        </div>
        <div className="onb-footer-right">
          <Button
            type="primary"
            size="large"
            onClick={handleSave}
            loading={saving}
            disabled={!selectedId}
          >
            Save & Continue <i className="ki-outline ki-arrow-right ms-2" />
          </Button>
        </div>
      </div>
    </div>
  );
}

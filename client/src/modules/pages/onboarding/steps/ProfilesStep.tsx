import React, { useState } from 'react';
import { Button, message } from 'antd';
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
  marketplaceName: string;
  onComplete: () => void;
}

export default function ProfilesStep({ marketplaceName, onComplete }: Props) {
  const rawProfiles: AdProfile[] = (() => {
    try {
      return JSON.parse(localStorage.getItem('onboarding_profiles') || '[]');
    } catch { return []; }
  })();

  const [selected, setSelected] = useState<Set<string>>(() => {
    // Pre-select all by default
    const ids = new Set<string>();
    rawProfiles.forEach((p) => { if (p.profileId) ids.add(p.profileId); });
    return ids;
  });
  const [saving, setSaving] = useState(false);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    if (selected.size === 0) {
      // Skip profiles — just advance
      onComplete();
      return;
    }
    setSaving(true);
    message.destroy();
    message.loading('Saving profiles...', 0);
    try {
      const res = await MakeApiCall(
        'user-credential/save-ad-profile',
        'post',
        { ad_profile_ids: Array.from(selected) },
        true,
      ) as any;
      message.destroy();
      if (res?.status) {
        onComplete();
      } else {
        DisplayNotification('error', 'Error', res?.message || 'Failed to save profiles');
      }
    } catch {
      message.destroy();
      DisplayNotification('error', 'Error', 'Failed to save profiles. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  if (rawProfiles.length === 0) {
    return (
      <div>
        <div className="profile-empty">
          <i className="ki-outline ki-information-2" style={{ fontSize: 32, opacity: 0.35, display: 'block', marginBottom: 12 }} />
          No advertising profiles were found. You can connect additional profiles later from Settings.
        </div>
        <div className="onb-footer" style={{ marginTop: 24 }}>
          <div />
          <div className="onb-footer-right">
            <Button type="primary" size="large" onClick={onComplete}>
              Continue <i className="ki-outline ki-arrow-right ms-2" />
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="profile-grid">
        {rawProfiles.map((p) => {
          const id = p.profileId ?? '';
          const isSelected = selected.has(id);
          const mktId = p.accountInfo?.marketplaceStringId ?? '';
          return (
            <div
              key={id}
              className={`profile-card${isSelected ? ' selected' : ''}`}
              onClick={() => toggle(id)}
              role="checkbox"
              aria-checked={isSelected}
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggle(id); }}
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

      <div className="onb-footer" style={{ marginTop: 28 }}>
        <div>
          <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
            {selected.size} of {rawProfiles.length} profile{rawProfiles.length !== 1 ? 's' : ''} selected
          </span>
        </div>
        <div className="onb-footer-right">
          <Button size="large" onClick={onComplete} disabled={saving}>
            Skip
          </Button>
          <Button
            type="primary"
            size="large"
            onClick={handleSave}
            loading={saving}
            disabled={selected.size === 0}
          >
            Save & Continue <i className="ki-outline ki-arrow-right ms-2" />
          </Button>
        </div>
      </div>
    </div>
  );
}

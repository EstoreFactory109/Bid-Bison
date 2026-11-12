import React, { useState } from 'react';
import { Button } from 'antd';
import { DisplayNotification } from '../../../../config';
import { getUserData } from '../../../../core/auth/tokenStorage';
import TrustBadges from '../../../../component/trust-badges';

interface Props {
  cred: any;
  marketplaceId: string;
  marketplaceName: string;
  connected: boolean;
  storagePrefix?: string;
}

export default function AdsStep({ cred, marketplaceId, marketplaceName, connected, storagePrefix = 'onboarding' }: Props) {
  const [redirecting, setRedirecting] = useState(false);
  const handleConnect = () => {
    const clientId = cred?.advertising_client_id;
    const redirectUrl = cred?.advertising_return_url;
    if (!clientId || !redirectUrl) {
      DisplayNotification('error', 'Error', 'Advertising OAuth configuration is missing.');
      return;
    }
    const userData = (getUserData<Record<string, any>>() ?? {});
    const sellerName = userData?.name ?? '';
    const statePayload = { marketplace_id: marketplaceId, seller_name: sellerName, ts: Date.now() };
    const encodedState = btoa(unescape(encodeURIComponent(JSON.stringify(statePayload))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = new URL('https://www.amazon.com/ap/oa');
    url.searchParams.append('client_id', clientId);
    url.searchParams.append('redirect_uri', redirectUrl);
    url.searchParams.append('response_type', 'code');
    url.searchParams.append('scope', 'advertising::campaign_management');
    url.searchParams.append('state', encodedState);
    sessionStorage.setItem(`${storagePrefix}_oauth_in_progress`, 'ads');
    setRedirecting(true);
    window.location.href = url.toString();
  };

  return (
    <div>
      <div className={`oauth-card${connected ? ' connected' : ''}`}>
        <div
          className="oauth-icon-wrap"
          style={connected
            ? { background: 'rgba(18,183,106,0.08)', borderColor: 'rgba(18,183,106,0.3)' }
            : { background: '#FF9900', borderColor: '#FF9900' }}
        >
          {connected ? (
            <i className="ki-outline ki-check-circle" style={{ fontSize: 38, color: '#12B76A', lineHeight: 1 }} />
          ) : (
            <i className="fab fa-amazon" style={{ fontSize: 38, color: '#000', lineHeight: 1 }} />
          )}
        </div>
        <div className="oauth-info">
          <h4 className="oauth-title">Amazon Advertising</h4>
          <p className="oauth-desc">
            Connect your Advertising account for <strong>{marketplaceName}</strong> to manage campaigns, bid optimization, and performance analytics.
          </p>
          {connected ? (
            <span className="oauth-connected-badge">
              <i className="ki-outline ki-check-circle" /> Connected successfully
            </span>
          ) : (
            <>
              <TrustBadges />
              <Button
                size="large"
                style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
                onClick={handleConnect}
                disabled={!cred || redirecting}
                loading={redirecting}
              >
                <i className="fab fa-amazon me-2" style={{ color: '#000' }} />
                {redirecting ? 'Redirecting to Amazon…' : 'Connect Ads Account'}
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="oauth-note">
        <i className="ki-outline ki-information-2 oauth-note-icon" />
        <span>
          You'll be redirected to Amazon to authorize advertising access. After granting access, you'll be returned here to select your advertising profiles.
        </span>
      </div>
      <div
        className="oauth-note"
        style={{ background: 'rgba(255,153,0,0.08)', borderColor: 'rgba(255,153,0,0.35)', marginTop: 12 }}
      >
        <i className="ki-outline ki-shield-cross oauth-note-icon" style={{ color: '#B25E00' }} />
        <span>
          <strong>Important:</strong> Connect the Advertising account for the <strong>same {marketplaceName || 'marketplace'}</strong> and
          seller you connected in the previous step. Only <strong>one Seller and one Advertising account per marketplace</strong> can be linked.
        </span>
      </div>
    </div>
  );
}

import React, { useState } from 'react';
import { Button } from 'antd';
import { DisplayNotification } from '../../../../config';
import { getUserData } from '../../../../core/auth/tokenStorage';
import TrustBadges from '../../../../component/trust-badges';

const SELLER_CENTRAL_URLS: Record<string, string> = {
  A2Q3Y263D00KWC: 'https://sellercentral.amazon.com.br',
  A2EUQ1WTGCTBG2: 'https://sellercentral.amazon.ca',
  A1AM78C64UM0Y8: 'https://sellercentral.amazon.com.mx',
  ATVPDKIKX0DER:  'https://sellercentral.amazon.com',
  A2VIGQ35RCS4UG: 'https://sellercentral.amazon.ae',
  A1PA6795UKMFR9: 'https://sellercentral-europe.amazon.com',
  A1RKKUPIHCS9HS: 'https://sellercentral-europe.amazon.com',
  A13V1IB3VIYZZH: 'https://sellercentral-europe.amazon.com',
  A1F83G8C2ARO7P: 'https://sellercentral-europe.amazon.com',
  A21TJRUUN4KGV:  'https://sellercentral.amazon.in',
  APJ6JRA9NG5V4:  'https://sellercentral-europe.amazon.com',
  A1805IZSGTT6HS: 'https://sellercentral.amazon.nl',
  A17E79C6D8DWNP: 'https://sellercentral.amazon.com.sa',
  A33AVAJ2PDY3EV: 'https://sellercentral.amazon.com.tr',
  A19VAU5U5O7RUS: 'https://sellercentral.amazon.sg',
  A1VC38T7YXB528: 'https://sellercentral.amazon.co.jp',
  AAHKV2X7AFYLW:  'https://sellercentral.amazon.cn',
};

interface Props {
  cred: any;
  marketplaceId: string;
  marketplaceName: string;
  connected: boolean;
  storagePrefix?: string;
}

export default function SellerStep({ cred, marketplaceId, marketplaceName, connected, storagePrefix = 'onboarding' }: Props) {
  const [redirecting, setRedirecting] = useState(false);
  const handleConnect = () => {
    const appId = cred?.lwa_application_id;
    const returnUrl =
      cred?.lwa_return_url ||
      `${(import.meta as any).env?.VITE_APP_URL ?? 'https://members.bidbison.com'}/callbacksp`;
    if (!appId) {
      DisplayNotification('error', 'Error', 'Seller Central application ID is not configured.');
      return;
    }
    const userData = (getUserData<Record<string, any>>() ?? {});
    const email = userData?.email ?? '';
    const name = (userData?.name ?? '').replace(/\s/g, '');
    const base = SELLER_CENTRAL_URLS[marketplaceId] ?? 'https://sellercentral.amazon.com';
    const redirectUri = encodeURIComponent(returnUrl);
    sessionStorage.setItem(`${storagePrefix}_oauth_in_progress`, 'sp');
    setRedirecting(true);
    window.location.href =
      `${base}/apps/authorize/consent?application_id=${appId}&state=${email}!!${name}!!${marketplaceId}&version=beta&redirect_uri=${redirectUri}`;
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
          <h4 className="oauth-title">Amazon Seller Central</h4>
          <p className="oauth-desc">
            Connect your Seller Central account for <strong>{marketplaceName}</strong> to enable product sync, sales reporting, and inventory tracking.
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
                {redirecting ? 'Redirecting to Amazon…' : 'Connect Seller Account'}
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="oauth-note">
        <i className="ki-outline ki-information-2 oauth-note-icon" />
        <span>
          You'll be redirected to Amazon Seller Central to authorize BidBison. After granting access, you'll be brought back here automatically.
        </span>
      </div>
      <div
        className="oauth-note"
        style={{ background: 'rgba(255,153,0,0.08)', borderColor: 'rgba(255,153,0,0.35)', marginTop: 12 }}
      >
        <i className="ki-outline ki-shield-cross oauth-note-icon" style={{ color: '#B25E00' }} />
        <span>
          <strong>Important:</strong> Connect the Seller account for <strong>{marketplaceName || 'this marketplace'}</strong>. In the next step
          you'll connect the Advertising account for the <strong>same marketplace and seller</strong>. Only one of each is allowed per marketplace.
        </span>
      </div>
    </div>
  );
}

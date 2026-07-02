import React from 'react';
import { Button } from 'antd';
import { DisplayNotification } from '../../../../config';

interface Props {
  cred: any;
  marketplaceId: string;
  marketplaceName: string;
  connected: boolean;
}

export default function AdsStep({ cred, marketplaceId, marketplaceName, connected }: Props) {
  const handleConnect = () => {
    const clientId = cred?.advertising_client_id;
    const redirectUrl = cred?.advertising_return_url;
    if (!clientId || !redirectUrl) {
      DisplayNotification('error', 'Error', 'Advertising OAuth configuration is missing.');
      return;
    }
    const userData = JSON.parse(localStorage.getItem('user_data') || '{}');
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
    localStorage.setItem('onboarding_oauth_in_progress', 'ads');
    window.location.href = url.toString();
  };

  return (
    <div>
      <div className={`oauth-card${connected ? ' connected' : ''}`}>
        <div className={`oauth-icon-wrap${connected ? ' connected' : ''}`}>
          <svg
            viewBox="0 0 24 24"
            width="42"
            height="42"
            fill={connected ? '#12B76A' : 'currentColor'}
            style={{ color: connected ? '#12B76A' : 'var(--color-text-primary)' }}
            xmlns="http://www.w3.org/2000/svg"
          >
            <path d="M13.958 10.09c0 1.033.027 1.89-.494 2.807-.418.745-1.086 1.203-1.822 1.203-1.01 0-1.602-.77-1.602-1.904 0-2.237 2.007-2.641 3.918-2.641v.535zm2.657 6.422a.551.551 0 0 1-.624.062c-.876-.728-1.033-1.066-1.513-1.76-1.448 1.476-2.473 1.917-4.348 1.917-2.22 0-3.946-1.37-3.946-4.106 0-2.138 1.158-3.592 2.808-4.304 1.43-.628 3.429-.741 4.963-.913v-.34c0-.626.048-1.365-.32-1.904-.32-.483-.935-.682-1.478-.682-1.003 0-1.898.515-2.117 1.58-.045.238-.22.472-.46.484l-2.573-.277c-.217-.049-.457-.224-.395-.555.59-3.11 3.399-4.047 5.915-4.047 1.286 0 2.966.342 3.978 1.314 1.286 1.2 1.163 2.802 1.163 4.545v4.117c0 1.237.513 1.78 .995 2.449.17.238.207.523-.01.7l-2.038 1.72zm3.572 1.497c-2.631 1.95-6.446 2.985-9.73 2.985-4.606 0-8.753-1.703-11.887-4.535-.246-.222-.026-.526.27-.353 3.384 1.97 7.574 3.156 11.9 3.156 2.917 0 6.124-.604 9.077-1.857.445-.19.818.29.37.604zm1.056-1.203c-.337-.432-2.226-.204-3.074-.103-.258.031-.297-.194-.065-.356 1.503-1.058 3.972-.753 4.26-.398.29.356-.076 2.823-1.485 3.998-.217.182-.424.085-.327-.155.317-.79 1.028-2.56.691-2.986z"/>
          </svg>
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
            <Button
              size="large"
              style={{ background: '#FF9900', borderColor: '#FF9900', color: '#000', fontWeight: 600 }}
              onClick={handleConnect}
              disabled={!cred}
            >
              <i className="fab fa-amazon me-2" style={{ color: '#000' }} />
              Connect Ads Account
            </Button>
          )}
        </div>
      </div>
      <div className="oauth-note">
        <i className="ki-outline ki-information-2 oauth-note-icon" />
        <span>
          You'll be redirected to Amazon to authorize advertising access. After granting access, you'll be returned here to select your advertising profiles.
        </span>
      </div>
    </div>
  );
}

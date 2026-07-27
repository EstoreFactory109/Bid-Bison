import React from 'react';
import { Tag } from 'antd';

interface TrustBadgesProps {
  // No live data source exists yet for these — keep them off until there's an
  // actual SPP/Ads-Partner status to surface (see onboarding audit notes).
  sppVerified?: boolean;
  adsPartner?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export default function TrustBadges({ sppVerified, adsPartner, className, style }: TrustBadgesProps) {
  return (
    <div className={className} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 12, ...style }}>
      <Tag color="blue" icon={<i className="ki-outline ki-shield-tick" style={{ marginRight: 4 }} />}>
        Read-only access
      </Tag>
      <Tag color="green" icon={<i className="ki-outline ki-check-circle" style={{ marginRight: 4 }} />}>
        Revoke anytime
      </Tag>
      {sppVerified && <Tag color="gold">SPP Verified</Tag>}
      {adsPartner && <Tag color="gold">Amazon Ads Partner</Tag>}
    </div>
  );
}

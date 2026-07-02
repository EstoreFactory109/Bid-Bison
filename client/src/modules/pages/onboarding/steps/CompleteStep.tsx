import React from 'react';

interface Props {
  marketplaceName: string;
}

export default function CompleteStep({ marketplaceName }: Props) {
  return (
    <div className="complete-wrapper">
      <div className="complete-icon-ring">
        <i className="ki-outline ki-check-circle" />
      </div>
      <h2 className="complete-title">You're all set!</h2>
      <p className="complete-sub">
        Your Amazon accounts are connected. BidBison will begin syncing your data shortly.
        The first sync typically takes a few hours.
      </p>
      <div className="complete-summary">
        <div className="summary-row">
          <span className="summary-check"><i className="ki-outline ki-check" /></span>
          <span>Marketplace selected: <strong>{marketplaceName || 'Amazon'}</strong></span>
        </div>
        <div className="summary-row">
          <span className="summary-check"><i className="ki-outline ki-check" /></span>
          <span>Seller Central account connected</span>
        </div>
        <div className="summary-row">
          <span className="summary-check"><i className="ki-outline ki-check" /></span>
          <span>Advertising account connected</span>
        </div>
        <div className="summary-row">
          <span className="summary-check"><i className="ki-outline ki-check" /></span>
          <span>Ad profiles saved</span>
        </div>
      </div>
    </div>
  );
}

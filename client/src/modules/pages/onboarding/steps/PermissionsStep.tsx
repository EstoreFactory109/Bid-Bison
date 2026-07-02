import React from 'react';

const PERMISSIONS = [
  {
    key: 'products',
    text: 'Product Listings & Catalog Access',
    sub: 'Required to sync your product data, titles, images, and ASIN details.',
  },
  {
    key: 'orders',
    text: 'Orders & Sales Reports',
    sub: 'Required to access sales performance data and order metrics.',
  },
  {
    key: 'advertising',
    text: 'Advertising Campaign Management',
    sub: 'Required to read and optimize your Sponsored Products, Brands, and Display campaigns.',
  },
  {
    key: 'reports',
    text: 'Business Reports & Analytics',
    sub: 'Required to pull advertising performance reports and generate insights.',
  },
];

interface Props {
  checked: Record<string, boolean>;
  onChange: (key: string, value: boolean) => void;
}

export default function PermissionsStep({ checked, onChange }: Props) {
  return (
    <div className="permission-list">
      {PERMISSIONS.map((p) => (
        <div
          key={p.key}
          className={`permission-item${checked[p.key] ? ' checked' : ''}`}
          onClick={() => onChange(p.key, !checked[p.key])}
          role="checkbox"
          aria-checked={checked[p.key]}
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onChange(p.key, !checked[p.key]); }}
        >
          <div className="permission-box" aria-hidden="true">
            {checked[p.key] && <i className="ki-outline ki-check" />}
          </div>
          <div className="permission-text-wrap">
            <div className="permission-text">{p.text}</div>
            <div className="permission-sub">{p.sub}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

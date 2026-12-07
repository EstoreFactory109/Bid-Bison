import styled from "styled-components";

export const Wrapper = styled.div`
  /* ── Tab nav border ─────────────────────────────────────────────────── */
  .ant-tabs-top > .ant-tabs-nav::before,
  .ant-tabs-bottom > .ant-tabs-nav::before,
  .ant-tabs-top > div > .ant-tabs-nav::before,
  .ant-tabs-bottom > div > .ant-tabs-nav::before {
    border-bottom: 1px dashed var(--color-border);
  }

  /* ── Tab labels — was rgb(255 255 255 / 88%) which vanished in light mode */
  .ant-tabs .ant-tabs-tab {
    padding: 12px 0;
    font-size: 14px;
    font-weight: 500;
    color: var(--color-text-secondary);
    transition: color 0.2s;
  }
  .ant-tabs .ant-tabs-tab:hover {
    color: var(--color-text-primary);
  }
  .ant-tabs .ant-tabs-tab.ant-tabs-tab-active .ant-tabs-tab-btn {
    color: var(--color-primary) !important;
    text-shadow: none !important;
  }
  .ant-tabs-ink-bar {
    background: var(--color-primary) !important;
  }

  /* ── Card header typography ─────────────────────────────────────────── */
  .card-header .card-title h3 {
    font-size: 14px;
    font-weight: 700;
    color: var(--color-text-primary);
    letter-spacing: -0.1px;
  }

  /* ── Dashed borders ─────────────────────────────────────────────────── */
  .border-top-dashed {
    border-top: 1px dashed var(--color-border) !important;
  }
  .border-bottom-dashed {
    border-bottom: 1px dashed var(--color-border) !important;
  }

  /* ── Separator (Metronic) ───────────────────────────────────────────── */
  .separator,
  .separator-dashed {
    border: none !important;
    border-top: 1px dashed var(--color-border) !important;
    background: transparent !important;
    opacity: 1 !important;
  }

  /* ── Profile: avatar ring ───────────────────────────────────────────── */
  .symbol-circle > img,
  .symbol-circle img {
    border: 2px solid var(--color-primary);
    border-radius: 50%;
    object-fit: cover;
  }

  /* ── Profile: section info label style ──────────────────────────────── */
  .fs-7.text-gray-500 {
    font-size: 11px !important;
    font-weight: 600 !important;
    letter-spacing: 0.5px !important;
    text-transform: uppercase !important;
    color: var(--color-text-muted) !important;
  }

  /* ── Profile: read-only inputs (name / email / phone) ───────────────── */
  #kt_account_settings_profile_details .form-control {
    background: var(--color-surface-raised) !important;
    border-color: var(--color-border) !important;
    color: var(--color-text-secondary) !important;
    cursor: default;
    opacity: 1 !important;
  }

  /* ── Settings-page btn-light overrides ──────────────────────────────── */
  .btn-light,
  .btn-active-light {
    background: var(--color-surface-raised) !important;
    border: 1px solid var(--color-border) !important;
    color: var(--color-text-secondary) !important;
    transition: background 0.2s, color 0.2s, border-color 0.2s;
  }
  .btn-light:hover,
  .btn-active-light:hover,
  .btn-light:focus,
  .btn-active-light:focus {
    background: var(--color-hover-bg) !important;
    border-color: var(--color-border-strong) !important;
    color: var(--color-text-primary) !important;
  }

  /* ── Bootstrap .text-primary → brand primary ────────────────────────── */
  .text-primary {
    color: var(--color-primary) !important;
  }

  /* ── Subscription: cancellation alert ──────────────────────────────── */
  .alert-warning {
    background: rgba(247, 144, 9, 0.08) !important;
    border-color: rgba(247, 144, 9, 0.28) !important;
    color: var(--color-text-primary) !important;
    border-left: 3px solid #f79009 !important;
    border-radius: 6px !important;
  }
  .alert-warning .fas.fa-exclamation-triangle,
  .alert-warning .text-warning {
    color: #f79009 !important;
  }
  .alert-warning .fw-bold {
    color: var(--color-text-primary) !important;
  }
  .alert-warning .text-muted {
    color: var(--color-text-secondary) !important;
  }

  /* ── Subscription: active plan card ─────────────────────────────────── */
  .card.border-success {
    border-color: rgba(18, 183, 106, 0.35) !important;
    border-width: 1px !important;
    box-shadow: 0 0 0 3px rgba(18, 183, 106, 0.06);
  }
  .card.border-success > .card-header {
    background: rgba(18, 183, 106, 0.07) !important;
    border-bottom: 1px solid rgba(18, 183, 106, 0.18) !important;
  }
  .card.border-success h4.text-success {
    color: #12b76a !important;
  }
  .card.border-success p.text-muted {
    color: var(--color-text-muted) !important;
  }
  .symbol-label.bg-success {
    background: #12b76a !important;
  }
  .fas.fa-check-circle.text-white.fs-2 {
    color: #fff !important;
  }

  /* ── Subscription: status / badge ───────────────────────────────────── */
  .badge.badge-success {
    background: rgba(18, 183, 106, 0.12) !important;
    color: #12b76a !important;
    border: 1px solid rgba(18, 183, 106, 0.25) !important;
    padding: 4px 10px;
    border-radius: 20px;
    font-size: 12px;
  }
  .text-success {
    color: #12b76a !important;
  }

  /* ── Subscription: plan select button (on brand-primary card) ────────── */
  .plan-select-btn {
    background: rgba(255, 255, 255, 0.92) !important;
    color: var(--color-primary) !important;
    border: none !important;
    font-weight: 700 !important;
    transition: all 0.3s ease !important;
  }
  .plan-select-btn:hover {
    background: #ffffff !important;
    color: var(--color-primary-active) !important;
  }
  .plan-select-btn:disabled {
    opacity: 0.65 !important;
    cursor: not-allowed;
  }

  /* ── Change-plan modal: current plan header ─────────────────────────── */
  .ant-modal .fw-bold.text-white,
  .ant-modal .text-white-50 {
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
  }

  /* ── Seller / Ads account pages — readable text on light cards ─────────── */
  .settings-account-page {
    color: var(--color-text-primary);

    .card-title h3,
    .card-header,
    .card-body,
    label,
    .fw-bold,
    .fw-bolder,
    .fw-semibold {
      color: var(--color-text-primary) !important;
    }

    .btn-warning.text-dark,
    .btn-warning .fab,
    .btn-warning .fa-amazon {
      color: #18202f !important;
    }

    .ant-table,
    .ant-table-thead > tr > th,
    .ant-table-tbody > tr > td {
      color: var(--color-text-primary) !important;
    }

    .ant-table-thead > tr > th {
      color: var(--color-text-muted) !important;
      background: var(--color-surface-raised) !important;
    }

    .ant-empty-description {
      color: var(--color-text-muted) !important;
    }
  }

  /* LWA modals (Bootstrap) — labels and titles readable */
  .modal-title,
  .modal-body label {
    color: var(--color-text-primary) !important;
  }

  .seller-connect-modal,
  .ads-connect-modal {
    .btn-warning[disabled] {
      opacity: 0.6 !important;
      cursor: not-allowed !important;
      pointer-events: none !important;
    }

    .btn-warning,
    .btn-warning .fab,
    .btn-warning .fa-amazon {
      color: #000 !important;
      text-shadow: none !important;
    }

    .btn-warning:not(:disabled) {
      opacity: 1 !important;
    }
  }

  .settings-account-page .btn-warning,
  .settings-account-page .btn-warning .fab,
  .settings-account-page .btn-warning .fa-amazon {
    color: #000 !important;
  }

  .settings-account-page .hide-ads-send-btn {
    display: none !important;
  }

  /* ── Subscription billing page (demo-style) ─────────────────────────── */
  .subscription-billing-page {
    color: var(--color-text-primary);
    max-width: 960px;
    margin: 0 auto;
    padding-bottom: 2rem;
  }

  .billing-hero {
    background: linear-gradient(
      135deg,
      var(--color-primary) 0%,
      var(--color-primary-active) 100%
    );
    border-radius: 16px;
    padding: 2.5rem 1.5rem;
    margin-bottom: 2rem;
    color: #fff;
  }

  .billing-hero-title {
    font-size: 1.75rem;
    font-weight: 700;
    color: #fff;
    margin-bottom: 0.75rem;
  }

  .billing-hero-subtitle {
    font-size: 0.95rem;
    color: rgba(255, 255, 255, 0.88);
    max-width: 520px;
    margin: 0 auto 1rem;
  }

  .billing-logo-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(255, 255, 255, 0.95);
    border-radius: 10px;
    padding: 0.5rem 1rem;
  }

  .billing-trial-pill {
    display: inline-block;
    background: rgba(255, 255, 255, 0.18);
    border: 1px solid rgba(255, 255, 255, 0.35);
    border-radius: 999px;
    padding: 0.35rem 1rem;
    font-size: 0.8rem;
    font-weight: 600;
    color: #fff;
  }

  .billing-section {
    margin-bottom: 2rem;
  }

  .billing-section-title {
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--color-text-primary);
    margin-bottom: 1rem;
  }

  .billing-trial-banner {
    background: rgba(247, 144, 9, 0.1);
    border: 1px solid rgba(247, 144, 9, 0.35);
    border-radius: 12px;
    padding: 1rem 1.25rem;
    color: var(--color-text-primary);
  }

  .billing-trial-banner-sub,
  .billing-trial-star {
    color: var(--color-text-secondary);
  }

  .billing-trial-star {
    font-size: 1.25rem;
    color: #f79009;
  }

  .billing-plan-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 16px;
    padding: 1.75rem;
    text-align: center;
    transition: box-shadow 0.2s, border-color 0.2s;
  }

  .billing-plan-card:hover {
    border-color: var(--color-primary);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.08);
  }

  .billing-plan-icon-wrap {
    width: 56px;
    height: 56px;
    margin: 0 auto 1rem;
    border-radius: 12px;
    background: var(--color-primary-soft);
    color: var(--color-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.35rem;
  }

  .billing-plan-name {
    font-size: 1.15rem;
    font-weight: 700;
    color: var(--color-text-primary);
    margin-bottom: 0.5rem;
  }

  .billing-plan-price {
    font-size: 2rem;
    font-weight: 800;
    color: var(--color-text-primary);
    line-height: 1.2;
  }

  .billing-plan-interval {
    font-size: 0.85rem;
    color: var(--color-text-muted);
    margin-bottom: 1.25rem;
  }

  .billing-plan-features {
    list-style: none;
    padding: 0;
    margin: 0 0 1.5rem;
    text-align: left;

    li {
      display: flex;
      align-items: flex-start;
      gap: 0.6rem;
      margin-bottom: 0.65rem;
      font-size: 0.875rem;
      color: var(--color-text-secondary);

      .fa-check {
        color: #12b76a;
        margin-top: 0.2rem;
        flex-shrink: 0;
      }
    }
  }

  .billing-plan-cta {
    font-weight: 600;
    border-radius: 10px;
    padding: 0.65rem 1rem;
  }

  .billing-plan-tag {
    display: inline-block;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.02em;
    text-transform: uppercase;
    color: var(--color-primary);
    margin-bottom: 0.5rem;
  }

  .billing-plan-desc {
    font-size: 0.82rem;
    color: var(--color-text-secondary);
    min-height: 38px;
    margin-bottom: 0.75rem;
  }

  .billing-plan-badge-free {
    display: inline-block;
    font-size: 0.72rem;
    font-weight: 700;
    color: #12b76a;
    background: rgba(18, 183, 106, 0.1);
    border-radius: 999px;
    padding: 0.25rem 0.75rem;
    margin-top: 0.75rem;
  }

  .billing-plans-footnote {
    max-width: 640px;
    margin: 1.5rem auto 0;
    text-align: center;
    font-size: 0.82rem;
    color: var(--color-text-muted);
    line-height: 1.6;
  }

  .billing-managed-card {
    display: flex;
    flex-wrap: wrap;
    gap: 2rem;
    background: linear-gradient(
      135deg,
      var(--color-primary-active) 0%,
      #1a1a2e 100%
    );
    color: #fff;
    border-radius: 16px;
    padding: 2rem 2.25rem;
  }

  .billing-managed-left {
    flex: 1 1 320px;
  }

  .billing-managed-title {
    font-size: 1.3rem;
    font-weight: 700;
    color: #fff;
    margin-bottom: 0.4rem;
  }

  .billing-managed-desc {
    font-size: 0.88rem;
    color: rgba(255, 255, 255, 0.82);
    margin-bottom: 1.1rem;
  }

  .billing-managed-left .billing-plan-features li {
    color: rgba(255, 255, 255, 0.88);
  }
  .billing-managed-left .billing-plan-features .fa-check {
    color: #7ee2a8;
  }

  .billing-managed-right {
    flex: 0 0 200px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    text-align: center;
    border-left: 1px solid rgba(255, 255, 255, 0.18);
    padding-left: 1.75rem;
  }
  @media (max-width: 720px) {
    .billing-managed-right {
      border-left: none;
      padding-left: 0;
      border-top: 1px solid rgba(255, 255, 255, 0.18);
      padding-top: 1.25rem;
    }
  }
  .billing-managed-right .billing-plan-price {
    color: #fff;
  }
  .billing-managed-note {
    font-size: 0.72rem;
    color: rgba(255, 255, 255, 0.7);
    margin: 0.4rem 0 1rem;
  }
  .billing-managed-right .billing-plan-cta {
    background: #fff;
    color: var(--color-primary-active) !important;
    border: none;
    transition: transform 0.15s ease;
  }
  /* The theme's .btn-primary:hover / :focus / :active turn the button red; keep it white. */
  .billing-managed-right .billing-plan-cta:hover,
  .billing-managed-right .billing-plan-cta:focus,
  .billing-managed-right .billing-plan-cta:active {
    background: #fff !important;
    border: none !important;
    color: var(--color-primary-active) !important;
    box-shadow: none !important;
  }
  .billing-managed-right .billing-plan-cta:hover {
    transform: scale(1.08);
  }

  .billing-active-card {
    background: var(--color-surface);
    border: 1px solid rgba(18, 183, 106, 0.35);
    border-radius: 16px;
    padding: 1.5rem;
    box-shadow: 0 0 0 3px rgba(18, 183, 106, 0.06);
  }

  .billing-active-card-header {
    display: flex;
    align-items: flex-start;
    gap: 1rem;
    flex-wrap: wrap;
    margin-bottom: 1.25rem;
    padding-bottom: 1.25rem;
    border-bottom: 1px dashed var(--color-border);
  }

  .billing-active-icon {
    width: 44px;
    height: 44px;
    border-radius: 10px;
    background: rgba(18, 183, 106, 0.12);
    color: #12b76a;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.25rem;
    flex-shrink: 0;
  }

  .billing-active-name {
    font-size: 1.1rem;
    font-weight: 700;
    color: var(--color-text-primary);
  }

  .billing-active-meta {
    font-size: 0.85rem;
    color: var(--color-text-muted);
  }

  .billing-status-badge {
    background: rgba(18, 183, 106, 0.12);
    color: #12b76a;
    border: 1px solid rgba(18, 183, 106, 0.25);
    border-radius: 999px;
    padding: 0.25rem 0.75rem;
    font-size: 0.75rem;
    font-weight: 600;
    text-transform: capitalize;
  }

  .billing-active-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
    gap: 1rem;
    margin-bottom: 1.25rem;
  }

  .billing-label {
    display: block;
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--color-text-muted);
    margin-bottom: 0.25rem;
  }

  .billing-value {
    display: block;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--color-text-primary);
  }

  .billing-value-price {
    color: var(--color-primary);
    font-size: 1.1rem;
  }

  .billing-active-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: flex-end;
    padding-top: 1rem;
    border-top: 1px dashed var(--color-border);
  }

  .billing-btn-secondary {
    background: var(--color-surface-raised) !important;
    border: 1px solid var(--color-border) !important;
    color: var(--color-text-primary) !important;
  }

  .billing-btn-danger {
    font-size: 0.85rem;
  }

  .billing-history-card {
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 12px;
    overflow: hidden;
  }

  .billing-history-row {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 1rem 1.25rem;
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-primary);

    &:last-child {
      border-bottom: none;
    }
  }

  .billing-history-icon {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    background: var(--color-primary-soft);
    color: var(--color-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .billing-history-title {
    font-weight: 600;
    font-size: 0.9rem;
    color: var(--color-text-primary);
  }

  .billing-history-date {
    font-size: 0.8rem;
    color: var(--color-text-muted);
  }

  .billing-history-amount {
    color: var(--color-text-primary);
  }

  .billing-invoice-status {
    font-size: 0.75rem;
    color: var(--color-text-muted);
    text-transform: capitalize;

    &--paid {
      color: #12b76a;
      font-weight: 600;
    }
  }

  .billing-invoice-btn {
    border: 1px solid var(--color-primary) !important;
    color: var(--color-primary) !important;
    background: transparent !important;
    white-space: nowrap;
  }

  .billing-empty,
  .billing-empty-sub {
    color: var(--color-text-muted);
  }

  .billing-alert-text {
    color: var(--color-text-secondary);
    font-size: 0.875rem;
  }

  .billing-support-section {
    padding: 2rem 1rem;
    border-top: 1px dashed var(--color-border);
  }

  .billing-support-text {
    color: var(--color-text-muted);
    margin-bottom: 1.25rem;
    max-width: 420px;
    margin-left: auto;
    margin-right: auto;
  }

  .billing-support-btn {
    border-radius: 10px;
    font-weight: 600;
    padding: 0.6rem 1.5rem;
  }
`;

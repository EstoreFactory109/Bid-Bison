import styled from "styled-components";

export const PricingWrapper = styled.div`
  background: var(--color-app-bg);
  color: var(--color-text-primary);
  min-height: 100vh;

  /* ── Top nav ─────────────────────────────────────────────────────────── */
  .pr-nav {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 18px;
    padding: 14px 24px;
    background: var(--color-surface);
    border-bottom: 1px solid var(--color-border);
  }
  .pr-nav-back {
    display: flex;
    align-items: center;
    gap: 8px;
    background: transparent;
    border: none;
    color: var(--color-text-secondary);
    font-weight: 600;
    font-size: 0.9rem;
    padding: 6px 10px;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.15s, color 0.15s;
  }
  .pr-nav-back:hover {
    background: var(--color-hover-bg);
    color: var(--color-primary);
  }
  .pr-nav-logo img {
    height: 26px;
    display: block;
  }

  /* ── Hero ────────────────────────────────────────────────────────────── */
  .pr-hero {
    position: relative;
    overflow: hidden;
    background: linear-gradient(
      135deg,
      var(--color-primary) 0%,
      var(--color-primary-active) 100%
    );
    padding: 72px 24px 96px;
    text-align: center;
    color: #fff;
  }
  .pr-hero::before,
  .pr-hero::after {
    content: "";
    position: absolute;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.12);
    filter: blur(10px);
  }
  .pr-hero::before {
    width: 340px;
    height: 340px;
    top: -140px;
    right: -80px;
  }
  .pr-hero::after {
    width: 220px;
    height: 220px;
    bottom: -100px;
    left: -60px;
    background: rgba(255, 255, 255, 0.08);
  }
  .pr-hero-inner {
    position: relative;
    z-index: 1;
    max-width: 700px;
    margin: 0 auto;
  }
  .pr-hero-badge {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: rgba(255, 255, 255, 0.16);
    border: 1px solid rgba(255, 255, 255, 0.32);
    border-radius: 999px;
    padding: 7px 16px;
    font-size: 0.8rem;
    font-weight: 600;
    margin-bottom: 22px;
  }
  .pr-hero-badge .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #ffd166;
    box-shadow: 0 0 0 3px rgba(255, 209, 102, 0.35);
  }
  .pr-hero-title {
    font-size: clamp(1.9rem, 4vw, 2.75rem);
    font-weight: 800;
    line-height: 1.15;
    margin-bottom: 16px;
  }
  .pr-hero-title span {
    color: #ffe8b0;
  }
  .pr-hero-subtitle {
    font-size: 1.02rem;
    color: rgba(255, 255, 255, 0.88);
    max-width: 560px;
    margin: 0 auto 30px;
    line-height: 1.6;
  }
  .pr-hero-actions {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 14px;
    flex-wrap: wrap;
  }
  .pr-hero-cta-primary {
    background: #fff;
    color: var(--color-primary) !important;
    font-weight: 700;
    font-size: 0.95rem;
    padding: 13px 28px;
    border-radius: 999px;
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.18);
    transition: transform 0.15s, box-shadow 0.15s;
  }
  .pr-hero-cta-primary:hover {
    transform: translateY(-2px);
    box-shadow: 0 14px 30px rgba(0, 0, 0, 0.22);
  }
  .pr-hero-cta-ghost {
    color: #fff !important;
    font-weight: 600;
    font-size: 0.95rem;
    padding: 13px 22px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.5);
    transition: background 0.15s;
  }
  .pr-hero-cta-ghost:hover {
    background: rgba(255, 255, 255, 0.12);
  }

  /* ── Trial notice ────────────────────────────────────────────────────── */
  .pr-trial-notice-outer {
    max-width: 980px;
    margin: -40px auto 0;
    padding: 0 24px;
    position: relative;
    z-index: 2;
  }
  .pr-trial-notice {
    padding: 20px 24px;
    border-radius: 16px;
    background: var(--color-surface);
    border: 1px solid rgba(247, 144, 9, 0.45);
    box-shadow: 0 16px 32px rgba(0, 0, 0, 0.1);
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }
  .pr-trial-notice-icon {
    width: 42px;
    height: 42px;
    border-radius: 10px;
    background: rgba(247, 144, 9, 0.18);
    color: #f79009;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.1rem;
    flex-shrink: 0;
  }
  .pr-trial-notice-title {
    font-weight: 700;
    margin-bottom: 4px;
    color: var(--color-text-primary);
  }
  .pr-trial-notice-text {
    font-size: 0.88rem;
    color: var(--color-text-secondary);
    line-height: 1.55;
  }

  /* ── Plans ───────────────────────────────────────────────────────────── */
  .pr-plans {
    max-width: 980px;
    margin: 40px auto 0;
    padding: 0 24px 12px;
    position: relative;
    z-index: 2;
  }
  .pr-plan-card {
    position: relative;
    background: var(--color-surface);
    border: 1px solid var(--color-border);
    border-radius: 20px;
    padding: 32px 28px;
    height: 100%;
    text-align: center;
    box-shadow: 0 20px 40px rgba(0, 0, 0, 0.08);
    transition: transform 0.2s, box-shadow 0.2s, border-color 0.2s;
  }
  .pr-plan-card:hover {
    transform: translateY(-4px);
    box-shadow: 0 24px 48px rgba(0, 0, 0, 0.12);
  }
  .pr-plan-card.featured {
    border: 2px solid var(--color-primary);
  }
  .pr-plan-ribbon {
    position: absolute;
    top: -13px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--color-primary);
    color: #fff;
    font-size: 0.72rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    padding: 5px 14px;
    border-radius: 999px;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.18);
    white-space: nowrap;
  }
  .pr-plan-icon {
    width: 54px;
    height: 54px;
    margin: 0 auto 14px;
    border-radius: 14px;
    background: var(--color-primary-soft);
    color: var(--color-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.3rem;
  }
  .pr-plan-name {
    font-size: 1.2rem;
    font-weight: 700;
    margin-bottom: 6px;
  }
  .pr-plan-price {
    font-size: 2.4rem;
    font-weight: 800;
    line-height: 1.1;
  }
  .pr-plan-price small {
    font-size: 0.9rem;
    font-weight: 500;
    color: var(--color-text-muted);
  }
  .pr-plan-interval {
    font-size: 0.82rem;
    color: var(--color-text-muted);
    margin: 4px 0 20px;
  }
  .pr-plan-trial {
    display: inline-block;
    font-size: 0.75rem;
    font-weight: 700;
    color: #12b76a;
    background: rgba(18, 183, 106, 0.1);
    border-radius: 999px;
    padding: 4px 12px;
    margin-bottom: 18px;
  }
  .pr-plan-features {
    list-style: none;
    padding: 0;
    margin: 0 0 26px;
    text-align: left;
  }
  .pr-plan-features li {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 12px;
    font-size: 0.88rem;
    color: var(--color-text-secondary);
  }
  .pr-plan-features .fa-check {
    color: #12b76a;
    margin-top: 3px;
    flex-shrink: 0;
  }
  /* ── Trust strip ─────────────────────────────────────────────────────── */
  .pr-trust {
    max-width: 980px;
    margin: 56px auto 0;
    padding: 0 24px;
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 20px;
  }
  @media (max-width: 900px) {
    .pr-trust {
      grid-template-columns: repeat(2, 1fr);
    }
  }
  @media (max-width: 520px) {
    .pr-trust {
      grid-template-columns: 1fr;
    }
  }
  .pr-trust-item {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--color-surface-raised);
    border: 1px solid var(--color-border);
    border-radius: 14px;
    padding: 16px 18px;
  }
  .pr-trust-icon {
    width: 38px;
    height: 38px;
    flex-shrink: 0;
    border-radius: 10px;
    background: var(--color-primary-soft);
    color: var(--color-primary);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1rem;
  }
  .pr-trust-text {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--color-text-secondary);
  }

  /* ── FAQ ─────────────────────────────────────────────────────────────── */
  .pr-faq {
    max-width: 720px;
    margin: 72px auto 0;
    padding: 0 24px;
  }
  .pr-faq-title {
    text-align: center;
    font-size: 1.5rem;
    font-weight: 800;
    margin-bottom: 28px;
  }
  .pr-faq .ant-collapse {
    background: transparent;
    border: none;
  }
  .pr-faq .ant-collapse-item {
    background: var(--color-surface);
    border: 1px solid var(--color-border) !important;
    border-radius: 14px !important;
    margin-bottom: 12px;
    overflow: hidden;
  }
  .pr-faq .ant-collapse-header {
    font-weight: 600;
    color: var(--color-text-primary) !important;
    padding: 16px 20px !important;
  }
  .pr-faq .ant-collapse-content-box {
    color: var(--color-text-secondary);
    font-size: 0.9rem;
    line-height: 1.6;
    padding-top: 0 !important;
  }

  /* ── Footer CTA ──────────────────────────────────────────────────────── */
  .pr-footer-cta {
    max-width: 980px;
    margin: 72px auto 0;
    padding: 44px 32px;
    text-align: center;
    background: linear-gradient(
      135deg,
      var(--color-primary) 0%,
      var(--color-primary-active) 100%
    );
    border-radius: 24px;
    color: #fff;
  }
  .pr-footer-cta h2 {
    font-size: 1.6rem;
    font-weight: 800;
    margin-bottom: 10px;
    color: #fff;
  }
  .pr-footer-cta p {
    color: rgba(255, 255, 255, 0.85);
    margin-bottom: 24px;
  }

  .pr-foot-links {
    text-align: center;
    padding: 40px 24px 56px;
    color: var(--color-text-muted);
    font-size: 0.85rem;
  }
  .pr-foot-links a {
    color: var(--color-primary);
    font-weight: 600;
  }

  .pr-empty {
    text-align: center;
    padding: 48px 24px;
    color: var(--color-text-muted);
  }
`;

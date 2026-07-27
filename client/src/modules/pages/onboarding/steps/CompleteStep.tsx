import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MakeApiCall } from '../../../../apis/make-api-call';

interface Props {
  marketplaceName: string;
  marketplaceId: string;
}

interface StructuralInsightResponse {
  available: boolean;
  headline?: string;
  detail?: string;
  ctaLabel?: string;
  ctaPath?: string;
}

const CHECKLIST_ITEMS = [
  { label: 'Review the bid recommendations on your top campaign', path: '/recommendation-alerts' },
  { label: 'Set your target ACoS so automation kicks in', path: '/ai-strategies' },
];

export default function CompleteStep({ marketplaceName, marketplaceId }: Props) {
  const navigate = useNavigate();
  const [insight, setInsight] = useState<StructuralInsightResponse | null>(null);
  const [insightLoading, setInsightLoading] = useState(true);
  const [insightError, setInsightError] = useState(false);
  const [refetchKey, setRefetchKey] = useState(0);

  useEffect(() => {
    if (!marketplaceId) {
      setInsightLoading(false);
      setInsightError(true);
      return;
    }
    let cancelled = false;
    setInsightLoading(true);
    setInsightError(false);
    MakeApiCall<StructuralInsightResponse>(
      `ai/insights/structural?marketplace_id=${encodeURIComponent(marketplaceId)}`,
      'get',
      null,
      true,
    )
      .then((res) => {
        if (cancelled) return;
        if (res?.status && res.data) {
          setInsight(res.data);
        } else {
          setInsightError(true);
        }
      })
      .catch(() => {
        if (!cancelled) setInsightError(true);
      })
      .finally(() => {
        if (!cancelled) setInsightLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [marketplaceId, refetchKey]);

  return (
    <div className="complete-wrapper">
      <div className="complete-icon-ring">
        <i className="ki-outline ki-check-circle" />
      </div>
      <h2 className="complete-title">You're connected!</h2>
      <p className="complete-sub">
        Your Amazon accounts for <strong>{marketplaceName || 'Amazon'}</strong> are connected.
      </p>

      {/* ── Aha-moment insight — live Ads API data, ready in seconds, not hours ── */}
      <div className="complete-summary" style={{ textAlign: 'left' }}>
        {insightLoading && (
          <div className="summary-row">
            <span className="spinner-border spinner-border-sm me-2" />
            <span>Analyzing your Amazon Ads account&hellip;</span>
          </div>
        )}
        {!insightLoading && !insightError && insight?.available && (
          <div className="summary-row" style={{ alignItems: 'flex-start' }}>
            <span className="summary-check"><i className="ki-outline ki-flash" /></span>
            <span>
              <strong>{insight.headline}</strong>
              {insight.detail && (
                <div style={{ fontSize: 13, color: 'var(--color-text-muted, #64748B)', marginTop: 2 }}>
                  {insight.detail}
                </div>
              )}
              {insight.ctaPath && insight.ctaLabel && (
                <button
                  type="button"
                  className="onb-explore-link"
                  style={{ marginTop: 6 }}
                  onClick={() => navigate(insight.ctaPath!)}
                >
                  {insight.ctaLabel} &#8594;
                </button>
              )}
            </span>
          </div>
        )}
        {!insightLoading && !insightError && insight && !insight.available && (
          <div className="summary-row">
            <span className="summary-check"><i className="ki-outline ki-check" /></span>
            <span>Your first personalized insight will appear here within a few minutes as we analyze your Ads account.</span>
          </div>
        )}
        {!insightLoading && insightError && (
          <div className="summary-row">
            <span>
              We couldn't load your insight right now. Check your Dashboard for more details.{' '}
              <button
                type="button"
                className="onb-explore-link"
                onClick={() => setRefetchKey((k) => k + 1)}
              >
                Retry
              </button>
            </span>
          </div>
        )}
      </div>

      {/* ── Forward-looking activation checklist (not a recap of setup steps) ── */}
      <div className="complete-summary" style={{ textAlign: 'left', marginTop: 16 }}>
        {CHECKLIST_ITEMS.map((item) => (
          <div className="summary-row" key={item.path}>
            <span className="summary-check"><i className="ki-outline ki-arrow-right" /></span>
            <span>
              <button type="button" className="onb-explore-link" onClick={() => navigate(item.path)}>
                {item.label}
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

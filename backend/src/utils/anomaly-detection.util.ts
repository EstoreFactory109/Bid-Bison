import type {
  KpiSnapshot,
  Anomaly,
  AnomalyType,
  AnomalyDetectionResult,
  RecommendationSeverity,
} from '../types/advertising.types.js';

// ── Thresholds (percentage change to trigger anomaly) ─────────────────────────

const THRESHOLDS = {
  spendSpike:        { high: 100, medium: 50, low: 30 },   // % increase
  roasDrop:          { high: 50,  medium: 35, low: 20 },   // % decrease
  ctrAnomaly:        { high: 60,  medium: 40, low: 25 },   // % change (either direction)
  conversionDrop:    { high: 50,  medium: 35, low: 20 },   // % decrease
  trafficCollapse:   { high: 70,  medium: 50, low: 30 },   // % impression decrease
  impressionSpike:   { high: 150, medium: 80, low: 50 },   // % impression increase
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function changePercent(current: number, baseline: number): number {
  if (baseline === 0) return current > 0 ? 100 : 0;
  return ((current - baseline) / baseline) * 100;
}

function confidenceFromVolume(clicks: number, impressions: number): number {
  if (clicks >= 200 && impressions >= 10_000) return 0.95;
  if (clicks >= 100 && impressions >= 5_000)  return 0.85;
  if (clicks >= 50  && impressions >= 1_000)  return 0.75;
  if (clicks >= 20  && impressions >= 500)    return 0.60;
  return 0.40;
}

function classifySeverity(absChange: number, thresholds: { high: number; medium: number; low: number }): RecommendationSeverity | null {
  if (absChange >= thresholds.high)   return 'critical';
  if (absChange >= thresholds.medium) return 'high';
  if (absChange >= thresholds.low)    return 'medium';
  return null;
}

// ── Individual detectors ──────────────────────────────────────────────────────

function detectSpendSpike(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  const pct = changePercent(current.spend, baseline.spend);
  if (pct <= 0) return null;
  const severity = classifySeverity(pct, THRESHOLDS.spendSpike);
  if (!severity) return null;

  return {
    type:          'spend_spike',
    severity,
    confidence:    confidenceFromVolume(current.clicks, current.impressions),
    campaignId,
    campaignName,
    metric:        'spend',
    currentValue:  current.spend,
    baselineValue: baseline.spend,
    changePercent: Math.round(pct),
    message:       `Spend increased ${Math.round(pct)}% vs baseline ($${current.spend.toFixed(2)} vs $${baseline.spend.toFixed(2)}).`,
    detectedAt:    new Date().toISOString(),
  };
}

function detectRoasDrop(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  if (baseline.roas === 0 || current.spend === 0) return null;
  const pct = changePercent(current.roas, baseline.roas);
  if (pct >= 0) return null; // improvement, not an anomaly
  const severity = classifySeverity(Math.abs(pct), THRESHOLDS.roasDrop);
  if (!severity) return null;

  return {
    type:          'roas_drop',
    severity,
    confidence:    confidenceFromVolume(current.clicks, current.impressions),
    campaignId,
    campaignName,
    metric:        'roas',
    currentValue:  current.roas,
    baselineValue: baseline.roas,
    changePercent: Math.round(pct),
    message:       `RoAS dropped ${Math.abs(Math.round(pct))}% vs baseline (${current.roas.toFixed(2)}x vs ${baseline.roas.toFixed(2)}x).`,
    detectedAt:    new Date().toISOString(),
  };
}

function detectCtrAnomaly(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  if (baseline.ctr === 0 || baseline.impressions < 200) return null;
  const pct = changePercent(current.ctr, baseline.ctr);
  const absPct = Math.abs(pct);
  const severity = classifySeverity(absPct, THRESHOLDS.ctrAnomaly);
  if (!severity) return null;

  const direction = pct < 0 ? 'dropped' : 'spiked';
  return {
    type:          'ctr_anomaly',
    severity:      pct < 0 ? severity : 'medium',
    confidence:    confidenceFromVolume(current.clicks, current.impressions),
    campaignId,
    campaignName,
    metric:        'ctr',
    currentValue:  current.ctr,
    baselineValue: baseline.ctr,
    changePercent: Math.round(pct),
    message:       `CTR ${direction} ${absPct.toFixed(0)}% vs baseline (${current.ctr.toFixed(2)}% vs ${baseline.ctr.toFixed(2)}%).`,
    detectedAt:    new Date().toISOString(),
  };
}

function detectConversionDrop(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  if (baseline.cvr === 0 || baseline.clicks < 30) return null;
  const pct = changePercent(current.cvr, baseline.cvr);
  if (pct >= 0) return null;
  const severity = classifySeverity(Math.abs(pct), THRESHOLDS.conversionDrop);
  if (!severity) return null;

  return {
    type:          'conversion_drop',
    severity,
    confidence:    confidenceFromVolume(current.clicks, current.impressions),
    campaignId,
    campaignName,
    metric:        'cvr',
    currentValue:  current.cvr,
    baselineValue: baseline.cvr,
    changePercent: Math.round(pct),
    message:       `Conversion rate dropped ${Math.abs(Math.round(pct))}% vs baseline (${current.cvr.toFixed(1)}% vs ${baseline.cvr.toFixed(1)}%).`,
    detectedAt:    new Date().toISOString(),
  };
}

function detectTrafficCollapse(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  if (baseline.impressions < 500) return null;
  const pct = changePercent(current.impressions, baseline.impressions);
  if (pct >= 0) return null;
  const severity = classifySeverity(Math.abs(pct), THRESHOLDS.trafficCollapse);
  if (!severity) return null;

  return {
    type:          'traffic_collapse',
    severity,
    confidence:    0.9, // impression data is very reliable
    campaignId,
    campaignName,
    metric:        'impressions',
    currentValue:  current.impressions,
    baselineValue: baseline.impressions,
    changePercent: Math.round(pct),
    message:       `Impressions collapsed ${Math.abs(Math.round(pct))}% vs baseline (${current.impressions.toLocaleString()} vs ${baseline.impressions.toLocaleString()}).`,
    detectedAt:    new Date().toISOString(),
  };
}

function detectImpressionSpike(
  current: KpiSnapshot,
  baseline: KpiSnapshot,
  campaignId: string,
  campaignName: string,
): Anomaly | null {
  if (baseline.impressions < 100) return null;
  const pct = changePercent(current.impressions, baseline.impressions);
  if (pct <= 0) return null;
  const severity = classifySeverity(pct, THRESHOLDS.impressionSpike);
  if (!severity) return null;

  return {
    type:          'impression_spike',
    severity:      'medium',
    confidence:    0.85,
    campaignId,
    campaignName,
    metric:        'impressions',
    currentValue:  current.impressions,
    baselineValue: baseline.impressions,
    changePercent: Math.round(pct),
    message:       `Impressions spiked ${Math.round(pct)}% vs baseline — verify targeting hasn't broadened unexpectedly.`,
    detectedAt:    new Date().toISOString(),
  };
}

// ── Dedup: keep highest-severity anomaly per type per campaign ────────────────

function deduplicateAnomalies(anomalies: Anomaly[]): Anomaly[] {
  const severityRank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
  const seen = new Map<string, Anomaly>();
  for (const a of anomalies) {
    const key = `${a.campaignId}:${a.type}`;
    const existing = seen.get(key);
    if (!existing || (severityRank[a.severity] ?? 0) > (severityRank[existing.severity] ?? 0)) {
      seen.set(key, a);
    }
  }
  return Array.from(seen.values()).sort((a, b) => {
    const sr = severityRank;
    return (sr[b.severity] ?? 0) - (sr[a.severity] ?? 0);
  });
}

// ── Public API ─────────────────────────────────────────────────────────────────

export interface CampaignKpiPair {
  campaignId:   string;
  campaignName: string;
  current:      KpiSnapshot;
  baseline:     KpiSnapshot;
}

export function detectAnomalies(
  campaigns: CampaignKpiPair[],
  currentPeriod:  { start: string; end: string },
  baselinePeriod: { start: string; end: string },
): AnomalyDetectionResult {
  const raw: Anomaly[] = [];

  for (const { campaignId, campaignName, current, baseline } of campaigns) {
    const detectors = [
      detectSpendSpike,
      detectRoasDrop,
      detectCtrAnomaly,
      detectConversionDrop,
      detectTrafficCollapse,
      detectImpressionSpike,
    ];
    for (const detect of detectors) {
      const anomaly = detect(current, baseline, campaignId, campaignName);
      if (anomaly) raw.push(anomaly);
    }
  }

  return {
    anomalies:  deduplicateAnomalies(raw),
    analyzed:   campaigns.length,
    period: {
      current:  currentPeriod,
      baseline: baselinePeriod,
    },
    detectedAt: new Date().toISOString(),
  };
}

export function detectSingleCampaign(
  campaignId: string,
  campaignName: string,
  current: KpiSnapshot,
  baseline: KpiSnapshot,
): Anomaly[] {
  return detectAnomalies(
    [{ campaignId, campaignName, current, baseline }],
    { start: '', end: '' },
    { start: '', end: '' },
  ).anomalies;
}

// Sort anomalies for display (critical first)
export function prioritizeAnomalies(anomalies: Anomaly[]): Anomaly[] {
  const rank: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
  return [...anomalies].sort((a, b) => (rank[b.severity] ?? 0) - (rank[a.severity] ?? 0));
}

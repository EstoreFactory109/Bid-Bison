import type { KpiSnapshot, KpiClassification, HealthStatus } from '../types/advertising.types.js';

interface ThresholdConfig {
  good:    (v: number) => boolean;
  warning: (v: number) => boolean;
  message: (v: number, s: HealthStatus) => string;
}

// Industry benchmark thresholds for Amazon advertising KPIs
const THRESHOLDS: Record<string, ThresholdConfig> = {
  acos: {
    good:    v => v <= 25,
    warning: v => v <= 40,
    message: (v, s) =>
      s === 'good'    ? `ACoS ${v}% is excellent` :
      s === 'warning' ? `ACoS ${v}% is elevated — consider bid reduction` :
                        `ACoS ${v}% is critically high`,
  },
  roas: {
    good:    v => v >= 4,
    warning: v => v >= 2,
    message: (v, s) =>
      s === 'good'    ? `ROAS ${v} is strong` :
      s === 'warning' ? `ROAS ${v} is below the 4x target` :
                        `ROAS ${v} is critically low`,
  },
  ctr: {
    good:    v => v >= 0.35,
    warning: v => v >= 0.15,
    message: (v, s) =>
      s === 'good'    ? `CTR ${v}% is healthy` :
      s === 'warning' ? `CTR ${v}% is low — review ad copy and targeting` :
                        `CTR ${v}% is critically low`,
  },
  cvr: {
    good:    v => v >= 10,
    warning: v => v >= 5,
    message: (v, s) =>
      s === 'good'    ? `CVR ${v}% is strong` :
      s === 'warning' ? `CVR ${v}% needs improvement` :
                        `CVR ${v}% is critically low`,
  },
  cpc: {
    good:    v => v <= 1.0,
    warning: v => v <= 2.5,
    message: (v, s) =>
      s === 'good'    ? `CPC $${v} is efficient` :
      s === 'warning' ? `CPC $${v} is elevated` :
                        `CPC $${v} is very high — reduce bids`,
  },
};

export function classifyKpiValue(metric: string, value: number): HealthStatus {
  const cfg = THRESHOLDS[metric];
  if (!cfg) return 'good';
  if (cfg.good(value))    return 'good';
  if (cfg.warning(value)) return 'warning';
  return 'critical';
}

export function classifyCampaignHealth(metrics: KpiSnapshot): KpiClassification {
  const flags: KpiClassification['flags'] = [];
  let totalScore = 0;
  let count = 0;

  for (const [metric, cfg] of Object.entries(THRESHOLDS)) {
    const value = (metrics as unknown as Record<string, number>)[metric];
    if (value === undefined || value === 0) continue;

    const status = classifyKpiValue(metric, value);
    const score  = status === 'good' ? 100 : status === 'warning' ? 60 : 20;
    totalScore += score;
    count++;

    if (status !== 'good') {
      flags.push({ metric, value, status, message: cfg.message(value, status) });
    }
  }

  if (metrics.impressions === 0) {
    flags.push({
      metric: 'impressions', value: 0, status: 'critical',
      message: 'No impressions recorded in this period',
    });
    count++;
  }

  const score: number = count > 0 ? Math.round(totalScore / count) : 100;
  const status: HealthStatus =
    score >= 80 ? 'excellent' :
    score >= 60 ? 'good' :
    score >= 40 ? 'warning' : 'critical';

  return { status, score, flags };
}

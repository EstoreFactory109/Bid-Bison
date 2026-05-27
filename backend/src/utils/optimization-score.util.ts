import type { KpiSnapshot, CampaignHealthScore, HealthStatus, GeneratedRecommendation } from '../types/advertising.types.js';
import { generateRecommendations, prioritizeRecommendations } from './recommendation.util.js';

// ── Thresholds ────────────────────────────────────────────────────────────────

const ACOS_THRESHOLDS   = { excellent: 20, good: 30, warning: 50 };   // % — lower is better
const ROAS_THRESHOLDS   = { excellent: 4,  good: 2,  warning: 1 };    // multiplier — higher is better
const CTR_THRESHOLDS    = { excellent: 0.5, good: 0.2, warning: 0.1 }; // % — higher is better
const CVR_THRESHOLDS    = { excellent: 10, good: 5,   warning: 2 };   // % — higher is better

// ── Weights (must sum to 1) ───────────────────────────────────────────────────

const WEIGHTS = {
  acos:     0.30,
  roas:     0.25,
  ctr:      0.15,
  cvr:      0.15,
  activity: 0.15,
};

// ── Component scorers (each returns 0–100) ────────────────────────────────────

function scoreAcos(acos: number, hasSpend: boolean): number {
  if (!hasSpend) return 50; // neutral if no spend
  if (acos <= 0) return 40; // sales but zero acos is suspicious
  if (acos <= ACOS_THRESHOLDS.excellent) return 100;
  if (acos <= ACOS_THRESHOLDS.good)      return 75;
  if (acos <= ACOS_THRESHOLDS.warning)   return 45;
  return Math.max(0, 30 - (acos - ACOS_THRESHOLDS.warning) * 0.5);
}

function scoreRoas(roas: number, hasSpend: boolean): number {
  if (!hasSpend) return 50;
  if (roas >= ROAS_THRESHOLDS.excellent) return 100;
  if (roas >= ROAS_THRESHOLDS.good)      return 70;
  if (roas >= ROAS_THRESHOLDS.warning)   return 40;
  return Math.max(0, 20 - (ROAS_THRESHOLDS.warning - roas) * 15);
}

function scoreCtr(ctr: number, hasImpressions: boolean): number {
  if (!hasImpressions) return 50;
  if (ctr >= CTR_THRESHOLDS.excellent) return 100;
  if (ctr >= CTR_THRESHOLDS.good)      return 75;
  if (ctr >= CTR_THRESHOLDS.warning)   return 45;
  return Math.max(0, 25 - (CTR_THRESHOLDS.warning - ctr) * 150);
}

function scoreCvr(cvr: number, hasClicks: boolean): number {
  if (!hasClicks) return 50;
  if (cvr >= CVR_THRESHOLDS.excellent) return 100;
  if (cvr >= CVR_THRESHOLDS.good)      return 70;
  if (cvr >= CVR_THRESHOLDS.warning)   return 40;
  return Math.max(0, 20 - (CVR_THRESHOLDS.warning - cvr) * 8);
}

function scoreActivity(metrics: KpiSnapshot): number {
  const { impressions, clicks, spend } = metrics;
  if (impressions > 5000 && clicks > 100 && spend > 10) return 100;
  if (impressions > 1000 && clicks > 20 && spend > 1)   return 80;
  if (impressions > 100  && spend > 0)                   return 55;
  if (impressions > 0)                                   return 30;
  return 0; // completely inactive
}

// ── Status classification ─────────────────────────────────────────────────────

function classifyScore(score: number): HealthStatus {
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 40) return 'warning';
  return 'critical';
}

// ── Public API ─────────────────────────────────────────────────────────────────

export function scoreCampaign(
  campaignId: string,
  campaignName: string,
  metrics: KpiSnapshot,
  adType?: string,
): CampaignHealthScore {
  const hasSpend      = metrics.spend > 0;
  const hasImpressions = metrics.impressions > 0;
  const hasClicks     = metrics.clicks > 0;

  const acosScore     = scoreAcos(metrics.acos, hasSpend);
  const roasScore     = scoreRoas(metrics.roas, hasSpend);
  const ctrScore      = scoreCtr(metrics.ctr, hasImpressions);
  const cvrScore      = scoreCvr(metrics.cvr, hasClicks);
  const activityScore = scoreActivity(metrics);

  const score = Math.round(
    acosScore     * WEIGHTS.acos +
    roasScore     * WEIGHTS.roas +
    ctrScore      * WEIGHTS.ctr +
    cvrScore      * WEIGHTS.cvr +
    activityScore * WEIGHTS.activity,
  );

  const status = classifyScore(score);

  const recs: GeneratedRecommendation[] = prioritizeRecommendations(
    generateRecommendations(metrics, campaignId, campaignName),
  );

  return {
    campaignId,
    campaignName,
    adType,
    score,
    status,
    metrics,
    breakdown: { acosScore, roasScore, ctrScore, cvrScore, activityScore },
    recommendations: recs,
    scoredAt: new Date().toISOString(),
  };
}

export function rankCampaigns(scores: CampaignHealthScore[]): CampaignHealthScore[] {
  return [...scores].sort((a, b) => a.score - b.score);
}

export function computePortfolioScore(scores: CampaignHealthScore[]): number {
  if (scores.length === 0) return 0;
  const totalSpend = scores.reduce((s, c) => s + c.metrics.spend, 0);
  if (totalSpend === 0) {
    return Math.round(scores.reduce((s, c) => s + c.score, 0) / scores.length);
  }
  const weightedSum = scores.reduce((s, c) => s + c.score * (c.metrics.spend / totalSpend), 0);
  return Math.round(weightedSum);
}

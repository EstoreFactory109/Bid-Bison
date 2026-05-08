import { advertisingRepository } from '../repositories/advertising.repository.js';
import { aiProvider } from '../lib/ai-provider.js';
import { scoreCampaign, rankCampaigns, computePortfolioScore } from '../utils/optimization-score.util.js';
import { detectAnomalies } from '../utils/anomaly-detection.util.js';
import type { CampaignKpiPair } from '../utils/anomaly-detection.util.js';
import { runSimulation } from '../utils/simulation.util.js';
import {
  buildOptimizationPrompt,
  buildInsightPrompt,
  buildAnomalyExplanationPrompt,
  buildTrendPredictionPrompt,
  buildRecommendationExplanationPrompt,
  mergeKpiSnapshots,
} from '../utils/ai-prompt.util.js';
import { generateRecommendations, prioritizeRecommendations } from '../utils/recommendation.util.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import type { RowDataPacket } from 'mysql2/promise';
import type {
  KpiSnapshot,
  CampaignHealthScore,
  AnomalyDetectionResult,
  SimulationInput,
  SimulationResult,
  AiRecommendation,
  AiRecommendationType,
  StrategicInsight,
  KpiTrendPrediction,
  KpiTrendPoint,
  OptimizationRecord,
  OptimizationContext,
  RecommendationSeverity,
} from '../types/advertising.types.js';

// ── Row → KpiSnapshot ─────────────────────────────────────────────────────────

function rowToKpi(r: RowDataPacket): KpiSnapshot {
  return {
    impressions: Number(r['impressions'] ?? 0),
    clicks:      Number(r['clicks'] ?? 0),
    spend:       Number(r['spend'] ?? 0),
    sales:       Number(r['sales'] ?? 0),
    orders:      Number(r['orders'] ?? 0),
    acos:        Number(r['acos'] ?? 0),
    roas:        Number(r['roas'] ?? 0),
    cpc:         Number(r['cpc'] ?? 0),
    ctr:         Number(r['ctr'] ?? 0),
    cvr:         Number(r['cvr'] ?? 0),
  };
}

// ── Date helpers ──────────────────────────────────────────────────────────────

function shiftDateRange(
  start: string,
  end: string,
): { start: string; end: string } {
  const startMs = new Date(start).getTime();
  const endMs   = new Date(end).getTime();
  const daysMs  = endMs - startMs;
  return {
    start: new Date(startMs - daysMs - 86_400_000).toISOString().split('T')[0]!,
    end:   new Date(startMs - 86_400_000).toISOString().split('T')[0]!,
  };
}

function formatDate(d: Date): string {
  return d.toISOString().split('T')[0]!;
}

// ── AI recommendation raw shape from Claude ───────────────────────────────────

interface RawAiRec {
  type?:             string;
  title?:            string;
  description?:      string;
  reasoning?:        string;
  confidence?:       number;
  priority?:         number;
  severity?:         string;
  campaignId?:       string;
  campaignName?:     string;
  affectedCampaigns?: string[];
  projectedImpact?:  Record<string, number | null>;
  suggestedAction?:  string;
}

interface RawInsight {
  type?:             string;
  title?:            string;
  summary?:          string;
  details?:          string;
  recommendations?:  string[];
  affectedCampaigns?: string[];
  priority?:         number;
}

// ── Service ───────────────────────────────────────────────────────────────────

export class AiOptimizationService {

  // ── 1. Campaign health scores ───────────────────────────────────────────────

  async scoreCampaigns(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    campaignId?: string,
  ): Promise<{ scores: CampaignHealthScore[]; portfolioScore: number }> {
    const snapshot = await advertisingRepository.getCampaignMetricsSnapshot(
      dbName, marketplaceId, startDate, endDate, campaignId,
    );

    const all = [...snapshot.sp, ...snapshot.sb, ...snapshot.sd] as RowDataPacket[];
    const seen = new Set<string>();
    const scores: CampaignHealthScore[] = [];

    for (const r of all) {
      const id = String(r['campaign_id'] ?? '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const metrics  = rowToKpi(r);
      const adType   = String(r['ad_type'] ?? '');
      const name     = String(r['campaign_name'] ?? id);
      scores.push(scoreCampaign(id, name, metrics, adType));
    }

    return {
      scores:         rankCampaigns(scores),
      portfolioScore: computePortfolioScore(scores),
    };
  }

  // ── 2. AI optimization recommendations ─────────────────────────────────────

  async generateRecommendations(
    dbName: string,
    userId: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<AiRecommendation[]> {
    const rows = await advertisingRepository.getTopCampaignsBySpend(
      dbName, marketplaceId, startDate, endDate, 20,
    );

    const campaigns: OptimizationContext['campaigns'] = rows.map((r) => ({
      campaignId:   String(r['campaign_id'] ?? ''),
      campaignName: String(r['campaign_name'] ?? ''),
      adType:       String(r['ad_type'] ?? ''),
      metrics:      rowToKpi(r),
    }));

    // Score campaigns and detect anomalies for richer context
    const scoredCampaigns = campaigns.map((c) => ({
      ...c,
      score: scoreCampaign(c.campaignId, c.campaignName, c.metrics, c.adType).score,
    }));

    const context: OptimizationContext = {
      dateRange:      { start: startDate, end: endDate },
      campaigns:      scoredCampaigns,
      accountMetrics: mergeKpiSnapshots(campaigns.map((c) => c.metrics)),
    };

    // Try AI first, fall back to rule-based
    if (aiProvider.isEnabled()) {
      try {
        const { messages, systemPrompt } = buildOptimizationPrompt(context);
        const rawRecs = await aiProvider.completeJson<RawAiRec[]>(messages, { systemPrompt, maxTokens: 3000 });

        const recs: AiRecommendation[] = (Array.isArray(rawRecs) ? rawRecs : []).map((r, i) => ({
          id:               `ai:${userId}:${marketplaceId}:${Date.now()}:${i}`,
          type:             (r.type as AiRecommendationType) ?? 'bid_optimization',
          title:            r.title ?? 'Optimization Recommendation',
          description:      r.description ?? '',
          reasoning:        r.reasoning ?? '',
          confidence:       Math.min(1, Math.max(0, r.confidence ?? 0.7)),
          priority:         Math.min(5, Math.max(1, Math.round(r.priority ?? 3))),
          severity:         (r.severity as RecommendationSeverity) ?? 'medium',
          campaignId:       r.campaignId ?? undefined,
          campaignName:     r.campaignName ?? undefined,
          affectedCampaigns: r.affectedCampaigns ?? [],
          projectedImpact:  {
            spendChange:  r.projectedImpact?.['spendChange']  ?? undefined,
            roasChange:   r.projectedImpact?.['roasChange']   ?? undefined,
            salesChange:  r.projectedImpact?.['salesChange']  ?? undefined,
            acosChange:   r.projectedImpact?.['acosChange']   ?? undefined,
          },
          suggestedAction:  r.suggestedAction ?? '',
          source:           'ai',
          generatedAt:      new Date().toISOString(),
        }));

        // Persist to optimization history
        await advertisingRepository.saveAiRecord(dbName, {
          alertType:     'AI_RECOMMENDATION',
          marketplaceId,
          message:       `${recs.length} AI recommendations generated`,
          metaData:      JSON.stringify({ userId, count: recs.length, dateRange: context.dateRange }),
        }).catch(() => null);

        return recs.sort((a, b) => a.priority - b.priority);
      } catch (err) {
        logger.warn('ai-optimization: AI recommendation failed, using rule-based fallback', {
          error: String(err),
        });
      }
    }

    // Rule-based fallback
    return this.buildRuleBasedRecommendations(campaigns, userId, marketplaceId);
  }

  private buildRuleBasedRecommendations(
    campaigns: OptimizationContext['campaigns'],
    userId: string,
    marketplaceId: string,
  ): AiRecommendation[] {
    const recs: AiRecommendation[] = [];

    for (const c of campaigns) {
      const generated = prioritizeRecommendations(
        generateRecommendations(c.metrics, c.campaignId, c.campaignName),
      );
      for (const rec of generated.slice(0, 2)) {
        recs.push({
          id:               `rule:${userId}:${marketplaceId}:${Date.now()}:${recs.length}`,
          type:             'bid_optimization',
          title:            rec.title,
          description:      rec.description,
          reasoning:        rec.description,
          confidence:       0.85,
          priority:         rec.priority,
          severity:         rec.severity,
          campaignId:       rec.campaign_id,
          campaignName:     rec.campaign_name,
          affectedCampaigns: rec.campaign_id ? [rec.campaign_id] : [],
          projectedImpact:  {},
          suggestedAction:  rec.suggested_action ?? '',
          source:           'rule_based',
          generatedAt:      new Date().toISOString(),
        });
      }
    }

    return recs.sort((a, b) => a.priority - b.priority).slice(0, 10);
  }

  // ── 3. Anomaly detection ────────────────────────────────────────────────────

  async detectAnomalies(
    dbName: string,
    marketplaceId: string,
    currentStart: string,
    currentEnd: string,
    baselineStart?: string,
    baselineEnd?: string,
  ): Promise<AnomalyDetectionResult> {
    const baseline = baselineStart && baselineEnd
      ? { start: baselineStart, end: baselineEnd }
      : shiftDateRange(currentStart, currentEnd);

    const [currentSnap, baselineSnap] = await Promise.all([
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, currentStart, currentEnd),
      advertisingRepository.getCampaignMetricsSnapshot(dbName, marketplaceId, baseline.start, baseline.end),
    ]);

    const currentMap = new Map<string, { kpi: KpiSnapshot; name: string }>();
    for (const r of [...currentSnap.sp, ...currentSnap.sb, ...currentSnap.sd] as RowDataPacket[]) {
      const id = String(r['campaign_id'] ?? '');
      if (!id) continue;
      currentMap.set(id, { kpi: rowToKpi(r), name: String(r['campaign_name'] ?? id) });
    }

    const baselineMap = new Map<string, KpiSnapshot>();
    for (const r of [...baselineSnap.sp, ...baselineSnap.sb, ...baselineSnap.sd] as RowDataPacket[]) {
      const id = String(r['campaign_id'] ?? '');
      if (id) baselineMap.set(id, rowToKpi(r));
    }

    const pairs: CampaignKpiPair[] = [];
    for (const [campaignId, { kpi: current, name }] of currentMap) {
      const bl = baselineMap.get(campaignId);
      if (bl) pairs.push({ campaignId, campaignName: name, current, baseline: bl });
    }

    return detectAnomalies(
      pairs,
      { start: currentStart, end: currentEnd },
      { start: baseline.start, end: baseline.end },
    );
  }

  // ── 4. Optimization simulation ──────────────────────────────────────────────

  async runSimulation(
    dbName: string,
    marketplaceId: string,
    input: SimulationInput,
    startDate?: string,
    endDate?: string,
  ): Promise<SimulationResult> {
    // If caller didn't provide metrics, fetch them
    if (!input.currentMetrics || input.currentMetrics.spend === 0) {
      const defaults = getDefaultDateRange();
      const sd = startDate ?? defaults.start_date;
      const ed = endDate   ?? defaults.end_date;
      const snap = await advertisingRepository.getCampaignMetricsSnapshot(
        dbName, marketplaceId, sd, ed, input.campaignId,
      );
      const rows = [...snap.sp, ...snap.sb, ...snap.sd] as RowDataPacket[];
      if (rows.length > 0) {
        input = { ...input, currentMetrics: rowToKpi(rows[0]!) };
      }
    }
    return runSimulation(input);
  }

  // ── 5. Strategic insights ───────────────────────────────────────────────────

  async getStrategicInsights(
    dbName: string,
    userId: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<StrategicInsight[]> {
    const rows = await advertisingRepository.getTopCampaignsBySpend(
      dbName, marketplaceId, startDate, endDate, 20,
    );

    const campaigns: OptimizationContext['campaigns'] = rows.map((r) => ({
      campaignId:   String(r['campaign_id'] ?? ''),
      campaignName: String(r['campaign_name'] ?? ''),
      adType:       String(r['ad_type'] ?? ''),
      metrics:      rowToKpi(r),
    }));

    const context: OptimizationContext = {
      dateRange:      { start: startDate, end: endDate },
      campaigns,
      accountMetrics: mergeKpiSnapshots(campaigns.map((c) => c.metrics)),
    };

    if (aiProvider.isEnabled()) {
      try {
        const { messages, systemPrompt } = buildInsightPrompt(context);
        const rawInsights = await aiProvider.completeJson<RawInsight[]>(messages, { systemPrompt, maxTokens: 2500 });

        const insights: StrategicInsight[] = (Array.isArray(rawInsights) ? rawInsights : []).map((r) => ({
          type:              r.type ?? 'portfolio_optimization',
          title:             r.title ?? 'Strategic Insight',
          summary:           r.summary ?? '',
          details:           r.details ?? '',
          recommendations:   r.recommendations ?? [],
          affectedCampaigns: r.affectedCampaigns ?? [],
          priority:          Math.min(5, Math.max(1, Math.round(r.priority ?? 3))),
          generatedAt:       new Date().toISOString(),
        }));

        await advertisingRepository.saveAiRecord(dbName, {
          alertType:     'AI_INSIGHT',
          marketplaceId,
          message:       `${insights.length} strategic insights generated`,
          metaData:      JSON.stringify({ userId, count: insights.length }),
        }).catch(() => null);

        return insights.sort((a, b) => a.priority - b.priority);
      } catch (err) {
        logger.warn('ai-optimization: strategic insights AI failed', { error: String(err) });
      }
    }

    // Fallback: derive structural insights from scores
    return this.buildRuleBasedInsights(campaigns);
  }

  private buildRuleBasedInsights(campaigns: OptimizationContext['campaigns']): StrategicInsight[] {
    const insights: StrategicInsight[] = [];
    const totalSpend = campaigns.reduce((s, c) => s + c.metrics.spend, 0);
    const wastedSpend = campaigns.filter((c) => c.metrics.spend > 10 && c.metrics.sales === 0);
    const lowRoas = campaigns.filter((c) => c.metrics.roas > 0 && c.metrics.roas < 1.5);

    if (wastedSpend.length > 0) {
      insights.push({
        type:              'budget_allocation',
        title:             `${wastedSpend.length} campaigns spending with zero sales`,
        summary:           `$${wastedSpend.reduce((s, c) => s + c.metrics.spend, 0).toFixed(2)} is being spent with no return.`,
        details:           `Campaigns: ${wastedSpend.slice(0, 5).map((c) => c.campaignName).join(', ')}`,
        recommendations:   ['Pause targeting keywords', 'Add negative keywords', 'Review campaign targeting settings'],
        affectedCampaigns: wastedSpend.map((c) => c.campaignId),
        priority:          1,
        generatedAt:       new Date().toISOString(),
      });
    }

    if (lowRoas.length > 0) {
      insights.push({
        type:              'portfolio_optimization',
        title:             `${lowRoas.length} campaigns with RoAS below 1.5x`,
        summary:           `These campaigns are not generating sufficient return on ad spend.`,
        details:           `Total spend on sub-1.5x RoAS campaigns: $${lowRoas.reduce((s, c) => s + c.metrics.spend, 0).toFixed(2)} of $${totalSpend.toFixed(2)} total.`,
        recommendations:   ['Reduce bids on low-performing keywords', 'Reallocate budget to higher-performing campaigns'],
        affectedCampaigns: lowRoas.map((c) => c.campaignId),
        priority:          2,
        generatedAt:       new Date().toISOString(),
      });
    }

    return insights;
  }

  // ── 6. Optimization history ─────────────────────────────────────────────────

  async getOptimizationHistory(
    dbName: string,
    marketplaceId: string,
    limit = 50,
    offset = 0,
  ): Promise<{ records: OptimizationRecord[]; total: number }> {
    const { rows, total } = await advertisingRepository.getAiHistory(
      dbName, marketplaceId, 'AI_', limit, offset,
    );

    const records: OptimizationRecord[] = (rows as RowDataPacket[]).map((r) => {
      let meta: Record<string, unknown> = {};
      try { meta = JSON.parse(String(r['meta_data'] ?? '{}')); } catch { /* ignore */ }
      return {
        id:            Number(r['id']),
        marketplaceId: String(r['marketplace_id'] ?? ''),
        type:          String(r['alert_type'] ?? ''),
        message:       String(r['message'] ?? ''),
        meta,
        createdAt:     String(r['created_at'] ?? ''),
      };
    });

    return { records, total };
  }

  // ── 7. Recommendation explanation ──────────────────────────────────────────

  async explainRecommendation(
    title: string,
    description: string,
    reasoning: string,
    metrics: Partial<KpiSnapshot>,
  ): Promise<Record<string, unknown>> {
    if (!aiProvider.isEnabled()) {
      return {
        plainExplanation:   description,
        whyItMatters:       reasoning,
        howToImplement:     [],
        whatToExpect:       'Follow the suggested action above.',
        risksIfIgnored:     'Performance may continue to decline without intervention.',
      };
    }

    const { messages, systemPrompt } = buildRecommendationExplanationPrompt(
      title, description, reasoning, metrics,
    );

    return aiProvider.completeJson<Record<string, unknown>>(messages, { systemPrompt, maxTokens: 1500 });
  }

  // ── 8. Trend prediction ─────────────────────────────────────────────────────

  async predictKpiTrend(
    dbName: string,
    marketplaceId: string,
    campaignId: string,
    metric: string,
    forecastDays = 7,
  ): Promise<KpiTrendPrediction> {
    const historyRows = await advertisingRepository.getKpiHistory(
      dbName, marketplaceId, 30, campaignId,
    );

    const validMetrics = new Set(['acos', 'roas', 'cpc', 'ctr', 'cvr', 'spend', 'sales', 'clicks', 'impressions']);
    const safeMetric = validMetrics.has(metric) ? metric : 'roas';

    const history: KpiTrendPoint[] = (historyRows as RowDataPacket[]).map((r) => ({
      date:        String(r['report_date'] ?? '').split('T')[0]!,
      value:       Number(r[safeMetric] ?? 0),
      isProjected: false,
    }));

    // Statistical trend: linear regression
    const n = history.length;
    let trend: KpiTrendPrediction['trend'] = 'stable';
    let confidence = 0.5;
    const prediction: KpiTrendPoint[] = [];

    if (n >= 7) {
      const xs = history.map((_, i) => i);
      const ys = history.map((p) => p.value);
      const xMean = xs.reduce((s, x) => s + x, 0) / n;
      const yMean = ys.reduce((s, y) => s + y, 0) / n;
      const slope = xs.reduce((s, x, i) => s + (x - xMean) * (ys[i]! - yMean), 0) /
                    xs.reduce((s, x) => s + (x - xMean) ** 2, 0);
      const intercept = yMean - slope * xMean;

      const changeOverPeriod = slope * n;
      const relativeChange = yMean !== 0 ? Math.abs(changeOverPeriod) / yMean : 0;

      if (relativeChange > 0.1) {
        trend = slope > 0 ? 'improving' : 'declining';
      }
      confidence = Math.min(0.9, 0.5 + relativeChange);

      for (let d = 1; d <= forecastDays; d++) {
        const projDate = new Date();
        projDate.setDate(projDate.getDate() + d);
        prediction.push({
          date:        formatDate(projDate),
          value:       Math.max(0, intercept + slope * (n + d - 1)),
          isProjected: true,
        });
      }
    }

    // Optionally enrich with AI narrative
    if (aiProvider.isEnabled() && history.length >= 7) {
      try {
        const { messages, systemPrompt } = buildTrendPredictionPrompt(
          history, safeMetric, campaignId, forecastDays,
        );
        const aiResult = await aiProvider.completeJson<{
          trend?: string; confidence?: number;
          projectedValues?: Array<{ daysFromNow: number; value: number }>;
        }>(messages, { systemPrompt, maxTokens: 800 });

        if (aiResult.trend) trend = aiResult.trend as KpiTrendPrediction['trend'];
        if (aiResult.confidence) confidence = aiResult.confidence;
        if (aiResult.projectedValues?.length) {
          const now = new Date();
          prediction.splice(0);
          for (const pv of aiResult.projectedValues) {
            const d = new Date(now);
            d.setDate(d.getDate() + pv.daysFromNow);
            prediction.push({ date: formatDate(d), value: pv.value, isProjected: true });
          }
        }
      } catch { /* keep statistical prediction */ }
    }

    return {
      campaignId,
      metric:       safeMetric,
      history,
      prediction,
      trend,
      confidence:   Math.round(confidence * 100) / 100,
      generatedAt:  new Date().toISOString(),
    };
  }
}

export const aiOptimizationService = new AiOptimizationService();

import type { KpiSnapshot, GeneratedRecommendation, RecommendationSeverity } from '../types/advertising.types.js';

interface RecommendationRule {
  type: string;
  title: string;
  check: (m: KpiSnapshot) => boolean;
  severity: RecommendationSeverity;
  priority: number;
  description: (m: KpiSnapshot) => string;
  suggested_action: string;
}

const RECOMMENDATION_RULES: RecommendationRule[] = [
  {
    type: 'HIGH_ACOS',
    title: 'High Advertising Cost of Sales',
    check: m => m.acos > 40 && m.spend > 0,
    severity: 'high',
    priority: 1,
    description: m => `ACoS is ${m.acos.toFixed(1)}%, above the 40% threshold. Underperforming keywords are likely driving this.`,
    suggested_action: 'Pause keywords with ACoS > 60%. Reduce bids on keywords with ACoS 40–60%.',
  },
  {
    type: 'WASTED_SPEND',
    title: 'Wasted Ad Spend Detected',
    check: m => m.spend > 50 && m.sales === 0,
    severity: 'critical',
    priority: 1,
    description: m => `$${m.spend.toFixed(2)} spent with zero sales. Targeting is not converting.`,
    suggested_action: 'Pause non-converting keywords. Add negative keywords for irrelevant search terms.',
  },
  {
    type: 'DECLINING_ROAS',
    title: 'Low Return on Ad Spend',
    check: m => m.roas > 0 && m.roas < 2,
    severity: 'high',
    priority: 2,
    description: m => `ROAS is ${m.roas.toFixed(2)}, below the minimum 2x target.`,
    suggested_action: 'Reduce bids on low-ROAS keywords. Reallocate budget to high-ROAS campaigns.',
  },
  {
    type: 'LOW_CTR',
    title: 'Low Click-Through Rate',
    check: m => m.ctr < 0.15 && m.impressions > 1000,
    severity: 'medium',
    priority: 3,
    description: m => `CTR is ${m.ctr.toFixed(2)}%, below the 0.15% benchmark. Ads may not be resonating with shoppers.`,
    suggested_action: 'Improve ad creative, refine keyword targeting, or switch to more relevant match types.',
  },
  {
    type: 'LOW_CVR',
    title: 'Low Conversion Rate',
    check: m => m.cvr < 5 && m.clicks > 50,
    severity: 'medium',
    priority: 3,
    description: m => `CVR is ${m.cvr.toFixed(1)}% — clicks are not converting to purchases.`,
    suggested_action: 'Review product listing quality, pricing competitiveness, and customer reviews.',
  },
  {
    type: 'LOW_IMPRESSIONS',
    title: 'Low Impression Volume',
    check: m => m.impressions < 100 && m.spend > 0,
    severity: 'medium',
    priority: 4,
    description: () => 'Very low impressions. Bids may be too low or keywords too restrictive.',
    suggested_action: 'Increase bids, broaden keyword match types, or add more relevant keywords.',
  },
  {
    type: 'INACTIVE_CAMPAIGN',
    title: 'No Recent Campaign Activity',
    check: m => m.impressions === 0 && m.clicks === 0 && m.spend === 0,
    severity: 'low',
    priority: 5,
    description: () => 'No impressions, clicks, or spend detected in the selected period.',
    suggested_action: 'Verify campaign status, daily budget, and bid settings.',
  },
];

export function generateRecommendations(
  metrics: KpiSnapshot,
  campaignId?: string,
  campaignName?: string,
): GeneratedRecommendation[] {
  return RECOMMENDATION_RULES
    .filter(rule => rule.check(metrics))
    .map(rule => ({
      type:            rule.type,
      severity:        rule.severity,
      priority:        rule.priority,
      title:           rule.title,
      description:     rule.description(metrics),
      suggested_action: rule.suggested_action,
      campaign_id:     campaignId,
      campaign_name:   campaignName,
      metrics_snapshot: {
        impressions: metrics.impressions,
        clicks:      metrics.clicks,
        spend:       metrics.spend,
        sales:       metrics.sales,
        acos:        metrics.acos,
        roas:        metrics.roas,
        ctr:         metrics.ctr,
        cvr:         metrics.cvr,
      },
    }));
}

export function prioritizeRecommendations(recs: GeneratedRecommendation[]): GeneratedRecommendation[] {
  const severityOrder: Record<RecommendationSeverity, number> = {
    critical: 0, high: 1, medium: 2, low: 3,
  };
  return [...recs].sort((a, b) => {
    const sev = severityOrder[a.severity] - severityOrder[b.severity];
    return sev !== 0 ? sev : a.priority - b.priority;
  });
}

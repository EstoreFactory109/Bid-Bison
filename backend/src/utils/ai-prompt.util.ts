import type {
  AiMessage,
  KpiSnapshot,
  Anomaly,
  OptimizationContext,
  KpiTrendPoint,
} from '../types/advertising.types.js';

// ── KPI formatters ────────────────────────────────────────────────────────────

function formatKpi(metrics: KpiSnapshot): string {
  return [
    `Spend: $${metrics.spend.toFixed(2)}`,
    `Sales: $${metrics.sales.toFixed(2)}`,
    `Orders: ${metrics.orders}`,
    `ACoS: ${metrics.acos.toFixed(1)}%`,
    `RoAS: ${metrics.roas.toFixed(2)}x`,
    `CTR: ${metrics.ctr.toFixed(2)}%`,
    `CVR: ${metrics.cvr.toFixed(1)}%`,
    `CPC: $${metrics.cpc.toFixed(2)}`,
    `Impressions: ${metrics.impressions.toLocaleString()}`,
    `Clicks: ${metrics.clicks.toLocaleString()}`,
  ].join(' | ');
}

function formatCampaignSummary(
  campaign: OptimizationContext['campaigns'][number],
): string {
  const parts = [
    `Campaign: "${campaign.campaignName}" (${campaign.campaignId}${campaign.adType ? `, ${campaign.adType}` : ''})`,
    `  KPIs: ${formatKpi(campaign.metrics)}`,
  ];
  if (campaign.score !== undefined) {
    parts.push(`  Health score: ${campaign.score}/100`);
  }
  if (campaign.anomalies && campaign.anomalies.length > 0) {
    const anomalySummary = campaign.anomalies
      .slice(0, 3)
      .map((a) => `${a.type}(${a.severity}, ${a.changePercent > 0 ? '+' : ''}${a.changePercent}%)`)
      .join(', ');
    parts.push(`  Active anomalies: ${anomalySummary}`);
  }
  return parts.join('\n');
}

// ── System context ────────────────────────────────────────────────────────────

const SYSTEM_CONTEXT = `You are an expert Amazon Advertising optimization assistant for an e-commerce analytics platform.
You analyze campaign performance data and provide structured, actionable recommendations.
Always be specific about KPI values, percentages, and expected outcomes.
Prioritize highest-impact, lowest-risk optimizations first.
Return only valid JSON — no markdown, no preamble, no trailing text.`;

// ── Prompt builders ───────────────────────────────────────────────────────────

export function buildOptimizationPrompt(context: OptimizationContext): {
  messages: AiMessage[];
  systemPrompt: string;
} {
  const topCampaigns = context.campaigns
    .sort((a, b) => (b.metrics.spend ?? 0) - (a.metrics.spend ?? 0))
    .slice(0, 15);

  const campaignSummaries = topCampaigns.map(formatCampaignSummary).join('\n\n');

  const accountKpi = context.accountMetrics
    ? `\nACCOUNT-LEVEL KPIs (${context.dateRange.start} to ${context.dateRange.end}):\n${formatKpi(context.accountMetrics)}`
    : '';

  const userMessage = `Analyze the following Amazon Advertising campaign data and return optimization recommendations.

DATE RANGE: ${context.dateRange.start} to ${context.dateRange.end}
TOTAL CAMPAIGNS ANALYZED: ${context.campaigns.length}
${accountKpi}

TOP CAMPAIGNS BY SPEND:
${campaignSummaries}

Return a JSON array of optimization recommendations with this exact schema:
[
  {
    "type": "bid_optimization" | "budget_optimization" | "targeting_expansion" | "keyword_harvest" | "negative_keyword" | "campaign_structure" | "bid_strategy_change" | "dayparting_suggestion",
    "title": "Short action title",
    "description": "Specific description referencing actual KPI values",
    "reasoning": "Data-driven explanation referencing specific campaigns and metrics",
    "confidence": 0.0-1.0,
    "priority": 1-5,
    "severity": "critical" | "high" | "medium" | "low",
    "campaignId": "campaign ID if specific to one campaign or null",
    "campaignName": "campaign name or null",
    "affectedCampaigns": ["campaign ID 1", "campaign ID 2"],
    "projectedImpact": {
      "spendChange": number or null,
      "roasChange": number or null,
      "salesChange": number or null,
      "acosChange": number or null
    },
    "suggestedAction": "Concrete step-by-step action to take"
  }
]

Return 3-8 recommendations sorted by priority (1=highest).`;

  return {
    messages:     [{ role: 'user', content: userMessage }],
    systemPrompt: SYSTEM_CONTEXT,
  };
}

export function buildInsightPrompt(context: OptimizationContext): {
  messages: AiMessage[];
  systemPrompt: string;
} {
  const campaignSummaries = context.campaigns
    .sort((a, b) => (b.metrics.spend ?? 0) - (a.metrics.spend ?? 0))
    .slice(0, 20)
    .map(formatCampaignSummary)
    .join('\n\n');

  const accountKpi = context.accountMetrics
    ? `ACCOUNT KPIs: ${formatKpi(context.accountMetrics)}`
    : '';

  const userMessage = `Generate strategic insights for this Amazon Advertising account.

DATE RANGE: ${context.dateRange.start} to ${context.dateRange.end}
${accountKpi}

CAMPAIGN DATA:
${campaignSummaries}

Return a JSON array of strategic insights:
[
  {
    "type": "portfolio_optimization" | "budget_allocation" | "seasonality" | "competitive_insight" | "structural_issue" | "growth_opportunity",
    "title": "Insight title",
    "summary": "2-3 sentence summary",
    "details": "Detailed analysis with specific numbers",
    "recommendations": ["Action 1", "Action 2", "Action 3"],
    "affectedCampaigns": ["campaign ID 1"],
    "priority": 1-5
  }
]

Return 3-6 insights sorted by priority (1=highest).`;

  return {
    messages:     [{ role: 'user', content: userMessage }],
    systemPrompt: SYSTEM_CONTEXT,
  };
}

export function buildAnomalyExplanationPrompt(
  anomalies: Anomaly[],
  currentMetrics: KpiSnapshot,
  campaignName: string,
): {
  messages: AiMessage[];
  systemPrompt: string;
} {
  const anomalySummaries = anomalies
    .map((a) => `- ${a.type}: ${a.message} (severity: ${a.severity}, confidence: ${(a.confidence * 100).toFixed(0)}%)`)
    .join('\n');

  const userMessage = `Explain the following anomalies for campaign "${campaignName}" and suggest corrective actions.

CURRENT METRICS: ${formatKpi(currentMetrics)}

DETECTED ANOMALIES:
${anomalySummaries}

Return a JSON object:
{
  "explanation": "Plain-language explanation of what is happening and likely causes",
  "rootCauses": ["Cause 1", "Cause 2"],
  "urgency": "immediate" | "soon" | "monitor",
  "correctionSteps": [
    { "step": 1, "action": "action text", "expectedOutcome": "outcome description" }
  ],
  "preventionTips": ["Tip 1", "Tip 2"]
}`;

  return {
    messages:     [{ role: 'user', content: userMessage }],
    systemPrompt: SYSTEM_CONTEXT,
  };
}

export function buildTrendPredictionPrompt(
  history: KpiTrendPoint[],
  metric: string,
  campaignName: string,
  forecastDays: number,
): {
  messages: AiMessage[];
  systemPrompt: string;
} {
  const historyStr = history
    .slice(-14) // last 14 data points
    .map((p) => `${p.date}: ${p.value.toFixed(3)}`)
    .join('\n');

  const userMessage = `Analyze the historical trend for metric "${metric}" of campaign "${campaignName}" and provide a ${forecastDays}-day forecast.

HISTORICAL DATA (most recent):
${historyStr}

Return a JSON object:
{
  "trend": "improving" | "stable" | "declining",
  "trendStrength": "strong" | "moderate" | "weak",
  "confidence": 0.0-1.0,
  "projectedValues": [
    { "daysFromNow": 1, "value": number },
    { "daysFromNow": 3, "value": number },
    { "daysFromNow": 7, "value": number }
  ],
  "analysis": "2-3 sentence trend analysis",
  "riskFactors": ["Risk 1", "Risk 2"]
}`;

  return {
    messages:     [{ role: 'user', content: userMessage }],
    systemPrompt: SYSTEM_CONTEXT,
  };
}

export function buildRecommendationExplanationPrompt(
  title: string,
  description: string,
  reasoning: string,
  metrics: Partial<KpiSnapshot>,
): {
  messages: AiMessage[];
  systemPrompt: string;
} {
  const metricsStr = Object.entries(metrics)
    .filter(([, v]) => v !== undefined && v !== 0)
    .map(([k, v]) => `${k}: ${typeof v === 'number' ? v.toFixed(2) : v}`)
    .join(', ');

  const userMessage = `Explain the following advertising recommendation in detail so a seller can understand it clearly.

RECOMMENDATION: ${title}
DESCRIPTION: ${description}
REASONING: ${reasoning}
SUPPORTING METRICS: ${metricsStr || 'N/A'}

Return a JSON object:
{
  "plainExplanation": "Simple explanation a non-technical seller can understand",
  "whyItMatters": "Business impact explanation",
  "howToImplement": ["Step 1", "Step 2", "Step 3"],
  "whatToExpect": "Expected outcome after implementing this recommendation",
  "risksIfIgnored": "Consequences of not acting on this recommendation"
}`;

  return {
    messages:     [{ role: 'user', content: userMessage }],
    systemPrompt: SYSTEM_CONTEXT,
  };
}

// Summarize multiple KpiSnapshots into one for account-level context
export function mergeKpiSnapshots(snapshots: KpiSnapshot[]): KpiSnapshot {
  if (snapshots.length === 0) {
    return { impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0, acos: 0, roas: 0, cpc: 0, ctr: 0, cvr: 0 };
  }
  const totals = snapshots.reduce((acc, m) => ({
    impressions: acc.impressions + m.impressions,
    clicks:      acc.clicks      + m.clicks,
    spend:       acc.spend       + m.spend,
    sales:       acc.sales       + m.sales,
    orders:      acc.orders      + m.orders,
    acos:        0, roas: 0, cpc: 0, ctr: 0, cvr: 0,
  }), { impressions: 0, clicks: 0, spend: 0, sales: 0, orders: 0, acos: 0, roas: 0, cpc: 0, ctr: 0, cvr: 0 });

  totals.acos = totals.sales > 0 ? (totals.spend / totals.sales) * 100 : 0;
  totals.roas = totals.spend > 0 ? totals.sales / totals.spend : 0;
  totals.cpc  = totals.clicks > 0 ? totals.spend / totals.clicks : 0;
  totals.ctr  = totals.impressions > 0 ? (totals.clicks / totals.impressions) * 100 : 0;
  totals.cvr  = totals.clicks > 0 ? (totals.orders / totals.clicks) * 100 : 0;

  return {
    impressions: totals.impressions,
    clicks:      totals.clicks,
    spend:       Math.round(totals.spend * 100) / 100,
    sales:       Math.round(totals.sales * 100) / 100,
    orders:      totals.orders,
    acos:        Math.round(totals.acos * 100) / 100,
    roas:        Math.round(totals.roas * 100) / 100,
    cpc:         Math.round(totals.cpc * 100) / 100,
    ctr:         Math.round(totals.ctr * 100) / 100,
    cvr:         Math.round(totals.cvr * 100) / 100,
  };
}

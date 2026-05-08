import type { SimulationInput, SimulationResult, SimulationType } from '../types/advertising.types.js';

// ── Bid adjustment simulation ─────────────────────────────────────────────────
// Assumes: higher bid → more auctions won → more impressions → more clicks
// Uses sub-linear scaling: a 50% bid increase won't give 50% more traffic
// because of competition and budget constraints.

function simulateBidAdjustment(input: SimulationInput): SimulationResult {
  const { currentMetrics: metrics, adjustment, campaignId, campaignName } = input;
  const pct = adjustment.bidChangePercent ?? 0;

  // Impression and click response uses sqrt scaling (diminishing returns)
  const scaleFactor = pct > 0
    ? 1 + (Math.sqrt(1 + pct / 100) - 1) * 0.6
    : 1 - (1 - Math.sqrt(1 - Math.min(Math.abs(pct) / 100, 0.99))) * 0.6;

  const cpcMultiplier   = 1 + (pct / 100) * 0.8; // CPC increases more linearly
  const projectedClicks = Math.round(metrics.clicks * scaleFactor);
  const projectedCpc    = metrics.cpc * cpcMultiplier;
  const projectedSpend      = projectedClicks * projectedCpc;

  // CVR stays constant — bid doesn't affect on-page conversion
  const projectedOrders = Math.round(projectedClicks * (metrics.cvr / 100));
  const projectedSales  = metrics.orders > 0
    ? projectedOrders * (metrics.sales / metrics.orders)
    : projectedOrders * (metrics.cpc * 3); // rough estimate if no sales history

  const projectedRoas  = projectedSpend > 0 ? projectedSales / projectedSpend : 0;
  const projectedAcos  = projectedSales > 0 ? (projectedSpend / projectedSales) * 100 : 0;

  const spendDelta = metrics.spend > 0 ? ((projectedSpend - metrics.spend) / metrics.spend) * 100 : 0;
  const salesDelta = metrics.sales > 0 ? ((projectedSales - metrics.sales) / metrics.sales) * 100 : 0;
  const roasDelta  = metrics.roas > 0  ? ((projectedRoas  - metrics.roas)  / metrics.roas)  * 100 : 0;

  const direction = pct > 0 ? `increase of ${pct.toFixed(1)}%` : `decrease of ${Math.abs(pct).toFixed(1)}%`;
  const confidence = metrics.clicks >= 100 ? 0.82 : metrics.clicks >= 30 ? 0.65 : 0.45;

  return {
    campaignId,
    campaignName,
    simulationType:     'bid_adjustment',
    projectedSpend:     Math.round(projectedSpend * 100) / 100,
    projectedSales:     Math.round(projectedSales * 100) / 100,
    projectedRoas:      Math.round(projectedRoas * 100) / 100,
    projectedAcos:      Math.round(projectedAcos * 100) / 100,
    projectedClicks,
    projectedOrders,
    spendDeltaPercent:  Math.round(spendDelta * 10) / 10,
    salesDeltaPercent:  Math.round(salesDelta * 10) / 10,
    roasDeltaPercent:   Math.round(roasDelta * 10) / 10,
    confidence,
    explanation: `A bid ${direction} is projected to change clicks by ${((scaleFactor - 1) * 100).toFixed(0)}%, spend by ${Math.round(spendDelta)}%, and sales by ${Math.round(salesDelta)}%. CVR is assumed constant.`,
    simulatedAt: new Date().toISOString(),
  };
}

// ── Budget change simulation ──────────────────────────────────────────────────
// Assumes: more budget → more daily hours running → proportional volume increase
// Capped: doubling budget won't double sales if campaign is already unconstrained.

function simulateBudgetChange(input: SimulationInput): SimulationResult {
  const { currentMetrics: metrics, adjustment, campaignId, campaignName, currentBudget } = input;

  const newBudget = adjustment.newBudget
    ?? (currentBudget ?? metrics.spend) * (1 + (adjustment.budgetChangePercent ?? 0) / 100);
  const oldBudget = currentBudget ?? metrics.spend;

  if (oldBudget <= 0) {
    return buildNeutralResult(input, 'budget_change', 'Insufficient baseline data for budget simulation.');
  }

  const budgetRatio = newBudget / oldBudget;
  // If budget was a constraint, volume increases proportionally (up to a cap)
  const volumeScale = Math.min(budgetRatio, 1 + (budgetRatio - 1) * 0.75);

  const projectedSpend   = Math.min(metrics.spend * volumeScale, newBudget);
  const projectedClicks  = Math.round(metrics.clicks * volumeScale);
  const projectedOrders  = Math.round(metrics.orders * volumeScale);
  const projectedSales   = Math.round(metrics.sales * volumeScale * 100) / 100;
  const projectedRoas    = projectedSpend > 0 ? projectedSales / projectedSpend : metrics.roas;
  const projectedAcos    = projectedSales > 0 ? (projectedSpend / projectedSales) * 100 : metrics.acos;

  const spendDelta = metrics.spend > 0 ? ((projectedSpend - metrics.spend) / metrics.spend) * 100 : 0;
  const salesDelta = metrics.sales > 0 ? ((projectedSales - metrics.sales) / metrics.sales) * 100 : 0;
  const roasDelta  = metrics.roas > 0  ? ((projectedRoas  - metrics.roas)  / metrics.roas)  * 100 : 0;

  const confidence = metrics.spend > 10 ? 0.78 : 0.50;

  return {
    campaignId,
    campaignName,
    simulationType:     'budget_change',
    projectedSpend:     Math.round(projectedSpend * 100) / 100,
    projectedSales,
    projectedRoas:      Math.round(projectedRoas * 100) / 100,
    projectedAcos:      Math.round(projectedAcos * 100) / 100,
    projectedClicks,
    projectedOrders,
    spendDeltaPercent:  Math.round(spendDelta * 10) / 10,
    salesDeltaPercent:  Math.round(salesDelta * 10) / 10,
    roasDeltaPercent:   Math.round(roasDelta * 10) / 10,
    confidence,
    explanation: `Budget change from $${oldBudget.toFixed(2)} to $${newBudget.toFixed(2)} is projected to scale campaign volume by ~${((volumeScale - 1) * 100).toFixed(0)}%. CPC and CVR are assumed constant.`,
    simulatedAt: new Date().toISOString(),
  };
}

// ── Spend reallocation simulation ─────────────────────────────────────────────
// Models moving budget from a lower-performing campaign to this one.

function simulateSpendReallocation(input: SimulationInput): SimulationResult {
  const { currentMetrics: metrics, adjustment, campaignId, campaignName } = input;
  const addedSpend = adjustment.newBudget ?? 0;
  if (addedSpend <= 0) {
    return buildNeutralResult(input, 'spend_reallocation', 'newBudget must represent the spend to be reallocated.');
  }

  const clicksPerDollar = metrics.spend > 0 ? metrics.clicks / metrics.spend : 0;
  const addedClicks     = Math.round(addedSpend * clicksPerDollar);
  const projectedClicks = metrics.clicks + addedClicks;
  const projectedSpend  = metrics.spend + addedSpend;
  const projectedOrders = Math.round(projectedClicks * (metrics.cvr / 100));
  const projectedSales  = metrics.orders > 0
    ? projectedOrders * (metrics.sales / metrics.orders)
    : projectedOrders * metrics.cpc * 2.5;

  const projectedRoas = projectedSpend > 0 ? projectedSales / projectedSpend : 0;
  const projectedAcos = projectedSales > 0 ? (projectedSpend / projectedSales) * 100 : 0;
  const spendDelta    = metrics.spend > 0 ? ((projectedSpend - metrics.spend) / metrics.spend) * 100 : 0;
  const salesDelta    = metrics.sales > 0 ? ((projectedSales - metrics.sales) / metrics.sales) * 100 : 0;
  const roasDelta     = metrics.roas > 0  ? ((projectedRoas  - metrics.roas)  / metrics.roas)  * 100 : 0;

  const confidence = metrics.clicks >= 100 ? 0.75 : 0.50;

  return {
    campaignId,
    campaignName,
    simulationType:     'spend_reallocation',
    projectedSpend:     Math.round(projectedSpend * 100) / 100,
    projectedSales:     Math.round(projectedSales * 100) / 100,
    projectedRoas:      Math.round(projectedRoas * 100) / 100,
    projectedAcos:      Math.round(projectedAcos * 100) / 100,
    projectedClicks,
    projectedOrders,
    spendDeltaPercent:  Math.round(spendDelta * 10) / 10,
    salesDeltaPercent:  Math.round(salesDelta * 10) / 10,
    roasDeltaPercent:   Math.round(roasDelta * 10) / 10,
    confidence,
    explanation: `Reallocating $${addedSpend.toFixed(2)} to this campaign at the current CPC of $${metrics.cpc.toFixed(2)} would yield ~${addedClicks} additional clicks and ~${projectedOrders - metrics.orders} more orders.`,
    simulatedAt: new Date().toISOString(),
  };
}

// ── Neutral fallback ──────────────────────────────────────────────────────────

function buildNeutralResult(
  input: SimulationInput,
  type: SimulationType,
  reason: string,
): SimulationResult {
  const { currentMetrics: metrics, campaignId, campaignName } = input;
  return {
    campaignId,
    campaignName,
    simulationType:    type,
    projectedSpend:    metrics.spend,
    projectedSales:    metrics.sales,
    projectedRoas:     metrics.roas,
    projectedAcos:     metrics.acos,
    projectedClicks:   metrics.clicks,
    projectedOrders:   metrics.orders,
    spendDeltaPercent: 0,
    salesDeltaPercent: 0,
    roasDeltaPercent:  0,
    confidence:        0,
    explanation:       reason,
    simulatedAt:       new Date().toISOString(),
  };
}

// ── Public API ─────────────────────────────────────────────────────────────────

export function runSimulation(input: SimulationInput): SimulationResult {
  switch (input.simulationType) {
    case 'bid_adjustment':     return simulateBidAdjustment(input);
    case 'budget_change':      return simulateBudgetChange(input);
    case 'spend_reallocation': return simulateSpendReallocation(input);
    default:
      return buildNeutralResult(input, input.simulationType, `Unknown simulation type: ${input.simulationType}`);
  }
}

export function runBatchSimulations(inputs: SimulationInput[]): SimulationResult[] {
  return inputs.map(runSimulation);
}

// Summarize a batch of simulations into an aggregate impact estimate
export function aggregateSimulationImpact(results: SimulationResult[]): {
  totalSpendDelta:   number;
  totalSalesDelta:   number;
  avgRoasDelta:      number;
  avgConfidence:     number;
} {
  if (results.length === 0) {
    return { totalSpendDelta: 0, totalSalesDelta: 0, avgRoasDelta: 0, avgConfidence: 0 };
  }
  const totalSpendDelta = results.reduce((s, r) => s + (r.projectedSpend - 0), 0);
  const totalSalesDelta = results.reduce((s, r) => s + (r.projectedSales - 0), 0);
  const avgRoasDelta    = results.reduce((s, r) => s + r.roasDeltaPercent, 0) / results.length;
  const avgConfidence   = results.reduce((s, r) => s + r.confidence, 0)       / results.length;
  return {
    totalSpendDelta: Math.round(totalSpendDelta * 100) / 100,
    totalSalesDelta: Math.round(totalSalesDelta * 100) / 100,
    avgRoasDelta:    Math.round(avgRoasDelta * 10) / 10,
    avgConfidence:   Math.round(avgConfidence * 100) / 100,
  };
}

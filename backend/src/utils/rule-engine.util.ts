import { evaluateAllConditions } from './condition-evaluator.util.js';
import type { SubRule, EvaluationResult } from '../types/advertising.types.js';

export function evaluateRule(
  rule: Pick<SubRule, 'criteria'>,
  metrics: Record<string, number>,
): EvaluationResult {
  return evaluateAllConditions(metrics, rule.criteria ?? []);
}

export function computeNewBid(
  currentBid: number,
  rule: Pick<SubRule, 'bid_change_type' | 'bid_value' | 'bid_value_type' | 'min_bid' | 'max_bid' | 'max_afford_bid'>,
): number {
  const { bid_change_type, bid_value = 0, bid_value_type, min_bid, max_bid, max_afford_bid } = rule;
  let newBid = currentBid;

  if (bid_value_type === 'PERCENTAGE') {
    const delta = currentBid * (bid_value / 100);
    if (bid_change_type === 'INCREASE') newBid = currentBid + delta;
    if (bid_change_type === 'DECREASE') newBid = currentBid - delta;
    if (bid_change_type === 'SET_TO')   newBid = bid_value;
  } else {
    if (bid_change_type === 'INCREASE') newBid = currentBid + bid_value;
    if (bid_change_type === 'DECREASE') newBid = currentBid - bid_value;
    if (bid_change_type === 'SET_TO')   newBid = bid_value;
  }

  // For DECREASE rules: if the current bid is already at/below the floor, don't
  // let the min_bid clamp raise it — that would turn a decrease rule into an
  // implicit increase.  Skip the clamp and return unchanged.
  if (bid_change_type === 'DECREASE' && min_bid !== undefined && currentBid <= min_bid) {
    return Math.max(0, Math.round(currentBid * 100) / 100);
  }
  if (min_bid !== undefined && newBid < min_bid) newBid = min_bid;
  if (max_bid !== undefined && newBid > max_bid) newBid = max_bid;
  if (max_afford_bid !== undefined && newBid > max_afford_bid) newBid = max_afford_bid;

  return Math.max(0, Math.round(newBid * 100) / 100);
}

export function computeNewBudget(
  currentBudget: number,
  increaseByPercentage: number,
  increasedBudgetAmount?: number,
): number {
  if (increasedBudgetAmount !== undefined && increasedBudgetAmount > 0) {
    return Math.max(0, Math.round((currentBudget + increasedBudgetAmount) * 100) / 100);
  }
  const delta = currentBudget * (increaseByPercentage / 100);
  return Math.max(0, Math.round((currentBudget + delta) * 100) / 100);
}

// Portfolio budget-cap math for portfolio rules. Unlike computeNewBudget (increase-only), this
// supports increase / decrease / set for both percent and fixed value, mirroring computeNewBid's
// structure. Optional min/max clamps bound the resulting cap.
export function computeNewPortfolioBudget(
  currentCap: number,
  action: 'INCREASE' | 'DECREASE' | 'SET_TO',
  valueType: 'PERCENTAGE' | 'FIXED',
  value: number,
  opts?: { min_cap?: number; max_cap?: number },
): number {
  let next = currentCap;
  if (valueType === 'PERCENTAGE') {
    const delta = currentCap * (value / 100);
    if (action === 'INCREASE') next = currentCap + delta;
    else if (action === 'DECREASE') next = currentCap - delta;
    else if (action === 'SET_TO') next = value;
  } else {
    if (action === 'INCREASE') next = currentCap + value;
    else if (action === 'DECREASE') next = currentCap - value;
    else if (action === 'SET_TO') next = value;
  }
  if (opts?.min_cap !== undefined && next < opts.min_cap) next = opts.min_cap;
  if (opts?.max_cap !== undefined && next > opts.max_cap) next = opts.max_cap;
  return Math.max(0, Math.round(next * 100) / 100);
}

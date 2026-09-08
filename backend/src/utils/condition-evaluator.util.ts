import type { RuleCondition, EvaluationResult } from '../types/advertising.types.js';

// Maps PHP rule attribute names to KpiSnapshot / metric row keys
const ATTR_MAP: Record<string, string> = {
  acos:                'acos',
  roas:                'roas',
  spends:              'spend',
  sales:               'sales',
  cpc:                 'cpc',
  cvr:                 'cvr',
  unit_ordered:        'orders',
  clicks:              'clicks',
  impressions:         'impressions',
  ctr:                 'ctr',
  ad_sales_percentage: 'ad_sales_percentage',
  total_sales:         'sales',
  total_orders:        'orders',
  total_acos:          'acos',
  // SB/SD AI Strategy signals — only present when the SB/SD bid workers compute them.
  ntb_order_share:     'ntb_order_share',
  cost_per_dpv:        'cost_per_dpv',
  // Inventory-guard signals — only present for a 'products'-scoped rule, which the
  // rule-evaluation worker computes from the stock and sales reports. Listed
  // explicitly even though the names already match their metric keys, so the set of
  // attributes the engine understands can be read off in one place.
  days_of_stock:       'days_of_stock',
  stock_qty:           'stock_qty',
  avg_daily_units:     'avg_daily_units',
};

export function evaluateOperator(actual: number, operator: string, threshold: number): boolean {
  switch (operator) {
    case '>=': return actual >= threshold;
    case '<=': return actual <= threshold;
    case '>':  return actual >  threshold;
    case '<':  return actual <  threshold;
    case '=':
    case '==': return actual === threshold;
    case '!=': return actual !== threshold;
    default:   return false;
  }
}

export function resolveAttribute(attribute: string, metrics: Record<string, number>): number {
  const key = ATTR_MAP[attribute] ?? attribute;
  return metrics[key] ?? 0;
}

function evaluateSingle(
  metrics: Record<string, number>,
  condition: RuleCondition,
): EvaluationResult['conditions'][number] {
  const actual  = resolveAttribute(condition.attribute, metrics);
  const passed  = evaluateOperator(actual, condition.operator, condition.value);
  return { attribute: condition.attribute, operator: condition.operator, threshold: condition.value, actual, passed };
}

// AND logic — all conditions must pass (matches PHP rule evaluation)
export function evaluateAllConditions(
  metrics: Record<string, number>,
  conditions: RuleCondition[],
): EvaluationResult {
  const results = conditions.map(c => evaluateSingle(metrics, c));
  return { passed: results.length > 0 && results.every(r => r.passed), conditions: results };
}

// OR logic — any condition passes
export function evaluateAnyCondition(
  metrics: Record<string, number>,
  conditions: RuleCondition[],
): EvaluationResult {
  const results = conditions.map(c => evaluateSingle(metrics, c));
  return { passed: results.some(r => r.passed), conditions: results };
}

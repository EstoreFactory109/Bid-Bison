/**
 * Sponsored Display ad groups whose bids Amazon sets itself.
 *
 * An SD ad group can carry an Amazon "optimization rule" (cost control, e.g. "Page visits"
 * with a goal cost per click). While that rule is on, the console shows the targets' bid as
 * "-" and Amazon refuses every bid update with "Cannot update bid for this targeting clause
 * when the ad group has an enabled optimization rule." The target object still carries a
 * stored `bid`, which bid-sync saves, so without this flag the app would show and try to
 * change a bid Amazon ignores.
 *
 * Two signals set the flag (both best-effort): the ad group's optimization rules read by
 * campaign-sync (`parseOptimizationRules`), and Amazon's refusal text on a bid update
 * (`isOptimizationRuleRefusal`).
 *
 * NOTE: the populated shape of GET /sd/adGroups/{id}/optimizationRules is not confirmed
 * (only `[]` was seen live). It is read defensively: anything unrecognised is "unknown",
 * which never sets the flag.
 */

export type BidControlRead =
  | { kind: 'controls'; goalCpc: number | null }
  | { kind: 'none' }
  | { kind: 'unknown' };

const RULE_KEYS = ['ruleConditions', 'state', 'optimizationRuleId', 'ruleId', 'ruleName', 'ruleAction'];

function isObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === 'object' && !Array.isArray(v);
}

/** The rules list from an answer: a plain array, or an object wrapping one. null = not recognised. */
function rulesOf(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (!isObject(raw)) return null;
  if (!Object.keys(raw).length) return []; // an empty 2xx body: no rules
  for (const k of ['optimizationRules', 'rules']) {
    if (Array.isArray(raw[k])) return raw[k] as unknown[];
  }
  // One rule answered on its own.
  if (RULE_KEYS.some((k) => k in raw)) return [raw];
  return null;
}

/** A rule is on when its state says enabled, or when it carries no state at all. */
function isOn(rule: Record<string, unknown>): boolean {
  const s = rule['state'] ?? rule['ruleState'] ?? rule['status'];
  if (s == null || s === '') return true;
  return String(s).toLowerCase() === 'enabled';
}

/** The goal cost per click of a rule: the threshold of its COST_PER_CLICK condition. */
function goalOf(rule: Record<string, unknown>): number | null {
  const conds = rule['ruleConditions'];
  if (!Array.isArray(conds)) return null;
  for (const c of conds) {
    if (!isObject(c)) continue;
    if (String(c['metricName'] ?? '').toUpperCase() !== 'COST_PER_CLICK') continue;
    const n = Number(c['threshold']);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

/**
 * Reads GET /sd/adGroups/{id}/optimizationRules. A non-empty list with any rule that is on
 * means Amazon sets the bids; the goal is the COST_PER_CLICK threshold when one is given.
 */
export function parseOptimizationRules(raw: unknown): BidControlRead {
  const rules = rulesOf(raw);
  if (rules == null) return { kind: 'unknown' };
  if (!rules.length) return { kind: 'none' };
  if (!rules.every((r) => isObject(r) && RULE_KEYS.some((k) => k in r))) return { kind: 'unknown' };
  const on = (rules as Array<Record<string, unknown>>).filter(isOn);
  if (!on.length) return { kind: 'none' };
  const goal = on.map(goalOf).find((g) => g != null) ?? null;
  return { kind: 'controls', goalCpc: goal };
}

/** Amazon's refusal of a bid update because the ad group has an optimization rule on. */
export function isOptimizationRuleRefusal(reason: unknown): boolean {
  return /enabled optimization rule/i.test(String(reason ?? ''));
}

/** The reason shown to the seller for a bid Amazon sets (no em dashes: seller-visible). */
export function amazonSetsBidMessage(goalCpc: number | null | undefined, currency: string, decimals = 2): string {
  const goal = goalCpc != null && Number(goalCpc) > 0 ? ` (goal CPC ${currency}${Number(goalCpc).toFixed(decimals)})` : '';
  return `Amazon sets this bid${goal}. Change it in the Amazon console.`;
}

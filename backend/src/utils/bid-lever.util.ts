/**
 * bid-lever.util.ts — "one strategy per lever" (ad expert review, Nov 2026).
 *
 * A manual Rule Book BID rule and an AI bid strategy must not both set bids on one campaign:
 * one lowers what the other raises. Rules for the other levers (search terms, budgets, stock,
 * pause/enable) may run beside an AI strategy. This file says which Rule Book sub-rules set
 * keyword/target bids and which campaigns they cover, exactly as the rule engine reads them.
 * Pure, leaf module (imports json.util only), for the tests and for the worker.
 */

import { safeJson } from './json.util.js';

/**
 * The Rule Book form's bid action tokens, mapped to the engine's canonical action. Shared
 * with the rule-evaluation worker (normalizeFormSubRule), so there is one list.
 */
export const FORM_BID_ACTIONS: Record<string, { type: string; valueType: string }> = {
  decrease_bids_percent: { type: 'DECREASE', valueType: 'PERCENTAGE' },
  decrease_bids_value:   { type: 'DECREASE', valueType: 'FIXED' },
  increase_bids_percent: { type: 'INCREASE', valueType: 'PERCENTAGE' },
  increase_bids_value:   { type: 'INCREASE', valueType: 'FIXED' },
  set_bids:              { type: 'SET_TO',   valueType: 'FIXED' },
};

/** Every action that changes a bid: the form tokens plus the canonical ones. */
export const BID_SETTING_ACTIONS: ReadonlySet<string> = new Set([
  ...Object.keys(FORM_BID_ACTIONS), 'INCREASE', 'DECREASE', 'SET_TO',
]);

/** Sub-rule scopes that never set a keyword/target bid (stock guard, campaign on/off, portfolio budget caps). */
const NON_BID_SCOPES = new Set(['products', 'campaigns', 'portfolios']);

/**
 * Whether this sub-rule changes keyword/target bids. The action class lives on the master
 * (`bid` / `budget` / `search_term`); legacy rows stored it on the sub-rule instead, which is
 * how the engine reads it too.
 */
export function setsBids(sub: Record<string, unknown>, masterRuleType: unknown): boolean {
  const master = String(masterRuleType ?? '');
  const scope = String(sub['rule_type'] ?? '');
  const actionClass = master === 'bid' || master === 'budget' || master === 'search_term' ? master : scope;
  if (actionClass !== 'bid') return false;
  if (NON_BID_SCOPES.has(scope)) return false;
  return BID_SETTING_ACTIONS.has(String(sub['bid_change_type'] ?? ''));
}

/**
 * The campaigns picked in the Rule Book form (`filtered_by.campaign_list`, an array of
 * {campaign_id, campaign_name}) as a {id: name} map. Null when the sub-rule is not in the form
 * shape or picks no campaign, and then the stored `campaign_list` column applies.
 */
export function formCampaignMap(filteredBy: unknown): Record<string, string> | null {
  const fb = safeJson<unknown>(filteredBy, null);
  if (!fb || Array.isArray(fb) || typeof fb !== 'object') return null;
  const campaigns = (fb as Record<string, unknown>)['campaign_list'];
  if (!Array.isArray(campaigns) || !campaigns.length) return null;
  const map: Record<string, string> = {};
  for (const c of campaigns as Array<Record<string, unknown> | null>) {
    const id = c?.['campaign_id'];
    if (id != null && id !== '') map[String(id)] = String(c?.['campaign_name'] ?? '');
  }
  return map;
}

/** The campaigns a sub-rule runs on, as the engine reads them: the form's pick first, else the stored list. */
export function subRuleCampaigns(sub: Record<string, unknown>): Record<string, string> {
  const fromForm = formCampaignMap(sub['filtered_by']);
  if (fromForm) return fromForm;
  const stored = safeJson<unknown>(sub['campaign_list'], {});
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, string> : {};
}

/** Every campaign whose bids this Rule Book rule sets (only its bid-setting sub-rules count). */
export function bidRuleCampaigns(subs: Array<Record<string, unknown>>, masterRuleType: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of subs) {
    if (!setsBids(s, masterRuleType)) continue;
    for (const [id, name] of Object.entries(subRuleCampaigns(s))) if (!(id in out) || (!out[id] && name)) out[id] = name;
  }
  return out;
}

/**
 * A Rule Book rule that switches on runs on the schedule: ACTIVE and not 'manual' (a manual
 * rule only runs when the seller presses Run). AI strategies are the other side, never this one.
 */
export function isScheduledBidRule(m: { rule_type?: unknown; rule_status?: unknown; rule_mode?: unknown }): boolean {
  const mode = String(m.rule_mode ?? '');
  if (mode === 'AI_STRATEGY' || mode === 'manual') return false;
  if (String(m.rule_status ?? '') !== 'ACTIVE') return false;
  const type = String(m.rule_type ?? '');
  // An empty type is a legacy row whose sub-rules carry the action class (setsBids reads it there).
  return type === 'bid' || type === '';
}

/**
 * The sub-rule with these campaigns taken out of its bid campaigns, or null when it holds
 * none of them. Both places the engine may read are cleaned (the form's pick and the stored
 * list), so the campaign cannot come back through the other one.
 */
export function withoutCampaigns(
  sub: Record<string, unknown>,
  ids: Iterable<string>,
): { filtered_by: string; campaign_list: string; left: number } | null {
  const drop = new Set([...ids].map(String));
  let changed = false;

  const fb = safeJson<unknown>(sub['filtered_by'], null);
  let nextFb: unknown = fb;
  if (fb && !Array.isArray(fb) && typeof fb === 'object' && Array.isArray((fb as Record<string, unknown>)['campaign_list'])) {
    const list = (fb as Record<string, unknown>)['campaign_list'] as Array<Record<string, unknown> | null>;
    const kept = list.filter((c) => !drop.has(String(c?.['campaign_id'] ?? '')));
    if (kept.length !== list.length) { changed = true; nextFb = { ...(fb as object), campaign_list: kept }; }
  }

  const stored = safeJson<unknown>(sub['campaign_list'], {});
  const map = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...(stored as Record<string, string>) } : {};
  for (const id of drop) if (id in map) { delete map[id]; changed = true; }

  if (!changed) return null;
  // The form's pick was what ran; emptied, the engine would fall back to the stored list,
  // which can hold campaigns the rule never ran on (add-campaigns writes it). Empty it too.
  const nextMap = formCampaignMap(sub['filtered_by']) && !formCampaignMap(nextFb) ? {} : map;
  const next = { ...sub, filtered_by: nextFb, campaign_list: nextMap };
  return {
    filtered_by: JSON.stringify(nextFb ?? []),
    campaign_list: JSON.stringify(nextMap),
    left: Object.keys(subRuleCampaigns(next)).length,
  };
}

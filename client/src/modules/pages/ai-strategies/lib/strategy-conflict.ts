/**
 * Reading the server's "two AI strategies on one campaign" refusal (409).
 *
 * The body carries `code` (STRATEGY_CONFLICT, or AUTOPILOT_OWNED when the other strategy is
 * Autopilot's) and `conflicts`: one row per campaign and strategy in the way. Pure, for the
 * tests.
 */

export interface StrategyConflict {
  campaign_id: string;
  campaign_name: string;
  strategy_id: number;
  strategy_name: string;
  autopilot: boolean;
  /** What sets the bids now: an AI strategy, or a Rule Book bid rule (one strategy per lever). */
  kind: OwnerKind;
}

export type OwnerKind = "strategy" | "rule";

export interface ConflictInfo {
  code: "STRATEGY_CONFLICT" | "AUTOPILOT_OWNED";
  message: string;
  conflicts: StrategyConflict[];
}

/** The conflict in a failed API result, or null when the failure is something else. */
export function conflictOf(res: { status?: boolean; body?: unknown } | null | undefined): ConflictInfo | null {
  if (!res || res.status) return null;
  const b = res.body as { code?: unknown; message?: unknown; conflicts?: unknown } | null | undefined;
  if (!b || (b.code !== "STRATEGY_CONFLICT" && b.code !== "AUTOPILOT_OWNED") || !Array.isArray(b.conflicts)) return null;
  return {
    code: b.code,
    message: String(b.message ?? ""),
    conflicts: (b.conflicts as StrategyConflict[]).map((c) => ({
      campaign_id: String(c.campaign_id),
      campaign_name: String(c.campaign_name || c.campaign_id),
      strategy_id: Number(c.strategy_id),
      strategy_name: String(c.strategy_name ?? ""),
      autopilot: !!c.autopilot,
      kind: c.kind === "rule" ? "rule" : "strategy",
    })),
  };
}

/** One row per campaign: the strategies that run it now. */
export function byCampaign(conflicts: StrategyConflict[]): Array<{ campaign_id: string; campaign_name: string; holders: StrategyConflict[] }> {
  const map = new Map<string, { campaign_id: string; campaign_name: string; holders: StrategyConflict[] }>();
  for (const c of conflicts) {
    const row = map.get(c.campaign_id) ?? { campaign_id: c.campaign_id, campaign_name: c.campaign_name, holders: [] };
    row.holders.push(c);
    map.set(c.campaign_id, row);
  }
  return [...map.values()];
}

/** A campaign Autopilot runs can only stay with Autopilot. */
export const canMove = (row: { holders: StrategyConflict[] }): boolean => !row.holders.some((h) => h.autopilot);

/** The seller's answer, as the retry sends it. */
export interface OwnerChoice {
  /** Move to the strategy being saved: sent as `take_over_campaign_ids`. */
  takeOver: string[];
  /** Stay where they are: left out of the request. */
  keepElsewhere: string[];
}

export function choiceOf(rows: Array<{ campaign_id: string; holders: StrategyConflict[] }>, moveIds: Set<string>): OwnerChoice {
  const takeOver: string[] = [];
  const keepElsewhere: string[] = [];
  for (const r of rows) (moveIds.has(r.campaign_id) && canMove(r) ? takeOver : keepElsewhere).push(r.campaign_id);
  return { takeOver, keepElsewhere };
}

/** `AI strategy "X"` / `Rule Book rule "Y"`. */
export const ownerName = (h: { kind: OwnerKind; strategy_name: string }): string =>
  `${h.kind === "rule" ? "Rule Book rule" : "AI strategy"} "${h.strategy_name}"`;

/** True when a Rule Book rule is on either side, so the wording is about bids, not strategies. */
export const isLeverConflict = (conflicts: StrategyConflict[], newKind: OwnerKind = "strategy"): boolean =>
  newKind === "rule" || conflicts.some((c) => c.kind === "rule");

/**
 * The Rule Book form's sub-rules with these campaigns taken out of their picked campaigns
 * (`filtered_by.campaign_list`), for "keep it where it is". `emptied` names the sub-rules
 * left with no campaign (the form cannot save those). Pure.
 */
export function withoutPickedCampaigns<T extends { rule_name?: string; filtered_by?: any }>(
  subRules: T[], ids: string[],
): { subRules: T[]; emptied: string[] } {
  const drop = new Set(ids.map(String));
  const emptied: string[] = [];
  const out = subRules.map((s) => {
    const list = s?.filtered_by?.campaign_list;
    if (!Array.isArray(list)) return s;
    const kept = list.filter((c: any) => !drop.has(String(c?.campaign_id ?? "")));
    if (kept.length === list.length) return s;
    if (!kept.length) emptied.push(String(s?.rule_name ?? ""));
    return { ...s, filtered_by: { ...s.filtered_by, campaign_list: kept } };
  });
  return { subRules: out, emptied };
}

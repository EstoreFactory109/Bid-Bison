import { describe, expect, it } from "vitest";
import {
  byCampaign, canMove, choiceOf, conflictOf, isLeverConflict, ownerName, withoutPickedCampaigns,
} from "../../modules/pages/ai-strategies/lib/strategy-conflict";
import { describe as describeChange } from "../../modules/pages/history/lib/describe";

const body = (code: string, conflicts: unknown[]) => ({ status: false, body: { code, message: "m", conflicts } });
const c = (campaign_id: string, strategy_id: number, autopilot = false, kind: "strategy" | "rule" = "strategy") =>
  ({ campaign_id, campaign_name: `Camp ${campaign_id}`, strategy_id, strategy_name: `S${strategy_id}`, autopilot, kind });

describe("strategy conflict (409)", () => {
  it("reads the server payload, and nothing else", () => {
    expect(conflictOf(body("STRATEGY_CONFLICT", [c("c1", 1)]))?.conflicts).toEqual([c("c1", 1)]);
    expect(conflictOf(body("AUTOPILOT_OWNED", [c("c1", 3, true)]))?.code).toBe("AUTOPILOT_OWNED");
    expect(conflictOf({ status: false, body: { message: "other" } })).toBeNull();
    expect(conflictOf({ status: true })).toBeNull();
    expect(conflictOf(null)).toBeNull();
  });

  it("groups by campaign; an Autopilot campaign cannot move", () => {
    const rows = byCampaign([c("c1", 1), c("c1", 2), c("c2", 3, true)]);
    expect(rows.map((r) => [r.campaign_id, r.holders.length, canMove(r)])).toEqual([["c1", 2, true], ["c2", 1, false]]);
  });

  it("the choice: chosen campaigns move, the rest (and Autopilot ones) stay", () => {
    const rows = byCampaign([c("c1", 1), c("c2", 3, true), c("c3", 2)]);
    expect(choiceOf(rows, new Set(["c1", "c2"]))).toEqual({ takeOver: ["c1"], keepElsewhere: ["c2", "c3"] });
  });
});

describe("one strategy per lever (AI strategy vs Rule Book bid rule)", () => {
  it("reads the kind, defaulting to an AI strategy", () => {
    const { kind: _k, ...old } = c("c1", 1);
    expect(conflictOf(body("STRATEGY_CONFLICT", [old]))?.conflicts[0]?.kind).toBe("strategy");
    expect(conflictOf(body("STRATEGY_CONFLICT", [c("c1", 7, false, "rule")]))?.conflicts[0]?.kind).toBe("rule");
  });

  it("words the owner and knows when it is about bids", () => {
    expect(ownerName(c("c1", 7, false, "rule"))).toBe('Rule Book rule "S7"');
    expect(ownerName(c("c1", 1))).toBe('AI strategy "S1"');
    expect(isLeverConflict([c("c1", 1)])).toBe(false);
    expect(isLeverConflict([c("c1", 1)], "rule")).toBe(true);
    expect(isLeverConflict([c("c1", 7, false, "rule")])).toBe(true);
  });

  it("keeping a campaign elsewhere takes it out of the form's sub-rules, naming any left empty", () => {
    const subs = [
      { rule_name: "A", filtered_by: { campaign_list: [{ campaign_id: "c1" }, { campaign_id: "c2" }] } },
      { rule_name: "B", filtered_by: { campaign_list: [{ campaign_id: "c1" }] } },
      { rule_name: "C", filtered_by: { campaign_list: [{ campaign_id: "c3" }] } },
    ];
    const out = withoutPickedCampaigns(subs, ["c1"]);
    expect(out.subRules.map((s) => s.filtered_by.campaign_list.map((x: { campaign_id: string }) => x.campaign_id))).toEqual([["c2"], [], ["c3"]]);
    expect(out.emptied).toEqual(["B"]);
    expect(out.subRules[2]).toBe(subs[2]);
  });
});

describe("History wording", () => {
  it("says which strategy runs the campaign now", () => {
    const d = describeChange({
      id: 1, ad_type: "SP", entity_type: "strategy", entity_id: "1", entity_label: "A", match_type: null,
      campaign_id: "c1", campaign_name: "Camp One", ad_group_name: null, field: "campaign_removed",
      old_value: "Reduce ACoS", new_value: "Scale Winners", source: "you", source_name: null, status: "applied",
      undo_of_id: null, undone_at: null, created_at: 1, can_undo: false, cant_undo_reason: "x",
    } as never, "$");
    expect(d.title).toBe('Campaign "Camp One" taken out of "Reduce ACoS", only "Scale Winners" runs it now');
  });
});

import { describe, expect, it } from "vitest";
import { byCampaign, canMove, choiceOf, conflictOf } from "../../modules/pages/ai-strategies/lib/strategy-conflict";
import { describe as describeChange } from "../../modules/pages/history/lib/describe";

const body = (code: string, conflicts: unknown[]) => ({ status: false, body: { code, message: "m", conflicts } });
const c = (campaign_id: string, strategy_id: number, autopilot = false) =>
  ({ campaign_id, campaign_name: `Camp ${campaign_id}`, strategy_id, strategy_name: `S${strategy_id}`, autopilot });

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

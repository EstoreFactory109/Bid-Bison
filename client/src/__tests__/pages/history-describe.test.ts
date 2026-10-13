import { describe as suite, it, expect } from "vitest";
import { describe, undoQuestion, dayHeading, whoDidIt, type HistoryItem } from "../../modules/pages/history/lib/describe";

const item = (over: Partial<HistoryItem>): HistoryItem => ({
  id: 1, ad_type: "SP", entity_type: "keyword", entity_id: "k1", entity_label: "running shoes",
  match_type: "EXACT", campaign_id: "c1", campaign_name: "Shoes", ad_group_name: null,
  field: "bid", old_value: "0.5", new_value: "0.65", source: "you", source_name: null,
  status: "done", undo_of_id: null, undone_at: null, created_at: 1_760_000_000,
  can_undo: true, cant_undo_reason: null, ...over,
});

suite("History wording", () => {
  it("says a bid went up, with before and after", () => {
    const d = describe(item({}), "$");
    expect(d.kind).toBe("up");
    expect(d.title).toBe('Bid for keyword "running shoes" went up');
    expect(d.fromTo).toEqual({ from: "$0.50", to: "$0.65" });
  });

  it("says a budget went down", () => {
    const d = describe(item({ entity_type: "campaign", entity_label: "Summer", field: "budget", old_value: "40", new_value: "30" }), "€");
    expect(d.kind).toBe("down");
    expect(d.title).toBe('Daily budget for campaign "Summer" went down');
    expect(d.fromTo).toEqual({ from: "€40.00", to: "€30.00" });
  });

  it("says something was paused or turned on", () => {
    expect(describe(item({ entity_type: "campaign", entity_label: "Summer", field: "state", new_value: "PAUSED" }), "$").title)
      .toBe('Campaign "Summer" was paused');
    expect(describe(item({ field: "state", new_value: "ENABLED" }), "$").kind).toBe("on");
  });

  it("says a keyword was added, and a negative blocks a term", () => {
    expect(describe(item({ field: "created", old_value: null, new_value: "0.4" }), "$").title)
      .toBe('New keyword "running shoes" added at $0.40');
    expect(describe(item({ entity_type: "negative_keyword", entity_label: "free", field: "created", new_value: null }), "$").kind)
      .toBe("blocked");
  });

  it("says a strategy was switched", () => {
    expect(describe(item({ entity_type: "strategy", field: "strategy", old_value: "Reduce ACoS", new_value: "Scale Winners" }), "$").title)
      .toBe('Strategy changed from "Reduce ACoS" to "Scale Winners"');
  });

  it("names who did it", () => {
    expect(whoDidIt({ source: "you", source_name: null, undo_of_id: null }).who).toBe("You");
    expect(whoDidIt({ source: "you", source_name: null, undo_of_id: 4 }).who).toBe("You (undo)");
    expect(whoDidIt({ source: "rule", source_name: "Scale Winners", undo_of_id: null }).who).toBe('Bid Bison (rule "Scale Winners")');
    expect(whoDidIt({ source: "stock_guard", source_name: null, undo_of_id: null }).byYou).toBe(false);
    expect(whoDidIt({ source: "autopilot", source_name: "Monthly budget", undo_of_id: null }).who).toBe("Autopilot (Monthly budget)");
  });

  it("asks one plain question before undoing", () => {
    expect(undoQuestion(item({}), "$").question).toBe("Put the bid back to $0.50?");
    expect(undoQuestion(item({ field: "state", old_value: "ENABLED", new_value: "PAUSED" }), "$").question)
      .toBe('Turn keyword "running shoes" back on?');
    expect(undoQuestion(item({ entity_type: "negative_keyword", entity_label: "free", field: "created" }), "$").warning)
      .toMatch(/for good/);
  });

  it("heads days as Today / Yesterday / a date", () => {
    const now = new Date(2026, 9, 13, 15, 0, 0);
    const at = (d: Date) => Math.floor(d.getTime() / 1000);
    expect(dayHeading(at(new Date(2026, 9, 13, 1, 0)), now)).toBe("Today");
    expect(dayHeading(at(new Date(2026, 9, 12, 23, 0)), now)).toBe("Yesterday");
    expect(dayHeading(at(new Date(2026, 9, 6, 9, 0)), now)).not.toMatch(/Today|Yesterday/);
  });
});

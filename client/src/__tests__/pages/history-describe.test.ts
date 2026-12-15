import { describe as suite, it, expect } from "vitest";
import { describe, undoQuestion, dayHeading, whoDidIt, effectLine, verdictKey, type HistoryItem } from "../../modules/pages/history/lib/describe";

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

  it("names product targets in the server's plain words, and ASINs in capitals", () => {
    // The server sends "Product B0..." / "Views remarketing, 90 days" (entityLabelFor).
    expect(describe(item({ entity_type: "target", entity_label: "Product B0F7LRFLK3" }), "$").title)
      .toBe("Bid for target Product B0F7LRFLK3 went up");
    expect(describe(item({ entity_type: "target", entity_label: "Views remarketing, 90 days", field: "created", old_value: null, new_value: "0.4" }), "$").title)
      .toBe("New target Views remarketing, 90 days added at $0.40");
    // An older server's bare ASIN still reads in capitals.
    expect(describe(item({ entity_type: "negative_target", entity_label: "b0h8st9hgx", field: "created", new_value: null }), "$").title)
      .toBe("B0H8ST9HGX was blocked, your ads won't show for it");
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

  it("says what a change did, per day, with no em dashes", () => {
    const st = (days: number, clicks: number, spend: number, sales: number, orders: number, acos: number | null) =>
      ({ days, clicks, spend, sales, orders, acos });
    const bid = effectLine({ kind: "bid", days: 7, verdict: "worked", reason: null, too_soon: false,
      before: st(14, 200, 140, 280, 10, 50), after: st(7, 90, 49, 210, 7, 23.33) }, "$");
    expect(bid).toBe("In 7 days since: ACoS 50% → 23.33%, sales $20 → $30 a day, 90 clicks.");
    expect(effectLine({ kind: "bid", days: 0, verdict: "measuring", reason: null, too_soon: true, before: null, after: null }, "$"))
      .toMatch(/Too soon/);
    expect(effectLine({ kind: "blocked", days: 0, verdict: null, reason: null, too_soon: false, after: null,
      before: st(30, 60, 41.6, 0, 0, null) }, "£")).toBe("In the month before it was blocked it cost £41.6 for 0 orders. It costs nothing now.");
    expect(effectLine({ kind: "added", days: 3, verdict: null, reason: null, too_soon: false, before: null,
      after: st(3, 0, 0, 0, 0, null) }, "$")).toBe("No clicks yet in 3 days since it was added.");
    expect(effectLine(null, "$")).toBeNull();
    for (const t of [bid]) expect(t).not.toMatch(/—/);
  });
});

// That Mouse (UK), Dec 2026: "£2,152 for 710 orders" was the term across 185 campaigns, and a
// selling term moved to a manual campaign read like a waste block.
suite("blocked search terms", () => {
  const st = (spend: number, orders: number) => ({ days: 30, clicks: 20, spend, sales: 18, orders, acos: null });
  const blocked = (over: Record<string, unknown>) => ({ kind: "blocked" as const, days: 0, verdict: null, reason: null, too_soon: false, after: null, before: st(2.07, 1), ...over });

  it("says the numbers are this campaign's", () => {
    expect(effectLine(blocked({ scope: "campaign", before: st(41.6, 0) }), "£"))
      .toBe("In the month before it was blocked it cost £41.6 for 0 orders in this campaign. It costs nothing here now.");
    expect(effectLine(blocked({ scope: "account", before: { ...st(0, 0), clicks: 0 } }), "£"))
      .toBe("It had no spend across your account in the month before it was blocked.");
  });

  it("says a moved term was moved, with where it went, in the History title too", () => {
    const e = blocked({ scope: "campaign", moved_to: { campaign_name: "UK-ARTRARE-SP-KW", as: "keyword" } });
    const line = effectLine(e, "£");
    expect(line).toBe('It was added as a keyword in the manual campaign "UK-ARTRARE-SP-KW", and blocked here so the two campaigns do not compete for it. '
      + "In the month before, it cost £2.07 for 1 order in this campaign.");
    expect(line).not.toMatch(/—/);
    const d = describe(item({ entity_type: "negative_keyword", entity_label: "pokémon cards", field: "created", effect: e }), "£");
    expect(d.title).toBe('"pokémon cards" was moved to a manual campaign, so it is blocked in this automatic campaign');
    const plain = describe(item({ entity_type: "negative_keyword", entity_label: "pokémon cards", field: "created" }), "£");
    expect(plain.title).toBe("\"pokémon cards\" was blocked, your ads won't show for it");
  });
});

suite("Campaign renames", () => {
  it("say the old and new name, and offer to rename it back", () => {
    const i = item({ entity_type: "campaign", entity_label: "b-mate-campaign-test001", field: "name", old_value: "SP-Manual-Auto-TACTIK", new_value: "b-mate-campaign-test001" });
    expect(describe(i, "$").title).toBe('Campaign renamed from "SP-Manual-Auto-TACTIK" to "b-mate-campaign-test001"');
    expect(undoQuestion(i, "$").question).toBe('Rename it back to "SP-Manual-Auto-TACTIK"?');
  });
});

// That Mouse (UK), Oct 2026: bids and placements changed by another tool showed nowhere.
suite("changes made outside Bid Bison", () => {
  it("names the source plainly and keeps the before and after", () => {
    const i = item({ source: "outside", source_name: "Amazon console or another tool", old_value: "0.25", new_value: "0.45" });
    expect(whoDidIt(i)).toEqual({ who: "Outside Bid Bison (Amazon console or another tool)", byYou: false });
    expect(describe(i, "£")).toMatchObject({ kind: "up", fromTo: { from: "£0.25", to: "£0.45" } });
  });

  it("describes a placement change in percent", () => {
    const d = describe(item({ entity_type: "campaign", entity_label: "[ProductAI] Mice", field: "placement_top", old_value: "0", new_value: "20", source: "outside" }), "£");
    expect(d.title).toBe('Top of search placement for campaign "[ProductAI] Mice" went up');
    expect(d.fromTo).toEqual({ from: "0%", to: "20%" });
    expect(describe(item({ entity_type: "campaign", field: "placement_rest", old_value: "20", new_value: "0" }), "£").kind).toBe("down");
  });

  it("describes an off-Amazon reach change", () => {
    const d = describe(item({ entity_type: "campaign", entity_label: "Mice", field: "reach", old_value: "increase", new_value: "limit" }), "£");
    expect(d.title).toBe('Campaign "Mice" was limited to Amazon');
    expect(d.fromTo).toEqual({ from: "On and off Amazon", to: "Limited to Amazon" });
  });

  it("an account-limit put-back reads as the account limit", () => {
    expect(whoDidIt(item({ source: "max_bid" })).who).toBe("Bid Bison (your account limit)");
  });
});

suite("History links from the Autopilot timelines", () => {
  it("open Bid Bison's changes on the seller's own day of the line", async () => {
    const { historyDayLink, dayParam } = await import("../../modules/pages/history/lib/describe");
    const at = Math.floor(new Date(2026, 10, 30, 11, 51).getTime() / 1000);
    expect(historyDayLink(at)).toBe("/history?who=auto&day=2026-11-30");
    expect(dayParam("?who=auto&day=2026-11-30")).toBe("2026-11-30");
    expect(dayParam("?day=2026-02-30")).toBeNull();
    expect(dayParam("?day=yesterday")).toBeNull();
    expect(dayParam("")).toBeNull();
  });
});

suite("verdictKey", () => {
  it("shows a result the bid did not cause as inconclusive, not as made it worse or no change", () => {
    expect(verdictKey({ verdict: "flat", reason: "Only 8 clicks in 21 days since the last change, too few to tell if it helped." })).toBe("inconclusive");
    expect(verdictKey({ verdict: "flat", reason: "Inconclusive: clicks fell after the raise (clicks 10.5 → 2.6 a day), so the result came from something else, not the bid." })).toBe("inconclusive");
    expect(verdictKey({ verdict: "flat", reason: "Lowering the bid made little difference: ACoS 20% → 21%." })).toBe("flat");
    expect(verdictKey({ verdict: "worse", reason: "Lowering the bid cost sales (10 → 2 a day)." })).toBe("worse");
  });
});

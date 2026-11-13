/**
 * Autopilot "Keyword harvesting" card result line.
 *
 * The harvest rule's log holds blocks and additions together. The card used to call every
 * applied row "keywords added", so an account where the rule had only blocked 79 search
 * terms read "79 keywords added".
 */
import { describe, expect, it } from "vitest";
import { harvestResultText, type HarvestSummary } from "../../modules/pages/autopilot/lib/automation-status";

const base: HarvestSummary = { id: 1, status: "ACTIVE", applied: 0, previewed: 0, lastRun: null };

describe("harvestResultText", () => {
  it("says blocks and additions apart", () => {
    expect(harvestResultText({ ...base, applied: 79, blocked: 79, harvested: 0 }, true))
      .toBe("79 search terms blocked, 0 keywords added");
  });

  it("uses the singular for one", () => {
    expect(harvestResultText({ ...base, applied: 2, blocked: 1, harvested: 1 }, true))
      .toBe("1 search term blocked, 1 keyword added");
  });

  it("never calls an older server's total 'keywords added'", () => {
    expect(harvestResultText({ ...base, applied: 5 }, true)).toBe("5 changes made");
  });

  it("keeps the preview, empty and not-set-up states", () => {
    expect(harvestResultText({ ...base, previewed: 3 }, true)).toBe("3 previewed, none added yet");
    expect(harvestResultText(base, true)).toBe("Nothing yet");
    expect(harvestResultText(null, true)).toBe("Starts with your first plan");
    expect(harvestResultText(null, false)).toBe("-");
  });
});

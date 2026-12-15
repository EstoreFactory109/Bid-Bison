/** Manage negatives "Added by" wording, the remove confirmations and the harvesting Automation tab counts. */
import { describe, expect, it } from "vitest";
import {
  addedByLabel,
  addedByParam,
  addedReason,
  type NegativeOrigin,
} from "../../modules/pages/keyword-management/keyword-targeting/lib/negative-origin";
import { removeConfirmText } from "../../modules/pages/keyword-management/keyword-targeting/lib/manage-negatives";
import { harvestCounts, showAutomationOffer } from "../../modules/pages/keyword-management/keyword-targeting/lib/harvesting-automation";

const origin = (o: Partial<NegativeOrigin> = {}): NegativeOrigin => ({
  source: "autopilot", source_name: "Keyword harvesting (by Bid Bison AI)", added_at: 1_765_260_000,
  trigger: null, moved_to: null, review: false, ...o,
});

describe("Added by", () => {
  it("names who added it", () => {
    expect(addedByLabel(origin())).toBe("Autopilot");
    expect(addedByLabel(origin({ source: "rule", source_name: "Block wasters" }))).toBe('Bid Bison (rule "Block wasters")');
    expect(addedByLabel(origin({ source: "you", source_name: null }))).toBe("You");
    expect(addedByLabel(origin({ source: "bmate" }))).toBe("B Mate (Bid Bison team)");
    expect(addedByLabel(origin({ source: null }))).toBe("Amazon console or before Bid Bison");
    expect(addedByLabel(undefined)).toBe("Amazon console or before Bid Bison");
  });

  it("says what made a rule block it", () => {
    const t = { clicks: 23, spend: 5.1, sales: 0, from: "2026-11-09", to: "2026-12-08", campaign_name: "Auto | Cards" };
    expect(addedReason(origin({ trigger: t }), "£")).toBe('23 clicks, £5.10 spent, no sales in "Auto | Cards", Nov 09, 2026 to Dec 08, 2026.');
    expect(addedReason(origin({ moved_to: { campaign_name: "Manual | Cards" } }), "£"))
      .toBe('Selling search term moved to "Manual | Cards", blocked here so the two campaigns do not compete.');
    expect(addedReason(origin(), "£")).toBeNull();
    expect(addedReason(null, "£")).toBeNull();
  });

  it("reads only a known ?added_by=", () => {
    expect(addedByParam("?added_by=autopilot")).toBe("autopilot");
    expect(addedByParam("?added_by=whatever")).toBe("");
    expect(addedByParam("")).toBe("");
  });
});

describe("Remove confirmations", () => {
  it("say how many and that it is permanent on Amazon", () => {
    expect(removeConfirmText(1).title).toBe("Remove this negative?");
    expect(removeConfirmText(12).title).toBe("Remove 12 negatives?");
    expect(removeConfirmText(12).description).toMatch(/deleted on Amazon for good/);
    expect(removeConfirmText(12).description).toMatch(/cannot be undone/);
    expect(removeConfirmText(12).description).not.toMatch(/—/);
  });
});

describe("Harvesting Automation tab", () => {
  it("counts keywords added and negatives added apart", () => {
    expect(harvestCounts({ applied: 196, harvested: 40, blocked: 156 })).toEqual({ added: 40, blocked: 156, applied: 196 });
    // An older server sends only the sum.
    expect(harvestCounts({ applied: 196 })).toEqual({ added: 196, blocked: null, applied: 196 });
    expect(harvestCounts(null)).toEqual({ added: 0, blocked: null, applied: 0 });
  });

  it("does not offer 'Let AI do it' while the AI already runs harvesting", () => {
    expect(showAutomationOffer("auto", { status: "ACTIVE" })).toBe(false);
    expect(showAutomationOffer("suggest", null)).toBe(false);
    expect(showAutomationOffer("off", { status: "ACTIVE" })).toBe(false);
    expect(showAutomationOffer("off", null)).toBe(true);
  });
});

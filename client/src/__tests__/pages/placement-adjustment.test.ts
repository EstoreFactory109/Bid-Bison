import { describe, expect, it } from "vitest";
import { bulkUpdatesFor, warningText, type PlacementRow } from "../../modules/pages/placement/lib/placement-adjustment";

const row = (o: Partial<PlacementRow>): PlacementRow => ({
  campaign_id: "c1", placement_key: "top", adjustment_pct: 20, placements: { top: 20, rest: 10, product: 0 },
  base_bid: 0.25, max_possible_cpc: 0.3, strategy_max_bid: null, cpc_warning: null, ...o,
});

describe("bulk placement updates", () => {
  it("one per selected row's own placement, Off Amazon rows skipped, no duplicates", () => {
    expect(bulkUpdatesFor([
      row({}), row({ placement_key: "rest" }), row({ placement_key: null }), row({}), row({ campaign_id: "c2", placement_key: "product" }),
    ], 0)).toEqual([
      { campaign_id: "c1", placement: "PLACEMENT_TOP", percentage: 0 },
      { campaign_id: "c1", placement: "PLACEMENT_REST_OF_SEARCH", percentage: 0 },
      { campaign_id: "c2", placement: "PLACEMENT_PRODUCT_PAGE", percentage: 0 },
    ]);
  });
});

describe("the warning", () => {
  it("names which max bid a click can break", () => {
    const money = (n: number) => `£${n.toFixed(2)}`;
    expect(warningText({ max_possible_cpc: 0.3, limit: 0.25, limit_kind: "account" }, money))
      .toBe("A click can cost up to £0.30 here, above your account max bid of £0.25.");
    expect(warningText({ max_possible_cpc: 0.3, limit: 0.28, limit_kind: "strategy" }, money))
      .toBe("A click can cost up to £0.30 here, above the AI strategy's max bid of £0.28.");
  });
});

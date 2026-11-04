import { describe, expect, it } from "vitest";
import { reachCampaignIds } from "../../modules/pages/campaign-management/campaign-list/lib/off-amazon-reach";
import { placementCards } from "../../modules/pages/placement/lib/placement-adjustment";

describe("off-Amazon reach in bulk", () => {
  it("applies only to the selected Sponsored Products campaigns", () => {
    const list = [
      { campaign_id: 1, ad_type: "SPONSORED_PRODUCTS" },
      { campaign_id: 2, ad_type: "SPONSORED_BRANDS" },
      { campaign_id: 3, ad_type: "sponsored_products" },
    ];
    expect(reachCampaignIds([1, 2, 3, 3, 4], list)).toEqual(["1", "3"]);
  });
});

describe("spend by placement", () => {
  const t = (spend: number) => ({ spend, sales: 0, orders: 0, clicks: 0, impressions: 0, acos: null, share_of_spend: null });
  it("four cards in page order, hidden when nothing was spent", () => {
    expect(placementCards({ top: t(0), rest: t(0), product: t(0), off: t(0) })).toBeNull();
    expect(placementCards(null)).toBeNull();
    expect(placementCards({ top: t(1), off: t(2) })!.map((c) => [c.label, c.t?.spend ?? null]))
      .toEqual([["Top of search", 1], ["Rest of search", null], ["Product pages", null], ["Off Amazon", 2]]);
  });
});

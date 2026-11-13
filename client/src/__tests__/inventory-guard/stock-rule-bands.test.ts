import { describe, expect, it } from "vitest";
import { bandsProblem } from "../../modules/pages/inventory-guard/lib/stock-rule-modal";

describe("stock rule max bid bands (form check)", () => {
  it("accepts That Mouse's rule: 5 to 10 days at 0.13, 10+ at 0.18", () => {
    expect(bandsProblem([{ min: "5", max: "10", bid: "0.13" }, { min: "10", max: "", bid: "0.18" }])).toBeNull();
    expect(bandsProblem([])).toBeNull();
  });

  it("refuses overlaps, an end below the start and a missing bid", () => {
    expect(bandsProblem([{ min: "5", max: "12", bid: "0.13" }, { min: "10", max: "", bid: "0.18" }])).toContain("overlap");
    expect(bandsProblem([{ min: "5", max: "", bid: "0.13" }, { min: "10", max: "", bid: "0.18" }])).toContain("overlap");
    expect(bandsProblem([{ min: "10", max: "5", bid: "0.13" }])).toContain("end above 10");
    expect(bandsProblem([{ min: "5", max: "10", bid: "" }])).toContain("max bid");
    expect(bandsProblem([{ min: "", max: "10", bid: "0.1" }])).toContain("starts at");
  });
});

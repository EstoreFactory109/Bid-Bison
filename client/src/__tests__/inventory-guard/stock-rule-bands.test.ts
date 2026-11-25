import { describe, expect, it } from "vitest";
import { bandsProblem } from "../../modules/pages/inventory-guard/lib/stock-rule-modal";

const amount = (min: string, max: string, bid: string) => ({ min, max, kind: "amount" as const, bid });
const pct = (min: string, max: string, bid: string) => ({ min, max, kind: "pct" as const, bid });

describe("stock rule max bid bands (form check)", () => {
  it("accepts That Mouse's rule: 5 to 10 days at 0.13, 10+ at 0.18", () => {
    expect(bandsProblem([amount("5", "10", "0.13"), amount("10", "", "0.18")])).toBeNull();
    expect(bandsProblem([])).toBeNull();
  });

  it("refuses overlaps, an end below the start and a missing bid", () => {
    expect(bandsProblem([amount("5", "12", "0.13"), amount("10", "", "0.18")])).toContain("overlap");
    expect(bandsProblem([amount("5", "", "0.13"), amount("10", "", "0.18")])).toContain("overlap");
    expect(bandsProblem([amount("10", "5", "0.13")])).toContain("end above 10");
    expect(bandsProblem([amount("5", "10", "")])).toContain("max bid");
    expect(bandsProblem([amount("", "10", "0.1")])).toContain("starts at");
  });

  it("accepts the new default % bands and mixed bands", () => {
    expect(bandsProblem([pct("0", "14", "50"), pct("14", "30", "75")])).toBeNull();
    expect(bandsProblem([pct("0", "14", "50"), amount("14", "", "0.2")])).toBeNull();
  });

  it("refuses a % outside 1 to 100", () => {
    expect(bandsProblem([pct("0", "14", "0")])).toContain("between 1 and 100");
    expect(bandsProblem([pct("0", "14", "150")])).toContain("between 1 and 100");
    expect(bandsProblem([pct("0", "14", "")])).toContain("between 1 and 100");
  });
});

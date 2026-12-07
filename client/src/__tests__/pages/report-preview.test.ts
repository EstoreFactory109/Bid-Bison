import { describe, expect, it } from "vitest";
import { cellText, columnTitle } from "../../modules/pages/advertisement-report/lib/report-preview";

describe("report preview formatting", () => {
  it("names columns in plain words", () => {
    expect(columnTitle("campaign_budget_amount")).toBe("Campaign Budget Amount");
    expect(columnTitle("advertised_asin")).toBe("Advertised ASIN");
    expect(columnTitle("cost_per_click")).toBe("Cost Per Click");
  });
  it("formats numbers with separators and two decimals, leaves text alone", () => {
    expect(cellText(144399)).toBe("144,399");
    expect(cellText(0.33333)).toBe("0.33");
    expect(cellText(1234.5)).toBe("1,234.5");
    expect(cellText("123456789012")).toBe("123456789012");
    expect(cellText(null)).toBe("-");
  });
});

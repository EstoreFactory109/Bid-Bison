import { describe, expect, it } from "vitest";
import { launchTooltip } from "../../component/new-badge/new-badge";

describe("New badge", () => {
  it("says when the product was launched", () => {
    expect(launchTooltip("2026-10-23")).toBe("Launched Oct 23, 2026");
    expect(launchTooltip(null)).toBe("Launched in the last 30 days");
  });
});

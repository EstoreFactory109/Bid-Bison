import { describe, expect, it } from "vitest";
import { logStatusOf } from "../../../modules/pages/rule-book/lib/log-status";

describe("logStatusOf", () => {
  it("labels the stock rule run summary as Summary", () => {
    expect(logStatusOf({ status: "skipped", asin: "", display_change_text: "Checked 139 products: 6 paused, 0 re-enabled, 7 below the level (paused if still below tomorrow), 2 could not be judged" }).label).toBe("Summary");
    expect(logStatusOf({ status: "skipped", asin: null, display_change_text: "Checked 1 product: 0 paused, 0 re-enabled" }).label).toBe("Summary");
  });

  it("labels a pending pause as Will pause tomorrow", () => {
    expect(logStatusOf({ status: "skipped", asin: "B0H6N68NVT", display_change_text: "Pause pending: 5.97 days of cover" }).label).toBe("Will pause tomorrow");
  });

  it("labels waiting and handed-over pauses as Stays paused", () => {
    expect(logStatusOf({ status: "skipped", asin: "B0X", display_change_text: "Waiting for the resume level: 12 days of cover" }).label).toBe("Stays paused");
    expect(logStatusOf({ status: "skipped", asin: "B0X", display_change_text: "Kept paused by another stock rule: 12 days of cover" }).label).toBe("Stays paused");
  });

  it("keeps real skips and other statuses", () => {
    expect(logStatusOf({ status: "skipped", asin: "B0X", display_change_text: "Not evaluated, stock unknown" }).label).toBe("Skipped");
    expect(logStatusOf({ status: "skipped", asin: "B0X", display_change_text: "Checked 3 products: 1 paused" }).label).toBe("Skipped");
    expect(logStatusOf({ status: "success" }).label).toBe("Applied");
    expect(logStatusOf({ status: "dry_run" }).label).toBe("Test");
    expect(logStatusOf({ status: "failed" }).label).toBe("Failed");
    expect(logStatusOf({ status: 0 }).label).toBe("-");
  });
});

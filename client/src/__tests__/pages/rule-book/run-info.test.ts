import { describe, expect, it } from "vitest";
import dayjs from "dayjs";
import { lastRunText, nextRunText, valueColumnLabels } from "../../../modules/pages/rule-book/lib/run-info";

const sec = 1_765_456_620; // a fixed instant
const shown = dayjs(sec * 1000).format("MMM DD, YYYY HH:mm");

describe("lastRunText", () => {
  it("says what the last run checked and changed", () => {
    expect(lastRunText({ last_run_summary: { at: sec, checked: 12, changed: 0, failed: 0, mode: "live" } }))
      .toEqual({ line: `${shown}: 12 checked, 0 changed` });
  });

  it("marks a test run and refusals, and gives the reason it had nothing to check", () => {
    const r = lastRunText({ last_run_summary: { at: sec, checked: 0, changed: 0, failed: 2, mode: "dry_run", note: "No campaigns are picked in this rule, so it has nothing to check." } });
    expect(r.line).toBe(`${shown}: 0 checked, 0 would change, 2 not changed (Amazon refused or failed) (test run)`);
    expect(r.detail).toMatch(/No campaigns/);
  });

  it("falls back to the run time, then to Not run yet", () => {
    expect(lastRunText({ last_run_at: sec })).toEqual({ line: shown });
    expect(lastRunText({})).toEqual({ line: "Not run yet" });
  });
});

describe("nextRunText", () => {
  it("names the next run, or why there is none", () => {
    expect(nextRunText({ rule_status: "ACTIVE", next_run_at: sec })).toBe(shown);
    expect(nextRunText({ rule_status: "INACTIVE", next_run_at: sec })).toBe("Off");
    expect(nextRunText({ rule_status: "ACTIVE", rule_mode: "manual" })).toBe("Only when you click Run");
  });
});

describe("valueColumnLabels", () => {
  it("labels the Action Log columns by what the rule changes", () => {
    expect(valueColumnLabels("budget")).toEqual({ old: "Old Budget", next: "New Budget" });
    expect(valueColumnLabels("bid")).toEqual({ old: "Old Bid", next: "New Bid" });
    expect(valueColumnLabels(undefined)).toEqual({ old: "Old Bid", next: "New Bid" });
    expect(valueColumnLabels("search_term")).toEqual({ old: "Old Value", next: "New Value" });
  });
});

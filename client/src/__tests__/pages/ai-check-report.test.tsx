/// <reference types="@testing-library/jest-dom" />
/**
 * The AI Check Report adds up (That Mouse, 13 Dec 2026: boxes summed to 2,444 of 2,494 checked,
 * no Held back box, and the dialog listed groups that were not tabs). Every keyword is in one
 * group; the card shows a box per group (Held back included) and the header is their sum; the
 * dialog's tabs are the same groups with the same numbers.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const get = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a) } }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CheckReportCard from "../../component/ai-activity/check-report-card";
import { CHECK_GROUPS, visibleGroups } from "../../component/ai-activity/check-groups";
import { bucketsOf, type AiCheck } from "../../component/ai-activity/use-ai-summary";

const buckets = {
  total: 2494, on_track: 957, raised: 19, lowered: 48, held: 46, watching: 717, kept: 17, measuring: 338,
  yours: 345, holdout: 6, not_applied: 0, other: 1, held_raises: null, held_cuts: null, yours_changed: 345, yours_locked: 0,
};
const check: AiCheck = {
  id: 40, at: 1797164466, trigger: "schedule", strategies: 2, campaigns: 265, seen: 2494, raised: 19, lowered: 48,
  measuring: 341, kept: 17, left_alone: 1302, held: 46, watching: 717, judged_worked: 0, judged_flat: 0, judged_worse: 0,
  headline: "old overlapping headline", buckets, groups_recorded: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  get.mockImplementation(async (url: string) => url === "ai-activity/summary"
    ? { status: true, data: { data: { active: true, active_strategies: 2, autopilot_on: false, running: false, last_check: check, next_check_at: null, total_checks: 1, outcomes: { worked: 0, flat: 0, worse: 0 } } } }
    : { status: true, data: { data: { check, decisions: [
      { id: 1, action: "held", entity_id: "A", label: "red mouse", match_type: null, campaign_id: null, campaign_name: null, old_bid: 0.2, new_bid: 0.25, reason: "Raise held: the last raise did not pay off" },
    ] } } });
});
afterEach(cleanup);

describe("AI Check Report", () => {
  it("every group is a box, Held back included, and the header is their sum", async () => {
    render(<CheckReportCard marketplaceId="A1F83G8C2ARO7P" />);
    expect(await screen.findByText("Held back")).toBeInTheDocument();
    expect(screen.getByText("Your recent changes")).toBeInTheDocument();
    expect(screen.getByText("Comparison group")).toBeInTheDocument();
    expect(screen.getByText("Other")).toBeInTheDocument();
    expect(screen.queryByText("Did not go through")).not.toBeInTheDocument(); // 0: not shown
    const shown = visibleGroups(buckets).reduce((s, g) => s + buckets[g.key], 0);
    expect(shown).toBe(2494);
    expect(screen.getByText("2,494")).toBeInTheDocument();
  });

  it("the dialog's tabs are the same groups with the same numbers, and an old headline is not shown", async () => {
    render(<CheckReportCard marketplaceId="A1F83G8C2ARO7P" />);
    fireEvent.click(await screen.findByText("Held back"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Held back (46)")).toBeInTheDocument();
    expect(within(dialog).getByText("Nothing to change (957)")).toBeInTheDocument();
    expect(within(dialog).getByText("Your changes (345)")).toBeInTheDocument();
    expect(within(dialog).queryByText("old overlapping headline")).not.toBeInTheDocument();
    expect(await within(dialog).findByText("red mouse")).toBeInTheDocument();
  });
});

describe("bucketsOf", () => {
  it("an older server's columns still add up, with the rest as other", () => {
    const { buckets: _b, ...old } = check;
    const b = bucketsOf(old as AiCheck);
    const sum = CHECK_GROUPS.reduce((s, g) => s + b[g.key], 0);
    expect(sum).toBe(b.total);
    expect(b.total).toBeGreaterThanOrEqual(2494);
  });
});

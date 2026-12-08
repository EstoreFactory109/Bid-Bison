/// <reference types="@testing-library/jest-dom" />
/**
 * "Keep all N in X": campaigns with the same owners are grouped; a group Autopilot is in can
 * only be kept in Autopilot; the click previews first (dry run) and writes only after Yes.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../core/api/httpClient", () => ({
  httpClient: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
}));
const notify = vi.fn();
vi.mock("../../config", () => ({ DisplayNotification: (...a: unknown[]) => notify(...a) }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import StrategyOverlaps, { keepAllLines, keepChoices, overlapGroups, overlapView, selectionChoices } from "../../modules/pages/ai-strategies/lib/strategy-overlaps";

const maintain = { id: 1, name: "Maintain ACoS", autopilot: false, kind: "strategy" as const };
const reduce = { id: 2, name: "Reduce ACoS", autopilot: false, kind: "strategy" as const };
const auto = { id: 3, name: "Autopilot plan", autopilot: true, kind: "strategy" as const };
const rows = [
  { campaign_id: "c1", campaign_name: "One", strategies: [maintain, reduce] },
  { campaign_id: "c2", campaign_name: "Two", strategies: [reduce, maintain] },
  { campaign_id: "c3", campaign_name: "Three", strategies: [maintain, auto] },
  { campaign_id: "c4", campaign_name: "Four", strategies: [maintain, auto] },
  { campaign_id: "c5", campaign_name: "Five", strategies: [reduce, auto] },
];

const summary = (dry: boolean) => ({
  dry_run: dry, keep: { id: 1, name: "Maintain ACoS", kind: "strategy" }, campaigns: 2,
  from: [{ id: 2, name: "Reduce ACoS", kind: "strategy", campaigns: 2, switched_off: true }],
  skipped: { autopilot: 0, not_in_keep: 0, no_overlap: 0 },
  message: dry ? "" : 'Done. Only "Maintain ACoS" runs 2 campaigns now.',
});

beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({ status: true, data: { data: { records: rows } } });
  post.mockImplementation(async (_url: string, body: { dry_run: boolean }) =>
    ({ status: true, data: { data: summary(body.dry_run), message: summary(body.dry_run).message } }));
});
afterEach(cleanup);

describe("grouping", () => {
  it("groups campaigns with the same owners, whatever their order, and drops single ones", () => {
    const g = overlapGroups(rows);
    expect(g.map((x) => x.campaignIds)).toEqual([["c1", "c2"], ["c3", "c4"]]);
  });

  it("a group Autopilot is in can only be kept in Autopilot", () => {
    const [plain, withAuto] = overlapGroups(rows);
    expect(keepChoices(plain!).map((o) => o.id)).toEqual([1, 2]);
    expect(keepChoices(withAuto!).map((o) => o.id)).toEqual([3]);
  });

  it("the dialog says what moves, what is switched off, that no bid changes now, and History", () => {
    const lines = keepAllLines({ ...summary(true), skipped: { autopilot: 1, not_in_keep: 1, no_overlap: 0 } } as never);
    expect(lines).toEqual([
      '2 campaigns will be taken out of AI strategy "Reduce ACoS". It will have no campaigns left and will be switched off.',
      "1 campaign stays as it is: Autopilot runs it and Bid Bison does not take campaigns out of Autopilot.",
      "1 campaign has changed since the page loaded and will be left alone.",
      'No bid is changed on Amazon now. From the next AI check, only AI strategy "Maintain ACoS" sets the bids of these campaigns.',
      "Each campaign moved is recorded in History. This cannot be undone from History.",
    ]);
    expect(lines.join(" ")).not.toContain("—");
  });
});

describe("Keep all", () => {
  it("previews first, writes only after Yes", async () => {
    render(<StrategyOverlaps marketplaceId="M1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Keep all 2 in Maintain ACoS" }));
    expect(await screen.findByText(/will be switched off/)).toBeInTheDocument();
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenLastCalledWith("rule-presets/overlaps/resolve-all",
      { marketplace_id: "M1", keep_master_id: 1, campaign_ids: ["c1", "c2"], dry_run: true }, true);

    fireEvent.click(screen.getByRole("button", { name: "Yes, keep them there" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post).toHaveBeenLastCalledWith("rule-presets/overlaps/resolve-all",
      { marketplace_id: "M1", keep_master_id: 1, campaign_ids: ["c1", "c2"], dry_run: false }, true);
    await waitFor(() => expect(notify).toHaveBeenCalledWith("success", "Done", 'Done. Only "Maintain ACoS" runs 2 campaigns now.'));
  });

  it("Cancel writes nothing", async () => {
    render(<StrategyOverlaps marketplaceId="M1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Keep all 2 in Maintain ACoS" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![1]).toMatchObject({ dry_run: true });
  });

  it("the confirm sends only the campaigns the preview counted", async () => {
    post.mockImplementation(async (_url: string, body: { dry_run: boolean }) =>
      ({ status: true, data: { data: { ...summary(body.dry_run), campaigns: 1, campaign_ids: ["c2"] }, message: "Done." } }));
    render(<StrategyOverlaps marketplaceId="M1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Keep all 2 in Maintain ACoS" }));
    // While the dialog is open the other Keep buttons are locked.
    await screen.findByRole("button", { name: "Yes, keep them there" });
    expect(screen.getByRole("button", { name: /Keep all 2 in Autopilot plan/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, keep them there" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]![1]).toMatchObject({ campaign_ids: ["c2"], dry_run: false });
  });

  it("offers no way to take a group out of Autopilot", async () => {
    render(<StrategyOverlaps marketplaceId="M1" />);
    expect(await screen.findByRole("button", { name: /Keep all 2 in Autopilot plan/ })).toBeInTheDocument();
    // Two buttons for the Maintain/Reduce group, one for the Autopilot group.
    expect(screen.getAllByRole("button", { name: /^Keep all/ })).toHaveLength(3);
  });
});

describe("Keep selected", () => {
  it("offers the owners every selected campaign is in, only Autopilot when it runs one", () => {
    expect(selectionChoices(rows, ["c1", "c2"]).choices.map((o) => o.id)).toEqual([1, 2]);
    expect(selectionChoices(rows, ["c1", "c3"]).choices.map((o) => o.id)).toEqual([]); // c3 is Autopilot's
    expect(selectionChoices(rows, ["c3", "c4"]).choices.map((o) => o.id)).toEqual([3]);
    expect(selectionChoices(rows, ["c3", "c5"]).choices.map((o) => o.id)).toEqual([3]);
    expect(selectionChoices(rows, ["c1", "c5"]).note).toMatch(/Autopilot/);
    expect(selectionChoices(rows, []).choices).toEqual([]);
  });

  it("ticked campaigns: preview for exactly those, then write after Yes", async () => {
    render(<StrategyOverlaps marketplaceId="M1" />);
    await screen.findByText("One");
    const boxes = screen.getAllByRole("checkbox");
    // [0] is select-all; rows follow in order c1..c5.
    fireEvent.click(boxes[1]!);
    expect(await screen.findByText("1 selected:")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep selected in Reduce ACoS" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(post.mock.calls[0]![1]).toEqual({ marketplace_id: "M1", keep_master_id: 2, campaign_ids: ["c1"], dry_run: true });
    fireEvent.click(await screen.findByRole("button", { name: "Yes, keep them there" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    expect(post.mock.calls[1]![1]).toMatchObject({ campaign_ids: ["c1"], keep_master_id: 2, dry_run: false });
    await waitFor(() => expect(screen.queryByText("1 selected:")).not.toBeInTheDocument());
  });
});

describe("each page shows its own overlaps", () => {
  const rule = { id: 9, name: "Night bids", autopilot: false, kind: "rule" as const };
  const mixed = [...rows, { campaign_id: "c6", campaign_name: "Six", strategies: [maintain, rule] }];

  it("AI Strategies: every overlap, titled by kind", () => {
    const v = overlapView(mixed, "strategies");
    expect(v.rows).toHaveLength(6);
    expect(v.title).toBe("5 campaigns are run by two AI strategies; 1 campaign has bids set by both an AI strategy and a Rule Book rule");
  });

  it("Rule Book: only campaigns a Rule Book rule is in, nothing when there are none", () => {
    const v = overlapView(mixed, "rules");
    expect(v.rows.map((r) => r.campaign_id)).toEqual(["c6"]);
    expect(v.title).toBe("1 campaign has bids set by both an AI strategy and a Rule Book rule");
    expect(overlapView(rows, "rules").rows).toEqual([]);
    expect(v.text).not.toContain("—");
  });

  it("the Rule Book page shows nothing for two AI strategies on one campaign", async () => {
    const { container } = render(<StrategyOverlaps marketplaceId="M1" page="rules" />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });
});

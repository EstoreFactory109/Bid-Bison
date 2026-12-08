/// <reference types="@testing-library/jest-dom" />
/**
 * New AI strategy: "Select all" leaves out campaigns another strategy, Autopilot or a Rule
 * Book bid rule already runs; those show where they are; Autopilot's cannot be ticked; the
 * others can be ticked by hand (the save then asks which should run them).
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const get = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a), post: vi.fn() } }));
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: vi.fn() }));
vi.mock("../../config", () => ({ DisplayNotification: vi.fn() }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SetupStrategyModal from "../../modules/pages/ai-strategies/lib/setup-strategy-modal";
import { forgetCampaignOwners } from "../../modules/pages/ai-strategies/lib/campaign-owners";

const campaigns = ["Free one", "Free two", "In Reduce", "Autopilot's", "Rule Book's"].map((n, i) => ({ campaign_id: `c${i + 1}`, campaign_name: n }));

beforeEach(() => {
  vi.clearAllMocks();
  forgetCampaignOwners();
  get.mockResolvedValue({ status: true, data: { data: { records: {
    c3: [{ id: 2, name: "Reduce ACoS", autopilot: false, kind: "strategy" }],
    c4: [{ id: 3, name: "Autopilot plan", autopilot: true, kind: "strategy" }],
    c5: [{ id: 9, name: "Night bids", autopilot: false, kind: "rule" }],
  } } } });
});
afterEach(cleanup);

const open = () => render(
  <SetupStrategyModal show preset={{ key: "maintain", name: "Maintain ACoS" }} marketplaceId="M1" marketplaceName="UK" campaignList={campaigns} onHide={() => {}} />,
);

describe("AI strategy setup: Select all", () => {
  it("ticks only campaigns nothing else runs, and shows where the others are", async () => {
    open();
    fireEvent.click(await screen.findByText("Select all without a strategy"));
    expect(screen.getByText("2 of 5 selected")).toBeInTheDocument();
    expect(screen.getByText("In Reduce ACoS")).toBeInTheDocument();
    expect(screen.getByText("Autopilot")).toBeInTheDocument();
    expect(screen.getByText("Rule Book: Night bids")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("rule-presets/campaign-owners", { marketplace_id: "M1" }, true);
  });

  it("one run by another strategy can be ticked by hand; Autopilot's cannot", async () => {
    open();
    await screen.findByText("In Reduce ACoS");
    fireEvent.click(screen.getByText("In Reduce"));
    fireEvent.click(screen.getByText("Autopilot's"));
    await waitFor(() => expect(screen.getByText("1 of 5 selected")).toBeInTheDocument());
  });
});

describe("speed", () => {
  it("reopening reads the owners once (kept a minute), until the list is re-read", async () => {
    open();
    await screen.findByText("In Reduce ACoS");
    cleanup();
    open();
    // Tags are there at once, from the cache.
    expect(screen.getByText("In Reduce ACoS")).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(1);
    cleanup();
    forgetCampaignOwners();
    open();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });

  it("an Autopilot campaign ticked before the owners arrived can still be unticked", async () => {
    let answer: (v: unknown) => void = () => {};
    get.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    open();
    fireEvent.click(screen.getByText("Autopilot's"));
    expect(screen.getByText("1 of 5 selected")).toBeInTheDocument();
    answer({ status: true, data: { data: { records: { c4: [{ id: 3, name: "Autopilot plan", autopilot: true, kind: "strategy" }] } } } });
    await screen.findByText("Autopilot");
    fireEvent.click(screen.getByText("Autopilot's"));
    await waitFor(() => expect(screen.getByText("Select all without a strategy")).toBeInTheDocument());
  });

  it("many campaigns: typing in the search filters them", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ campaign_id: `k${i}`, campaign_name: `Camp ${i}` }));
    render(<SetupStrategyModal show preset={{ key: "m", name: "M" }} marketplaceId="M2" marketplaceName="UK" campaignList={many} onHide={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("Search campaigns…"), { target: { value: "Camp 299" } });
    await waitFor(() => expect(screen.queryByText("Camp 298")).not.toBeInTheDocument());
    expect(screen.getByText("Camp 299")).toBeInTheDocument();
  });
});

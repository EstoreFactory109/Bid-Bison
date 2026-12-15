/// <reference types="@testing-library/jest-dom" />
/**
 * Keyword Harvesting: opens on the recommended preset, says "no sales" instead of ACoS 0%,
 * and never runs "Harvest all matching" on an unfiltered list or one with terms that have
 * nowhere to go.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const makeApiCall = vi.fn();
vi.mock("../../apis/make-api-call", () => ({
  MakeApiCall: (...a: unknown[]) => makeApiCall(...a),
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
Element.prototype.scrollTo = function scrollTo() {} as typeof Element.prototype.scrollTo;

import HarvestTable from "../../modules/pages/keyword-management/keyword-targeting/lib/harvest-table";

const term = (search_term: string, extra: Record<string, unknown> = {}) => ({
  search_term, campaign_id: "c1", campaign_name: "Manual 1", ad_group_id: "g1", ad_group_name: "AG 1",
  source_targeting_type: "MANUAL", campaign_type: "SPONSORED_PRODUCTS",
  impressions: 100, clicks: 66, spend: 11.18, sales: 0, orders: 0, ACoS: 0, CPC: 0.17, ...extra,
});

const searchBodies: any[] = [];
function mockApi(records: any[]) {
  makeApiCall.mockImplementation(async (url: string, _m: string, body: any) => {
    if (url === "advertising/keyword-targeting/search-term") {
      searchBodies.push(body);
      return { status: true, data: { records, pagination: { totalCount: records.length } } };
    }
    if (url === "advertising/get-ad-group-list") return { status: true, data: [{ ad_group_id: "g1", ad_group_name: "AG 1", campaign_id: "c1" }] };
    if (url.startsWith("advertising/get-all-campaigns")) return { status: true, data: [{ campaign_id: "c1", campaign_name: "Manual 1" }] };
    return { status: true, data: { data: {} } };
  });
}

function renderTable() {
  const props = { loading: false, setLoading: () => {}, selected_marketplace: "A1F83G8C2ARO7P", set_selected_marketplace: () => {}, currency: "£" };
  return render(<HarvestTable {...props} />);
}

afterEach(() => { cleanup(); searchBodies.length = 0; makeApiCall.mockReset(); document.body.innerHTML = ""; });

describe("Keyword Harvesting", { timeout: 30000 }, () => {
  it("opens on Recommended winners and shows no sales instead of ACoS 0%", async () => {
    mockApi([term("b0h78bb9ty")]);
    renderTable();
    // An ASIN search term is shown in capitals (utils/format displaySearchTerm).
    await screen.findByText("B0H78BB9TY");
    expect(searchBodies[0].metric_filter).toEqual([
      { attribute: "unit_ordered", operator: ">=", value: "2" },
      { attribute: "ACoS", operator: "<=", value: "30" },
    ]);
    expect(screen.getByText("Recommended winners: on")).toBeInTheDocument();
    expect(screen.getByText("no sales")).toBeInTheDocument();
  });

  it("turning the preset off blocks Harvest all matching", async () => {
    mockApi([term("winner", { sales: 50, orders: 3, ACoS: 10 })]);
    renderTable();
    await screen.findByText("winner");
    fireEvent.click(screen.getByRole("switch", { checked: true }));
    await waitFor(() => expect(searchBodies.at(-1).metric_filter).toEqual([]));
    await screen.findByText("Recommended winners: off");
    expect(screen.getByRole("button", { name: /Harvest all matching/ })).toBeDisabled();
  });

  it("blocks all matching while a term has no target campaign", async () => {
    mockApi([term("auto term", { source_targeting_type: "AUTO", sales: 50, orders: 3, ACoS: 10 })]);
    renderTable();
    await screen.findByText("auto term");
    expect(screen.getByRole("button", { name: /Harvest all matching/ })).toBeDisabled();
  });

  it("asks before creating, and sends nothing when cancelled", async () => {
    mockApi([term("winner", { sales: 50, orders: 3, ACoS: 10 })]);
    renderTable();
    await screen.findByText("winner");
    const btn = screen.getByRole("button", { name: /Harvest all matching \(1\)/ });
    expect(btn).toBeEnabled();
    await act(async () => { fireEvent.click(btn); await new Promise((r) => setTimeout(r, 300)); });
    expect(screen.getAllByText("Create 1 keyword(s) / product target(s)?").length).toBeGreaterThan(0);
    expect(makeApiCall.mock.calls.filter(([u]) => u === "advertising/keyword-targeting/search-term")).toHaveLength(2);
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]); });
    expect(makeApiCall.mock.calls.some(([u]) => String(u).includes("create-keywords"))).toBe(false);
  }, 30000);
});

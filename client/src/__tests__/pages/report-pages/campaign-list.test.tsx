/** Campaign list (client-side paging): the exact requests for first load and the name search. */
import { useState } from "react";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_END,
  DEFAULT_START,
  MARKETPLACE,
  PROFILE,
  TODAY,
  expectLastRequest,
  fakeApiAnswer,
  flush,
  renderWithContext,
  requestsTo,
  signInSeller,
  stubMatchMedia,
} from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn(), http: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../core/api/httpClient", () => ({
  httpClient: { get: api.http, post: api.http, put: api.http, delete: api.http, request: api.http },
}));
vi.mock("../../../utils/api-cache", () => ({ getCached: () => null, setCached: () => {}, clearCacheByPrefix: () => {} }));

import CampaignList from "../../../modules/pages/campaign-management/campaign-list/campaign-list";

const PATH = "advertising/get-all-campaigns-list";

/** The campaign page holds the marketplace state the list reads and writes. */
const WithParentState = () => {
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  return (
    <CampaignList
      {...{ selected_marketplace, set_selected_marketplace, marketplace_list, set_marketplace_list }}
      {...{ currency_list, set_currency_list, selected_currency_sign, set_selected_currency_sign }}
      setIsVisible={() => {}}
      setSelctedCampaignData={() => {}}
    />
  );
};

// The whole campaign page renders under jsdom; under a full parallel run it can pass the default 10 s.
describe("Campaign list requests", { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(TODAY);
    stubMatchMedia();
    api.call.mockImplementation(fakeApiAnswer);
    api.http.mockResolvedValue({ status: false, data: null });
    signInSeller();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("first load and name search", async () => {
    await renderWithContext(<WithParentState />);
    const first = requestsTo(api.call, PATH);
    expect(first).toHaveLength(1);
    const loaded = {
      page: "1",
      "per-page": "10",
      no_pagination: "true",
      marketplace_id: MARKETPLACE,
      start_date: DEFAULT_START,
      end_date: DEFAULT_END,
    };
    // Every request now carries the metric filter and sort (the first load used to leave
    // the sort out; the server's default is the same SORT_DESC).
    const full = { ...loaded, metric_filter: "", order_value: "SORT_DESC", profile_id: PROFILE };
    expect(first[0]).toEqual(full);

    const box = screen.getByPlaceholderText("Search by Campaign Name");
    await act(async () => fireEvent.change(box, { target: { value: "brand" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 }));
    await flush();
    // The name search used to leave out the metric filter; it now sends it like the rest.
    expectLastRequest(api.call, PATH, { ...full, campaign_name: "brand" });
  });

  it("attribution window change reloads with the current filters", async () => {
    await renderWithContext(<WithParentState />);
    await act(async () => fireEvent.click(screen.getByText("14-day")));
    await flush();
    const all = requestsTo(api.call, PATH);
    expect(all).toHaveLength(2);
    expect(all[1]).toEqual({
      page: "1",
      "per-page": "10",
      no_pagination: "true",
      marketplace_id: MARKETPLACE,
      start_date: DEFAULT_START,
      end_date: DEFAULT_END,
      metric_filter: "",
      order_value: "SORT_DESC",
      profile_id: PROFILE,
    });
  });

  it("name search runs once the seller stops typing", async () => {
    await renderWithContext(<WithParentState />);
    const box = screen.getByPlaceholderText("Search by Campaign Name");
    await act(async () => fireEvent.change(box, { target: { value: "auto" } }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    await flush();
    const all = requestsTo(api.call, PATH);
    expect(all).toHaveLength(2);
    expect(all[1].campaign_name).toBe("auto");
    expect(all[1].profile_id).toBe(PROFILE);
  });
});

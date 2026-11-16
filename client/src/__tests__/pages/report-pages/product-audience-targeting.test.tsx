/** Product & Audience Targeting: the exact requests for first load, paging, page size and filters. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_END,
  DEFAULT_START,
  MARKETPLACE,
  PICKED_END,
  PICKED_START,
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

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../utils/api-cache", () => ({ getCached: () => null, setCached: () => {}, clearCacheByPrefix: () => {} }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({
  ...(await orig<any>()),
  default: (await import("./harness")).FakeRangePicker,
}));

import ProductAudienceTargeting from "../../../modules/pages/targeting-report/product-audience-targeting";

const PATH = "targeting/product-audience-list";
const base = {
  page: "1",
  "per-page": "10",
  marketplace_id: MARKETPLACE,
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  profile_id: PROFILE,
  order_value: "SORT_DESC",
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  stubMatchMedia();
  api.call.mockImplementation(fakeApiAnswer);
  signInSeller();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Product & Audience Targeting requests", () => {
  it("first load", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    expect(requestsTo(api.call, PATH)).toEqual([base]);
  });

  it("page 2 keeps the page size and the account", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    await act(async () => fireEvent.click(screen.getByText("go-page-2")));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, page: "2" });
  });

  it("page size change goes back to page 1", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    await act(async () => fireEvent.click(screen.getByText("go-page-2")));
    await act(async () => fireEvent.click(screen.getByText("per-page-25")));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, page: "1", "per-page": "25" });
  });

  it("date filter on page 2 goes back to page 1", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    await act(async () => fireEvent.click(screen.getByText("go-page-2")));
    await act(async () => fireEvent.click(screen.getByText("pick-dates")));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, start_date: PICKED_START, end_date: PICKED_END });
  });

  it("search filter", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    const input = screen.getByPlaceholderText("Search by ASIN, category or audience");
    await act(async () => fireEvent.change(input, { target: { value: "B0TEST" } }));
    await act(async () => fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 }));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, search: "B0TEST" });
  });

  it("attribution window change reloads the current view", async () => {
    await renderWithContext(<ProductAudienceTargeting />);
    await act(async () => fireEvent.click(screen.getByText("go-page-2")));
    await act(async () => fireEvent.click(screen.getByText("14-day")));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, page: "2" });
  });
});

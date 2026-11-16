/** Product Ads (campaign details tab and its own page): the exact requests today. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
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
  reportRequestSuite,
  signInSeller,
  stubMatchMedia,
} from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../utils/api-cache", () => ({ getCached: () => null, setCached: () => {}, clearCacheByPrefix: () => {} }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import Page from "../../../modules/pages/campaign-analytics-details/products_ads";

const base = {
  page: "1",
  "per-page": "10",
  marketplace_id: MARKETPLACE,
  campaign_id: "C1",
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  metric_filter: "",
  order_value: "SORT_DESC",
};
const withProfile = { ...base, profile_id: PROFILE };

reportRequestSuite({
  name: "Product Ads",
  call: api.call,
  ui: () => <Page selctedCampaignData={{ campaign_id: "C1" }} isVisible setIsVisible={() => {}} />,
  path: "advertising/product-analytics/ads",
  first: withProfile,
  page2: { ...withProfile, page: "2" },
  perPage25: { ...withProfile, "per-page": "25" },
  dates: { ...withProfile, start_date: PICKED_START, end_date: PICKED_END },
  search: {
    placeholder: "Search by Product Name,ASIN or SKU",
    value: "shoe",
    // Enter used to drop the metric filter and sort; it now sends them like every other filter.
    expect: { ...withProfile, search: "shoe" },
  },
  attribution: { ...withProfile, page: "2" },
});

// The three search boxes also search once the seller stops typing (one shared debounce).
describe("Product Ads search as you type", { timeout: 30_000 }, () => {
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

  it("ad group box searches after a pause, on page 1", async () => {
    await renderWithContext(<Page selctedCampaignData={{ campaign_id: "C1" }} isVisible setIsVisible={() => {}} />);
    await act(async () => fireEvent.click(screen.getByText("go-page-2")));
    await flush();
    const box = screen.getByPlaceholderText("Search by Ad Group");
    await act(async () => fireEvent.change(box, { target: { value: "grp" } }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    await flush();
    expectLastRequest(api.call, "advertising/product-analytics/ads", { ...withProfile, ad_group_name: "grp" });
  });
});

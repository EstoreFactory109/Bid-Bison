/** Product & Audience Targeting: the exact requests for first load, paging, page size and filters. */
import { vi } from "vitest";
import { DEFAULT_END, DEFAULT_START, MARKETPLACE, PICKED_END, PICKED_START, PROFILE, reportRequestSuite } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../utils/api-cache", () => ({ getCached: () => null, setCached: () => {}, clearCacheByPrefix: () => {} }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import Page from "../../../modules/pages/targeting-report/product-audience-targeting";

// This page sends the account's profile_id on every request.
const base = {
  page: "1",
  "per-page": "10",
  marketplace_id: MARKETPLACE,
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  profile_id: PROFILE,
  order_value: "SORT_DESC",
};

reportRequestSuite({
  name: "Product & Audience Targeting",
  call: api.call,
  ui: () => <Page />,
  path: "targeting/product-audience-list",
  first: base,
  page2: { ...base, page: "2" },
  perPage25: { ...base, "per-page": "25" },
  dates: { ...base, start_date: PICKED_START, end_date: PICKED_END },
  search: { placeholder: "Search by ASIN, category or audience", value: "B0TEST", expect: { ...base, search: "B0TEST" } },
  attribution: { ...base, page: "2" },
});

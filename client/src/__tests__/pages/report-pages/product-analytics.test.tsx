/** Product List (product analytics): the exact requests for first load, paging, page size and the date filter. */
import { vi } from "vitest";
import { DEFAULT_END, DEFAULT_START, MARKETPLACE, PICKED_END, PICKED_START, reportRequestSuite } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import Page from "../../../modules/pages/product-analytics";

// This page has never sent the account's profile_id (fixed in its own commit).
const base = {
  page: "1",
  "per-page": "10",
  marketplace_id: MARKETPLACE,
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  metric_filter: "",
  order_value: "SORT_DESC",
};

reportRequestSuite({
  name: "Product List",
  call: api.call,
  ui: () => <Page />,
  path: "advertising/product-analytics/list",
  first: base,
  page2: { ...base, page: "2" },
  perPage25: { ...base, "per-page": "25" },
  dates: { ...base, start_date: PICKED_START, end_date: PICKED_END },
  attribution: { ...base, page: "2" },
});

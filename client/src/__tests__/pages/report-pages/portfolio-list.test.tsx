/** Portfolios: the exact request bodies (POST) for first load, paging, page size and filters. */
import { vi } from "vitest";
import { DEFAULT_END, DEFAULT_START, MARKETPLACE, PICKED_END, PICKED_START, PROFILE, reportRequestSuite } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn(), http: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../core/api/httpClient", () => ({
  httpClient: { get: api.http, post: api.http, put: api.http, delete: api.http, request: api.http },
}));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import Page from "../../../modules/pages/portfolio/portfolio-list/portfolio-list";

const base = {
  page: 1,
  "per-page": 10,
  marketplace_id: MARKETPLACE,
  ad_keyword_status: null,
  keyword_type: null,
  search: null,
  campaign_status: null,
  campaign_type: null,
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  metric_filter: [],
  order_column: "",
  order_value: "SORT_DESC",
};
const withProfile = { ...base, profile_id: PROFILE };

reportRequestSuite({
  name: "Portfolios",
  call: api.call,
  before: () => api.http.mockResolvedValue({ status: false, data: null }),
  ui: () => <Page />,
  path: "advertising/get-all-portfolios",
  first: withProfile,
  page2: { ...withProfile, page: 2 },
  perPage25: { ...withProfile, "per-page": 25 },
  dates: { ...withProfile, start_date: PICKED_START, end_date: PICKED_END },
  search: { placeholder: "Search by Portfolio Name", value: "brand", expect: { ...withProfile, search: "brand" } },
  attribution: { ...withProfile, page: 2 },
});

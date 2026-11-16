/** Ad Groups (campaign details tab and its own page): the exact requests for first load, paging, page size and filters. */
import { vi } from "vitest";
import { DEFAULT_END, DEFAULT_START, MARKETPLACE, PICKED_END, PICKED_START, PROFILE, reportRequestSuite } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import Page from "../../../modules/pages/campaign-analytics-details/ad_group";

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
  name: "Ad Groups",
  call: api.call,
  ui: () => <Page selctedCampaignData={{ campaign_id: "C1" }} isVisible setIsVisible={() => {}} />,
  path: "advertising/ad-group-list",
  first: withProfile,
  page2: { ...withProfile, page: "2" },
  perPage25: { ...withProfile, "per-page": "25" },
  dates: { ...withProfile, start_date: PICKED_START, end_date: PICKED_END },
  search: { placeholder: "Search by Ad Group", value: "group", expect: { ...withProfile, search: "group" } },
  attribution: { ...withProfile, page: "2" },
});

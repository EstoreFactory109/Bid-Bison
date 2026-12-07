/** Keyword harvesting tabs: the search-term table (POST) and Manage negatives (GET) requests. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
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

const api = vi.hoisted(() => ({ call: vi.fn(), get: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../core/api/httpClient", () => ({
  httpClient: { get: api.get, post: api.get, put: api.get, delete: api.get, request: api.get },
}));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));

import HarvestTable, { presetFilterFor } from "../../../modules/pages/keyword-management/keyword-targeting/lib/harvest-table";
import ManageNegatives from "../../../modules/pages/keyword-management/keyword-targeting/lib/manage-negatives";
import KeywordTargeting from "../../../modules/pages/keyword-management/keyword-targeting/keyword-targeting";
import { MemoryRouter } from "react-router-dom";

const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getByText(label)));
  await flush();
};

const setup = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  stubMatchMedia();
  api.call.mockImplementation(fakeApiAnswer);
  signInSeller();
};
const teardown = () => {
  cleanup();
  vi.useRealTimers();
};

describe("Search term harvest table requests", { timeout: 30_000 }, () => {
  beforeEach(setup);
  afterEach(teardown);
  const PATH = "advertising/keyword-targeting/search-term";
  const base = {
    marketplace_id: MARKETPLACE,
    is_negative: 0,
    include_existing: false,
    campaign_type: [],
    targeting_type: [],
    campaign_state: [],
    match_type: [],
    keyword_state: [],
    start_date: "2026-10-17",
    end_date: "2026-11-16",
    search: "",
    // The page opens on "Recommended winners".
    metric_filter: presetFilterFor(false),
    order_column: "spend",
    order_value: "SORT_DESC",
    page: 1,
    "per-page": 10,
    profile_id: PROFILE,
  };
  const open = () =>
    renderWithContext(<HarvestTable selected_marketplace={MARKETPLACE} setLoading={() => {}} loading={false} currency="$" />);

  it("first load, page 2, page size and search", async () => {
    await open();
    expect(requestsTo(api.call, PATH)).toEqual([base]);
    await click("go-page-2");
    expectLastRequest(api.call, PATH, { ...base, page: 2 });
    await click("per-page-25");
    expectLastRequest(api.call, PATH, { ...base, "per-page": 25 });
    const box = screen.getByPlaceholderText("Search term / campaign / ad group");
    await act(async () => fireEvent.change(box, { target: { value: "socks" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 }));
    await flush();
    expectLastRequest(api.call, PATH, { ...base, "per-page": 25, search: "socks" });
  });

  it("an older answer landing last does not replace the newer page", async () => {
    await open();
    let releasePage2: (v: unknown) => void = () => {};
    api.call.mockImplementation((url: string, method: string, body: any) => {
      if (url === PATH && body?.page === 2) return new Promise((r) => { releasePage2 = r; });
      if (url === PATH) return Promise.resolve({ status: true, data: { records: [], pagination: { totalCount: 0 } } });
      return fakeApiAnswer(url);
    });
    await click("go-page-2");
    await click("per-page-25");
    // The newest answer (page size 25) is empty: no table.
    expect(screen.queryByTestId("esf-table")).toBeNull();
    await act(async () =>
      releasePage2({ status: true, data: { records: [{ search_term: "x" }], pagination: { totalCount: 1 } } })
    );
    await flush();
    expect(screen.queryByTestId("esf-table")).toBeNull();
  });
});

describe("Manage negatives requests", { timeout: 30_000 }, () => {
  beforeEach(() => {
    setup();
    api.get.mockResolvedValue({
      status: true,
      data: { data: { records: [{ key: 1, id: "n1" }], pagination: { totalCount: 40 }, totals: {} } },
    });
  });
  afterEach(teardown);
  const PATH = "advertising/keyword-targeting/negative-keywords";
  const base = { marketplace_id: MARKETPLACE, entity: "all", level: "all", page: 1, pageSize: 10 };
  const listCalls = () => api.get.mock.calls.filter((c) => c[0] === PATH).map((c) => c[1]);

  it("first load, page 2, page size and search", async () => {
    await renderWithContext(<ManageNegatives selected_marketplace={MARKETPLACE} />);
    expect(listCalls()).toEqual([base]);
    await click("go-page-2");
    expect(listCalls().at(-1)).toEqual({ ...base, page: 2 });
    await click("per-page-25");
    expect(listCalls().at(-1)).toEqual({ ...base, pageSize: 25 });
    const box = screen.getByPlaceholderText("Search negative");
    await act(async () => fireEvent.change(box, { target: { value: "cheap" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 }));
    await flush();
    expect(listCalls().at(-1)).toEqual({ ...base, pageSize: 25, search: "cheap" });
  });
});

describe("Keyword harvesting page start-up", { timeout: 30_000 }, () => {
  beforeEach(() => {
    setup();
    api.get.mockResolvedValue({ status: true, data: { data: { records: [], pagination: { totalCount: 0 }, totals: {} } } });
  });
  afterEach(teardown);

  it("picks the marketplace and the open tab loads its list for it", async () => {
    await renderWithContext(
      <MemoryRouter initialEntries={["/keyword-management/keyword-harvesting/manage-negatives"]}>
        <KeywordTargeting />
      </MemoryRouter>
    );
    const calls = api.get.mock.calls.filter((c) => c[0] === "advertising/keyword-targeting/negative-keywords");
    expect(calls.map((c) => c[1])).toEqual([
      { marketplace_id: MARKETPLACE, entity: "all", level: "all", page: 1, pageSize: 10 },
    ]);
  });
});

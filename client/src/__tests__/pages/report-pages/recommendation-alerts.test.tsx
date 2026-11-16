/** Recommendation alerts: the product list behind an alert (first open, paging, search). */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MARKETPLACE,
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
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));

import Page from "../../../modules/pages/master-table/recommendation-alerts";

const PATH = "recommendation-alerts/product-list";
const answer = async (url: string) => {
  if (String(url).startsWith("recommendation-alerts?")) {
    return { status: true, data: { data: { non_advertised: 3 } } };
  }
  if (String(url).startsWith("recommendation-alerts/")) {
    return { status: true, data: { data: { records: [{ key: 0 }], pagination: { totalCount: 40 } } } };
  }
  return fakeApiAnswer(url);
};
const base = { page: "1", "per-page": "10", type: "non_advertised", marketplace_id: MARKETPLACE };

const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getAllByText(label)[0]));
  await flush();
};

describe("Recommendation alerts product list requests", { timeout: 30_000 }, () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(TODAY);
    stubMatchMedia();
    api.call.mockImplementation(answer);
    signInSeller();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  const openAlert = async () => {
    await renderWithContext(<Page />);
    await click("Non-Advertised");
  };

  it("opening an alert asks for its first page", async () => {
    await openAlert();
    expect(requestsTo(api.call, PATH)).toEqual([base]);
  });

  it("page 2 and page size", async () => {
    await openAlert();
    await click("go-page-2");
    expectLastRequest(api.call, PATH, { ...base, page: "2" });
    await click("per-page-25");
    expectLastRequest(api.call, PATH, { ...base, "per-page": "25" });
  });

  it("search runs on page 1 once the seller stops typing", async () => {
    await openAlert();
    await click("go-page-2");
    const box = screen.getByPlaceholderText("Search product, ASIN, SKU…");
    await act(async () => fireEvent.change(box, { target: { value: " B0X " } }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 550));
    });
    await flush();
    expectLastRequest(api.call, PATH, { ...base, search: "B0X" });
  });
});

/** Portfolio > campaign list (no paging: the table pages itself): the exact requests. */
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
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/range-picker", async (orig) => ({ ...(await orig<any>()), default: (await import("./harness")).FakeRangePicker }));

import CampaignList from "../../../modules/pages/portfolio/campaign-list/campaign-list";

const PATH = "advertising/portfolio-campaigns";
const base = {
  marketplace_id: MARKETPLACE,
  portfolio_id: "P1",
  start_date: DEFAULT_START,
  end_date: DEFAULT_END,
  metric_filter: "",
  // Added with the move to buildReportQuery: the endpoint filters on it, and the page
  // used to read every advertising profile of the marketplace.
  profile_id: PROFILE,
};

const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getByText(label)));
  await flush();
};

describe("Portfolio campaign list requests", { timeout: 30_000 }, () => {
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
  const open = () =>
    renderWithContext(
      <CampaignList
        selectedPortfolioData={{ portfolioId: "P1" }}
        setSelectedPortfolioData={() => {}}
        setSelctedCampaignData={() => {}}
        setIsVisible={() => {}}
      />
    );

  it("first load", async () => {
    await open();
    expect(requestsTo(api.call, PATH)).toEqual([base]);
  });

  it("date filter", async () => {
    await open();
    await click("pick-dates");
    expectLastRequest(api.call, PATH, { ...base, start_date: PICKED_START, end_date: PICKED_END });
  });

  it("attribution window change reloads", async () => {
    await open();
    await click("14-day");
    expectLastRequest(api.call, PATH, base);
  });
});

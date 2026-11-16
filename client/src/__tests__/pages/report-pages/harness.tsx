/**
 * Shared harness for the report page request tests: a fake API that answers the
 * marketplace lookup and any list request, a GlobalContext with an Advertising-API account
 * picked in the header, and helpers that read back the exact requests a page sent.
 *
 * Each test file still declares its own vi.mock calls (they are hoisted per file); this
 * module only holds the fakes those mocks delegate to.
 */
import React from "react";
import dayjs from "dayjs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlobalContext } from "../../../commonContext";

export const MARKETPLACE = "ATVPDKIKX0DER";
export const PROFILE = "PROF1";
/** Fixed "today" so the default 30-day range is stable: 2026-10-17 .. 2026-11-15. */
export const TODAY = new Date("2026-11-16T12:00:00Z");
export const DEFAULT_START = "2026-10-17";
export const DEFAULT_END = "2026-11-15";

export const selectedAccount = JSON.stringify({
  credential_type: "Advertising-API",
  profile_id: PROFILE,
  marketplace_id: MARKETPLACE,
  account_name: "Test account",
});

/** The default fake answer: one marketplace, and one row for any list. */
export const fakeApiAnswer = async (url: string) => {
  if (String(url).startsWith("marketplaces/get-marketplace-by-credential")) {
    return {
      status: true,
      data: {
        marketplace_list: [{ marketplace_id: MARKETPLACE, marketplace: "United States" }],
        currency_symbols: { [MARKETPLACE]: "$" },
      },
    };
  }
  return {
    status: true,
    data: { records: [{ key: 1, id: 1 }], data: [], pagination: { totalCount: 100 } },
  };
};

/** Signed-in seller with a live subscription, so the page is allowed to call the API. */
export const signInSeller = () => {
  localStorage.setItem("user_type", "3");
  localStorage.setItem("user_data", JSON.stringify({ id: 1, stripe_status: "active" }));
  localStorage.setItem("selected_account", selectedAccount);
};

export const renderWithContext = async (ui: React.ReactElement, data: Record<string, unknown> = {}) => {
  const value: any = {
    data: {
      window_: window,
      user_data: localStorage.getItem("user_data"),
      user_type: "3",
      isAdmin: null,
      primary_marketplace: null,
      admin_data: null,
      selected_sub_user: null,
      selected_account: selectedAccount,
      ...data,
    },
    updateCommonGlobalVal: vi.fn(),
    user_list: { user_list: null },
    updateCommonUserListVal: vi.fn(),
  };
  let result: ReturnType<typeof render>;
  await act(async () => {
    result = render(<GlobalContext.Provider value={value}>{ui}</GlobalContext.Provider>);
  });
  await flush();
  return result!;
};

/** Lets pending promises (the fake API answers) settle inside act. */
export const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

export const parseUrl = (url: string) => {
  const [path, qs = ""] = String(url).split("?");
  const params: Record<string, string> = {};
  new URLSearchParams(qs).forEach((v, k) => {
    params[k] = v;
  });
  return { path, params };
};

/**
 * Every request the page sent to `path`: the parsed query of a GET, or for a POST the
 * JSON body as it goes over the wire (undefined fields dropped).
 */
export const requestsTo = (call: { mock: { calls: unknown[][] } }, path: string): any[] =>
  call.mock.calls
    .map((c) => {
      const { path: p, params } = parseUrl(String(c[0]));
      const isPost = String(c[1]).toLowerCase() === "post";
      return { p, params: isPost ? JSON.parse(JSON.stringify(c[2] ?? {})) : params };
    })
    .filter((r) => r.p === path)
    .map((r) => r.params);

/** The newest request to `path` must carry exactly these params (order does not matter). */
export const expectLastRequest = (
  call: { mock: { calls: unknown[][] } },
  path: string,
  params: Record<string, unknown>
) => {
  const all = requestsTo(call, path);
  expect(all.length).toBeGreaterThan(0);
  expect(all[all.length - 1]).toEqual(params);
};

/** Stand-in for the Pagination component: one button per handler. */
export const FakePagination = (props: any) => (
  <div>
    <button type="button" onClick={() => props.onPageNo(2)}>
      go-page-2
    </button>
    <button type="button" onClick={() => props.onPerPage(25)}>
      per-page-25
    </button>
  </div>
);

export const PICKED_START = "2026-10-01";
export const PICKED_END = "2026-10-10";

/** Stand-in for the date range picker: one button picks 2026-10-01 .. 2026-10-10. */
export const FakeRangePicker = (props: any) => {
  return (
    <button type="button" onClick={() => props.onChange([dayjs(PICKED_START), dayjs(PICKED_END)])}>
      pick-dates
    </button>
  );
};

/**
 * The setup file's matchMedia is a vi.fn, which the config's mockReset empties before every
 * test; Ant Design's grid needs a real answer, so the report tests install a plain one.
 */
export const stubMatchMedia = () => {
  const noop = () => {};
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: noop,
      removeListener: noop,
      addEventListener: noop,
      removeEventListener: noop,
      dispatchEvent: () => false,
    }),
  });
};

/** Stand-in for EsfTable: the tests are about requests, not about rendering every cell. */
export const FakeTable = (props: any) => <div data-testid="esf-table">{props?.dataSource?.length ?? 0} rows</div>;

type Params = Record<string, unknown>;

export interface ReportSuite {
  name: string;
  /** The vi.fn the file's MakeApiCall mock delegates to. */
  call: any;
  ui: () => React.ReactElement;
  path: string;
  /** Expected params of each request (order does not matter). */
  first: Params;
  page2: Params;
  perPage25: Params;
  /** The date picker used on page 2. Omit for a page without dates. */
  dates?: Params;
  /** Text search: type `value` in the box with this placeholder, press Enter. */
  search?: { placeholder: string; value: string; expect: Params };
  /** The attribution toggle on page 2. Omit for a page without it. */
  attribution?: Params;
  /** Extra GlobalContext data (e.g. user type). */
  context?: Record<string, unknown>;
  /** Runs before each test (e.g. URL or storage a page reads). */
  before?: () => void;
}

const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getByText(label)));
  await flush();
};

/** The request tests every report page gets: first load, page 2, page size, filters. */
export const reportRequestSuite = (s: ReportSuite) => {
  // Whole pages render under jsdom; under a full parallel run they can pass the default 10 s.
  describe(`${s.name} requests`, { timeout: 30_000 }, () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(TODAY);
      stubMatchMedia();
      s.call.mockImplementation(fakeApiAnswer);
      signInSeller();
      s.before?.();
    });
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });
    const open = () => renderWithContext(s.ui(), s.context);

    it("first load", async () => {
      await open();
      expect(requestsTo(s.call, s.path)).toEqual([s.first]);
    });

    it("page 2", async () => {
      await open();
      await click("go-page-2");
      expectLastRequest(s.call, s.path, s.page2);
    });

    it("page size change goes back to page 1", async () => {
      await open();
      await click("go-page-2");
      await click("per-page-25");
      expectLastRequest(s.call, s.path, s.perPage25);
    });

    if (s.dates) {
      it("date filter on page 2 goes back to page 1", async () => {
        await open();
        await click("go-page-2");
        await click("pick-dates");
        expectLastRequest(s.call, s.path, s.dates!);
      });
    }

    if (s.search) {
      it("search filter", async () => {
        await open();
        await click("go-page-2");
        const input = screen.getByPlaceholderText(s.search!.placeholder);
        await act(async () => fireEvent.change(input, { target: { value: s.search!.value } }));
        await act(async () => fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 }));
        await flush();
        expectLastRequest(s.call, s.path, s.search!.expect);
      });
    }

    if (s.attribution) {
      it("attribution window change reloads the current view", async () => {
        await open();
        await click("go-page-2");
        await click("14-day");
        expectLastRequest(s.call, s.path, s.attribution!);
      });
    }
  });
};

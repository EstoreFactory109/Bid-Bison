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
import { act, render } from "@testing-library/react";
import { expect, vi } from "vitest";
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

/** Every request the page sent to `path` (MakeApiCall's first argument), parsed. */
export const requestsTo = (call: { mock: { calls: unknown[][] } }, path: string) =>
  call.mock.calls
    .map((c) => parseUrl(String(c[0])))
    .filter((r) => r.path === path)
    .map((r) => r.params);

/** The newest request to `path` must carry exactly these params (order does not matter). */
export const expectLastRequest = (
  call: { mock: { calls: unknown[][] } },
  path: string,
  params: Record<string, string>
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

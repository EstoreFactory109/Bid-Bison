/// <reference types="@testing-library/jest-dom" />
/**
 * Agency "Manage Clients": the page opens without crashing (the error boundary's "Reload page"
 * screen must not appear), shows each client's Sales (30d) and product count from the
 * sales snapshot, and "-" where there is none.
 */
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const api = vi.fn();
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api(...a) }));
vi.mock("../../config", async (orig) => ({ ...(await orig<typeof import("../../config")>()), DisplayNotification: vi.fn() }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { GlobalContext } from "../../commonContext";
import { ErrorBoundary } from "../../component/error-boundary/ErrorBoundary";
import UserAccounts from "../../modules/pages/user-accounts/user-account";

const rows = [
  { id: 1, name: "Sleep Mate", user_type: 3, created_at: 1760000000, updated_at: 1760000000, sales_30d: 12345.6, sales_30d_currency: "USD", products_count: 1200, sales_snapshot_at: 1765000000 },
  { id: 2, name: "No Amazon yet", user_type: 3, created_at: 1760000000, updated_at: 1760000000, sales_30d: null, sales_30d_currency: null, products_count: null, sales_snapshot_at: null },
  { id: 3, name: "UK seller", user_type: 3, created_at: 1760000000, updated_at: 1760000000, sales_30d: 0, sales_30d_currency: "GBP", products_count: 0, sales_snapshot_at: 1765000000 },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.mockResolvedValue({ status: true, data: { records: rows, pagination: { totalCount: 3 } } });
});
afterEach(cleanup);

const open = () => render(
  <ErrorBoundary>
    <MemoryRouter>
      <GlobalContext.Provider value={{ data: { user_data: JSON.stringify({ id: 7, user_type: 2 }), user_type: 2 }, updateCommonGlobalVal: vi.fn(), updateCommonUserListVal: vi.fn(), user_list: { user_list: null } } as never}>
        <UserAccounts />
      </GlobalContext.Provider>
    </MemoryRouter>
  </ErrorBoundary>,
);

describe("agency Manage Clients", () => {
  it("opens, lists clients and reads the list once", async () => {
    open();
    expect(await screen.findByText("Sleep Mate")).toBeInTheDocument();
    expect(screen.queryByText("Reload page")).not.toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("shows sales and products from the snapshot, dashes where there is none", async () => {
    open();
    await screen.findByText("Sleep Mate");
    expect(screen.getByText("Sales (30d)")).toBeInTheDocument();
    expect(screen.getByText("$12,346")).toBeInTheDocument();
    expect(screen.getByText("1,200")).toBeInTheDocument();
    expect(screen.getByText("£0")).toBeInTheDocument();
    const none = screen.getByText("No Amazon yet").closest("tr")!;
    expect(none.textContent).toContain("-");
  });
});

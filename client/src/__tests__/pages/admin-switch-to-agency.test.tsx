/// <reference types="@testing-library/jest-dom" />
/**
 * Admin "Switch Account" into an agency (Manage Agencies): the browser goes to the agency's
 * client list straight away. It used to wait for the client-list request first, while the
 * session was already the agency's: the agency's menu has no /manage-agencies, so the page
 * said "This page is not available" until (and, if the request failed, long after) it came back.
 */
import React from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigate }));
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
import ManageAgencies from "../../modules/pages/admin/manage-agencies/manage-agencies";

const agency = { id: 5, name: "Agency One", email: "a@x.com", client_count: 3, stripe_status: "active", created_at: 1760000000 };
let clientList: Promise<unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("user_type", "1");
  localStorage.setItem("user_data", JSON.stringify({ id: 1, user_type: 1 }));
  api.mockImplementation((url: string) => {
    if (url.startsWith("user/agencies")) return Promise.resolve({ status: true, data: { records: [agency], pagination: { totalCount: 1 } } });
    if (url.startsWith("user/switch-user/")) return Promise.resolve({ status: true, data: { auth_token: "agency-token", user_data: { id: 5, user_type: 2, name: "Agency One" } } });
    if (url === "user/get-all-sub-user") return clientList;
    return Promise.resolve({ status: false });
  });
});
afterEach(cleanup);

const open = () => render(
  <MemoryRouter>
    <GlobalContext.Provider value={{ data: {}, updateCommonGlobalVal: vi.fn(), updateCommonUserListVal: vi.fn(), user_list: { user_list: null } } as never}>
      <ManageAgencies />
    </GlobalContext.Provider>
  </MemoryRouter>,
);

describe("admin switches into an agency", () => {
  it("goes to the client list while the client list is still being read", async () => {
    clientList = new Promise(() => {}); // never answers
    open();
    fireEvent.click(await screen.findByText("Switch Account"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/user-accounts"));
    expect(localStorage.getItem("user_type")).toBe("2");
  });

  it("and when the client list cannot be read", async () => {
    clientList = Promise.resolve({ status: false, message: "boom" });
    open();
    fireEvent.click(await screen.findByText("Switch Account"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/user-accounts"));
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("keeps the client list for the header's account picker once it arrives", async () => {
    clientList = Promise.resolve({ status: true, data: [{ id: 9, name: "Client" }] });
    open();
    fireEvent.click(await screen.findByText("Switch Account"));
    await waitFor(() => expect(localStorage.getItem("sub_user_list")).toBe(JSON.stringify([{ id: 9, name: "Client" }])));
    expect(localStorage.getItem("token_type")).toBe("");
  });
});

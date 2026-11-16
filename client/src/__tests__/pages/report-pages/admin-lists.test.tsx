/** Admin lists (manage users, agencies, email logs, account managers): the exact requests. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, parseUrl, renderWithContext, stubMatchMedia } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));
vi.mock("react-apexcharts", () => ({ default: () => null }));

import ManageUser from "../../../modules/pages/admin/manage-user/manage-user";
import ManageAgencies from "../../../modules/pages/admin/manage-agencies/manage-agencies";
import EmailLogs from "../../../modules/pages/admin/email-logs/email-logs";
import AccountManagers from "../../../modules/pages/admin/account-managers/account-managers";

const records = [{ id: 1, key: 0, name: "A", email: "a@x.com", user_type: 3 }];
const answer = async () => ({
  status: true,
  data: { records, pagination: { totalCount: 40 }, data: { records, pagination: { totalCount: 40 } } },
});

const listCalls = (path: string) =>
  api.call.mock.calls.map((c) => parseUrl(String(c[0]))).filter((r) => r.path === path).map((r) => r.params);

const wait = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

// Manage users throttles its requests (one per 300 ms), so each click waits that out.
const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getByText(label)));
  await wait(350);
  await flush();
};

const type = async (placeholder: string, value: string) => {
  await act(async () => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } }));
  await wait(550);
  await flush();
};

interface Case {
  name: string;
  ui: () => React.ReactElement;
  path: string;
  placeholder: string;
  first: Record<string, string>;
  perPageKey: string;
}

const cases: Case[] = [
  {
    name: "Manage users",
    ui: () => (
      <MemoryRouter>
        <ManageUser />
      </MemoryRouter>
    ),
    path: "user",
    placeholder: "Search name, email, brand…",
    first: { page: "1", "per-page": "10", sort_by: "created_at", sort_order: "desc" },
    perPageKey: "per-page",
  },
  {
    name: "Manage agencies",
    ui: () => (
      <MemoryRouter>
        <ManageAgencies />
      </MemoryRouter>
    ),
    path: "user/agencies",
    placeholder: "Search agency name / email…",
    first: { page: "1", "per-page": "10" },
    perPageKey: "per-page",
  },
  {
    name: "Email logs",
    ui: () => <EmailLogs />,
    path: "admin/email-logs",
    placeholder: "Search email name, user name or email…",
    first: { page: "1", "per-page": "10" },
    perPageKey: "per-page",
  },
  {
    name: "Account managers",
    ui: () => <AccountManagers />,
    path: "admin/account-managers",
    placeholder: "Search name / email...",
    first: { page: "1", per_page: "10" },
    perPageKey: "per_page",
  },
];

for (const c of cases) {
  describe(`${c.name} requests`, { timeout: 30_000 }, () => {
    beforeEach(() => {
      stubMatchMedia();
      // jsdom has no element scrolling; Manage users scrolls its table back to the top.
      Element.prototype.scrollTo = () => {};
      window.scrollTo = () => {};
      api.call.mockImplementation(answer);
      localStorage.setItem("user_type", "1");
      localStorage.setItem("user_data", JSON.stringify({ id: 1, user_type: 1 }));
    });
    afterEach(() => cleanup());

    const open = async () => {
      await renderWithContext(c.ui(), { user_type: "1", isAdmin: "1" });
      await wait(550);
      await flush();
    };

    it("first load", async () => {
      await open();
      // One request: the search debounce used to fire a second, identical one 400 ms after
      // opening (and the email log and account manager lists waited for it to load at all).
      expect(listCalls(c.path)).toEqual([c.first]);
    });

    it("page 2, page size, search", async () => {
      await open();
      await click("go-page-2");
      expect(listCalls(c.path).at(-1)).toEqual({ ...c.first, page: "2" });
      await click("per-page-25");
      expect(listCalls(c.path).at(-1)).toEqual({ ...c.first, [c.perPageKey]: "25" });
      await type(c.placeholder, " acme ");
      expect(listCalls(c.path).at(-1)).toEqual({ ...c.first, [c.perPageKey]: "25", search: "acme" });
    });
  });
}

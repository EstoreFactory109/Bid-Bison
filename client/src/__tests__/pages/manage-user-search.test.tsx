/// <reference types="@testing-library/jest-dom" />
/**
 * Manage Users search: the table must show only the accounts the search returned, never rows
 * of the list shown before the search.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const makeApiCall = vi.fn();
vi.mock("../../apis/make-api-call", () => ({
  MakeApiCall: (...a: unknown[]) => makeApiCall(...a),
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// jsdom has no scrolling; the page scrolls the table to the top after a search.
Element.prototype.scrollTo = function scrollTo() {} as typeof Element.prototype.scrollTo;

import ManageUser from "../../modules/pages/admin/manage-user/manage-user";

const user = (id: number, name: string) => ({
  id, name, email: `${name.toLowerCase().replace(/\s+/g, "")}@x.com`, user_type: 3,
  stripe_status: "active", created_at: 1780000000, updated_at: 1790000000 - id,
});
const normal = Array.from({ length: 20 }, (_, i) => user(100 + i, `Normal User ${i}`));
const kulture = user(385, "KultureGames Europe");

function api(url: string) {
  if (url.startsWith("user?") || url === "user") {
    const search = new URLSearchParams(url.split("?")[1] ?? "").get("search");
    const records = search ? [kulture] : normal;
    return { status: true, data: { records, stats: { total: 20 }, pagination: { totalCount: records.length } } };
  }
  return { status: true, data: { data: {} } };
}

afterEach(() => { cleanup(); vi.useRealTimers(); sessionStorage.clear(); localStorage.clear(); });

describe("Manage Users search", () => {
  it("shows only the searched account", async () => {
    makeApiCall.mockImplementation(async (url: string) => api(url));
    render(<MemoryRouter initialEntries={["/manage-user"]}><ManageUser /></MemoryRouter>);
    await screen.findByText("Normal User 0");

    const box = screen.getByPlaceholderText("Search name, email, brand…");
    fireEvent.change(box, { target: { value: "kulture games" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });

    await screen.findByText("KultureGames Europe");
    expect(screen.queryByText("Normal User 0")).toBeNull();
    expect(screen.queryByText("Normal User 3")).toBeNull();
  }, 15000);

  it("typing letter by letter with slow, out-of-order replies still ends on the search alone", async () => {
    // Shorter searches match more accounts and answer later (a slower query).
    makeApiCall.mockImplementation(async (url: string) => {
      const search = new URLSearchParams(url.split("?")[1] ?? "").get("search") ?? "";
      const delay = url.startsWith("user?") ? (search ? 1500 - search.length * 100 : 2500) : 0;
      await new Promise((r) => setTimeout(r, Math.max(0, delay)));
      if (url.startsWith("user?") && search && search.length < 7) {
        const records = normal.slice(0, 4).concat(kulture);
        return { status: true, data: { records, stats: { total: 20 }, pagination: { totalCount: records.length } } };
      }
      return api(url);
    });
    render(<MemoryRouter initialEntries={["/manage-user"]}><ManageUser /></MemoryRouter>);
    const box = screen.getByPlaceholderText("Search name, email, brand…");
    let typed = "";
    for (const ch of "kulture games") {
      typed += ch;
      fireEvent.change(box, { target: { value: typed } });
      await act(async () => { await new Promise((r) => setTimeout(r, ch === "e" ? 500 : 120)); });
    }
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 });
    await act(async () => { await new Promise((r) => setTimeout(r, 5000)); });
    expect(screen.getByText("KultureGames Europe")).toBeInTheDocument();
    expect(screen.queryByText("Normal User 0")).toBeNull();
  }, 30000);
});

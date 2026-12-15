/// <reference types="@testing-library/jest-dom" />
/**
 * Manage Users after "back to admin": the filters come back, the search text does not (it was
 * the account just visited, and typing the next name after it searched "kulturemouse..."). A
 * click in the search box selects what is there.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const makeApiCall = vi.fn();
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => makeApiCall(...a) }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
Element.prototype.scrollTo = function scrollTo() {} as typeof Element.prototype.scrollTo;

import ManageUser from "../../modules/pages/admin/manage-user/manage-user";

afterEach(() => { cleanup(); sessionStorage.clear(); localStorage.clear(); });

describe("Manage Users after returning from an account", () => {
  it("keeps the filters but starts with an empty search box", async () => {
    makeApiCall.mockResolvedValue({ status: true, data: { records: [], stats: { total: 0 }, pagination: { totalCount: 0 } } });
    sessionStorage.setItem("manage_user_query", "search=kulturemouse&plan_status=active");
    render(<MemoryRouter initialEntries={["/manage-user"]}><ManageUser /></MemoryRouter>);
    const box = screen.getByPlaceholderText("Search name, email, brand…") as HTMLInputElement;
    expect(box.value).toBe("");
    await waitFor(() => expect(makeApiCall.mock.calls.some(([url]) => String(url).startsWith("user?"))).toBe(true));
    const listUrls = makeApiCall.mock.calls.map(([url]) => String(url)).filter((u) => u.startsWith("user?"));
    expect(listUrls.every((u) => !u.includes("kulturemouse"))).toBe(true);
    expect(listUrls.some((u) => u.includes("plan_status=active"))).toBe(true);
  });

  it("a click in the search box selects its text", () => {
    makeApiCall.mockResolvedValue({ status: true, data: { records: [], stats: { total: 0 }, pagination: { totalCount: 0 } } });
    render(<MemoryRouter initialEntries={["/manage-user?search=mouse"]}><ManageUser /></MemoryRouter>);
    const box = screen.getByPlaceholderText("Search name, email, brand…") as HTMLInputElement;
    expect(box.value).toBe("mouse");
    fireEvent.focus(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 5]);
  });
});

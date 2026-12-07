/// <reference types="@testing-library/jest-dom" />
/**
 * Email Unsubscribe links: signed out, the page asks the person to log in first and remembers
 * where to come back; signed in, it unsubscribes only that account; signed in as another
 * account, nothing changes and it offers to sign in again.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const post = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { post: (...a: unknown[]) => post(...a) } }));
const hasToken = vi.fn();
vi.mock("../../core/auth/tokenStorage", () => ({
  hasAuthToken: () => hasToken(),
  clearSession: vi.fn(),
  withAgencyToken: (call: () => unknown) => call(),
}));
const notify = vi.fn();
vi.mock("../../config", () => ({ DisplayNotification: (...a: unknown[]) => notify(...a) }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import Unsubscribe from "../../modules/pages/unsubscribe";
import { consumeReturnTo, rememberReturnTo, takeReturnToIf } from "../../core/auth/returnTo";

const open = (search: string) =>
  render(
    <MemoryRouter initialEntries={[`/unsubscribe${search}`]}>
      <Routes>
        <Route path="/unsubscribe" element={<Unsubscribe />} />
        <Route path="/sign-in" element={<div>Sign in page</div>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); });
afterEach(cleanup);

describe("unsubscribe page", () => {
  it("signed out: asks to log in first, sends to sign-in and remembers the link", async () => {
    hasToken.mockReturnValue(false);
    open("?token=abc&list=weekly");
    expect(await screen.findByText("Sign in page")).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith("info", "Please log in first", expect.stringContaining("to unsubscribe"));
    expect(post).not.toHaveBeenCalled();
    expect(takeReturnToIf(["/unsubscribe"])).toBe("/unsubscribe?token=abc&list=weekly");
  });

  it("signed in as that account: unsubscribes and says so", async () => {
    hasToken.mockReturnValue(true);
    post.mockResolvedValue({ status: true, data: { data: { email: "asha@example.com", list: "marketing", already: false } } });
    open("?token=abc");
    expect(await screen.findByText("Unsubscribed")).toBeInTheDocument();
    expect(post).toHaveBeenCalledWith("email-preferences/unsubscribe", { token: "abc", list: undefined });
    expect(consumeReturnTo()).toBeNull();
  });

  it("signed in as another account: offers to sign in again", async () => {
    hasToken.mockReturnValue(true);
    post.mockResolvedValue({ status: false, message: "x", body: { code: "OTHER_ACCOUNT", message: "This link is for a different Bid Bison account." } });
    open("?token=abc");
    expect(await screen.findByText("Signed in with a different account")).toBeInTheDocument();
    expect(screen.getByText("This link is for a different Bid Bison account.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out and sign in again" })).toBeInTheDocument();
  });
});

describe("takeReturnToIf", () => {
  it("leaves other remembered paths for the usual after-login rules", async () => {
    rememberReturnTo("/subscription-plan");
    expect(takeReturnToIf(["/unsubscribe"])).toBeNull();
    await waitFor(() => expect(consumeReturnTo()).toBe("/subscription-plan"));
  });
});

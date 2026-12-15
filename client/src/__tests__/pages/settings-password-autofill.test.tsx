/// <reference types="@testing-library/jest-dom" />
/**
 * Settings > Update Your Password: a password manager that filled Current Password and pressed
 * the button itself showed "Please fill in all password fields" with no click (That Mouse, Dec
 * 2026). A click no person made, with no new password typed, does nothing; the fields carry the
 * autocomplete hints that keep the saved password out of the new-password boxes.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const makeApiCall = vi.fn();
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => makeApiCall(...a) }));
const notify = vi.fn();
vi.mock("../../config", async (orig) => ({ ...(await orig<typeof import("../../config")>()), DisplayNotification: (...a: unknown[]) => notify(...a) }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { GlobalContext } from "../../commonContext";
import Profile from "../../modules/pages/setting/lib/profile";

const draw = () => render(
  <GlobalContext.Provider value={{ data: { user_type: "3", user_data: JSON.stringify({ id: 7, name: "Ann Lee", email: "ann@x.com" }) }, updateCommonGlobalVal: vi.fn() } as never}>
    <Profile />
  </GlobalContext.Provider>,
);

beforeEach(() => { vi.clearAllMocks(); makeApiCall.mockResolvedValue({ status: true, data: {} }); });
afterEach(cleanup);

describe("Update Your Password", () => {
  it("sets the autocomplete hints", () => {
    draw();
    expect(screen.getByPlaceholderText("Enter current password")).toHaveAttribute("autocomplete", "current-password");
    expect(screen.getByPlaceholderText("Enter new password")).toHaveAttribute("autocomplete", "new-password");
    expect(screen.getByPlaceholderText("Confirm new password")).toHaveAttribute("autocomplete", "new-password");
  });

  it("a click nobody made after autofill shows no error", async () => {
    draw();
    fireEvent.change(screen.getByPlaceholderText("Enter current password"), { target: { value: "saved-pw" } });
    fireEvent.click(screen.getByRole("button", { name: /Update Password/ }));
    await new Promise((r) => setTimeout(r, 20));
    expect(notify).not.toHaveBeenCalled();
    expect(makeApiCall).not.toHaveBeenCalledWith("user/change-password", expect.anything(), expect.anything(), expect.anything());
  });

  it("with new passwords typed, the button still changes the password", async () => {
    draw();
    fireEvent.change(screen.getByPlaceholderText("Enter current password"), { target: { value: "old-pass" } });
    fireEvent.change(screen.getByPlaceholderText("Enter new password"), { target: { value: "new-pass-1" } });
    fireEvent.change(screen.getByPlaceholderText("Confirm new password"), { target: { value: "new-pass-1" } });
    fireEvent.click(screen.getByRole("button", { name: /Update Password/ }));
    await waitFor(() => expect(makeApiCall).toHaveBeenCalledWith("user/change-password", "put", { current_password: "old-pass", new_password: "new-pass-1" }, true));
  });
});

/// <reference types="@testing-library/jest-dom" />
/**
 * Reconnecting one connection from Settings: the flow opens on that connection's step, never
 * on the marketplace list or the plan-limit screen, offers only the Ads profile connected
 * before, shows a callback's refusal, and its saved state survives leaving half way.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import AddAmazonAccount from "../../modules/pages/add-amazon-account";
import {
  ADD_ACCOUNT_ERROR_KEY,
  readReconnect,
  rememberAddAccountError,
  startReconnect,
} from "../../modules/pages/add-amazon-account/add-account-state";

const US = "ATVPDKIKX0DER";
const profile = (profileId: number, name: string) => ({
  profileId, countryCode: "US", accountInfo: { marketplaceStringId: US, name },
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  makeApiCall.mockImplementation(async (url: string) => {
    // Plan full: a new account would be blocked, a reconnect must not be.
    if (url === "subscription/capabilities") return { status: true, data: { data: { limits: { max_marketplaces: 1 }, usage: { marketplaces_used: 1 } } } };
    if (url.startsWith("user-credentials")) return { status: true, data: { app_config: { advertising_client_id: "x", advertising_return_url: "y" }, list: [{ marketplace_id: US }] } };
    if (url === "user-credential/save-ad-profile") return { status: true };
    return { status: false };
  });
});
afterEach(cleanup);

const renderFlow = () => render(<MemoryRouter><AddAmazonAccount /></MemoryRouter>);

describe("reconnect state", () => {
  it("opens the right step and expires after a day", () => {
    startReconnect({ kind: "SP-API", marketplace_id: US, marketplace_name: "Amazon.com" });
    expect(localStorage.getItem("add_account_current_step")).toBe("1");
    expect(readReconnect()?.kind).toBe("SP-API");
    const saved = JSON.parse(localStorage.getItem("add_account_reconnect")!);
    localStorage.setItem("add_account_reconnect", JSON.stringify({ ...saved, started_at: Date.now() - 25 * 3600 * 1000 }));
    expect(readReconnect()).toBeNull();
    expect(localStorage.getItem("add_account_marketplace")).toBeNull();
  });

  it("keeps a callback's refusal only for this flow", () => {
    rememberAddAccountError("/onboarding-user", "nope");
    expect(sessionStorage.getItem(ADD_ACCOUNT_ERROR_KEY)).toBeNull();
    rememberAddAccountError("/add-amazon-account", "different account");
    expect(sessionStorage.getItem(ADD_ACCOUNT_ERROR_KEY)).toBe("different account");
  });
});

describe("reconnect flow", () => {
  it("a Seller reconnect skips the plan limit and the marketplace list, and shows a refusal", async () => {
    startReconnect({ kind: "SP-API", marketplace_id: US, marketplace_name: "Amazon.com", account_name: "That Mouse" });
    sessionStorage.setItem("add_account_oauth_in_progress", "sp"); // left by a seller who came back from Amazon
    sessionStorage.setItem(ADD_ACCOUNT_ERROR_KEY, "This is a different Amazon seller account");
    renderFlow();
    expect((await screen.findAllByText("Connect Seller Account")).length).toBeGreaterThan(0);
    expect(screen.getByText(/Reconnect the Seller account for Amazon.com/)).toBeInTheDocument();
    expect(screen.getByText(/This is a different Amazon seller account/)).toBeInTheDocument();
    expect(screen.queryByText("Marketplace limit reached")).not.toBeInTheDocument();
    expect(screen.queryByText("Choose Marketplace")).not.toBeInTheDocument();
    expect(sessionStorage.getItem("add_account_oauth_in_progress")).toBeNull();
  });

  it("an Ads reconnect offers only the profile connected before, chosen, and saves it", async () => {
    startReconnect({ kind: "Advertising-API", marketplace_id: US, marketplace_name: "Amazon.com", profile_id: "111", account_name: "That Mouse" });
    localStorage.setItem("add_account_ads_connected", "1");
    localStorage.setItem("add_account_profiles", JSON.stringify([profile(111, "That Mouse"), profile(222, "Other Brand")]));
    renderFlow();
    expect(await screen.findByText("Select Advertising Profile")).toBeInTheDocument();
    expect(screen.getByText("That Mouse")).toBeInTheDocument();
    expect(screen.queryByText("Other Brand")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(makeApiCall).toHaveBeenCalledWith("user-credential/save-ad-profile", "post", { ad_profile_ids: [111] }, true));
    await waitFor(() => expect(localStorage.getItem("add_account_reconnect")).toBeNull());
  });

  it("an Ads login without the old profile says so and offers to sign in again", async () => {
    startReconnect({ kind: "Advertising-API", marketplace_id: US, marketplace_name: "Amazon.com", profile_id: "111" });
    localStorage.setItem("add_account_ads_connected", "1");
    localStorage.setItem("add_account_profiles", JSON.stringify([profile(222, "Other Brand")]));
    renderFlow();
    expect(await screen.findByText(/cannot see the advertising profile connected before/)).toBeInTheDocument();
    expect(screen.queryByText("Other Brand")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
    expect(await screen.findByText("Connect Ads Account")).toBeInTheDocument();
    expect(localStorage.getItem("add_account_profiles")).toBeNull();
    expect(localStorage.getItem("add_account_reconnect")).not.toBeNull();
  });

  it("without a reconnect a full plan still shows the limit screen", async () => {
    renderFlow();
    expect(await screen.findByText("Marketplace limit reached")).toBeInTheDocument();
  });
});

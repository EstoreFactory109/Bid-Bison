/// <reference types="@testing-library/jest-dom" />
/**
 * Header AI pill: an account that has not set Autopilot up gets a grey dot and "AI / Autopilot
 * is inactive" (a click opens the Autopilot page) instead of "AI active"; with Autopilot on and
 * a strategy running the green pill is unchanged; Autopilot on with nothing running shows nothing.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigate }));
const get = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a) } }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { GlobalContext } from "../../commonContext";
import AiPill from "../../component/ai-activity/ai-pill";

const summary = (over: Record<string, unknown>) => ({
  status: true,
  data: { data: { active: true, active_strategies: 2, autopilot_on: true, running: false, last_check: null, next_check_at: null, total_checks: 0, outcomes: { worked: 0, flat: 0, worse: 0 }, ...over } },
});
const draw = () => render(
  <GlobalContext.Provider value={{ data: { user_type: "3", selected_account: JSON.stringify({ marketplace_id: "ATVPDKIKX0DER" }) } } as never}>
    <AiPill />
  </GlobalContext.Provider>,
);

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
afterEach(cleanup);

describe("AiPill", () => {
  it("Autopilot not set up: grey inactive pill that opens the Autopilot page, even with AI strategies on", async () => {
    get.mockResolvedValue(summary({ autopilot_on: false, active: true }));
    draw();
    const btn = await screen.findByRole("button", { name: /AI \/ Autopilot is inactive/ });
    expect(screen.queryByText("AI active")).not.toBeInTheDocument();
    fireEvent.click(btn);
    expect(navigate).toHaveBeenCalledWith("/automation/autopilot");
  });

  it("Autopilot on and a strategy running: the usual green pill", async () => {
    get.mockResolvedValue(summary({}));
    draw();
    expect(await screen.findByText("AI active")).toBeInTheDocument();
    expect(screen.queryByText(/inactive/)).not.toBeInTheDocument();
  });

  it("Autopilot on with nothing running yet: nothing is shown", async () => {
    get.mockResolvedValue(summary({ active: false, active_strategies: 0 }));
    const { container } = draw();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
  });

  it("a server that does not send the flag keeps the old behaviour", async () => {
    get.mockResolvedValue(summary({ autopilot_on: undefined }));
    draw();
    expect(await screen.findByText("AI active")).toBeInTheDocument();
  });
});

/// <reference types="@testing-library/jest-dom" />
/**
 * Header AI pill: one status, the same as the AI Check Report under it. AI strategies on = "AI
 * active", Autopilot or not (Autopilot being off is said in the tooltip: Vitalura, Dec 2026, saw
 * "inactive" next to "Next check in 7 hours"). The grey "AI / Autopilot is inactive" (a click opens
 * the Autopilot page) only when no strategy is on and Autopilot is not running; Autopilot on with
 * nothing running shows nothing.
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
  it("AI strategies on, Autopilot not set up: green AI active, Autopilot named as off in the tooltip", async () => {
    get.mockResolvedValue(summary({ autopilot_on: false, active: true, active_strategies: 1, next_check_at: Math.floor(Date.now() / 1000) + 7 * 3600 }));
    draw();
    const pill = await screen.findByText("AI active");
    expect(screen.queryByText(/inactive/)).not.toBeInTheDocument();
    fireEvent.mouseEnter(pill);
    expect(await screen.findByText(/Autopilot is off: your AI strategies run on their own/)).toBeInTheDocument();
    expect(screen.getByText(/1 AI strategy is switched on/)).toBeInTheDocument();
  });

  it("no AI strategy and Autopilot not running: grey inactive pill that opens the Autopilot page", async () => {
    get.mockResolvedValue(summary({ autopilot_on: false, active: false, active_strategies: 0 }));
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

  it("Ask me first with a plan waiting: amber approval pill that opens the Autopilot page, even with nothing running", async () => {
    get.mockResolvedValue(summary({ active: false, active_strategies: 0, approval: { plan: { id: 4, campaigns: 12, since: 0 }, budget: null } }));
    draw();
    const btn = await screen.findByRole("button", { name: /approval needed/ });
    expect(screen.queryByText("AI active")).not.toBeInTheDocument();
    fireEvent.mouseEnter(btn);
    expect(await screen.findByText(/plan for 12 campaigns waiting for your approval/)).toBeInTheDocument();
    fireEvent.click(btn);
    expect(navigate).toHaveBeenCalledWith("/automation/autopilot");
  });

  it("a server that does not send the flag keeps the old behaviour", async () => {
    get.mockResolvedValue(summary({ autopilot_on: undefined }));
    draw();
    expect(await screen.findByText("AI active")).toBeInTheDocument();
  });
});

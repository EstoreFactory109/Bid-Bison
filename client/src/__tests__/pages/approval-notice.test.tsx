/// <reference types="@testing-library/jest-dom" />
/**
 * "Ask me first" reminders outside the Autopilot page: the wording, and the corner panel that
 * shows once a day per account and never on the Autopilot page itself.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const get = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a) } }));

import { GlobalContext } from "../../commonContext";
import { ApprovalPanel, approvalLines } from "../../component/ai-activity/approval-notice";

const waiting = { plan: { id: 3, campaigns: 1, since: 0 }, budget: { action: "floor", message: "x" } };
const reply = (approval: unknown) => ({
  status: true,
  data: { data: { active: false, active_strategies: 0, autopilot_on: true, running: false, last_check: null, next_check_at: null, total_checks: 0, outcomes: { worked: 0, flat: 0, worse: 0 }, approval } },
});
const draw = (path = "/dashboard") => render(
  <MemoryRouter initialEntries={[path]}>
    <GlobalContext.Provider value={{ data: { user_type: "3", selected_account: JSON.stringify({ marketplace_id: "ATVPDKIKX0DER" }) } } as never}>
      <ApprovalPanel />
    </GlobalContext.Provider>
  </MemoryRouter>,
);

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });
afterEach(cleanup);

describe("approvalLines", () => {
  it("says each waiting item in plain words", () => {
    expect(approvalLines(null)).toEqual([]);
    const lines = approvalLines(waiting as never);
    expect(lines[0]).toBe("Autopilot has a plan for 1 campaign waiting for your approval.");
    expect(lines[1]).toMatch(/monthly budget/);
    expect(approvalLines({ plan: { id: 1, campaigns: null, since: 0 }, budget: null })[0]).toMatch(/your campaigns/);
  });
});

describe("ApprovalPanel", () => {
  it("shows while something waits, and Later hides it until tomorrow", async () => {
    get.mockResolvedValue(reply(waiting));
    draw();
    expect(await screen.findByText("Autopilot is waiting for you")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Later"));
    expect(screen.queryByText("Autopilot is waiting for you")).not.toBeInTheDocument();
    cleanup();
    draw();
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Autopilot is waiting for you")).not.toBeInTheDocument();
  });

  it("shows nothing when nothing waits, or on the Autopilot page", async () => {
    get.mockResolvedValue(reply(null));
    const { container } = draw();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(container).toBeEmptyDOMElement();
    cleanup();
    get.mockResolvedValue(reply(waiting));
    const second = draw("/automation/autopilot");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(second.container).toBeEmptyDOMElement();
  });
});

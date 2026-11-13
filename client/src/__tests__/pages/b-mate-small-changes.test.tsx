/** "Ask me before small changes": loads from and saves to bmate/settings, rolls back on failure. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) } }));
vi.mock("../../config", () => ({ DisplayNotification: vi.fn() }));

import { SmallChangesSwitch } from "../../modules/pages/b-mate/small-changes-setting";

const body = (confirm: boolean, off = false) => ({ status: true, data: { data: { confirm_small_changes: confirm, small_changes_switched_off: off } } });

beforeEach(() => { get.mockReset(); put.mockReset(); });
afterEach(() => cleanup());

describe("SmallChangesSwitch", () => {
  it("shows the saved setting and saves a change", async () => {
    get.mockResolvedValue(body(false));
    put.mockResolvedValue(body(true));
    await act(async () => { render(<SmallChangesSwitch />); });
    const sw = screen.getByRole("switch", { name: "Ask me before small changes" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    await act(async () => { fireEvent.click(sw); });
    expect(put).toHaveBeenCalledWith("bmate/settings", { confirm_small_changes: true }, true);
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("goes back to the saved value when saving fails", async () => {
    get.mockResolvedValue(body(false));
    put.mockResolvedValue({ status: false, message: "no" });
    await act(async () => { render(<SmallChangesSwitch />); });
    const sw = screen.getByRole("switch", { name: "Ask me before small changes" });
    await act(async () => { fireEvent.click(sw); });
    expect(sw.getAttribute("aria-checked")).toBe("false");
  });

  it("is on and locked when the server switched small changes off", async () => {
    get.mockResolvedValue(body(false, true));
    await act(async () => { render(<SmallChangesSwitch />); });
    const sw = screen.getByRole("switch", { name: "Ask me before small changes" });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect((sw as HTMLButtonElement).disabled).toBe(true);
  });
});

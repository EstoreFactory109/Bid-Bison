import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: vi.fn() }));
vi.mock("../../core/auth/adminSession", () => ({ isAdminSession: vi.fn(() => false) }));
vi.mock("../../core/auth/esfSession", () => ({ ESF_URL: "https://access.example", signOutEverywhere: vi.fn() }));

const { MakeApiCall } = await import("../../apis/make-api-call");
const { isAdminSession } = await import("../../core/auth/adminSession");
const { useFirstFetchHold } = await import("../../modules/pages/data-loading");

const answer = (firstFetch: unknown) => vi.mocked(MakeApiCall).mockResolvedValue({ status: true, data: { data: { firstFetch } } } as never);

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.setItem("user_data", JSON.stringify({ login_source: "esf" }));
});

describe("useFirstFetchHold", () => {
  it("holds an eStore Factory client while the data is loading", async () => {
    answer({ state: "loading", done: 10, total: 100 });
    const { result } = renderHook(() => useFirstFetchHold(true));
    await waitFor(() => expect(result.current).toEqual({ state: "loading", done: 10, total: 100 }));
  });

  it("lets them in once ready, and on an error", async () => {
    answer({ state: "ready", done: 100, total: 100 });
    const ready = renderHook(() => useFirstFetchHold(true));
    await waitFor(() => expect(MakeApiCall).toHaveBeenCalled());
    expect(ready.result.current).toBeNull();

    vi.mocked(MakeApiCall).mockRejectedValue(new Error("down"));
    const failed = renderHook(() => useFirstFetchHold(true));
    await waitFor(() => expect(MakeApiCall).toHaveBeenCalledTimes(2));
    expect(failed.result.current).toBeNull();
  });

  it("never holds staff or a non-eStore Factory login", async () => {
    answer({ state: "loading", done: 0, total: 10 });
    vi.mocked(isAdminSession).mockReturnValueOnce(true);
    renderHook(() => useFirstFetchHold(true));
    localStorage.setItem("user_data", JSON.stringify({ login_source: "direct_login" }));
    renderHook(() => useFirstFetchHold(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(MakeApiCall).not.toHaveBeenCalled();
  });
});

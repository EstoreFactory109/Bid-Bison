import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useLatestRequest } from "../../core/report/useLatestRequest";
import { usePagination } from "../../core/report/usePagination";

describe("useLatestRequest", () => {
  it("only the newest request is the latest", () => {
    const { result } = renderHook(() => useLatestRequest());
    const first = result.current();
    const second = result.current();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });
});

describe("usePagination", () => {
  it("page change keeps the size, size change goes back to page 1", () => {
    const reload = vi.fn();
    const filters = { page: 3, "per-page": 10, q: "x" };
    const { result } = renderHook(() => usePagination({ filters, reload }));
    act(() => result.current.onPageNo(4));
    expect(reload).toHaveBeenLastCalledWith({ page: 4, "per-page": 10, q: "x" });
    act(() => result.current.onPerPage(50));
    expect(reload).toHaveBeenLastCalledWith({ page: 1, "per-page": 50, q: "x" });
  });
});

/**
 * B Mate task polling: polls only tasks still moving, backs off on errors, stops on a finished
 * or waiting task and on unmount, and reports a finished task once.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("../../core/api/httpClient", () => ({ httpClient: { get: (...a: unknown[]) => get(...a) } }));

import { nextPollDelay, progressLine, useTaskPolling, POLL_MS, POLL_MAX_MS, type BmateTask } from "../../modules/pages/b-mate/task-progress";

const task = (over: Partial<BmateTask> = {}): BmateTask => ({
  id: 1, title: "Performance analysis", status: "running", steps_total: 6, steps_done: 2, error: null, created_at: 1, finished_at: null, ...over,
});
const ok = (t: BmateTask) => ({ status: true, data: { data: t } });
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => { vi.useFakeTimers(); get.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe("helpers", () => {
  it("backs off from 3 s, doubling, capped at 30 s", () => {
    expect([0, 1, 2, 3, 10].map(nextPollDelay)).toEqual([POLL_MS, 6000, 12000, 24000, POLL_MAX_MS]);
  });
  it("says what the task is doing in plain words", () => {
    expect(progressLine(task())).toBe("Working (2 of 6 steps)");
    expect(progressLine(task({ status: "waiting" }))).toMatch(/confirm or cancel/);
    expect(progressLine(task({ status: "failed", error: "list_campaigns: timed out" }))).toBe("Stopped: list_campaigns: timed out");
    expect(progressLine(task({ status: "done" }))).toMatch(/result is in this chat/);
  });
});

describe("useTaskPolling", () => {
  it("polls a running task until it finishes, then reports it once and stops", async () => {
    const onFinished = vi.fn();
    get.mockResolvedValueOnce(ok(task({ steps_done: 4 }))).mockResolvedValueOnce(ok(task({ status: "done", steps_done: 6 })));
    const initial = [task()];
    const { result } = renderHook(() => useTaskPolling(initial, onFinished));
    await tick(POLL_MS);
    expect(get).toHaveBeenCalledWith("bmate/tasks/1", {}, true);
    expect(result.current[0]!.steps_done).toBe(4);
    await tick(POLL_MS);
    expect(result.current[0]!.status).toBe("done");
    expect(onFinished).toHaveBeenCalledTimes(1);
    await tick(POLL_MS * 10);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("does not poll finished or waiting tasks", async () => {
    const initial = [task({ id: 2, status: "done" }), task({ id: 3, status: "waiting" })];
    renderHook(() => useTaskPolling(initial, vi.fn()));
    await tick(POLL_MS * 5);
    expect(get).not.toHaveBeenCalled();
  });

  it("backs off after failed polls and recovers", async () => {
    get.mockResolvedValueOnce({ status: false }).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(ok(task()));
    const initial = [task()];
    renderHook(() => useTaskPolling(initial, vi.fn()));
    await tick(POLL_MS);
    expect(get).toHaveBeenCalledTimes(1);
    await tick(POLL_MS);
    expect(get).toHaveBeenCalledTimes(1); // waiting 6 s now
    await tick(POLL_MS);
    expect(get).toHaveBeenCalledTimes(2);
    await tick(12000);
    expect(get).toHaveBeenCalledTimes(3);
    await tick(POLL_MS);
    expect(get).toHaveBeenCalledTimes(4); // back to 3 s after a good answer
  });

  it("stops polling when the page goes away", async () => {
    get.mockResolvedValue(ok(task()));
    const initial = [task()];
    const { unmount } = renderHook(() => useTaskPolling(initial, vi.fn()));
    await tick(POLL_MS);
    unmount();
    await tick(POLL_MS * 5);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

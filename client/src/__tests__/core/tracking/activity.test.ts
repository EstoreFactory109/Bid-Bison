/**
 * Activity tracker (admin User Activity page): pings only for customer sessions, with the
 * right token, marked when an agency is inside its client, and never while idle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  startActivityTracking, trackPage, resetActivityTracking, HEARTBEAT_MS, IDLE_MS,
} from "../../../core/tracking/activity";
import { formatDuration, formatLastActive, formatPageTime } from "../../../modules/pages/admin/user-activity/activity-format";

const fetchMock = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
const bodies = () => fetchMock.mock.calls.map((c: any[]) => JSON.parse(c[1].body));
const authOf = (i: number) => (fetchMock.mock.calls[i] as any[])[1].headers.Authorization;

const session = (userType: string, id = 42, token = "seller-token") => {
  localStorage.setItem("user_type", userType);
  localStorage.setItem("user_data", JSON.stringify({ id }));
  document.cookie = `token=${token}; path=/`;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  resetActivityTracking();
});

afterEach(() => {
  resetActivityTracking();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.cookie = "token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

describe("activity tracker", () => {
  it("sends a page open, heartbeats while active, and stops when idle", () => {
    session("3");
    startActivityTracking();
    trackPage("/dashboard");
    expect(bodies()[0]).toMatchObject({ type: "view", path: "/dashboard" });
    expect(authOf(0)).toBe("Bearer seller-token");

    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(bodies()[1]).toMatchObject({ type: "beat", visitId: bodies()[0].visitId });

    vi.advanceTimersByTime(IDLE_MS + HEARTBEAT_MS);
    const n = fetchMock.mock.calls.length;
    vi.advanceTimersByTime(HEARTBEAT_MS * 3);
    expect(fetchMock.mock.calls.length).toBe(n);
  });

  it("a new page closes the old visit and opens a new one in the same sitting", () => {
    session("3");
    startActivityTracking();
    trackPage("/dashboard");
    trackPage("/campaign");
    const [open, close, next] = bodies();
    expect(close).toMatchObject({ type: "beat", visitId: open.visitId });
    expect(next).toMatchObject({ type: "view", path: "/campaign" });
    expect(next.visitId).not.toBe(open.visitId);
    expect(next.activityId).toBe(open.activityId);
  });

  it("sends nothing for admin and account manager logins", () => {
    for (const t of ["1", "5"]) {
      session(t);
      startActivityTracking();
      trackPage("/manage-user");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("marks an agency inside its client", () => {
    session("3", 42);
    localStorage.setItem("agency_parent_data", JSON.stringify({ token: "agency", user_data: JSON.stringify({ id: 9 }) }));
    startActivityTracking();
    trackPage("/dashboard");
    expect(bodies()[0]).toMatchObject({ via: "agency", agency_id: 9 });
  });
});

describe("activity format", () => {
  it("formats durations and last active", () => {
    expect(formatDuration(45)).toBe("45s");
    expect(formatDuration(200)).toBe("3m 20s");
    expect(formatDuration(3900)).toBe("1h 05m");
    expect(formatPageTime(2)).toBe("<5s");
    expect(formatLastActive(1000, 1_300_000)).toBe("5m ago");
    expect(formatLastActive(null)).toBeNull();
  });
});

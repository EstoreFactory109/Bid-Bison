import { describe, expect, it, vi } from "vitest";

vi.mock("../../config", () => ({
  safeJsonParse: (raw: string | null, fallback: unknown = null) => {
    try {
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  },
}));

const { subscriptionPausedUntil } = await import("./subscriptionAccess");

const NOW_MS = 1_800_000_000_000;

describe("subscriptionPausedUntil", () => {
  it("returns the end of a pause that is still running", () => {
    expect(subscriptionPausedUntil({ subscription_paused_until: 1_800_000_600 }, NOW_MS)).toBe(1_800_000_600);
  });

  it("treats a pause whose end has passed as over", () => {
    expect(subscriptionPausedUntil({ subscription_paused_until: 1_799_999_999 }, NOW_MS)).toBeNull();
  });

  it("is not paused without a value", () => {
    expect(subscriptionPausedUntil({ subscription_paused_until: null }, NOW_MS)).toBeNull();
    expect(subscriptionPausedUntil({}, NOW_MS)).toBeNull();
    expect(subscriptionPausedUntil(null, NOW_MS)).toBeNull();
  });

  it("does not confuse the no-card trial pause (stripe_status) with a customer pause", () => {
    expect(subscriptionPausedUntil({ stripe_status: "paused" }, NOW_MS)).toBeNull();
  });

  it("accepts the value as a string, as MySQL bigints sometimes arrive", () => {
    expect(subscriptionPausedUntil({ subscription_paused_until: "1800000600" }, NOW_MS)).toBe(1_800_000_600);
  });
});

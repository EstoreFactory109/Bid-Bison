import { beforeEach, describe, expect, it } from "vitest";

// ── Minimal browser stubs ─────────────────────────────────────────────────────
// Runs in vitest's default `node` environment: no jsdom/happy-dom is installed
// and this suite isn't worth adding one for. Only what planSelection.ts and
// safeStorage.ts actually touch is stubbed — storage, location, history.

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

const ORIGIN = "https://members.bidbison.com";
const location = { href: `${ORIGIN}/sign-up`, pathname: "/sign-up", search: "", hash: "" };

function applyUrl(url: string) {
  const parsed = new URL(url, ORIGIN);
  location.href = parsed.href;
  location.pathname = parsed.pathname;
  location.search = parsed.search;
  location.hash = parsed.hash;
}

Object.assign(globalThis, {
  sessionStorage: new MemoryStorage(),
  localStorage: new MemoryStorage(),
  window: {
    location,
    history: { replaceState: (_s: unknown, _t: string, url: string) => applyUrl(url) },
  },
});

const {
  capturePlanFromUrl,
  clearPendingOffer,
  clearPendingPlan,
  consumePendingPlan,
  peekPendingInterval,
  peekPendingOffer,
  peekPendingPlan,
  withPendingPlan,
} = await import("./planSelection");

/** Point the URL at a path+query, as a marketing "Buy Now" link would. */
function visit(url: string) {
  applyUrl(url);
}

describe("planSelection", () => {
  beforeEach(() => {
    sessionStorage.clear();
    visit("/sign-up");
  });

  describe("capturePlanFromUrl", () => {
    it("captures each of the four package keys", () => {
      for (const key of ["starter", "growth", "scale", "unlimited"] as const) {
        sessionStorage.clear();
        visit(`/sign-up?plan=${key}`);
        expect(capturePlanFromUrl()).toBe(key);
        expect(peekPendingPlan()).toBe(key);
      }
    });

    it("strips the plan param from the URL so a refresh cannot re-arm it", () => {
      visit("/sign-up?plan=growth");
      capturePlanFromUrl();
      expect(window.location.search).toBe("");
      expect(window.location.pathname).toBe("/sign-up");
    });

    it("keeps other params (e.g. campaign tags) while stripping plan", () => {
      visit("/sign-up?utm_source=ads&plan=scale&utm_campaign=q4");
      expect(capturePlanFromUrl()).toBe("scale");
      const params = new URLSearchParams(location.search);
      expect(params.get("plan")).toBeNull();
      expect(params.get("utm_source")).toBe("ads");
      expect(params.get("utm_campaign")).toBe("q4");
    });

    it("ignores a retired or unknown plan and leaves the URL alone", () => {
      for (const bad of ["pro", "management", "enterprise", "STARTER", "1", ""]) {
        sessionStorage.clear();
        visit(`/sign-up?plan=${bad}`);
        expect(capturePlanFromUrl()).toBeNull();
        expect(peekPendingPlan()).toBeNull();
      }
    });

    it("is a no-op when there is no plan param", () => {
      visit("/sign-up");
      expect(capturePlanFromUrl()).toBeNull();
      expect(peekPendingPlan()).toBeNull();
    });

    it("last click wins when a visitor picks a different package", () => {
      visit("/sign-up?plan=growth");
      capturePlanFromUrl();
      visit("/sign-up?plan=unlimited");
      capturePlanFromUrl();
      expect(peekPendingPlan()).toBe("unlimited");
    });
  });

  describe("consumePendingPlan", () => {
    it("returns the plan and removes it — the loop guard", () => {
      visit("/sign-up?plan=scale");
      capturePlanFromUrl();
      expect(consumePendingPlan()).toBe("scale");
      // A second read must be empty, or an abandoned Stripe Checkout would
      // re-trigger the redirect and trap the user.
      expect(consumePendingPlan()).toBeNull();
      expect(peekPendingPlan()).toBeNull();
    });

    it("returns null when nothing is pending", () => {
      expect(consumePendingPlan()).toBeNull();
    });
  });

  it("survives localStorage.clear(), which both auth pages call on success", () => {
    visit("/sign-up?plan=growth");
    capturePlanFromUrl();
    localStorage.setItem("user_data", "{}");
    localStorage.clear();
    expect(peekPendingPlan()).toBe("growth");
  });

  describe("withPendingPlan", () => {
    it("appends the pending plan so auth pages can hand off", () => {
      visit("/sign-up?plan=growth");
      capturePlanFromUrl();
      expect(withPendingPlan("/sign-in")).toBe("/sign-in?plan=growth");
    });

    it("uses & when the path already has a query", () => {
      visit("/sign-up?plan=scale");
      capturePlanFromUrl();
      expect(withPendingPlan("/sign-in?next=1")).toBe("/sign-in?next=1&plan=scale");
    });

    it("returns the path untouched when nothing is pending", () => {
      expect(withPendingPlan("/sign-in")).toBe("/sign-in");
    });
  });

  it("clearPendingPlan empties the selection", () => {
    visit("/sign-up?plan=starter");
    capturePlanFromUrl();
    clearPendingPlan();
    expect(peekPendingPlan()).toBeNull();
  });

  describe("interval", () => {
    it("captures interval=year alongside the plan and strips both params", () => {
      visit("/sign-up?plan=growth&interval=year");
      capturePlanFromUrl();
      expect(peekPendingInterval()).toBe("year");
      expect(window.location.search).toBe("");
    });

    it("defaults to monthly when the link carries no interval", () => {
      visit("/sign-up?plan=growth");
      capturePlanFromUrl();
      expect(peekPendingInterval()).toBe("month");
    });

    it("ignores an unknown interval value", () => {
      visit("/sign-up?plan=growth&interval=weekly");
      capturePlanFromUrl();
      expect(peekPendingInterval()).toBe("month");
    });

    it("does not let a later monthly link inherit an earlier yearly pick", () => {
      visit("/sign-up?plan=growth&interval=year");
      capturePlanFromUrl();
      visit("/sign-up?plan=scale");
      capturePlanFromUrl();
      expect(peekPendingInterval()).toBe("month");
    });

    it("is cleared together with the plan on consume", () => {
      visit("/sign-up?plan=growth&interval=year");
      capturePlanFromUrl();
      consumePendingPlan();
      expect(peekPendingInterval()).toBe("month");
    });

    it("is carried between the auth pages", () => {
      visit("/sign-up?plan=growth&interval=year");
      capturePlanFromUrl();
      expect(withPendingPlan("/sign-in")).toBe("/sign-in?plan=growth&interval=year");
    });
  });

  describe("offer", () => {
    it("captures the offer with the plan, uppercased, and strips it from the URL", () => {
      visit("/sign-up?plan=growth&offer=bison50&utm_source=ads");
      capturePlanFromUrl();
      expect(peekPendingOffer()).toBe("BISON50");
      expect(peekPendingPlan()).toBe("growth");
      expect(window.location.search).toBe("?utm_source=ads");
    });

    it("captures an offer that arrives without a plan", () => {
      visit("/sign-up?offer=BISON50");
      expect(capturePlanFromUrl()).toBeNull();
      expect(peekPendingOffer()).toBe("BISON50");
    });

    it("ignores a malformed offer", () => {
      visit("/sign-up?offer=<script>");
      capturePlanFromUrl();
      expect(peekPendingOffer()).toBeNull();
    });

    it("survives consuming the plan, and is cleared on its own", () => {
      visit("/sign-up?plan=growth&offer=BISON50");
      capturePlanFromUrl();
      consumePendingPlan();
      expect(peekPendingOffer()).toBe("BISON50");
      clearPendingOffer();
      expect(peekPendingOffer()).toBeNull();
    });

    it("is carried between the auth pages, with or without a plan", () => {
      visit("/sign-up?plan=growth&offer=BISON50");
      capturePlanFromUrl();
      expect(withPendingPlan("/sign-in")).toBe("/sign-in?plan=growth&offer=BISON50");
      clearPendingPlan();
      expect(withPendingPlan("/sign-in")).toBe("/sign-in?offer=BISON50");
    });
  });
});

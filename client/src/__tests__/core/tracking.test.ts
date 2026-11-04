/**
 * Tests for core/tracking — what the sign-up form reports about where a user came
 * from, and the browser conversion events.
 *
 * The properties that matter: URL params beat the cookie, each conversion is sent
 * once with the event id the backend also uses (so Meta can deduplicate the pair),
 * and a checkout the backend does not count is never reported.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAcquisition } from "../../core/tracking/acquisition";
import { trackAmazonConnected, trackCheckout, trackSignup } from "../../core/tracking/track";

function clearCookies() {
  document.cookie.split(";").forEach((c) => {
    const name = c.split("=")[0]!.trim();
    if (name) document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  });
}

let gtag: ReturnType<typeof vi.fn>;
let fbq: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  clearCookies();
  window.history.replaceState({}, "", "/sign-up");
  gtag = vi.fn();
  fbq = vi.fn();
  (window as any).gtag = gtag;
  (window as any).fbq = fbq;
});

afterEach(() => {
  delete (window as any).gtag;
  delete (window as any).fbq;
});

describe("getAcquisition", () => {
  it("lets URL params override the bidbison.com cookie's last touch", () => {
    document.cookie = `bb_attr=${encodeURIComponent(JSON.stringify({
      first: { utm_source: "google", utm_campaign: "brand" },
      last: { utm_source: "google", utm_campaign: "brand" },
    }))}; path=/`;
    window.history.replaceState({}, "", "/sign-up?utm_source=meta&utm_campaign=uk_leadgen&plan=growth");

    const a = getAcquisition();
    expect(a.first_touch).toEqual({ utm_source: "meta", utm_campaign: "uk_leadgen" });
    expect(a.last_touch).toEqual({ utm_source: "meta", utm_campaign: "uk_leadgen" });
    expect(a.signup_page).toBe("/sign-up");
  });

  it("keeps the cookie's first touch when the URL carries nothing", () => {
    document.cookie = `bb_attr=${encodeURIComponent(JSON.stringify({ first: { gclid: "G1" }, last: { utm_source: "bing" } }))}; path=/`;
    const a = getAcquisition();
    expect(a.first_touch).toEqual({ gclid: "G1" });
    expect(a.last_touch).toEqual({ utm_source: "bing" });
  });

  it("builds _fbc from an fbclid when the pixel has not set it", () => {
    window.history.replaceState({}, "", "/sign-up?fbclid=ABC");
    expect(getAcquisition().fbc).toMatch(/^fb\.1\.\d+\.ABC$/);
  });

  it("survives a malformed cookie", () => {
    document.cookie = "bb_attr=%7Bnot-json; path=/";
    expect(getAcquisition().last_touch).toEqual({});
  });
});

describe("conversion events", () => {
  it("reports a signup once, with the backend's event id and both Google Ads + Meta", () => {
    trackSignup(7, "a@b.com");
    trackSignup(7, "a@b.com");

    expect(fbq).toHaveBeenCalledTimes(1);
    expect(fbq).toHaveBeenCalledWith("track", "CompleteRegistration", {}, { eventID: "signup_7" });
    expect(gtag).toHaveBeenCalledWith("event", "sign_up", expect.anything());
    expect(gtag).toHaveBeenCalledWith("event", "conversion", expect.objectContaining({
      send_to: "AW-18336955110/LhKTCO6Jm7EdEOb13qdE",
    }));
  });

  it("reports a counted checkout with its value, once", () => {
    trackCheckout("cs_1", { conversion: true, value: 79, currency: "USD" });
    trackCheckout("cs_1", { conversion: true, value: 79, currency: "USD" });

    expect(fbq).toHaveBeenCalledTimes(1);
    expect(fbq).toHaveBeenCalledWith("track", "Subscribe", { value: 79, currency: "USD" }, { eventID: "sub_cs_1" });
    expect(gtag).toHaveBeenCalledWith("event", "conversion", expect.objectContaining({
      send_to: "AW-18336955110/VGOCCNjJm7EdEOb13qdE",
      value: 79,
      transaction_id: "cs_1",
    }));
  });

  it("does not report a checkout the backend does not count", () => {
    trackCheckout("cs_2", { conversion: false });
    trackCheckout("cs_3", null);
    expect(fbq).not.toHaveBeenCalled();
    expect(gtag).not.toHaveBeenCalled();
  });

  it("reports an Amazon connection only while it is recent", () => {
    trackAmazonConnected(7, Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60);
    expect(fbq).not.toHaveBeenCalled();

    trackAmazonConnected(7, Math.floor(Date.now() / 1000) - 60);
    expect(fbq).toHaveBeenCalledWith("track", "StartTrial", {}, { eventID: "connect_7" });
  });

  it("is a no-op when the tags are blocked", () => {
    delete (window as any).gtag;
    delete (window as any).fbq;
    expect(() => trackSignup(8)).not.toThrow();
  });
});

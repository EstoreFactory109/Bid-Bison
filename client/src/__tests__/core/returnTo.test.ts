/**
 * Tests for core/auth/returnTo — bringing a signed-out visitor back to the page
 * an email link was taking them to, once they have logged in.
 *
 * The value comes from the URL a visitor arrived on, so the one property that
 * must hold is that it can only ever be an in-app path: never another origin,
 * or sign-in becomes an open redirect.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { consumeReturnTo, isSafeReturnPath, rememberReturnTo } from "../../core/auth/returnTo";

beforeEach(() => sessionStorage.clear());

describe("returnTo", () => {
  it("returns a remembered in-app path once, query string included", () => {
    rememberReturnTo("/subscription-plan?utm_source=email&utm_campaign=flow2_email01");
    expect(consumeReturnTo()).toBe("/subscription-plan?utm_source=email&utm_campaign=flow2_email01");
    expect(consumeReturnTo()).toBeNull();
  });

  it("survives localStorage.clear(), which the login success path runs", () => {
    rememberReturnTo("/subscription-plan");
    localStorage.clear();
    expect(consumeReturnTo()).toBe("/subscription-plan");
  });

  it("never stores another origin or a protocol-relative URL", () => {
    for (const bad of ["https://evil.com/x", "//evil.com", "/\\evil.com", "evil.com", "", "/"]) {
      rememberReturnTo(bad);
      expect(consumeReturnTo(), bad).toBeNull();
      expect(isSafeReturnPath(bad), bad).toBe(false);
    }
  });

  it("does not return to the sign-in pages themselves", () => {
    for (const p of ["/sign-in", "/sign-up?x=1", "/account-setup", "/reset-password"]) {
      expect(isSafeReturnPath(p), p).toBe(false);
    }
    expect(isSafeReturnPath("/dashboard")).toBe(true);
  });

  it("rejects a tampered stored value on the way out", () => {
    sessionStorage.setItem("return_to_path", "//evil.com");
    expect(consumeReturnTo()).toBeNull();
  });
});

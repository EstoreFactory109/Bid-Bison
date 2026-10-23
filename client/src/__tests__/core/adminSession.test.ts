import { describe, expect, it } from "vitest";
import { tokenIsAdminSession } from "../../core/auth/adminSession";

/** An unsigned look-alike JWT: only the payload matters to the check. */
const fake = (payload: Record<string, unknown>): string => {
  const b64 = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${b64({ alg: "HS256", typ: "JWT" })}.${b64(payload)}.sig`;
};

describe("B Mate shows only in an admin's Login as user session", () => {
  it("admin impersonation token (has imp) shows it", () => {
    expect(tokenIsAdminSession(fake({ id: "192", email: "x", imp: "1" }))).toBe(true);
  });
  it("agency inside its client (no imp) does not", () => {
    expect(tokenIsAdminSession(fake({ id: "192", email: "x" }))).toBe(false);
  });
  it("a seller logged in normally does not", () => {
    expect(tokenIsAdminSession(fake({ id: "192", email: "seller@example.com" }))).toBe(false);
  });
  it("no token or a broken token does not", () => {
    expect(tokenIsAdminSession(null)).toBe(false);
    expect(tokenIsAdminSession("not-a-jwt")).toBe(false);
    expect(tokenIsAdminSession("a.%%%.c")).toBe(false);
  });
});

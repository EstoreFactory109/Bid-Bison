import { safeSession } from "../storage/safeStorage";

/**
 * Where a signed-out visitor was heading when the auth guard sent them to
 * sign-in — typically a link in a lifecycle email ("add your card" → billing).
 * After a successful login they are taken back there instead of the default
 * landing page.
 *
 * sessionStorage, not localStorage, for the same reason as planSelection: the
 * login success path calls localStorage.clear(), and the tab is exactly the
 * lifetime this needs.
 *
 * Only in-app paths are ever stored or returned — never another origin, so a
 * crafted link cannot turn sign-in into an open redirect.
 */

const RETURN_TO_KEY = "return_to_path";

/** Pages that are themselves part of signing in — never worth returning to. */
const NOT_RETURNABLE = ["/sign-in", "/sign-up", "/account-setup", "/forgot-password", "/reset-password"];

export function isSafeReturnPath(path: string | null | undefined): path is string {
  if (!path || typeof path !== "string") return false;
  // One leading slash: "//evil.com" and "/\\evil.com" are protocol-relative URLs.
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return false;
  if (path === "/") return false;
  const pathname = path.split(/[?#]/)[0] ?? "";
  return !NOT_RETURNABLE.includes(pathname);
}

/** Remember `path` (pathname + search) to return to after login. */
export function rememberReturnTo(path: string): void {
  if (isSafeReturnPath(path)) safeSession.set(RETURN_TO_KEY, path);
}

/** The remembered path, removed so it is used once. */
export function consumeReturnTo(): string | null {
  const path = safeSession.get(RETURN_TO_KEY);
  safeSession.remove(RETURN_TO_KEY);
  return isSafeReturnPath(path) ? path : null;
}

/**
 * The remembered path when it is one of `prefixes` (removed, used once); otherwise null and the
 * path stays for the usual after-login rules. For pages that must open right after sign-in
 * whatever else the account still has to do (e.g. /unsubscribe from an email).
 */
export function takeReturnToIf(prefixes: string[]): string | null {
  const path = safeSession.get(RETURN_TO_KEY);
  if (!isSafeReturnPath(path)) return null;
  const pathname = path.split(/[?#]/)[0] ?? "";
  if (!prefixes.includes(pathname)) return null;
  safeSession.remove(RETURN_TO_KEY);
  return path;
}

import { getAuthToken } from "./tokenStorage";

type TokenClaims = { imp?: unknown; imp_role?: unknown };

function claimsOf(token: string | null | undefined): TokenClaims | null {
  if (!token) return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    return JSON.parse(json) as TokenClaims;
  } catch {
    return null;
  }
}

/**
 * True when a token is Bid Bison staff inside a seller's account: an admin's "Login as user"
 * session or an account manager's. The backend mints both with an `imp` claim (the staff
 * member's id). An agency logged into its client also gets `login_source === "switch_user"`,
 * but its token has no `imp`, so that flag alone cannot tell staff from an agency. Only the
 * backend decides access (switchedAdminMiddleware checks who `imp` is); this only decides
 * what the screen shows.
 */
export function tokenIsAdminSession(token: string | null | undefined): boolean {
  const claims = claimsOf(token);
  return !!claims && claims.imp !== undefined && claims.imp !== null && String(claims.imp) !== "";
}

/** Whether the current session is Bid Bison staff (admin or account manager) inside a seller's account. */
export function isAdminSession(): boolean {
  return tokenIsAdminSession(getAuthToken().token);
}

/**
 * Whether the current session is an account manager inside one of their assigned accounts.
 * Account settings (profile, Amazon connections, billing, support) are hidden for them; the
 * backend refuses those changes too.
 */
export function isAccountManagerSession(): boolean {
  const claims = claimsOf(getAuthToken().token);
  return tokenIsAdminSession(getAuthToken().token) && claims?.imp_role === "account_manager";
}

/**
 * Seller pages that belong to the account owner: hidden from an account manager.
 * `/add-amazon-account` connects a new Amazon account, which is a settings change too.
 */
export const ACCOUNT_SETTINGS_PATHS = new Set([
  "/setting",
  "/profile",
  "/subscription-plan",
  "/support",
  "/callbacksp",
  "/callbackads",
  "/add-amazon-account",
]);

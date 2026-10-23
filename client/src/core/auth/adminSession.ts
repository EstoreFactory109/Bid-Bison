import { getAuthToken } from "./tokenStorage";

/**
 * True when a token is an admin's "Login as user" session: the backend mints those with an
 * `imp` claim (the admin's id). An agency logged into its client also gets
 * `login_source === "switch_user"`, but its token has no `imp`, so that flag alone cannot tell
 * an admin from an agency. Only the backend decides access (switchedAdminMiddleware also checks
 * that `imp` is a real admin); this only decides what the screen shows.
 */
export function tokenIsAdminSession(token: string | null | undefined): boolean {
  if (!token) return false;
  const part = token.split(".")[1];
  if (!part) return false;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    const payload = JSON.parse(json) as { imp?: unknown };
    return payload.imp !== undefined && payload.imp !== null && String(payload.imp) !== "";
  } catch {
    return false;
  }
}

/** Whether the current session is an admin inside a seller's account ("Login as user"). */
export function isAdminSession(): boolean {
  return tokenIsAdminSession(getAuthToken().token);
}

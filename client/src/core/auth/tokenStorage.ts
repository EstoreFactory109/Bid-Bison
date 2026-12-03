import { safeCookie, safeLocal } from "../storage/safeStorage";
import { STORAGE_KEYS } from "../storage/storageKeys";

// ── Readers ───────────────────────────────────────────────────────────────────
// Tokens live in cookies; all other session data stays in localStorage.

// admin=1, user=2, seller=3, sub_user=4, account manager=5
export const getAuthToken = (): { userType: string | null; tokenType: string | null; token: string | null } => {
  const userType  = safeLocal.get(STORAGE_KEYS.USER_TYPE);
  const tokenType = safeLocal.get(STORAGE_KEYS.TOKEN_TYPE);

  const isMainToken =
    userType === "1" ||
    userType === "3" ||
    userType === "5" ||
    userType === "4" ||
    (userType === "2" && tokenType === "main_token");

  let token: string | null;
  if (isMainToken) {
    token = safeCookie.get(STORAGE_KEYS.TOKEN);
  } else {
    // Agency users (type 2) normally call APIs using the sub-user token.
    // Fall back to the main token if no sub-user token is present.
    const subToken = safeCookie.get(STORAGE_KEYS.SUB_USER_TOKEN);
    token = subToken || safeCookie.get(STORAGE_KEYS.TOKEN);
  }

  return { userType, tokenType, token };
};

/**
 * Runs one API call with the agency's OWN token. An agency session normally sends its selected
 * client's token (`sub_user_token`, see getAuthToken), so an agency-level endpoint (All Clients,
 * broadcasts, client list) must switch to the main token for the call and switch back after.
 * Keep the call short: requests other code sends meanwhile also use the main token.
 */
export async function withAgencyToken<T>(call: () => Promise<T>): Promise<T> {
  const previous = safeLocal.get(STORAGE_KEYS.TOKEN_TYPE);
  safeLocal.set(STORAGE_KEYS.TOKEN_TYPE, "main_token");
  try {
    return await call();
  } finally {
    safeLocal.set(STORAGE_KEYS.TOKEN_TYPE, previous ?? "");
  }
}

/** Returns true if the user has a valid auth cookie — use instead of localStorage.getItem("token"). */
export const hasAuthToken = (): boolean =>
  !!safeCookie.get(STORAGE_KEYS.TOKEN);

export const getTempToken = (): string | null =>
  safeCookie.get(STORAGE_KEYS.TEMP_USER_TOKEN);

export const getUserData = <T = Record<string, unknown>>(): T | null =>
  safeLocal.getJson<T>(STORAGE_KEYS.USER_DATA);

export const getUserId = (): string | number | null =>
  (safeLocal.getJson<Record<string, unknown>>(STORAGE_KEYS.USER_DATA) as Record<string, unknown> | null)?.id as string | number | null ?? null;

// ── Writers ───────────────────────────────────────────────────────────────────
// Centralised helpers — call these instead of localStorage.setItem("token", ...).

export const setAuthToken = (token: string): void =>
  safeCookie.set(STORAGE_KEYS.TOKEN, token);

export const setSubUserToken = (token: string | null | undefined): void => {
  if (token) safeCookie.set(STORAGE_KEYS.SUB_USER_TOKEN, token);
  else        safeCookie.remove(STORAGE_KEYS.SUB_USER_TOKEN);
};

export const setTempToken = (token: string): void =>
  safeCookie.set(STORAGE_KEYS.TEMP_USER_TOKEN, token);

// ── Clear ─────────────────────────────────────────────────────────────────────

export const clearSession = (): void => {
  // Remove auth token cookies
  safeCookie.remove(STORAGE_KEYS.TOKEN);
  safeCookie.remove(STORAGE_KEYS.SUB_USER_TOKEN);
  safeCookie.remove(STORAGE_KEYS.TEMP_USER_TOKEN);
  // Clear remaining session data from localStorage (user_data, user_type, etc.)
  safeLocal.clear();
  // Clear the onboarding credentials cache so the next login re-checks
  sessionStorage.removeItem('onboarding_credentials_ok');
};

import { safeLocal } from "../storage/safeStorage";
import { STORAGE_KEYS } from "../storage/storageKeys";

// admin=1, user=2, seller=3, sub_user=4
export const getAuthToken = (): { userType: string | null; tokenType: string | null; token: string | null } => {
  const userType = safeLocal.get(STORAGE_KEYS.USER_TYPE);
  const tokenType = safeLocal.get(STORAGE_KEYS.TOKEN_TYPE);

  const isMainToken =
    userType === "1" ||
    userType === "3" ||
    userType === "4" ||
    (userType === "2" && tokenType === "main_token");

  let token: string | null;
  if (isMainToken) {
    token = safeLocal.get(STORAGE_KEYS.TOKEN);
  } else {
    // Agency users (type 2) normally call APIs using the sub-user token.
    // If sub_user_token is absent (e.g. type-2 account with no linked sub-users),
    // fall back to the main token so API calls never go out unauthenticated.
    const subToken = safeLocal.get(STORAGE_KEYS.SUB_USER_TOKEN);
    token = subToken || safeLocal.get(STORAGE_KEYS.TOKEN);
  }

  return { userType, tokenType, token };
};

export const getTempToken = (): string | null =>
  safeLocal.get(STORAGE_KEYS.TEMP_USER_TOKEN);

export const getUserData = <T = Record<string, unknown>>(): T | null =>
  safeLocal.getJson<T>(STORAGE_KEYS.USER_DATA);

export const getUserId = (): string | number | null =>
  (safeLocal.getJson<Record<string, unknown>>(STORAGE_KEYS.USER_DATA) as Record<string, unknown> | null)?.id as string | number | null ?? null;

export const clearSession = (): void => safeLocal.clear();

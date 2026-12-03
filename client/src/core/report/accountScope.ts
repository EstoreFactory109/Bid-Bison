import { safeJsonParse } from "../../config";

/**
 * Which account a page's saved filters belong to: the signed-in user (a staff "Login as
 * user" / account manager switch changes it), the agency's picked client and the header's
 * Amazon account. Built from the global context's `data`.
 */
export const accountScopeOf = (data: any): string => {
  const userId = safeJsonParse(data?.user_data)?.id ?? safeJsonParse(localStorage.getItem("user_data"))?.id ?? "";
  const subUser = data?.selected_sub_user ?? "";
  const account = safeJsonParse(data?.selected_account);
  const accountKey = account?.value ?? account?.profile_id ?? "";
  return `${userId}|${subUser}|${accountKey}`;
};

/**
 * A value saved for one account only. A search word or filter saved while one account was
 * open must never narrow another account's list (KultureGames' "All" search showed on That
 * Mouse as 8 campaigns of 1,269), so a value saved under another scope reads as nothing.
 */
export const readForAccount = <T = unknown>(key: string, scope: string): T | null => {
  try {
    const saved = safeJsonParse(localStorage.getItem(key));
    if (!saved || typeof saved !== "object" || saved.scope !== scope) return null;
    return (saved.value ?? null) as T | null;
  } catch {
    return null;
  }
};

export const writeForAccount = (key: string, scope: string, value: unknown): void => {
  try {
    localStorage.setItem(key, JSON.stringify({ scope, value }));
  } catch {
    /* storage full or blocked: the filters simply are not remembered */
  }
};

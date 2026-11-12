import { getAuthToken, setAuthToken, setSubUserToken } from "./tokenStorage";

/**
 * Bid Bison staff (an admin through "Login as user", or an account manager opening an
 * assigned account) step into a seller's session. The staff member's own session is kept
 * in `admin_data` so the header's back button can restore it, and `isAdmin = "1"` turns on
 * the switch-session exemptions (no onboarding redirect, no subscription lockout, no token
 * refresh under the borrowed token).
 *
 * `response` is the switch endpoint's body: `{ auth_token, user_data }`.
 */
export function storeStaffSwitch(ctx: any, response: any): void {
  const { token: staffToken } = getAuthToken();
  const staffData = localStorage.getItem("user_data");
  const data = { token: staffToken, user_data: staffData };
  ctx?.updateCommonGlobalVal({
    admin_data: JSON.stringify(data),
    isAdmin: 1,
    user_data: JSON.stringify(response?.user_data),
    user_type: response?.user_data?.user_type,
    primary_marketplace: response?.user_data?.default_marketplace || null,
    selected_sub_user: response?.user_data?.sub_user?.name || null,
  });
  localStorage.setItem("admin_data", JSON.stringify(data));
  localStorage.setItem("isAdmin", "1");
  localStorage.setItem("primary_marketplace", response?.user_data?.default_marketplace || null);
  localStorage.setItem("user_data", JSON.stringify(response?.user_data));
  setAuthToken(response?.auth_token);
  localStorage.setItem("user_type", response?.user_data?.user_type);
  setSubUserToken(response?.user_data?.sub_user?.auth_token);
  localStorage.setItem("selected_sub_user", response?.user_data?.sub_user?.name || null);
  sessionStorage.setItem("onboarding_credentials_ok", "1");
}

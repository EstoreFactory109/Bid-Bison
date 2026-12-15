import { API_BASE_URL } from "../api/endpointConfig";
import { clearSession, setAuthToken, setSubUserToken } from "./tokenStorage";
import { isAdminSession } from "./adminSession";

/**
 * The common login (eStore Factory). People sign in once on eStore Factory, which sets its session cookie on the shared parent
 * domain; Bid Bison trades it for its own short session (POST /api/v1/esf/session, credentials included). Switched on by
 * VITE_ESF_URL; unset = Bid Bison's own sign-in form, as before.
 *
 * - VITE_ESF_URL      the eStore Factory site (its /sign-in/, /sign-up/, /forgot-password/ pages)
 * - VITE_ESF_API_URL  the eStore Factory API (/auth/refresh, /auth/logout); defaults to VITE_ESF_URL
 */
const trim = (value: string | undefined) => (value || "").trim().replace(/\/+$/, "");
export const ESF_URL = trim(import.meta.env.VITE_ESF_URL);
export const ESF_API_URL = trim(import.meta.env.VITE_ESF_API_URL) || ESF_URL;
export const ESF_SESSION_FLAG = "esf_session";

export const isEsfLoginEnabled = (): boolean => Boolean(ESF_URL);
/** The stored session came from eStore Factory (renewed by exchanging again, never by /user-token). */
export const isEsfSession = (): boolean => {
  try {
    return localStorage.getItem(ESF_SESSION_FLAG) === "1";
  } catch {
    return false;
  }
};

/** eStore Factory's services page (Your tools: the dashboard, the Ads tool, the FBA refunds tool). */
export const esfServicesUrl = (): string => `${ESF_URL}/service-selection/`;

/** eStore Factory sign-in; `?service=bidbison` makes it send the person back here (the address comes from its server). */
export const esfPageUrl = (page: "sign-in" | "sign-up" | "forgot-password"): string =>
  `${ESF_URL}/${page}/?service=bidbison`;

/** Bid Bison's own public pages that eStore Factory has replaced. */
export type ReplacedPage = "sign-up" | "forgot-password" | "reset-password" | "pricing";

/**
 * Where an old Bid Bison page goes on eStore Factory. A password reset there is started from forgot password (its email
 * carries the link), so /reset-password goes there too. Plans are bought on eStore Factory's Bid Bison plans page.
 */
export const esfReplacementUrl = (page: ReplacedPage): string => {
  if (page === "pricing") return `${ESF_URL}/plans/bidbison/?service=bidbison`;
  if (page === "reset-password") return esfPageUrl("forgot-password");
  return esfPageUrl(page);
};

/** Bid Bison staff (`?staff=1`) keep the password pages; everything else goes to eStore Factory when it is on. */
export const redirectsToEsf = (page: ReplacedPage, search: string): boolean => {
  if (!isEsfLoginEnabled()) return false;
  const staff = new URLSearchParams(search).get("staff") === "1";
  return !(staff && (page === "forgot-password" || page === "reset-password"));
};

export const goToEsfSignIn = (): void => {
  window.location.assign(esfPageUrl("sign-in"));
};

export type EsfUserData = {
  user_type?: number;
  default_marketplace?: string | null;
  sub_user?: { name?: string; auth_token?: string };
  [key: string]: unknown;
};
// One shape (the client builds without strictNullChecks, so a union would not narrow): auth_token and user_data when ok.
export type EsfExchange = { ok: boolean; status: number; auth_token?: string; user_data?: EsfUserData; code?: string; message?: string };

const exchangeUrl = () => `${API_BASE_URL.replace(/\/+$/, "")}/esf/session`;

async function postExchange(): Promise<EsfExchange> {
  try {
    const res = await fetch(exchangeUrl(), { method: "POST", credentials: "include", headers: { Accept: "application/json" } });
    const body = await res.json().catch(() => ({}));
    if (res.ok && body?.auth_token) return { ok: true, status: res.status, auth_token: body.auth_token, user_data: body.user_data ?? {} };
    return { ok: false, status: res.status, code: body?.code, message: body?.message };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** The eStore Factory access cookie lives 15 minutes: renew it from eStore Factory's refresh cookie (its own host only). */
async function refreshEsf(): Promise<boolean> {
  if (!ESF_API_URL) return false;
  try {
    const res = await fetch(`${ESF_API_URL}/auth/refresh`, { method: "POST", credentials: "include" });
    return res.ok;
  } catch {
    return false;
  }
}

let inflight: Promise<EsfExchange> | null = null;

/**
 * Trade the eStore Factory cookie for a Bid Bison session. When the cookie has expired, renew it on eStore Factory once and
 * try again. Calls made together (several 401s at once) share one exchange.
 */
export function exchangeEsfSession(): Promise<EsfExchange> {
  inflight ??= (async () => {
    let result = await postExchange();
    if (!result.ok && result.status === 401 && (await refreshEsf())) result = await postExchange();
    return result;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Store an exchanged session the way the sign-in form stores a login. */
export function storeEsfSession(result: { auth_token?: string; user_data?: EsfUserData }): void {
  const user = result.user_data ?? {};
  localStorage.setItem("isAdmin", "0");
  localStorage.setItem("primary_marketplace", user.default_marketplace || "");
  localStorage.setItem("user_data", JSON.stringify(user));
  localStorage.setItem("user_type", String(user.user_type ?? ""));
  localStorage.setItem("selected_sub_user", user.sub_user?.name || "");
  localStorage.setItem(ESF_SESSION_FLAG, "1");
  setAuthToken(result.auth_token ?? "");
  setSubUserToken(user.sub_user?.auth_token);
}

/**
 * Sign out of every app: eStore Factory revokes its refresh token and clears its cookies, then we clear ours and go to its
 * sign-in page. Without the common login this is the usual local sign-out; the caller then goes to /sign-in.
 * Returns true when it navigated away.
 */
export async function signOutEverywhere(): Promise<boolean> {
  const viaEsf = isEsfLoginEnabled() && isEsfSession();
  if (viaEsf) {
    try {
      await fetch(`${ESF_API_URL}/auth/logout`, { method: "POST", credentials: "include", keepalive: true });
    } catch {
      // Signed out here regardless; the eStore Factory session then ends within 15 minutes.
    }
  }
  clearSession();
  if (viaEsf) {
    goToEsfSignIn();
    return true;
  }
  return false;
}

/** eStore Factory's account page, on one of its tabs (account, amazon, subscription, support). */
export type EsfAccountTab = "account" | "amazon" | "subscription" | "support";
export const esfAccountUrl = (tab: EsfAccountTab): string => `${ESF_URL}/account/#${tab}`;

/**
 * Profile, Amazon accounts, plans and support live on eStore Factory's account page for a seller who came in
 * through eStore Factory (as on SellerQI). Staff inside an account, agencies and Bid Bison's own logins keep
 * Bid Bison's pages.
 */
export const usesEsfAccountPages = (): boolean => {
  if (!isEsfLoginEnabled() || !isEsfSession() || isAdminSession()) return false;
  let type: string | null = null;
  try {
    type = localStorage.getItem("user_type");
  } catch {
    return false;
  }
  return type === "3" || type === "4";
};

/**
 * eStore Factory runs this account's plan (billing_owner 'esf'). Someone who still pays Bid Bison directly in Stripe
 * keeps Bid Bison's own Plans & Billing pages, the only place to manage that subscription.
 */
export const esfBillsAccount = (): boolean => {
  try {
    const user = JSON.parse(localStorage.getItem("user_data") || "{}") as { billing_owner?: string | null };
    return user?.billing_owner === "esf";
  } catch {
    return false;
  }
};

/** This account page goes to eStore Factory (plans and billing only when eStore Factory bills the account). */
export const usesEsfAccountPage = (tab: EsfAccountTab): boolean =>
  usesEsfAccountPages() && (tab !== "subscription" || esfBillsAccount());

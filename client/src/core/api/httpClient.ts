import axios, { AxiosRequestConfig, AxiosResponse } from "axios";
import { API_BASE_URL } from "./endpointConfig";
import { getAuthToken } from "../auth/tokenStorage";
import { clearSession, setAuthToken, setSubUserToken } from "../auth/tokenStorage";
import { SUBSCRIPTION_REQUIRED_EVENT } from "../auth/subscriptionAccess";
import { exchangeEsfSession, goToEsfSignIn, isEsfLoginEnabled, isEsfSession, storeEsfSession } from "../auth/esfSession";
import { normalizeError } from "../errors/normalizeError";
import { demoIntercept } from "../demo/demo-mode";
import {
  ATTRIBUTION_PARAM,
  getAttributionWindow,
  shouldSendAttribution,
  urlHasAttributionParam,
} from "../attribution/attributionWindow";

export interface ApiSuccess<T = unknown> {
  status: true;
  data: T;
}

export interface ApiFailure {
  status: false;
  message: string;
  httpStatus?: number;
  /** Non-enumerable: the error response body as the server sent it. */
  body?: unknown;
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiFailure;

/**
 * Marker the request interceptor reads to skip attaching the bearer token.
 *
 * `withBearer: false` used to be expressed by setting `Authorization: undefined`
 * in the per-request headers — but the interceptor runs AFTER that and called
 * `headers.set("Authorization", ...)` unconditionally, so the token was put
 * straight back and the flag did nothing. Every request carried the JWT,
 * including the public pre-auth ones (sign-up, login, send-otp, reset-password,
 * countries, subscription/plans).
 *
 * Carrying the intent on the config instead is what lets the interceptor honour
 * it, since the interceptor is the last thing to touch the headers.
 */
type AuthAwareConfig = AxiosRequestConfig & { skipAuth?: boolean; esfRetried?: boolean };

const axiosInstance = axios.create({ baseURL: API_BASE_URL });

axiosInstance.interceptors.request.use((config) => {
  // Report and dashboard reads carry the seller's Sponsored Products attribution window
  // (7d / 14d). Done here, once, rather than in ~15 page-level URL builders; the path
  // allow-list lives in core/attribution/attributionWindow. A URL that already names a
  // window keeps it.
  if (shouldSendAttribution(config.url) && !urlHasAttributionParam(config.url)) {
    config.params = { ...(config.params ?? {}), [ATTRIBUTION_PARAM]: getAttributionWindow() };
  }

  if ((config as AuthAwareConfig).skipAuth) return config;

  const { token } = getAuthToken();
  if (token) {
    // config.headers is guaranteed to be AxiosHeaders inside a request interceptor
    config.headers.set("Authorization", `Bearer ${token}`);
  }
  return config;
});

/**
 * Restores the staff session saved in `admin_data` when "Login as user" started (see
 * core/auth/enterAccount.ts). Returns false when there is none to restore.
 */
function returnToStaffSession(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem("admin_data") ?? "null");
    const staffUser = saved?.user_data ? JSON.parse(saved.user_data) : null;
    if (!saved?.token || !staffUser) return false;
    setAuthToken(saved.token);
    setSubUserToken(null);
    localStorage.setItem("user_data", JSON.stringify(staffUser));
    localStorage.setItem("user_type", String(staffUser.user_type ?? ""));
    localStorage.setItem("isAdmin", "0");
    localStorage.removeItem("admin_data");
    localStorage.removeItem("selected_account");
    localStorage.removeItem("selected_sub_user");
    localStorage.removeItem("sub_user_list");
    return true;
  } catch {
    return false;
  }
}

axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    const isLoginEndpoint = (error?.config?.url as string | undefined)?.includes("login");
    if (error?.response?.status === 401 && !isLoginEndpoint) {
      // An account manager whose access to this account was just removed: go back to
      // their own account list rather than being signed out of Bid Bison altogether.
      if (error?.response?.data?.code === "ACCOUNT_ACCESS_REMOVED" && returnToStaffSession()) {
        window.location.assign("/my-accounts");
      } else if (isEsfLoginEnabled() && isEsfSession()) {
        // Common login: the short Bid Bison session ran out. Exchange the eStore Factory cookie again (renewing it there if
        // needed) and repeat the request once; when eStore Factory has signed the person out, go to its sign-in page.
        const config = error.config as AuthAwareConfig | undefined;
        if (config && !config.esfRetried && !config.skipAuth) {
          return exchangeEsfSession().then((result) => {
            if (!result.ok) {
              clearSession();
              goToEsfSignIn();
              return Promise.reject(error);
            }
            storeEsfSession(result);
            return axiosInstance({ ...config, esfRetried: true } as AuthAwareConfig);
          });
        }
        clearSession();
        goToEsfSignIn();
      } else {
        clearSession();
        window.location.assign("/sign-in");
      }
    }
    // Agency suspended mid-session: mark the stored session inactive and notify
    // the app shell so it swaps to the "contact support" lockout screen.
    if (
      error?.response?.status === 403 &&
      error?.response?.data?.code === "AGENCY_INACTIVE"
    ) {
      try {
        const raw = localStorage.getItem("user_data");
        if (raw) {
          const ud = JSON.parse(raw);
          ud.agency_state = "inactive";
          localStorage.setItem("user_data", JSON.stringify(ud));
        }
      } catch {
        // ignore storage/parse errors
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("agency-inactive"));
      }
    }
    // Trial ended (or subscription lapsed) mid-session: record the status the
    // server reported and let the app shell swap to the lockout screen. Without
    // this, a tab left open past the trial end keeps working until reload.
    if (
      error?.response?.status === 403 &&
      error?.response?.data?.code === "SUBSCRIPTION_REQUIRED"
    ) {
      try {
        const raw = localStorage.getItem("user_data");
        if (raw) {
          const ud = JSON.parse(raw);
          ud.stripe_status = error?.response?.data?.data?.stripe_status ?? "inactive";
          localStorage.setItem("user_data", JSON.stringify(ud));
        }
      } catch {
        // ignore storage/parse errors
      }
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent(SUBSCRIPTION_REQUIRED_EVENT));
      }
    }
    return Promise.reject(error);
  }
);

// Standalone function so generic type arguments are always resolved correctly
async function request<T = unknown>(
  url: string,
  config: AxiosRequestConfig & { withBearer?: boolean } = {}
): Promise<ApiResponse<T>> {
  try {
    const { withBearer = false, ...axiosConfig } = config;

    /**
     * Demo mode is gated HERE and nowhere else.
     *
     * Every request in the app arrives at this function — MakeApiCall delegates to it — so
     * this is the only place that can guarantee no real figure appears on a screen labelled
     * "demo data". A per-screen wrapper cannot: it is only as good as 110 files all
     * remembering to import it, and the failure is silent and looks like success.
     *
     * Default-deny. A path with no fixture comes back as a failure saying so, which makes an
     * un-fixtured screen look broken — the correct, visible outcome. Writes are refused
     * before any fixture is consulted, so nothing a seller presses in demo mode can reach
     * their account.
     */
    const demo = demoIntercept({
      path: url,
      method: String(axiosConfig.method ?? "get"),
      params: axiosConfig.params as Record<string, unknown> | undefined,
      body: axiosConfig.data,
    });
    if (demo) {
      // A beat of latency so loading states are exercised rather than skipped — they are
      // part of what there is to look at.
      await new Promise((r) => setTimeout(r, 90));
      return demo as ApiResponse<T>;
    }

    // `skipAuth` is what the request interceptor actually reads. Setting
    // `Authorization: undefined` here (as this used to) cannot work: the
    // interceptor runs afterwards and would overwrite it.
    const requestConfig: AuthAwareConfig = {
      url,
      ...axiosConfig,
      ...(withBearer ? {} : { skipAuth: true }),
    };

    const response: AxiosResponse<T> = await axiosInstance(requestConfig);
    return { status: true, data: response.data };
  } catch (error) {
    const normalized: ApiFailure = normalizeError(error);
    // The raw error body (e.g. a 409's `conflicts`) for the few callers that read it.
    // Non-enumerable, so the normalised failure everyone else sees keeps its shape.
    const body = (error as { response?: { data?: unknown } } | null)?.response?.data;
    if (body !== undefined) Object.defineProperty(normalized, "body", { value: body, enumerable: false });
    return normalized;
  }
}

export const httpClient = {
  request,

  get<T = unknown>(url: string, params?: Record<string, unknown>, withBearer = true): Promise<ApiResponse<T>> {
    return request<T>(url, { method: "get", params, withBearer });
  },

  post<T = unknown>(url: string, data?: unknown, withBearer = true): Promise<ApiResponse<T>> {
    return request<T>(url, { method: "post", data, withBearer });
  },

  put<T = unknown>(url: string, data?: unknown, withBearer = true): Promise<ApiResponse<T>> {
    return request<T>(url, { method: "put", data, withBearer });
  },

  delete<T = unknown>(url: string, withBearer = true): Promise<ApiResponse<T>> {
    return request<T>(url, { method: "delete", withBearer });
  },
};

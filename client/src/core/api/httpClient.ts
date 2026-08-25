import axios, { AxiosRequestConfig, AxiosResponse } from "axios";
import { API_BASE_URL } from "./endpointConfig";
import { getAuthToken } from "../auth/tokenStorage";
import { clearSession } from "../auth/tokenStorage";
import { SUBSCRIPTION_REQUIRED_EVENT } from "../auth/subscriptionAccess";
import { normalizeError } from "../errors/normalizeError";

export interface ApiSuccess<T = unknown> {
  status: true;
  data: T;
}

export interface ApiFailure {
  status: false;
  message: string;
  httpStatus?: number;
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiFailure;

const axiosInstance = axios.create({ baseURL: API_BASE_URL });

axiosInstance.interceptors.request.use((config) => {
  const { token } = getAuthToken();
  if (token) {
    // config.headers is guaranteed to be AxiosHeaders inside a request interceptor
    config.headers.set("Authorization", `Bearer ${token}`);
  }
  return config;
});

axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    const isLoginEndpoint = (error?.config?.url as string | undefined)?.includes("login");
    if (error?.response?.status === 401 && !isLoginEndpoint) {
      clearSession();
      window.location.assign("/sign-in");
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

    const requestConfig: AxiosRequestConfig = {
      url,
      ...axiosConfig,
    };

    if (!withBearer) {
      requestConfig.headers = {
        ...requestConfig.headers,
        Authorization: undefined,
      };
    }

    const response: AxiosResponse<T> = await axiosInstance(requestConfig);
    return { status: true, data: response.data };
  } catch (error) {
    const normalized = normalizeError(error);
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

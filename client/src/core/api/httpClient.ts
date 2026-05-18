import axios, { AxiosRequestConfig, AxiosResponse } from "axios";
import { API_BASE_URL } from "./endpointConfig";
import { getAuthToken } from "../auth/tokenStorage";
import { clearSession } from "../auth/tokenStorage";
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
    config.headers = config.headers ?? {};
    config.headers["Authorization"] = `Bearer ${token}`;
  }
  return config;
});

axiosInstance.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) {
      clearSession();
      window.location.assign("/sign-in");
    }
    return Promise.reject(error);
  }
);

export const httpClient = {
  async request<T = unknown>(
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
  },

  get<T = unknown>(url: string, params?: Record<string, unknown>, withBearer = true): Promise<ApiResponse<T>> {
    return this.request<T>(url, { method: "get", params, withBearer });
  },

  post<T = unknown>(url: string, data?: unknown, withBearer = true): Promise<ApiResponse<T>> {
    return this.request<T>(url, { method: "post", data, withBearer });
  },

  put<T = unknown>(url: string, data?: unknown, withBearer = true): Promise<ApiResponse<T>> {
    return this.request<T>(url, { method: "put", data, withBearer });
  },

  delete<T = unknown>(url: string, withBearer = true): Promise<ApiResponse<T>> {
    return this.request<T>(url, { method: "delete", withBearer });
  },
};

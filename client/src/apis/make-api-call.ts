import axios from "axios";
import { ENDPOINT } from "../config";
import { getAuthToken, clearSession } from "../core/auth/tokenStorage";

export interface MakeApiCallResult<T = unknown> {
  status: boolean;
  data?: T;
  message?: string;
}

// Compatibility wrapper — new code should use httpClient from core/api/httpClient
export const MakeApiCall = async <T = unknown>(
  url: string,
  method: string = "get",
  data: unknown = null,
  withBearer: boolean = false,
  isFormData: boolean = false
): Promise<MakeApiCallResult<T>> => {
  try {
    const headers: Record<string, string> = {
      "Content-Type": isFormData ? "multipart/form-data" : "application/json",
    };

    if (withBearer) {
      const { token } = getAuthToken();
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
    }

    const response = await axios({
      method,
      url: ENDPOINT + url,
      data: data ?? null,
      headers,
    });

    return { status: true, data: response.data as T };
  } catch (error: unknown) {
    const axiosError = error as { response?: { status?: number; data?: { message?: string } } };
    const httpStatus = axiosError?.response?.status;
    const errorMessage = axiosError?.response?.data?.message ?? "Something went wrong";

    if (httpStatus === 401 && withBearer) {
      clearSession();
      window.location.assign("/sign-in");
      return { status: false, message: "Session expired" };
    }

    return { status: false, message: errorMessage };
  }
};

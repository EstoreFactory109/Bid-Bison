/**
 * temp-make-api-call.tsx
 *
 * API helper that authenticates with the temporary user token instead of
 * the main session token.  Used exclusively in client-invitation flows
 * where the invitee authenticates with a short-lived temp token.
 *
 * New code should use httpClient.  This shim is kept only while
 * client-invitation flows still rely on it.
 */

import axios from "axios";
import { ENDPOINT } from "../config";
import { getTempToken } from "../core/auth/tokenStorage";

export const TempMakeApiCall = async (
  url: string,
  method = "get",
  data: unknown = null,
  withBearer = false,
  isFormData = false
) => {
  try {
    const headers: Record<string, string> = {
      "Content-Type": isFormData ? "multipart/form-data" : "application/json",
    };

    if (withBearer) {
      const token = getTempToken();
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
    }

    const response = await axios({
      method,
      url: ENDPOINT + url,
      data: data || null,
      headers,
    });

    return response.data;
  } catch (error: unknown) {
    const axiosError = error as { response?: { status?: number } };
    if (axiosError?.response?.status === 401) {
      // Temp-token expired — caller is responsible for redirecting
      console.warn("[TempMakeApiCall] 401 Unauthorized — temp token may have expired");
    }
    return { status: false, message: "Something went wrong" };
  }
};

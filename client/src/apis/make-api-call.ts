/**
 * make-api-call.ts
 *
 * Compatibility shim for legacy call-sites.
 * All traffic is now routed through httpClient so the same Axios instance
 * (auth interceptors, 401 auto-logout, base URL) is used everywhere.
 *
 * New code should import httpClient directly:
 *   import { httpClient } from '../core/api/httpClient';
 */

import { httpClient, type ApiFailure } from "../core/api/httpClient";

export interface MakeApiCallResult<T = unknown> {
  status: boolean;
  data?: T;
  message?: string;
  /** Failure only: the error response body (e.g. a 409's `conflicts`). */
  body?: unknown;
}

export const MakeApiCall = async <T = unknown>(
  url: string,
  method: string = "get",
  data: unknown = null,
  withBearer: boolean = false,
  isFormData: boolean = false
): Promise<MakeApiCallResult<T>> => {
  const result = await httpClient.request<T>(url, {
    method: method as "get" | "post" | "put" | "patch" | "delete",
    data: data ?? undefined,
    withBearer,
    headers: isFormData
      ? { "Content-Type": "multipart/form-data" }
      : { "Content-Type": "application/json" },
  });

  if (result.status) {
    const msg = (result.data as Record<string, unknown> | null)?.['message'] as string | undefined;
    return { status: true, data: result.data, message: msg };
  } else {
    const failure: MakeApiCallResult<T> = { status: false, message: (result as ApiFailure).message };
    const body = (result as ApiFailure).body;
    if (body !== undefined) Object.defineProperty(failure, "body", { value: body, enumerable: false });
    return failure;
  }
};

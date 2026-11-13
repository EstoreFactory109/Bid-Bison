import type { MakeApiCallResult } from "../../../../../apis/make-api-call";

/**
 * The message to show when a portfolio budget update fails.
 *
 * A MakeApiCall failure carries only `message` (no `data`); a field-error map in
 * `data` is still read first in case a caller passes one. Never throws.
 */
export const budgetErrorMessage = (response?: MakeApiCallResult | null): string => {
  const data = response?.data;
  const fieldErrors = data && typeof data === "object" ? Object.values(data as Record<string, unknown>) : [];
  const first = fieldErrors.find((v) => typeof v === "string" && v.trim());
  return (first as string | undefined) || response?.message || "Failed to update the portfolio budget";
};
